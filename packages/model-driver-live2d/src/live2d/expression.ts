/**
 * The expression layer: which face a key names, how strongly, and for how long.
 *
 * The library gives this driver one expression at a time, applied every frame by its own manager *after* the per-frame
 * parameter snapshot (`internalModel.update`: motions → `saveParameters()` → `expressionManager.update()` → blink →
 * physics → `coreModel.update()` → `loadParameters()`). That placement is the whole reason this module patches the
 * manager instead of writing parameters from `pipeline.ts`: a write before `saveParameters()` becomes the next frame's
 * base, so an `Add` expression would compound every frame until it hit the parameter's limit. Here every write lands in
 * the same window the SDK itself uses, and `loadParameters()` throws it away again, which is what makes an expression a
 * layer over the motion rather than a new resting value.
 *
 * Three things the library does not do, and this module is the whole of them:
 *
 *   - **intensity** — the Cubism weight semantics the SDK's own blend helpers use (`Add`: `base + value·w`,
 *     `Multiply`: `base·(1 + (value − 1)·w)`, `Overwrite`: `base·(1 − w) + value·w`), applied as a scaling pass over
 *     whatever the manager just wrote. The library applies at full weight only;
 *   - **duration** — a hold that ends by itself, back to the saved face (the profile's resting expression) rather than
 *     to a blank one;
 *   - **emotion mapping** — an ACT token names a *feeling* (`happy`), a model names a *file* (`F01_smile.exp3.json`),
 *     and the two only agree by accident. The resolution chain below is the driver's answer, in the order that keeps a
 *     real name winning over a guess.
 *
 * Deliberately Pixi-free: this is arithmetic and string matching over an injected manager, so a Node suite drives every
 * rule without a canvas (`expression.test.ts`). `view.ts` is the only caller that has a real model.
 */

/**
 * How long a cue-driven expression holds when the caller names no duration.
 *
 * 2 s, the legacy renderer's own default (`Math.max(0.1, duration ?? 2)`), so a driver-driven character settles back to
 * its resting face on the same beat as the legacy one. The *resting* expression a profile names is not a cue and has no
 * hold at all: it is what every hold returns to.
 */
export const DEFAULT_EXPRESSION_HOLD_MS = 2000

/** One expression the loaded model declares. */
export interface Live2DExpressionDefinition {
  /** The vocabulary key: the settings file's `Name`, else the file's own basename. This is what a cue names. */
  key: string
  /** What a person sees: the `Name`, which equals `key` when the model is conventionally named. */
  label: string
  /** The path inside the archive, for a key that is only recognisable by its file name. */
  file: string
}

/** The bits of a Cubism core model the intensity pass reads and writes. */
export interface ExpressionCoreModel {
  getParameterCount?: () => number
  getParameterValueByIndex?: (index: number) => number
  setParameterValueByIndex?: (index: number, value: number) => void
}

/**
 * The bits of the library's expression manager this module drives.
 *
 * `update` is declared `protected` by the library's own types, which is why `view.ts` hands the manager over through a
 * cast: it is the seam the SDK calls between `saveParameters()` and `loadParameters()`, and the only place an intensity
 * can be applied without becoming the next frame's base. Everything else here is public API.
 */
export interface ExpressionManagerPort {
  definitions?: ReadonlyArray<{ Name?: string, File?: string }>
  setExpression?: (index: number) => Promise<boolean>
  resetExpression?: () => void
  update?: (model: ExpressionCoreModel, now: number) => boolean
}

/** How one expression is held: how strongly, and for how long. */
export interface ExpressionHoldOptions {
  /** `0`..`1`; how much of the expression to show. Absent is full strength. */
  intensity?: number
  /**
   * How long to hold it before returning to the saved face, in milliseconds.
   *
   * Absent holds until the next expression replaces it, `0` returns to the saved face immediately.
   */
  durationMs?: number
}

export interface ExpressionPlayerOptions {
  manager: ExpressionManagerPort
  /** A hold ended or the saved face was restored: the next frame has something new to draw. */
  onChange?: () => void
  /** Timer port, so a suite drives expiry instead of waiting on a wall clock. */
  schedule?: (callback: () => void, ms: number) => unknown
  cancel?: (handle: unknown) => void
}

export interface Live2DExpressionPlayer {
  /** Resolve and show one expression. `false` for a key this model does not declare. */
  set: (key: string, options?: ExpressionHoldOptions) => Promise<boolean>
  /**
   * Name the face every hold returns to — the profile's resting expression.
   *
   * `undefined` means "no resting face", which shows the model's own neutral one. Applies immediately when no hold is
   * running; a hold that is running is left alone, because a profile edit must not stomp a cue in flight.
   */
  rest: (key: string | undefined) => Promise<boolean>
  /** Return to the saved face now, ending any hold. */
  clear: () => void
  /** The hold that is running, if any. */
  current: () => { key: string, intensity: number } | undefined
  /** Unpatch the manager and drop the timer. Safe to call twice. */
  dispose: () => void
}

/** The file's own name without its extension, which is the last honest way to recognise an expression. */
function fileBase(file: string): string {
  const name = file.split(/[\\/]/).pop() ?? file
  return name.replace(/\.exp3?\.json$/i, '').replace(/\.json$/i, '')
}

/**
 * The model's expressions, one entry per settings definition.
 *
 * Positional on purpose: `resolveExpressionIndex` answers an index into the manager's own array, so dropping or
 * reordering an entry here would make every later index point at a different expression. A definition with neither a
 * name nor a file is kept and given a key nothing can match, rather than being removed.
 */
export function expressionDefinitions(
  definitions: ReadonlyArray<{ Name?: string, File?: string }> | undefined,
): Live2DExpressionDefinition[] {
  return (definitions ?? []).map((definition, index) => {
    const name = typeof definition?.Name === 'string'
      ? definition.Name.trim()
      : ''
    const file = typeof definition?.File === 'string'
      ? definition.File
      : ''
    const key = name || fileBase(file) || `expression-${index}`
    return { key, label: name || key, file }
  })
}

/**
 * Emotion clusters, from the legacy renderer's own table.
 *
 * A character card asks for a feeling; models ship `F01_smile`, `Doya`, `怒り`. The clusters are what lets `happy` reach
 * `smile` without a mapping the user has to write for every model. Ordered as written and searched in order, so the
 * result is stable for a catalogue that does not change.
 */
const EMOTION_CLUSTERS: readonly (readonly string[])[] = [
  [
    'happy',
    'smile',
    'joy',
    'laugh',
    'glad',
    'fun',
    '喜',
    '笑',
  ],
  [
    'angry',
    'anger',
    'mad',
    'frown',
    'disgust',
    'upset',
    'hate',
    '怒',
  ],
  [
    'sad',
    'cry',
    'tear',
    'sorrow',
    'depressed',
    '泣',
    '悲',
  ],
  ['surprise', 'shock', 'gasp', '驚'],
  [
    'blush',
    'shy',
    'embarrass',
    'red',
    '照',
    '恥',
  ],
  ['wink', 'smug', 'proud', 'heh', 'ドヤ'],
  ['think', 'confused', 'what', '困', '思'],
  ['sleep', 'close', '眠', '閉'],
]

/**
 * The expression a key names, as an index into the model's own definitions, or `-1`.
 *
 * The chain is the legacy renderer's, tightened: an exact name wins over a case difference, which wins over a file that
 * merely ends with the key, which wins over a cluster. A near-miss never beats a real name — the whole reason this is a
 * list of rules rather than a scoring function is that a user must be able to predict which face `happy` shows.
 */
export function resolveExpressionIndex(
  key: string,
  definitions: readonly Live2DExpressionDefinition[],
): number {
  const requested = key.trim()
  if (requested.length === 0)
    return -1
  const lower = requested.toLowerCase()

  let index = definitions.findIndex(entry => entry.key === requested || entry.label === requested)
  if (index >= 0)
    return index

  index = definitions.findIndex(entry => entry.key.toLowerCase() === lower || entry.label.toLowerCase() === lower)
  if (index >= 0)
    return index

  // `exp_01_happy.exp3.json` is how half the models in the wild name the face the card calls `happy`.
  index = definitions.findIndex(entry => fileBase(entry.file).toLowerCase() === lower)
  if (index >= 0)
    return index

  index = definitions.findIndex((entry) => {
    const base = fileBase(entry.file).toLowerCase()
    return base.length > 0 && (base.endsWith(lower) || lower.endsWith(base))
  })
  if (index >= 0)
    return index

  // The cluster is every keyword the request matches and every definition carrying one.
  // With no cluster, try the whole request as a keyword only from three characters:
  // `sl` would otherwise match `Sleep` and make the face unpredictable.
  const cluster = EMOTION_CLUSTERS.find(members => members.some(keyword => lower.includes(keyword)))
  const keywords = cluster ?? (lower.length >= 3
    ? [lower]
    : [])
  index = keywords.length === 0
    ? -1
    : definitions.findIndex((entry) => {
        const label = entry.label.toLowerCase()
        const base = fileBase(entry.file).toLowerCase()
        return keywords.some(keyword => label.includes(keyword) || base.includes(keyword))
      })
  if (index >= 0)
    return index

  // Last: the request contains a whole expression name (`happy_face` → `happy`). Two characters is too short to be a
  // name and would match half a catalogue by accident, which is why it is the floor.
  return definitions.findIndex(entry => entry.key.length >= 3 && lower.includes(entry.key.toLowerCase()))
}

/** `neutral` is not an expression: it is the instruction to stop holding one. */
export function isNeutralExpression(key: string): boolean {
  return key.trim().toLowerCase() === 'neutral'
}

/** A usable expression key, or `undefined` for a value that addresses nothing. */
export function normalizeExpressionKey(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const key = value.trim()
  return key.length === 0
    ? undefined
    : key
}

/** `0`..`1`, defaulting to full strength for anything a record or a caller got wrong. */
export function normalizeExpressionIntensity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return 1
  return Math.min(1, Math.max(0, value))
}

/**
 * A hold length in milliseconds, or `undefined` for "until replaced".
 *
 * Negative is refused rather than clamped: a caller that computed `-1` meant something, and treating it as `0` (an
 * immediate reset) would silently perform an action it did not ask for.
 */
export function normalizeExpressionDurationMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return undefined
  return value
}

/**
 * Patch the manager's update so a partial intensity scales what it just wrote.
 *
 * The read-before / write-after pair is the only way to see what the expression touched without keeping a parameter list
 * of our own — and the SDK has already computed the fade weight and the blend, so scaling the *result* is exactly "show
 * this much of the expression". A parameter the manager did not move is left untouched, so a motion curve is never
 * rewritten by a frame that only meant to hold a face. At full strength the pass is skipped entirely.
 */
function patchIntensity(
  manager: ExpressionManagerPort,
  intensityOf: () => number,
): () => void {
  const original = manager.update
  if (typeof original !== 'function')
    return () => {}

  let baseline: number[] = []

  const patched = (model: ExpressionCoreModel, now: number): boolean => {
    const intensity = intensityOf()
    if (intensity >= 1)
      return original.call(manager, model, now)

    const count = model.getParameterCount?.() ?? 0
    const read = model.getParameterValueByIndex
    const write = model.setParameterValueByIndex
    if (count <= 0 || !read || !write)
      return original.call(manager, model, now)

    if (baseline.length !== count)
      baseline = Array.from<number>({ length: count }).fill(0)
    for (let index = 0; index < count; index += 1)
      baseline[index] = read.call(model, index)

    const applied = original.call(manager, model, now)

    for (let index = 0; index < count; index += 1) {
      const value = read.call(model, index)
      const base = baseline[index]
      if (value === base)
        continue
      write.call(model, index, base + (value - base) * intensity)
    }
    return applied
  }

  manager.update = patched
  return () => {
    // Only unpatch if this instance is still the installed one: a second player on the same manager would otherwise
    // restore the *first* patch and leave the SDK calling a closure that belongs to a disposed model.
    if (manager.update === patched)
      manager.update = original
  }
}

/**
 * One expression layer over one loaded model.
 *
 * The manager dies with the model, so the player does too: `dispose` is called from the view's `releasePipeline`, which
 * runs on a model swap and on destroy. A player that outlived its model would keep patching a manager no one calls and
 * keep a timer that resets an expression onto a destroyed core.
 */
export function createExpressionPlayer(options: ExpressionPlayerOptions): Live2DExpressionPlayer {
  const { manager } = options
  const schedule = options.schedule ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
  const cancel = options.cancel ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))

  let definitions: Live2DExpressionDefinition[] | undefined
  let held: { key: string, intensity: number } | undefined
  /** The saved face, kept as an index so a catalogue with two expressions of one name cannot restore the wrong one. */
  let resting: { index: number, key: string } | undefined
  let timer: unknown
  /** The definition the manager is showing. The manager's own "already current" answer is not enough: it forgets on reset. */
  let shownIndex: number | undefined
  let disposed = false

  const uninstall = patchIntensity(manager, () => held?.intensity ?? 1)

  const catalogue = (): Live2DExpressionDefinition[] => {
    definitions ??= expressionDefinitions(manager.definitions)
    return definitions
  }

  function stopTimer(): void {
    if (timer !== undefined) {
      cancel(timer)
      timer = undefined
    }
  }

  function arm(durationMs: number | undefined): void {
    stopTimer()
    if (durationMs === undefined)
      return
    timer = schedule(() => {
      timer = undefined
      clear()
    }, Math.max(0, durationMs))
  }

  /** Show one definition index, and answer whether the model is now showing it. */
  async function show(index: number): Promise<boolean> {
    const showExpression = manager.setExpression
    if (typeof showExpression !== 'function')
      return false
    // A repeat is a success: the face is already this one and the caller's hold has just been re-armed.
    if (index === shownIndex)
      return true
    let applied = false
    try {
      applied = await showExpression.call(manager, index)
    }
    catch {
      // A failed expression load is a refusal for this key, not a failure of the renderer: the model is still drawn and
      // the expression file is what is missing.
      return false
    }
    if (!applied)
      return false
    shownIndex = index
    return true
  }

  /** Put the saved face back. Fire-and-forget: a saved face that needs an asset must not block the caller. */
  function restoreResting(): void {
    if (disposed || !resting)
      return
    void show(resting.index)
    options.onChange?.()
  }

  function clear(): void {
    if (disposed)
      return
    stopTimer()
    held = undefined
    shownIndex = undefined
    manager.resetExpression?.()
    restoreResting()
    options.onChange?.()
  }

  return {
    async set(key, holdOptions = {}) {
      if (disposed)
        return false
      const requested = normalizeExpressionKey(key)
      if (!requested)
        return false

      const intensity = normalizeExpressionIntensity(holdOptions.intensity)
      const durationMs = normalizeExpressionDurationMs(holdOptions.durationMs)

      // `neutral`, and a hold of zero, are the same instruction: stop performing a face. Legacy treated both as a flush.
      if (isNeutralExpression(requested) || durationMs === 0) {
        clear()
        return true
      }

      const index = resolveExpressionIndex(requested, catalogue())
      if (index < 0)
        return false
      if (!await show(index))
        return false

      held = { key: requested, intensity }
      arm(durationMs)
      options.onChange?.()
      return true
    },

    async rest(key) {
      if (disposed)
        return false
      const requested = normalizeExpressionKey(key)
      if (!requested || isNeutralExpression(requested)) {
        // Idempotent on purpose: a live profile edit calls this once per frame of a drag, and a reset per frame would
        // restart the expression queue for nothing. Only a saved face that is going away is worth one.
        const hadResting = resting !== undefined
        resting = undefined
        if (!held && hadResting)
          clear()
        return true
      }

      const index = resolveExpressionIndex(requested, catalogue())
      if (index < 0) {
        // A profile that names an expression this model does not have is not a saved face: the model keeps its own.
        resting = undefined
        return false
      }
      resting = { index, key: catalogue()[index].key }
      // A cue in flight owns the face until it ends; the hold's expiry is what puts the saved one back.
      if (!held && !await show(index))
        return false
      options.onChange?.()
      return true
    },

    clear,

    current: () => held
      ? { ...held }
      : undefined,

    dispose() {
      if (disposed)
        return
      disposed = true
      stopTimer()
      held = undefined
      resting = undefined
      shownIndex = undefined
      uninstall()
    },
  }
}

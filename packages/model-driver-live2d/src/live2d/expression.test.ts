/**
 * The expression layer (`expression.ts`), in a Node suite.
 *
 * Everything this module does is a decision — which definition a key names, how much of it to show, how long to hold it,
 * and what the face goes back to — so none of it needs a canvas. The fake manager below is exactly what the library's
 * expression manager is from this module's point of view: an array of definitions, a `setExpression(index)` that answers
 * whether it landed, a reset, and an `update(model, now)` that writes the expression's parameters into a core model.
 *
 * That last one matters most: the intensity pass is the only place in this driver that reads parameters around a write
 * the SDK performs, and getting it wrong compounds an additive expression every frame. A fake core model with a base
 * value a test controls is the only way to see that arithmetic at all.
 */
import type { ExpressionCoreModel, ExpressionManagerPort } from './expression'

import { describe, expect, it } from 'vitest'

import {
  createExpressionPlayer,
  DEFAULT_EXPRESSION_HOLD_MS,
  expressionDefinitions,
  isNeutralExpression,
  normalizeExpressionDurationMs,
  normalizeExpressionIntensity,
  normalizeExpressionKey,
  resolveExpressionIndex,
} from './expression'

interface FakeManagerOptions {
  definitions?: Array<{ Name?: string, File?: string }>
  /** What `setExpression` answers; `false` simulates an expression file that failed to load. */
  accepts?: (index: number) => boolean
  /** What the manager writes when it applies an expression, as the SDK's own update would. */
  writes?: (model: ExpressionCoreModel) => void
}

interface FakeManager {
  manager: ExpressionManagerPort
  /** Every index `setExpression` was asked to show, in order. */
  shown: number[]
  resets: number
  /** The `update` that was installed before the player patched it, for the disposal case. */
  originalUpdate: NonNullable<ExpressionManagerPort['update']>
}

function fakeManager(options: FakeManagerOptions = {}): FakeManager {
  const shown: number[] = []
  let resets = 0
  const originalUpdate: NonNullable<ExpressionManagerPort['update']> = (model) => {
    options.writes?.(model)
    return true
  }

  const manager: ExpressionManagerPort = {
    definitions: options.definitions ?? [],
    async setExpression(index) {
      if (options.accepts && !options.accepts(index))
        return false
      shown.push(index)
      return true
    },
    resetExpression() {
      resets += 1
    },
    update: originalUpdate,
  }

  return {
    manager,
    shown,
    get resets() {
      return resets
    },
    originalUpdate,
  }
}

/** A core model with a fixed number of parameters and an observable buffer. */
function coreModel(values: number[]): ExpressionCoreModel & { values: number[] } {
  return {
    values,
    getParameterCount: () => values.length,
    getParameterValueByIndex: index => values[index],
    setParameterValueByIndex: (index, value) => {
      values[index] = value
    },
  }
}

/** Let the fire-and-forget restore of a saved face finish (it is one `await` deep). */
function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

const DEFINITIONS = [
  { Name: 'Smile', File: 'expressions/F01_smile.exp3.json' },
  { Name: 'Angry', File: 'expressions/F02_anger.exp3.json' },
  { Name: 'Sleep', File: 'expressions/sleep.exp3.json' },
  { File: 'expressions/unknowable.exp3.json' },
]

describe('resolving a key against a model\'s expressions', () => {
  const catalogue = expressionDefinitions(DEFINITIONS)

  it('keeps every definition, in the model\'s order, so an index means the same thing on both sides', () => {
    expect(catalogue).toHaveLength(DEFINITIONS.length)
    expect(catalogue.map(entry => entry.key)).toEqual([
      'Smile',
      'Angry',
      'Sleep',
      'unknowable',
    ])
    // A definition without a name is recognisable by its file, which is the key the driver publishes for it.
    expect(catalogue[3]).toEqual({ key: 'unknowable', label: 'unknowable', file: 'expressions/unknowable.exp3.json' })
  })

  it('prefers a real name over everything else', () => {
    expect(resolveExpressionIndex('Smile', catalogue)).toBe(0)
    // Casing is a convention, not a difference.
    expect(resolveExpressionIndex('angry', catalogue)).toBe(1)
    expect(resolveExpressionIndex('  SLEEP ', catalogue)).toBe(2)
  })

  it('finds an expression by the file it lives in', () => {
    // The file is `F01_smile`, the name is `Smile`; a card that says `F01_smile` addresses the same face.
    expect(resolveExpressionIndex('F01_smile', catalogue)).toBe(0)
    expect(resolveExpressionIndex('f01_smile', catalogue)).toBe(0)
  })

  it('reaches a cluster keyword when the feeling has no exact name', () => {
    // `happy` is not a definition; `Smile` is the closest thing this model has, and the cluster says so.
    expect(resolveExpressionIndex('happy', catalogue)).toBe(0)
    expect(resolveExpressionIndex('怒り', catalogue)).toBe(1)
    expect(resolveExpressionIndex('shy', catalogue)).toBe(-1)
  })

  it('matches a name the request contains, and refuses to guess from a short one', () => {
    expect(resolveExpressionIndex('smile_softly', catalogue)).toBe(0)
    // `Sl` is not a name; a two-character request would match half a catalogue by accident.
    expect(resolveExpressionIndex('Sl', catalogue)).toBe(-1)
  })

  it('answers -1 for a key that names nothing', () => {
    expect(resolveExpressionIndex('', catalogue)).toBe(-1)
    expect(resolveExpressionIndex('despair', catalogue)).toBe(-1)
  })

  it('knows what `neutral` means, and what an empty key means', () => {
    expect(isNeutralExpression('neutral')).toBe(true)
    expect(isNeutralExpression(' NEUTRAL ')).toBe(true)
    expect(isNeutralExpression('Smile')).toBe(false)
    expect(normalizeExpressionKey('  Smile ')).toBe('Smile')
    expect(normalizeExpressionKey('   ')).toBeUndefined()
    expect(normalizeExpressionKey(7)).toBeUndefined()
  })

  it('normalizes intensity and hold without inventing values', () => {
    expect(normalizeExpressionIntensity(0.4)).toBe(0.4)
    expect(normalizeExpressionIntensity(2)).toBe(1)
    expect(normalizeExpressionIntensity(-1)).toBe(0)
    expect(normalizeExpressionIntensity('0.4')).toBe(1)
    expect(normalizeExpressionIntensity(Number.NaN)).toBe(1)

    expect(normalizeExpressionDurationMs(0)).toBe(0)
    expect(normalizeExpressionDurationMs(2500)).toBe(2500)
    // A negative hold is a typo, not "reset now": treating it as zero would perform an action nobody asked for.
    expect(normalizeExpressionDurationMs(-1)).toBeUndefined()
    expect(normalizeExpressionDurationMs(undefined)).toBeUndefined()
    // A default exists for the cue layer, not for this function: "no duration" is a real answer.
    expect(DEFAULT_EXPRESSION_HOLD_MS).toBe(2000)
  })
})

describe('creating the expression player', () => {
  it('shows the definition a key resolves to, and reports it as current', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    expect(await player.set('happy')).toBe(true)
    expect(fake.shown).toEqual([0])
    expect(player.current()).toEqual({ key: 'happy', intensity: 1 })
  })

  it('treats a repeat as a success without asking the manager twice', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    await player.set('Smile', { durationMs: 500 })
    expect(await player.set('Smile', { durationMs: 900 })).toBe(true)
    // The face is already this one; a repeat only re-arms the hold, which is why the manager is not asked again.
    expect(fake.shown).toEqual([0])
  })

  it('refuses a key the model does not declare, and a file that failed to load', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    expect(await player.set('despair')).toBe(false)
    expect(fake.shown).toEqual([])

    const failing = fakeManager({
      definitions: DEFINITIONS,
      accepts: () => false,
    })
    const failingPlayer = createExpressionPlayer({ manager: failing.manager })
    // A refused load is a refusal for this key, not a broken renderer: the model is still drawn.
    expect(await failingPlayer.set('Smile')).toBe(false)
    expect(failingPlayer.current()).toBeUndefined()
  })

  it('ends a hold on `neutral`, and on a hold of zero', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    await player.set('Smile')
    expect(await player.set('neutral')).toBe(true)
    expect(fake.resets).toBe(1)
    expect(player.current()).toBeUndefined()

    await player.set('Angry')
    expect(await player.set('Angry', { durationMs: 0 })).toBe(true)
    expect(fake.resets).toBe(2)
    expect(player.current()).toBeUndefined()
  })

  it('ends a hold when its own clock runs out', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const callbacks: Array<() => void> = []
    const player = createExpressionPlayer({
      manager: fake.manager,
      schedule: (callback, _ms) => {
        callbacks.push(callback)
        return callbacks.length
      },
      cancel: () => {},
    })

    await player.set('Smile', { durationMs: 2000 })
    expect(callbacks).toHaveLength(1)
    callbacks[0]()
    expect(fake.resets).toBe(1)
    expect(player.current()).toBeUndefined()
  })

  it('returns a transient expression to the saved face rather than to a blank one', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    let fire: (() => void) | undefined
    const player = createExpressionPlayer({
      manager: fake.manager,
      schedule: (callback) => {
        fire = callback
        return 1
      },
      cancel: () => {},
    })

    // The saved face is what the profile names.
    expect(await player.rest('Smile')).toBe(true)
    expect(fake.shown).toEqual([0])

    await player.set('Angry', { durationMs: 500 })
    expect(fake.shown).toEqual([0, 1])

    fire?.()
    await flush()
    // The hold ended: the manager is reset and the saved face comes back.
    expect(fake.resets).toBe(1)
    expect(fake.shown).toEqual([0, 1, 0])
    expect(player.current()).toBeUndefined()
  })

  it('leaves a hold in flight alone when a profile names a new saved face', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    await player.set('Angry', { durationMs: 500 })
    expect(await player.rest('Smile')).toBe(true)
    // A profile edit must not stomp a cue the user is watching: the hold's own expiry is what puts the saved face back.
    expect(fake.shown).toEqual([1])
    expect(player.current()).toEqual({ key: 'Angry', intensity: 1 })
  })

  it('refuses a saved face the model does not declare, without clearing the hold', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    await player.set('Smile')
    expect(await player.rest('despair')).toBe(false)
    expect(player.current()).toEqual({ key: 'Smile', intensity: 1 })
  })

  it('resets once when a saved face goes away, not once per profile frame', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    // A profile with no expression is applied on every frame of an appearance drag; the second call must be free.
    await player.rest(undefined)
    await player.rest(undefined)
    expect(fake.resets).toBe(0)

    await player.rest('Smile')
    await player.rest(undefined)
    expect(fake.resets).toBe(1)
    await player.rest(undefined)
    expect(fake.resets).toBe(1)
  })

  it('applies a partial intensity by scaling what the manager wrote', async () => {
    // The manager writes `ParamMouthForm` to 1 and leaves `ParamAngleZ` alone, which is what the SDK's own update does.
    const fake = fakeManager({
      definitions: DEFINITIONS,
      writes: model => model.setParameterValueByIndex?.(0, 1),
    })
    const player = createExpressionPlayer({ manager: fake.manager })
    const model = coreModel([0, 3])

    await player.set('Smile', { intensity: 0.25 })
    fake.manager.update?.(model, 0)

    // A quarter of the expression, over the base the motion left: `0 + (1 - 0) * 0.25`.
    expect(model.values[0]).toBeCloseTo(0.25)
    // A parameter the expression did not touch keeps the value it had — this pass never rewrites a motion curve.
    expect(model.values[1]).toBe(3)
  })

  it('writes nothing at full intensity', async () => {
    const fake = fakeManager({
      definitions: DEFINITIONS,
      writes: model => model.setParameterValueByIndex?.(0, 2.5),
    })
    const player = createExpressionPlayer({ manager: fake.manager })
    const model = coreModel([0])

    await player.set('Smile')
    fake.manager.update?.(model, 0)
    expect(model.values[0]).toBe(2.5)
  })

  it('keeps the baseline when an expression scales across frames', async () => {
    // The frame is `saveParameters()` → expression → `loadParameters()`, so each frame's base is the motion's own value.
    // Two frames at the same base must produce the same result: a pass that read its own last write would ratchet.
    const fake = fakeManager({
      definitions: DEFINITIONS,
      writes: (model) => {
        model.setParameterValueByIndex?.(0, (model.getParameterValueByIndex?.(0) ?? 0) + 1)
      },
    })
    const player = createExpressionPlayer({ manager: fake.manager })
    const model = coreModel([0])

    await player.set('Smile', { intensity: 0.5 })
    fake.manager.update?.(model, 0)
    const first = model.values[0]
    model.values[0] = 0
    fake.manager.update?.(model, 0)
    expect(model.values[0]).toBe(first)
  })

  it('unpatches the manager when it is disposed, and stops answering questions', async () => {
    const fake = fakeManager({ definitions: DEFINITIONS })
    const player = createExpressionPlayer({ manager: fake.manager })

    expect(fake.manager.update).not.toBe(fake.originalUpdate)
    player.dispose()
    expect(fake.manager.update).toBe(fake.originalUpdate)
    // A hold that outlives its model must not resolve against a manager nobody calls any more.
    expect(await player.set('Smile')).toBe(false)
    expect(player.current()).toBeUndefined()
  })

  it('holds nothing when the model has no expression manager worth patching', async () => {
    // A model whose settings declare no expressions leaves the library with no manager at all; the player is never
    // created by the view in that case, and one created anyway must be inert rather than throwing.
    const player = createExpressionPlayer({ manager: {} })
    expect(await player.set('Smile')).toBe(false)
    expect(await player.rest('Smile')).toBe(false)
    expect(player.current()).toBeUndefined()
  })
})

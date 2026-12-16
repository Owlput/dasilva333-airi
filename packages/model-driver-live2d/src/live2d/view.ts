import type { Container } from '@pixi/display'
/**
 * One Live2D viewport, owned by one mount.
 *
 * **Per instance, no singleton** (plan D-1): the legacy renderer keeps its model in a store singleton, which makes
 * two mounts of one driver share a model -- the obligation this class exists to keep. Everything a mount needs
 * (application, model, caption, resize observer) lives on the instance and dies with it.
 *
 * The host never touches any of it: the mount owns the canvas inside the box the host gave it, measures that box
 * itself (there is no size prop), and answers the declared queries synchronously.
 */
import type { RendererMountHitArea, RendererMountPoint } from '@proj-airi/stage-renderer-sdk'

import type { Live2DMotionPolicy } from '../motion'
import type { Live2DProfileBody } from '../profile'
import type { Live2DParameterOverrides, Live2DViewSettings } from '../settings'
import type { ExpressionHoldOptions, ExpressionManagerPort, Live2DExpressionPlayer } from './expression'
import type { FocusTarget } from './focus'
import type { Live2DBlend, Live2DUvRect } from './geometry'
import type { ShadowTheme } from './theme-shadow'

import { Application } from '@pixi/app'
import { BatchRenderer, Texture } from '@pixi/core'
import { extensions } from '@pixi/extensions'
import { Text } from '@pixi/text'
import { Ticker, TickerPlugin } from '@pixi/ticker'
import { GazeMode, ResetScope } from '@proj-airi/stage-renderer-sdk'
import { DropShadowFilter } from 'pixi-filters'
import { Live2DModel } from 'pixi-live2d-display/cubism4'

import { DEFAULT_MOTION_POLICY } from '../motion'
import { computeFit, normalizeProfileBody } from '../profile'
import { DEFAULT_VIEW_SETTINGS } from '../settings'
import { createExpressionPlayer } from './expression'
import { createSaccade, gazeAnchor, normalizePointerTarget, stepSaccade } from './focus'
import { blendOf, FLAG_INVERTED_MASK, subtreeOf, uvBounds } from './geometry'
import { installRenderPipeline } from './pipeline'
import { shadowColor } from './theme-shadow'

import './zip-loader'

/**
 * The box a drawable paints on its atlas, re-exported so a panel can name it without importing the PIXI-free module
 * directly — the panel already imports the deck and drawable types from here, and one import is one story.
 */
export type { Live2DUvRect } from './geometry'

/** Ticker/extension registration is per window, not per mount: doing it twice warns and adds nothing. */
let tickerRegistered = false

function registerPixiRuntime(): void {
  if (tickerRegistered)
    return
  tickerRegistered = true
  // https://guansss.github.io/pixi-live2d-display/#package-importing
  Live2DModel.registerTicker(Ticker)
  extensions.add(TickerPlugin)
  // NOTICE: PIXI v6 scoped packages never self-register renderer PLUGINS — only the
  // `pixi.js` umbrella does, and this repo has no `pixi.js` dependency. `BatchRenderer`
  // is the plugin every `pluginName: 'batch'` child looks up (`renderer.plugins.batch`),
  // which includes the caption `Text`: without it the first frame that carries a caption
  // throws `undefined.start()` inside `BatchSystem.setObjectRenderer`, and `capture()` —
  // a full-stage render — dies with it. Filters are unaffected because `FilterSystem` is
  // a renderer SYSTEM, wired in the constructor chain, needing no registration at all;
  // that system/plugin split is why the shadow always looked fine while captions did not
  // (docs/design-head-tethered-captions.md §8.8 carries the legacy half of this story).
  // Order matters exactly once: registration reaches renderers constructed AFTER it, and
  // `start()` constructs the Application below, per mount.
  extensions.add(BatchRenderer)
}

/**
 * Make sure the v6-era renderer members `pixi-live2d-display@0.4.0` reads still resolve on the
 * v7 renderer, without ever assigning over a v7 accessor.
 *
 * NOTICE: pixi 7's `renderer.plugins` is a GETTER-ONLY accessor over the PluginSystem bag
 * (`this._plugin.plugins`). The first cut of this bridge did `renderer.plugins ??= {}`, which
 * threw `TypeError: Cannot set property plugins ... which has only a getter` in strict mode —
 * inside `start()`, turning every mount into `mount-error` before the model was even fetched.
 * On 7.4.3 both getters return live objects (empirically: `plugins` is the bag, `textureGC` is
 * the GC system, there is no `renderer.gc`), so the fills below are a guard for builds where a
 * getter is absent, not a per-frame requirement. `defineProperty` (own-property shadow) is the
 * only legal way to install a fallback; a plain assignment onto the accessor always throws.
 *
 * The `interaction` slot stays empty on purpose: `registerInteraction` null-guards its argument,
 * and this driver owns its gaze and hit-testing (`focus.ts`, `hit()`) rather than the v6
 * InteractionManager, so a live manager was never part of the contract.
 */
function bridgePixiV6RendererSurface(app: Application): void {
  const renderer = app.renderer as unknown as {
    plugins?: Record<string, unknown>
    textureGC?: { count: number }
    gc?: { count: number }
  }
  if (!renderer.plugins) {
    Object.defineProperty(renderer, 'plugins', { value: {}, configurable: true, writable: true })
  }
  if (!renderer.textureGC && renderer.gc) {
    renderer.textureGC = renderer.gc
  }
}

/**
 * A byte view the `File` constructor accepts: it requires an `ArrayBuffer`-backed view, and the contract's bytes are
 * `Uint8Array<ArrayBufferLike>` (a `SharedArrayBuffer` cannot be a `BlobPart`). A storage read always produces an
 * `ArrayBuffer`-backed array, so the copy below is the never-taken path, not the load path.
 */
function arrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer)
    return bytes as Uint8Array<ArrayBuffer>
  return new Uint8Array(bytes)
}

export interface Live2DViewCallbacks {
  /** The first real frame was presented; the host uses it to hide loading UI. */
  onFirstFrame?: () => void
  onContextLost?: () => void
  /** A region entered/left under the pointer, edge-triggered (RFC §8.5). */
  onHitAreaChange?: (change: { areaId: string, entered: boolean }) => void
}

/** One atlas in the model's texture deck, in the order the settings file declares them. */
export interface Live2DAtlas {
  /** The index the settings file gives it, which is what an edit names. */
  index: number
  /** A URL this window can show. Absent when the texture has no loadable source (a placeholder slot). */
  url?: string
  /** How many drawables paint with this atlas, so a deck can say what an edit reaches. */
  drawables: number
}

/**
 * One drawable: the smallest thing this driver can hide, and the names an author recognises.
 *
 * The tuple is what an inspector needs to answer "what is this, where is it painted, and why is it in front": a part to
 * group it under, the atlas and its own region on it, the two orders the core keeps, and how it is composited.
 */
export interface Live2DDrawable {
  id: string
  index: number
  /** This tool is forcing it hidden. A model that draws it at zero opacity on its own is not hidden in this sense. */
  hidden: boolean
  /** The atlas it paints with, as an index into `atlases()`; `-1` when the model gives it none. */
  atlas: number
  /** Where it paints on that atlas, normalized. Absent when it has no atlas, no UVs, or a zero-area box. */
  uv?: Live2DUvRect
  /** The part it belongs to, as an index into `parts()`; `-1` when the model does not say. */
  part: number
  /** The order the core draws it in, and the order it was authored with. They disagree after a pose or a re-sort. */
  renderOrder: number
  drawOrder: number
  /** How many clipping masks it is drawn through. */
  masks: number
  invertedMask: boolean
  blend: Live2DBlend
}

/**
 * One part: a named group of drawables, nested inside another part or not.
 *
 * Parts carry no drawable of their own in the renderer — the core's `parentPartIndices` is what joins the two — and the
 * renderer draws each drawable with its own opacity and never multiplies the part's. So a part's visibility is the
 * visibility of the drawables it owns, including its descendants', which is how the counts below are computed.
 */
export interface Live2DPart {
  id: string
  index: number
  /** The part this one is nested inside, as an index into `parts()`; absent for a root. */
  parent?: number
  /** How many drawables this part and everything inside it own. */
  drawables: number
  /** How many of those this tool is forcing hidden, so a partly hidden group reads as partly hidden. */
  hiddenDrawables: number
}

/** One parameter: what a model can be told, with the range the model itself declares. */
export interface Live2DParameter {
  id: string
  index: number
  min: number
  max: number
  /** What the model rests at when nothing writes it. */
  default: number
  /** The value the core computed for the last frame — a snapshot taken when this was read, not a live feed. */
  value: number
}

/**
 * The bits of a Cubism core model the authoring half reads.
 *
 * Two levels, because the library keeps two: `internalModel.coreModel` is the SDK's *framework* wrapper
 * (`CubismModel`), and the arrays live on the raw core model behind `getModel()`. Reading `drawables` off the wrapper
 * finds nothing — the wrapper has no such field, and an inspector that read one there would list an empty deck beside a
 * character that is clearly drawn. Every array below is a view over the core's own buffer, which is why writing an
 * opacity or a parameter here is seen by the renderer on the next frame.
 */
interface CoreDrawables {
  ids?: string[]
  opacities?: Float32Array
  textureIndices?: Int32Array
  parentPartIndices?: Int32Array
  drawOrders?: Int32Array
  renderOrders?: Int32Array
  constantFlags?: Uint8Array
  maskCounts?: Int32Array
  vertexUvs?: Float32Array[]
}

interface CoreParts {
  ids?: string[]
  opacities?: Float32Array
  parentIndices?: Int32Array
}

interface CoreParameters {
  ids?: string[]
  values?: Float32Array
  minimumValues?: Float32Array
  maximumValues?: Float32Array
  defaultValues?: Float32Array
}

interface CoreModel {
  drawables?: CoreDrawables
  parts?: CoreParts
  parameters?: CoreParameters
}

/** The framework wrapper the library keeps; its `update` is the one that runs per frame. */
interface CoreModelWrapper {
  update?: () => void
  getModel?: () => CoreModel
}

/** The source a PIXI texture was loaded from, whichever way the library wrapped it. */
function textureUrl(texture: Texture): string | undefined {
  const resource = texture.baseTexture?.resource as { src?: unknown, url?: unknown, source?: { src?: unknown } } | undefined
  if (typeof resource?.src === 'string' && resource.src)
    return resource.src
  if (typeof resource?.url === 'string' && resource.url)
    return resource.url
  const source = resource?.source
  if (source && typeof source.src === 'string' && source.src)
    return source.src
  return undefined
}

/** Decode an image before it becomes a texture, so a bad one is a `false` rather than a half-applied swap. */
function decodeImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('The texture could not be decoded as an image'))
    image.src = url
  })
}

const CAPTION_STYLE = {
  fontFamily: 'sans-serif',
  fontSize: 28,
  fill: 0xFFFFFF,
  stroke: 0x000000,
  strokeThickness: 4,
  align: 'center' as const,
  wordWrap: true,
}

export class Live2DView {
  private readonly container: HTMLElement
  private readonly callbacks: Live2DViewCallbacks
  private app?: Application
  private model?: Live2DModel
  private caption?: Text
  private resizeObserver?: ResizeObserver
  private cssWidth = 1
  private cssHeight = 1
  /** This model's expression layer: which face is held, how strongly and for how long (`expression.ts`). */
  private expressions?: Live2DExpressionPlayer
  /** The appearance this view is drawing: kept here because a resize has to re-apply it (`computeFit`). */
  private profile: Live2DProfileBody = {}
  private disposed = false
  private readonly resolution = 2
  /**
   * The renderer's own settings, read per frame by the pipeline rather than copied into it.
   *
   * A panel edits these while a mount runs, and the storage watch that delivers an edit lands here as a plain
   * assignment: the pipeline asks for the current value on every frame, so there is nothing to invalidate.
   */
  private settings: Live2DViewSettings = DEFAULT_VIEW_SETTINGS
  /** Parameter overrides for the model this view shows, also read per frame. */
  private overrides: Live2DParameterOverrides = {}
  /**
   * What this model may play on its own, and whether its motions are audible (`../motion`).
   *
   * Read per idle request and per sound lookup rather than copied anywhere, so a panel's click reaches the next motion
   * without re-installing the pipeline.
   */
  private motionPolicy: Live2DMotionPolicy = DEFAULT_MOTION_POLICY
  /** The undo for the motion-sound patch on the loaded model; one per loaded model. */
  private releaseMotionAudio?: () => void
  private theme: ShadowTheme = { accentHue: 0, isDark: false }
  private shadowFilter?: DropShadowFilter
  /** Where the model was last fitted, which is what a pointer is measured against. */
  private anchor = { x: 0, y: 0 }

  /**
   * Drawables an authoring panel is hiding, by id.
   *
   * A set of ids and not a set of indices: the panel names what it saw, and a re-parse (a `LoadCue`, a profile change)
   * rebuilds the drawable list. Cleared on load, because the next model's ids are its own.
   */
  private readonly hiddenDrawables = new Set<string>()
  /** The undo for the post-update hook that keeps them hidden; one per loaded model. */
  private releaseDrawableHook?: () => void
  /** How big the model is drawn after the fit, in CSS pixels — the denominator of a percentage eye offset. */
  private rendered = { width: 1, height: 1 }
  /** The last pointer inside this mount's box, in box-relative CSS pixels. */
  private pointer?: { x: number, y: number }
  private readonly saccade = createSaccade()
  private uninstallPipeline?: () => void

  constructor(container: HTMLElement, callbacks: Live2DViewCallbacks = {}) {
    this.container = container
    this.callbacks = callbacks
  }

  get canvas(): HTMLCanvasElement | undefined {
    return this.app?.view as unknown as HTMLCanvasElement | undefined
  }

  /** Create the PIXI application and canvas, sized from the host's box. */
  start(): void {
    registerPixiRuntime()

    this.measure()
    const app = new Application({
      width: Math.max(1, this.cssWidth * this.resolution),
      height: Math.max(1, this.cssHeight * this.resolution),
      backgroundAlpha: 0,
      // Capture reads the drawing buffer after `render()`, so the buffer must survive the frame.
      preserveDrawingBuffer: true,
      autoDensity: false,
      resolution: 1,
    })
    this.app = app
    bridgePixiV6RendererSurface(app)
    app.stage.scale.set(this.resolution)

    const canvas = app.view as unknown as HTMLCanvasElement
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.style.display = 'block'
    canvas.setAttribute('data-html2canvas-ignore', 'true')
    this.container.appendChild(canvas)

    // The model updates from this application's ticker rather than its own shared one, so pausing the host's
    // box pauses everything and there is exactly one clock per mount.
    app.ticker.add(() => {
      const delta = app.ticker.deltaMS
      this.model?.update(delta)
      this.layoutCaption()
    })

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(this.container)

    // A cap stored from a previous run applies before the first frame, so a mount never starts uncapped and then slows.
    app.ticker.maxFPS = this.settings.maxFps > 0
      ? this.settings.maxFps
      : 0

    app.render()
    this.callbacks.onFirstFrame?.()
  }

  /**
   * Load one model from the bytes the provider stored.
   *
   * A previous model is destroyed first: a `LoadCue` on a live mount is a model swap, and the mount survives it
   * (`MountHost` re-arms the load rather than remounting). The view only reaches `model-loaded` after the swap.
   */
  async load(bytes: Uint8Array, name = 'model.zip'): Promise<void> {
    if (!this.app) {
      this.start()
    }
    if (!this.app || this.disposed)
      throw new Error('The Live2D view is not running')

    if (this.model) {
      this.releasePipeline()
      this.releaseDrawableHook?.()
      // NOTICE: the fork's shipped types extend @pixi/display@6 (its untouched peer), while the host
      // Application is pixi 7; runtime adoption works (the patched fork uses only the 6/7-stable display
      // surface), so the crossing is typed away at the adopt/dispose boundary.
      this.app.stage.removeChild(this.model as unknown as Container)
      this.model.destroy()
      this.model = undefined
    }
    // The next model's drawable ids are its own, so a hidden set carried over would hide nothing and misreport.
    this.hiddenDrawables.clear()

    // A `File` (not a blob URL) is what routes the library to its ZipLoader; the zip name is what it keys on.
    const archive = new File([
      arrayBufferView(bytes),
    ], name.endsWith('.zip')
      ? name
      : `${name}.zip`, { type: 'application/zip' })
    const model = await Live2DModel.from([archive], { autoInteract: false, autoUpdate: false })

    // The mount may have been disposed while the model was parsing; destroying here is the only leak-free exit.
    if (this.disposed || !this.app) {
      model.destroy()
      return
    }

    this.model = model
    this.app.stage.addChild(model as unknown as Container)
    model.anchor.set(0.5, 0.5)
    model.update(0)
    this.fit()

    // The pipeline patches this model's motion manager, so it is installed once per load and released with the model:
    // a patch left behind would keep writing blink and gaze into a renderer that no longer exists.
    this.installPipeline()
    this.applyShadow()

    if (!this.caption) {
      this.caption = new Text('', CAPTION_STYLE)
      this.caption.anchor.set(0.5, 0)
      this.caption.visible = false
      this.app.stage.addChild(this.caption)
    }
    this.layoutCaption()
    this.app.render()
  }

  /**
   * Apply one profile body: the appearance this driver stored for the profile (D-9).
   *
   * Separate from `load` because a model swap and an appearance change are independent events that can arrive in
   * either order, and because a profile is savable with no mount at all. A body that names an expression names the face
   * every hold returns to; a body without one does not erase the face a cue is holding, so a try-on does not fight a cue.
   */
  applyProfile(body: Live2DProfileBody | undefined): void {
    this.profile = normalizeProfileBody(body)
    if (!this.model || !this.app)
      return

    this.fit()
    const expression = this.profile.expression
    // A resting expression the model cannot show is not a failed profile: the model keeps the face it has, which is why
    // this is a report rather than a refusal.
    void this.expressions?.rest(expression).then((resolved) => {
      if (!resolved && expression)
        console.error(`[live2d] the profile expression \`${expression}\` could not be applied`)
    })
    this.app.render()
  }

  setPaused(paused: boolean): void {
    if (!this.app)
      return
    if (paused)
      this.app.ticker.stop()
    else
      this.app.ticker.start()
  }

  /**
   * Apply the renderer's own settings.
   *
   * The frame cap is PIXI's own: `ticker.maxFPS` throttles the whole ticker, which is what a cap means here — the
   * host's pause and this cap are the only two things that may slow a mount down, and both belong to either side of
   * the contract on purpose.
   */
  applyViewSettings(settings: Live2DViewSettings): void {
    this.settings = settings
    if (this.app) {
      this.app.ticker.maxFPS = settings.maxFps > 0
        ? settings.maxFps
        : 0
    }
    this.applyShadow()
  }

  /** Apply the parameter overrides the user pinned for this model. */
  applyParameterOverrides(overrides: Live2DParameterOverrides): void {
    this.overrides = overrides
  }

  /**
   * Apply the motion policy for the model on screen.
   *
   * A plain assignment, like the settings above: the pipeline asks for the current policy each time the library wants an
   * idle motion, and the audio patch asks each time a motion starts, so nothing has to be invalidated or re-installed.
   */
  applyMotionPolicy(policy: Live2DMotionPolicy): void {
    this.motionPolicy = policy
  }

  /** Follow the host's accent, for the shadow colour. */
  setTheme(theme: ShadowTheme): void {
    this.theme = theme
    this.applyShadow()
  }

  /** Where the pointer is, in this mount's box. `undefined` means it has never been inside. */
  setPointer(point: { x: number, y: number } | undefined): void {
    this.pointer = point
  }

  /**
   * The pointer as a gaze, measured against the model's own centre — or against the eyes, when an offset says so.
   *
   * Computed on demand rather than on every move: a resize or a profile change moves the anchor, and a target captured
   * with the old one would point somewhere the model no longer is. No pointer means no target, which is what lets the
   * pipeline fall back to the drift instead of holding a gaze at the last place the cursor was seen.
   */
  private pointerTarget(): FocusTarget | undefined {
    if (!this.pointer)
      return undefined
    const anchor = gazeAnchor(this.anchor, this.rendered, this.settings.eyeOffset)
    return normalizePointerTarget(this.pointer, { width: this.cssWidth, height: this.cssHeight }, anchor)
  }

  /**
   * Attach, recolour or remove the drop shadow.
   *
   * `filterArea` is the whole screen on purpose: a filter clips to the model's own bounds otherwise, and a silhouette
   * offset by `distance` is outside them by definition — the legacy renderer carried the same fix.
   */
  private applyShadow(): void {
    const model = this.model
    const app = this.app
    if (!model || !app)
      return

    if (!this.settings.shadow) {
      this.shadowFilter = undefined
      model.filters = []
      return
    }

    const filter = this.shadowFilter
      // NOTICE: keep `pixi-filters` on the 5.x line (its peers pin pixi ^7): 4.x is
      // ES5-transpiled, and subclassing pixi 7's native `Filter` from it throws
      // "Class constructor _Filter2 cannot be invoked without 'new'" the moment a shadow is
      // constructed — which failed the handover-e2e live2d lane at `applyShadow`.
      ?? (this.shadowFilter = new DropShadowFilter({
        alpha: 0.2,
        blur: 0,
        distance: 20,
        rotation: 45,
      }))
    filter.color = shadowColor(this.theme)
    model.filters = [filter]
    model.filterArea = app.renderer.screen
  }

  /** The blink, gaze and parameter pipeline for the model that is loaded, if any. */
  private installPipeline(): void {
    this.uninstallPipeline?.()
    this.uninstallPipeline = undefined
    this.releaseExpressions()

    const model = this.model
    if (!model)
      return

    const internal = model.internalModel as unknown as Parameters<typeof installRenderPipeline>[0]
    this.uninstallPipeline = installRenderPipeline(internal, {
      settings: () => this.settings,
      overrides: () => this.overrides,
      motionPolicy: () => this.motionPolicy,
      pointerTarget: () => this.pointerTarget(),
      driftTarget: seconds => stepSaccade(this.saccade, seconds),
    })
    this.installExpressions(model)
    this.installMotionAudio()
  }

  /**
   * Make a motion's own `Sound` obey the policy.
   *
   * The library resolves a motion's audio file inside `startMotion` and hands it to its `SoundManager`, so replacing
   * `getSoundFile` on this one manager is the seam: answering `undefined` reads as "this motion ships no audio", and
   * nothing downstream learns the policy exists. Per manager and released with the model, like the pixel pipeline —
   * a patch left behind would mute a renderer that never asked for it.
   */
  private installMotionAudio(): void {
    this.releaseMotionAudio?.()
    this.releaseMotionAudio = undefined

    const manager = this.model?.internalModel.motionManager as unknown as {
      getSoundFile?: (definition: unknown) => string | undefined
    } | undefined
    const original = manager?.getSoundFile
    if (!manager || !original)
      return

    const policy = () => this.motionPolicy
    manager.getSoundFile = function patchedGetSoundFile(definition: unknown) {
      return policy().sound
        ? original.call(manager, definition)
        : undefined
    }
    this.releaseMotionAudio = () => {
      manager.getSoundFile = original
    }
  }

  /**
   * Attach the expression layer to the model that is loaded.
   *
   * One player per model, because the manager it patches is per model: a player left behind by a swap would keep a timer
   * that resets a face on a core that is gone.
   *
   * The cast is the library's declaration, not this driver's choice — `ExpressionManager.update` is `protected` in
   * `pixi-live2d-display`'s types and is nevertheless the seam the SDK calls between `saveParameters()` and
   * `loadParameters()`, which is the only window an expression may be written in (`expression.ts`). Calling it through
   * the public surface would put the write before the snapshot, where an additive expression compounds every frame.
   */
  private installExpressions(model: Live2DModel): void {
    const manager = model.internalModel.motionManager.expressionManager
    if (!manager)
      return

    this.expressions = createExpressionPlayer({
      manager: manager as unknown as ExpressionManagerPort,
      onChange: () => this.app?.render(),
    })
    // A model swap keeps the profile, so the saved face comes back with it, exactly as the staged atlas edits do.
    if (this.profile.expression)
      void this.expressions.rest(this.profile.expression)
  }

  /** Detach the expression layer from the model that is about to be replaced or destroyed. */
  private releaseExpressions(): void {
    this.expressions?.dispose()
    this.expressions = undefined
  }

  /** Detach the pipeline from the model that is about to be replaced or destroyed. */
  private releasePipeline(): void {
    this.uninstallPipeline?.()
    this.uninstallPipeline = undefined
    this.releaseMotionAudio?.()
    this.releaseMotionAudio = undefined
    this.releaseExpressions()
  }

  setVisible(visible: boolean): void {
    if (this.canvas)
      this.canvas.style.visibility = visible ? 'visible' : 'hidden'
    this.setPaused(!visible)
  }

  /**
   * Play one motion. The key is the driver's own capability key (`group#index`).
   *
   * Resolves `true` when the motion finished. `repeat` is refused rather than ignored: looping lives in the motion
   * policy this driver does not have yet, and accepting the cue while dropping the loop would misreport it.
   */
  async playMotion(key: string, repeat?: number): Promise<boolean> {
    if (!this.model)
      throw new Error('No model is loaded')
    if (repeat !== undefined && repeat !== 1)
      throw new Error('This driver does not support repeating a motion yet')

    const [group, indexText] = key.includes('#')
      ? [
          key.slice(0, key.lastIndexOf('#')),
          key.slice(key.lastIndexOf('#') + 1),
        ]
      : [key, '0']
    const index = Number.parseInt(indexText, 10)
    if (!group || Number.isNaN(index))
      throw new Error(`\`${key}\` is not a motion key`)
    return this.model.motion(group, index)
  }

  /**
   * Show one expression, at an intensity and for a hold (`expression.ts`). Returns `false` when the model has no such
   * expression — a resolution failure, not a renderer failure.
   *
   * `neutral`, and a hold of `0`, end the hold and put the saved face back. An expression with no `durationMs` holds
   * until the next one replaces it, which is what a profile's resting face is.
   */
  async setExpression(key: string, options: ExpressionHoldOptions = {}): Promise<boolean> {
    if (!this.expressions)
      return false
    return this.expressions.set(key, options)
  }

  /** Point the model's gaze. Modes this driver cannot express return `false`. */
  setGaze(mode: GazeMode, point?: RendererMountPoint): boolean {
    if (!this.model)
      return false
    if (mode === GazeMode.NONE) {
      const centre = this.toWorld(this.cssWidth / 2, this.cssHeight / 2)
      this.model.focus(centre.x, centre.y, true)
      return true
    }
    if (mode === GazeMode.TARGET || mode === GazeMode.POINTER) {
      if (!point)
        return false
      const target = this.toWorld(point.x, point.y)
      this.model.focus(target.x, target.y, true)
      return true
    }
    return false
  }

  setCaption(text: string): void {
    if (!this.caption)
      return
    this.caption.text = text
    this.caption.visible = text.length > 0
    this.layoutCaption()
  }

  /** Apply a reset scope. Returns `false` for a scope this driver has no state for. */
  reset(scope: ResetScope): boolean {
    if (!this.model)
      return false
    const internal = this.model.internalModel
    const resetMotion = () => internal.motionManager.stopAllMotions()
    // The saved face, not a blank one: an expression reset ends the hold, and the profile's resting expression is what
    // this renderer's saved state means.
    const resetExpression = () => this.expressions?.clear()

    switch (scope) {
      case ResetScope.MOTION:
        resetMotion()
        return true
      case ResetScope.EXPRESSION:
        resetExpression()
        return true
      case ResetScope.CAPTION:
        this.setCaption('')
        return true
      case ResetScope.ALL:
        resetMotion()
        resetExpression()
        this.setCaption('')
        this.setGaze(GazeMode.NONE)
        return true
      default:
        return false
    }
  }

  stopAll(): void {
    if (!this.model)
      return
    this.model.internalModel.motionManager.stopAllMotions()
    this.setCaption('')
  }

  /** Capture the drawing buffer as bytes; `null` when the renderer or canvas is gone. */
  async capture(): Promise<{ mime: string, data: ArrayBuffer, width: number, height: number } | null> {
    const app = this.app
    const canvas = this.canvas
    if (!app || !canvas)
      return null

    try {
      app.render()
    }
    catch (error) {
      console.error('[live2d] render failed during capture', error)
      return null
    }

    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob)
      return null

    return {
      mime: blob.type || 'image/png',
      data: await blob.arrayBuffer(),
      width: canvas.width,
      height: canvas.height,
    }
  }

  /**
   * A small square thumbnail of the current frame, as a data URL (D-8).
   *
   * The driver owns preview generation because AIRI must never render a format; a mount that has already drawn the
   * model is the cheapest place to take it. Deliberately not `capture()`: a full-resolution PNG is a capture (an ack
   * payload), while a row thumbnail has to stay small enough to sit in a list and in the driver's storage. The source
   * box is fitted into a square with its aspect preserved, on a transparent background, encoded as WebP.
   */
  async capturePreview(size = 160): Promise<string | null> {
    const app = this.app
    const canvas = this.canvas
    if (!app || !canvas)
      return null

    try {
      app.render()
    }
    catch (error) {
      console.error('[live2d] render failed during preview capture', error)
      return null
    }

    if (typeof document === 'undefined' || typeof canvas.width !== 'number' || canvas.width === 0)
      return null

    const offscreen = document.createElement('canvas')
    offscreen.width = size
    offscreen.height = size
    const context = offscreen.getContext('2d')
    if (!context)
      return null

    const scale = Math.min(size / canvas.width, size / canvas.height)
    const width = canvas.width * scale
    const height = canvas.height * scale
    context.drawImage(canvas as unknown as CanvasImageSource, (size - width) / 2, (size - height) / 2, width, height)
    return offscreen.toDataURL('image/webp', 0.8)
  }

  /**
   * The atlas deck: every texture the loaded model declared, with what each one paints.
   *
   * Read from `model.textures`, which is the array the library binds at draw time (`textures[i]`), so an index here is
   * the same index an edit names and the same one the settings file lists.
   */
  atlases(): Live2DAtlas[] {
    const model = this.model
    if (!model)
      return []

    const counts = this.drawablesPerTexture()
    return model.textures.map((texture, index) => {
      const url = textureUrl(texture)
      return {
        index,
        ...(url
          ? { url }
          : {}),
        drawables: counts.get(index) ?? 0,
      }
    })
  }

  /**
   * Replace one atlas, in place, on the live model.
   *
   * `false` when the model has no such atlas or the image cannot be decoded — a refusal, not a failure, so a staged edit
   * is only recorded for a swap that actually happened. The image is decoded *before* anything is touched: a texture
   * whose `baseTexture` was swapped for one that never loads renders the model untextured until the next load.
   *
   * The previous base texture is destroyed once nothing else points at it. That is not housekeeping for its own sake: a
   * hot-swap loop in a devtool is exactly where GPU memory disappears, and a texture the model no longer draws with will
   * never be touched by the renderer's GC again.
   */
  async replaceAtlas(index: number, url: string): Promise<boolean> {
    const model = this.model
    if (!model || !this.app || this.disposed)
      return false

    const texture = model.textures[index]
    if (!texture)
      return false

    let image: HTMLImageElement
    try {
      image = await decodeImage(url)
    }
    catch {
      return false
    }

    // The model may have been replaced while the image decoded, and that swap belongs to a model that is gone.
    if (this.disposed || this.model !== model)
      return false

    const previous = texture.baseTexture
    texture.baseTexture = Texture.from(image).baseTexture
    texture.update()

    const stillUsed = model.textures.some(candidate => candidate !== texture && candidate.baseTexture === previous)
    if (!stillUsed) {
      try {
        previous.destroy()
      }
      catch {
        // A driver that cannot release it is still correct; a mount that throws because of a leak is not.
      }
    }

    if (this.app)
      this.app.render()
    return true
  }

  /**
   * Every drawable, in the core model's own order, with what an inspector needs beside it. Empty until a model loads.
   *
   * Read fresh on every call rather than cached: the core recomputes the orders and the opacities per frame, and a tool
   * that cached them would report the first frame forever. The atlas and the UV box are the pair that turns "a list of
   * mesh names" into a texture editor — they say which texture a drawable paints with and exactly which part of it.
   */
  drawables(): Live2DDrawable[] {
    const core = this.core()
    const ids = core?.drawables?.ids
    if (!core || !ids)
      return []

    const drawables = core.drawables as CoreDrawables
    return ids.map((id, index) => {
      const atlas = drawables.textureIndices?.[index] ?? -1
      const uv = atlas >= 0
        ? uvBounds(drawables.vertexUvs?.[index])
        : undefined
      const flags = drawables.constantFlags?.[index] ?? 0
      return {
        id,
        index,
        hidden: this.hiddenDrawables.has(id),
        atlas,
        ...(uv
          ? { uv }
          : {}),
        part: drawables.parentPartIndices?.[index] ?? -1,
        renderOrder: drawables.renderOrders?.[index] ?? index,
        drawOrder: drawables.drawOrders?.[index] ?? index,
        masks: drawables.maskCounts?.[index] ?? 0,
        invertedMask: (flags & FLAG_INVERTED_MASK) !== 0,
        blend: blendOf(flags),
      }
    })
  }

  /**
   * Every part, in the core's own order, with the drawables it owns counted.
   *
   * A count instead of the list: a part's contents are already in `drawables()` (each one names its part), and copying
   * them here would make two sources for one fact. The walk down `parentIndices` is what makes a parent's count include
   * its children's drawables — a part is a group, and the core treats a nested part as inside its parent.
   */
  parts(): Live2DPart[] {
    const core = this.core()
    const ids = core?.parts?.ids
    if (!core || !ids)
      return []

    const parents = core.parts?.parentIndices
    const drawableParts = core.drawables?.parentPartIndices
    const drawableIds = core.drawables?.ids ?? []

    // Part index → the drawables it owns itself, built once: every part's total is then a sum over its subtree.
    const ownedBy = new Map<number, number[]>()
    for (let index = 0; index < drawableIds.length; index += 1) {
      const part = drawableParts?.[index] ?? -1
      if (part < 0)
        continue
      const owned = ownedBy.get(part) ?? []
      owned.push(index)
      ownedBy.set(part, owned)
    }

    return ids.map((id, index) => {
      const members = parents
        ? subtreeOf(index, parents)
        : [index]
      const owned = members.flatMap(member => ownedBy.get(member) ?? [])
      const parent = parents?.[index] ?? -1
      return {
        id,
        index,
        ...(parent >= 0
          ? { parent }
          : {}),
        drawables: owned.length,
        hiddenDrawables: owned.filter(drawable => this.hiddenDrawables.has(drawableIds[drawable])).length,
      }
    })
  }

  /**
   * Every parameter the model declares, with its own range and its value at the moment of the read.
   *
   * The whole deck, not a curated subset: the ids are the model's vocabulary, they differ per model, and a tool that
   * offered eight of them would be deciding which parts of an author's model are editable.
   */
  parameters(): Live2DParameter[] {
    const parameters = this.core()?.parameters
    const ids = parameters?.ids
    if (!parameters || !ids)
      return []

    const read = (values: Float32Array | undefined, index: number, fallback: number): number => {
      const value = values?.[index]
      return typeof value === 'number' && Number.isFinite(value)
        ? value
        : fallback
    }

    return ids.map((id, index) => ({
      id,
      index,
      min: read(parameters.minimumValues, index, 0),
      max: read(parameters.maximumValues, index, 1),
      default: read(parameters.defaultValues, index, 0),
      value: read(parameters.values, index, 0),
    }))
  }

  /**
   * Hide or show one drawable.
   *
   * Hiding a drawable is a write to the opacity the core computes **after** its own update, so it is a per-frame write
   * (`installDrawableHook`) rather than a one-off: `csmUpdateModel` recomputes every opacity from the parameters each
   * frame, and a value written before it would survive exactly one frame. Showing it again just stops forcing zero —
   * whatever a motion wanted for that drawable comes back by itself.
   */
  setDrawableHidden(id: string, hidden: boolean): boolean {
    const ids = this.core()?.drawables?.ids
    if (!ids || !ids.includes(id))
      return false

    if (hidden) {
      this.hiddenDrawables.add(id)
      this.installDrawableHook()
    }
    else {
      this.hiddenDrawables.delete(id)
    }
    this.app?.render()
    return true
  }

  /**
   * Hide or show a whole part: every drawable it owns, including the ones its nested parts own.
   *
   * Per drawable rather than by writing `parts.opacities`, because that is what the renderer listens to: it draws each
   * drawable with `getDrawableOpacity` and never multiplies the part's opacity into it, so a part forced to zero would
   * keep every one of its drawables on screen. `false` is reserved for a part this model does not declare — a declared
   * part with nothing in it is accepted and changes nothing.
   */
  setPartHidden(id: string, hidden: boolean): boolean {
    const core = this.core()
    const ids = core?.parts?.ids
    const partIndex = ids?.indexOf(id) ?? -1
    if (!core || !ids || partIndex < 0)
      return false

    const parents = core.parts?.parentIndices
    const members = new Set(parents
      ? subtreeOf(partIndex, parents)
      : [partIndex])
    const drawableIds = core.drawables?.ids
    const drawableParts = core.drawables?.parentPartIndices
    if (!drawableIds || !drawableParts)
      return true

    for (let index = 0; index < drawableIds.length; index += 1) {
      if (!members.has(drawableParts[index]))
        continue
      if (hidden) {
        this.hiddenDrawables.add(drawableIds[index])
        this.installDrawableHook()
      }
      else {
        this.hiddenDrawables.delete(drawableIds[index])
      }
    }
    this.app?.render()
    return true
  }

  /** Does the view draw anything at `point`? Points are in the host's mount-local CSS space. */
  occupiesPoint(point: RendererMountPoint): boolean {
    if (!this.model)
      return false
    // Bounds, not per-pixel alpha: this is the test the library exposes for click-through routing, and an
    // alpha-exact one would need a `readPixels` stall on every pointer move.
    const bounds = this.model.getBounds()
    const world = this.toWorld(point.x, point.y)
    return bounds.contains(world.x, world.y)
  }

  /** Which declared hit area covers `point`, or `null`. */
  hitTest(point: RendererMountPoint): RendererMountHitArea | null {
    if (!this.model)
      return null
    try {
      // `hitTest` takes world space and converts to the model's own canvas space itself.
      const world = this.toWorld(point.x, point.y)
      const [areaId] = this.model.hitTest(world.x, world.y)
      if (!areaId)
        return null
      return { areaId, name: areaId }
    }
    catch {
      return null
    }
  }

  /** Re-measure the host's box. Called by the mount's resize observer and by the host's own layout changes. */
  resize(): void {
    if (!this.app || this.disposed)
      return
    this.measure()
    this.app.renderer.resize(Math.max(1, this.cssWidth * this.resolution), Math.max(1, this.cssHeight * this.resolution))
    this.app.stage.scale.set(this.resolution)
    this.fit()
    this.layoutCaption()
    this.app.render()
  }

  destroy(): void {
    this.disposed = true
    this.releasePipeline()
    this.releaseDrawableHook?.()
    this.hiddenDrawables.clear()
    this.resizeObserver?.disconnect()
    this.resizeObserver = undefined
    this.caption?.destroy()
    this.caption = undefined
    this.shadowFilter = undefined
    this.model?.destroy()
    this.model = undefined
    // `true` removes the view; the canvas was appended by this class and must not outlive it.
    this.app?.destroy(true)
    this.app = undefined
  }

  /**
   * The framework wrapper the library keeps, which is what `internalModel.coreModel` is.
   *
   * The per-frame hook patches *this* object's `update`, because this is the one `internalModel.update()` calls — the
   * raw core's own `update` is reached through it, so patching the inner one would run the hook before the wrapper's
   * `resetDynamicFlags` and leave the ordering to chance.
   */
  private coreWrapper(): CoreModelWrapper | undefined {
    const internal = this.model?.internalModel as unknown as { coreModel?: CoreModelWrapper } | undefined
    return internal?.coreModel
  }

  /** The raw core model: the drawables, parts and parameters an inspector reads and the hook writes. */
  private core(): CoreModel | undefined {
    return this.coreWrapper()?.getModel?.()
  }

  /** How many drawables paint with each atlas, from the core's own texture indices. */
  private drawablesPerTexture(): Map<number, number> {
    const counts = new Map<number, number>()
    const indices = this.core()?.drawables?.textureIndices
    if (!indices)
      return counts
    for (const index of indices)
      counts.set(index, (counts.get(index) ?? 0) + 1)
    return counts
  }

  /**
   * Wrap the core model's own update so the hidden set is written after it.
   *
   * Installed only when something is hidden, and one per loaded model: the hook dies with the model, and a patch left on
   * a shared prototype would outlive the mount that installed it.
   */
  private installDrawableHook(): void {
    const core = this.coreWrapper()
    if (this.releaseDrawableHook || !core || typeof core.update !== 'function')
      return

    const original = core.update
    core.update = () => {
      original.call(core)
      this.applyHiddenDrawables()
    }
    this.releaseDrawableHook = () => {
      core.update = original
      this.releaseDrawableHook = undefined
    }
  }

  private applyHiddenDrawables(): void {
    if (this.hiddenDrawables.size === 0)
      return
    const drawables = this.core()?.drawables
    if (!drawables?.ids || !drawables.opacities)
      return
    for (let index = 0; index < drawables.ids.length; index += 1) {
      if (this.hiddenDrawables.has(drawables.ids[index]))
        drawables.opacities[index] = 0
    }
  }

  private measure(): void {
    const rect = this.container.getBoundingClientRect()
    this.cssWidth = Math.max(1, Math.round(rect.width))
    this.cssHeight = Math.max(1, Math.round(rect.height))
  }

  /**
   * Host points are CSS; the stage is scaled by `resolution`, so world = CSS × `resolution`.
   *
   * `focus`, `hitTest` and `getBounds` speak world space, while the model's position and the caption are stage-local
   * — which is CSS by construction, because the canvas is drawn at `resolution` and displayed at CSS size.
   */
  private toWorld(x: number, y: number): { x: number, y: number } {
    return { x: x * this.resolution, y: y * this.resolution }
  }

  /** Fit the model inside the box, centred, with a little breathing room. */
  private fit(): void {
    if (!this.model)
      return
    const model = this.model
    model.update(0)
    const bounds = model.getLocalBounds()
    const content = {
      width: Math.max(1, bounds.width || model.internalModel.width),
      height: Math.max(1, bounds.height || model.internalModel.height),
    }
    const fit = computeFit({
      box: { width: this.cssWidth, height: this.cssHeight },
      content,
      body: this.profile,
    })
    model.scale.set(fit.scale)
    model.position.set(fit.x, fit.y)
    model.alpha = fit.opacity
    // The pointer is measured from the model's own centre, so the fit is also the gaze's origin, and the size it is
    // drawn at is what turns a percentage eye offset into the same pixels.
    this.anchor = { x: fit.x, y: fit.y }
    this.rendered = { width: content.width * fit.scale, height: content.height * fit.scale }
  }

  private layoutCaption(): void {
    if (!this.caption)
      return
    this.caption.style.wordWrapWidth = Math.max(120, this.cssWidth * 0.8)
    this.caption.position.set(this.cssWidth / 2, 16)
  }
}

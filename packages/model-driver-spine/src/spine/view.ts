import type { AnimationState, AnimationStateData, AnimationStateListener, AssetManager, Downloader, Physics, Skeleton, SpineCanvasApp, TrackEntry } from '@esotericsoftware/spine-webgl'

import type { SpineProfileBody } from '../profile'
import type { SpineViewSettings } from '../settings'
import type { StoredSpine } from '../storage'
import type { SpineRuntime } from './runtime'

/**
 * The Spine view: one canvas, one live runtime instance, no Vue.
 *
 * Everything runtime-facing lives here — the VRM driver's `vrm/view.ts` and MMD's `mmd/view.ts` are the
 * shape, the legacy `Model.vue` is the content. Per-instance state throughout (the legacy path drove one
 * global Pinia store and a BroadcastChannel; this driver's mounts are per-window, per-model, and the
 * host's own sync layers already exist — a second one would fight them, recorded in the migration notes).
 *
 * The three load-bearing ports, each with its legacy citation at the site:
 *   - the Downloader patch that makes ZIP assets resolve from memory (blob URLs die in Spine's atob
 *     heuristic);
 *   - the atlas rescale against measured texture dimensions;
 *   - the two-track animation model (idle loop + emotion one-shot that reverts itself).
 *
 * Deferred by manifest decision (see migration notes): tactile/hit-area interaction, lip-sync track 4,
 * audio playback. `model0.json` is still parsed here because its `scale_factor` is a layout fact.
 */
import JSZip from 'jszip'

import { normalizeProfileBody, profilePlacement } from '../profile'
import { DEFAULT_VIEW_SETTINGS } from '../settings'
import {
  EMOTION_ANIMATIONS,
  EMOTION_KEYS,
  pickIdleAnimation,
  pickIdleCycleNext,
  resolveAnimation,
  SPINE_EMOTION_TRACK,
  SPINE_IDLE_TRACK,
} from './animations'
import { patchAtlasText } from './atlas'
import { basename, detectAtlasPma, detectSpineVariants, isMacOSJunk, rewriteAtlasPageReferences } from './layout'
import { parseModel0 } from './model0'
import { computePlacement, pickVariantByName, resolveSkinName } from './pose-fit'
import { isRenderableSpineVersion, loadSpineRuntime } from './runtime'
import { detectSpineVersionFromBinary, detectSpineVersionFromJson } from './version'

/** Texture blob URLs keyed by in-archive path (revoked on dispose). */
interface LoadedAssets {
  blobUrls: Record<string, string>
  rawData: Record<string, Uint8Array | string>
  dispose: () => void
}

interface MotionSlot {
  settle: (finished: boolean) => void
}

interface LegacySkeleton {
  setToSetupPose: () => void
  setSlotsToSetupPose: () => void
}

interface LegacyAnimationState {
  getCurrent: (trackIndex: number) => TrackEntry | null
}

function setupSkeletonPose(skeleton: Skeleton): void {
  const legacy = skeleton as Skeleton & Partial<LegacySkeleton>
  if (typeof skeleton.setupPose === 'function')
    skeleton.setupPose()
  else
    legacy.setToSetupPose?.()
}

function setupSkeletonSlots(skeleton: Skeleton): void {
  const legacy = skeleton as Skeleton & Partial<LegacySkeleton>
  if (typeof skeleton.setupPoseSlots === 'function')
    skeleton.setupPoseSlots()
  else
    legacy.setSlotsToSetupPose?.()
}

function currentTrack(state: AnimationState, trackIndex: number): TrackEntry | null {
  const legacy = state as AnimationState & Partial<LegacyAnimationState>
  if (typeof legacy.getCurrent === 'function')
    return legacy.getCurrent(trackIndex)
  return state.getTrack(trackIndex)
}

interface SpeechMouthBonePose {
  y?: number
  pose?: { y: number }
  data?: { y?: number, setupPose?: { y?: number } }
}

export class SpineView {
  readonly canvasElement: HTMLCanvasElement

  private spine: SpineRuntime | undefined
  private spineCanvas: { dispose: () => void } | undefined
  private skeleton: Skeleton | undefined
  private animationState: AnimationState | undefined
  private stateData: AnimationStateData | undefined
  private assets: LoadedAssets | undefined

  private settings: SpineViewSettings = DEFAULT_VIEW_SETTINGS
  private body: SpineProfileBody = normalizeProfileBody({})
  private model0ScaleFactor = 1
  private premultipliedAlpha = false
  private declaredVariants: string[] = []
  private activeVariant = ''
  private detectedVersion: string | undefined
  private model0: ReturnType<typeof parseModel0>

  private paused = false
  private hidden = false
  private firstFrameFired = false
  private frameElapsed = 0
  private lastFrameTime = 0
  private speechMouthOpen: number | undefined

  private emotionHoldTimer: ReturnType<typeof globalThis.setTimeout> | undefined
  private motionSlot: MotionSlot | undefined

  constructor(
    private readonly element: HTMLElement,
    private readonly hooks: { onFirstFrame?: () => void } = {},
  ) {
    this.canvasElement = document.createElement('canvas')
    this.canvasElement.style.position = 'absolute'
    this.canvasElement.style.inset = '0'
    this.canvasElement.style.width = '100%'
    this.canvasElement.style.height = '100%'
    this.canvasElement.style.objectFit = 'cover'
    // NOTICE: keep the offscreen preview path (legacy `spine-preview.ts`) from ever picking this canvas up by
    // accident, same marker the legacy canvas carried for html2canvas.
    this.canvasElement.setAttribute('data-html2canvas-ignore', 'true')
    this.resize()
    element.appendChild(this.canvasElement)
  }

  // ------------------------------------------------------------------------- loading

  /**
   * Extract, patch, parse, render — the whole legacy load pipeline (`Model.vue:229-646`), instance-scoped.
   * Rejects with a readable message; the renderer factory maps it to the `internal` refusal.
   */
  async load(bytes: Uint8Array, record: StoredSpine, variant?: string): Promise<void> {
    this.disposeRuntime()

    const zip = await JSZip.loadAsync(bytes, {
      // The legacy extractor's name-decoding rule, verbatim: UTF-8 first, Shift-JIS for Japanese archives.
      decodeFileName: (raw) => {
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(raw as Uint8Array)
        }
        catch {
          return new TextDecoder('shift-jis').decode(raw as Uint8Array)
        }
      },
    })

    const paths = Object.keys(zip.files).filter(path => !zip.files[path].dir && !isMacOSJunk(path))
    const entries = Object.fromEntries(paths.map(path => [path, path]))
    const atlasTexts: Record<string, string> = {}
    for (const path of paths) {
      if (path.toLowerCase().endsWith('.atlas') || path.toLowerCase().endsWith('.atlas.txt'))
        atlasTexts[path] = await zip.files[path].async('string')
    }

    // Re-detect against the archive as it is now: the record's rows describe import time, and a hand-edited
    // archive must not strand the view on a path that no longer exists.
    const detected = detectSpineVariants(entries, atlasTexts)
    if (detected.length === 0)
      throw new Error('The stored archive no longer contains a skeleton+atlas pair')
    this.declaredVariants = detected.map(variantRow => variantRow.name)

    const chosen = pickVariantByName(detected, variant) ?? detected[0]
    this.activeVariant = chosen.name
    const layout = chosen.layout
    this.premultipliedAlpha = chosen.premultipliedAlpha ?? detectAtlasPma(atlasTexts[layout.atlasPath] ?? '')

    const assets = await this.materialize(zip, layout, atlasTexts)
    this.assets = assets
    const { rawData, blobUrls } = assets

    const skeletonData = rawData[layout.skeletonPath]
    const detectedVersion = layout.skeletonFormat === 'binary' && skeletonData instanceof Uint8Array
      ? detectSpineVersionFromBinary(skeletonData)
      : typeof skeletonData === 'string' && layout.skeletonFormat === 'json'
        ? detectSpineVersionFromJson(skeletonData)
        : undefined
    this.detectedVersion = detectedVersion ?? record.spineVersion
    if (!isRenderableSpineVersion(this.detectedVersion))
      throw new Error(`This skeleton was exported with Spine ${this.detectedVersion}; the driver ships the 4.0/4.1/4.2 runtimes only`)
    this.spine = loadSpineRuntime(this.detectedVersion)
    const spine = this.spine

    // Measure textures and rescale the atlas for pages that were resized after export (`Model.vue:321-345`).
    const actualDimensions = await measureImages(blobUrls)
    if (typeof rawData[layout.atlasPath] === 'string')
      rawData[layout.atlasPath] = patchAtlasText(rawData[layout.atlasPath] as string, actualDimensions)

    // The sidecar: scale_factor is honoured at layout, its interaction vocabulary is retained, not acted on.
    this.model0ScaleFactor = 1
    this.model0 = undefined
    const model0Str = rawData['model0.json']
    const parsed = typeof model0Str === 'string'
      ? parseModel0(model0Str)
      : undefined
    if (parsed) {
      this.model0 = parsed
      if (parsed.scaleFactor !== undefined)
        this.model0ScaleFactor = parsed.scaleFactor
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const app: SpineCanvasApp = {
        loadAssets: (sc) => {
          // NOTICE: patch BEFORE any load call — SpineCanvas runs loadAssets synchronously in its
          // constructor and each load dispatches immediately; patching later lets the request hit the
          // network. The full hazard write-up is at `Model.vue:648-662` (Downloader.rawDataUris treats
          // dot-less values as base64 data URIs; Electron blob URLs have no dot).
          this.patchDownloader(sc.assetManager, blobUrls, rawData, layout.texturePaths)
          if (layout.skeletonFormat === 'binary')
            sc.assetManager.loadBinary(layout.skeletonPath)
          else
            sc.assetManager.loadJson(layout.skeletonPath)
          sc.assetManager.loadTextureAtlas(layout.atlasPath)
        },
        initialize: (sc) => {
          try {
            const am = sc.assetManager
            const atlas = am.require(layout.atlasPath) as import('@esotericsoftware/spine-webgl').TextureAtlas
            const attachmentLoader = new spine.AtlasAttachmentLoader(atlas)
            const skeletonAsset = am.require(layout.skeletonPath)
            const data = layout.skeletonFormat === 'binary'
              ? new spine.SkeletonBinary(attachmentLoader).readSkeletonData(skeletonAsset as Uint8Array)
              : new spine.SkeletonJson(attachmentLoader).readSkeletonData(skeletonAsset as string)

            this.skeleton = new spine.Skeleton(data)
            setupSkeletonPose(this.skeleton)
            this.applyTransform()

            this.stateData = new spine.AnimationStateData(data)
            this.stateData.defaultMix = this.settings.mixDuration
            this.animationState = new spine.AnimationState(this.stateData)
            this.attachListeners()

            this.applyProfile(this.body, { skipTransform: true })
            if (!settled) {
              settled = true
              resolve()
            }
          }
          catch (error) {
            if (!settled) {
              settled = true
              reject(error instanceof Error
                ? error
                : new Error(String(error)))
            }
          }
        },
        update: (_sc, delta) => {
          this.tick(delta)
        },
        render: (sc) => {
          if (!this.skeleton)
            return
          const renderer = sc.renderer
          const oldWidth = this.canvasElement.width
          const oldHeight = this.canvasElement.height
          renderer.resize(spine.ResizeMode.Expand)
          if (this.canvasElement.width !== oldWidth || this.canvasElement.height !== oldHeight)
            this.applyTransform()
          sc.gl.clearColor(0, 0, 0, 0)
          sc.gl.clear(sc.gl.COLOR_BUFFER_BIT)
          renderer.begin()
          if (this.detectedVersion === '4.3') {
            renderer.drawSkeleton(this.skeleton)
          }
          else {
            // Spine 4.0–4.2 take (skeleton, premultipliedAlpha); 4.3 uses the newer overload.
            Reflect.apply(renderer.drawSkeleton, renderer, [this.skeleton, this.premultipliedAlpha])
          }
          renderer.end()
          if (!this.firstFrameFired) {
            this.firstFrameFired = true
            this.hooks.onFirstFrame?.()
          }
        },
        error: (_sc, errors) => {
          if (!settled) {
            settled = true
            reject(new Error(Object.values(errors).join('; ') || 'The Spine canvas failed to initialize'))
          }
        },
      }

      this.spineCanvas = new spine.SpineCanvas(this.canvasElement, {
        app,
        pathPrefix: '',
        webglConfig: { alpha: true, premultipliedAlpha: this.premultipliedAlpha, preserveDrawingBuffer: true },
      }) as { dispose: () => void }
    })
  }

  /** ZIP → the memory maps the patched downloader serves (`spine-zip-loader.ts:316-404`, ported). */
  private async materialize(
    zip: JSZip,
    layout: { skeletonPath: string, skeletonFormat: 'binary' | 'json', atlasPath: string, texturePaths: string[] },
    atlasTexts: Record<string, string>,
  ): Promise<LoadedAssets> {
    const blobUrls: Record<string, string> = {}
    const rawData: Record<string, Uint8Array | string> = {}

    for (const path of layout.texturePaths) {
      const entry = zip.files[path]
      if (!entry)
        continue
      const buffer = await entry.async('blob')
      blobUrls[path] = URL.createObjectURL(buffer)
    }

    const skeletonEntry = zip.files[layout.skeletonPath]
    if (!skeletonEntry)
      throw new Error(`Skeleton \`${layout.skeletonPath}\` is not in the archive`)
    if (layout.skeletonFormat === 'binary') {
      // NOTICE: zero-offset copy — SkeletonBinary does `new DataView(data.buffer)` ignoring byteOffset, and
      // JSZip may hand back a view into a larger buffer (`spine-zip-loader.ts:361-366`).
      const ab = await skeletonEntry.async('arraybuffer')
      rawData[layout.skeletonPath] = new Uint8Array(ab.slice(0))
    }
    else {
      rawData[layout.skeletonPath] = await skeletonEntry.async('string')
    }

    // The atlas the runtime sees is the atlas with page references collapsed to bare filenames.
    const atlasText = atlasTexts[layout.atlasPath] ?? ''
    rawData[layout.atlasPath] = rewriteAtlasPageReferences(atlasText, layout, new Set(Object.keys(blobUrls)))

    const model0Entry = Object.keys(zip.files).find(name => basename(name) === 'model0.json' && !zip.files[name].dir)
    if (model0Entry)
      rawData['model0.json'] = await zip.files[model0Entry].async('string')

    return {
      blobUrls,
      rawData,
      dispose: () => {
        for (const url of Object.values(blobUrls)) {
          if (url.startsWith('blob:')) {
            try {
              URL.revokeObjectURL(url)
            }
            catch {}
          }
        }
      },
    }
  }

  /**
   * The Downloader patch, verbatim intent (`Model.vue:663-725`): text/binary resolve from `rawData` (keyed
   * by full path AND bare filename), textures register their blob URLs in `rawDataUris` under both keys.
   */
  private patchDownloader(
    assetManager: AssetManager,
    blobUrls: Record<string, string>,
    rawData: Record<string, Uint8Array | string>,
    texturePaths: string[],
  ): void {
    // AssetManagerBase keeps its Downloader private; the ZIP-backed loader patches it in place.
    const downloader = Reflect.get(assetManager, 'downloader') as Downloader | undefined
    if (!downloader)
      return

    const textLookup = new Map<string, string>()
    const binaryLookup = new Map<string, Uint8Array>()
    for (const [path, data] of Object.entries(rawData)) {
      const bare = basename(path)
      if (typeof data === 'string') {
        textLookup.set(path, data)
        textLookup.set(bare, data)
      }
      else {
        binaryLookup.set(path, data)
        binaryLookup.set(bare, data)
      }
    }

    const origText = downloader.downloadText.bind(downloader)
    const origBinary = downloader.downloadBinary.bind(downloader)
    downloader.downloadText = (url, success, error) => {
      const data = textLookup.get(url)
      if (data !== undefined) {
        queueMicrotask(() => success(data))
        return
      }
      origText(url, success, error)
    }
    downloader.downloadBinary = (url, success, error) => {
      const data = binaryLookup.get(url)
      if (data !== undefined) {
        queueMicrotask(() => success(data))
        return
      }
      origBinary(url, success, error)
    }

    for (const path of texturePaths) {
      const url = blobUrls[path]
      if (!url)
        continue
      downloader.rawDataUris[path] = url
      const bare = basename(path)
      if (bare !== path)
        downloader.rawDataUris[bare] = url
    }
  }

  // ------------------------------------------------------------------------- animation model

  private animationNames(): string[] {
    return this.skeleton?.data.animations.map(animation => animation.name) ?? []
  }

  private mixSeconds(): number {
    return this.settings.mixDuration
  }

  /** The idle cycle and the one-shot lane's auto-revert (`animation-manager.ts:71-120`, per instance). */
  private attachListeners(): void {
    if (!this.animationState)
      return
    const animationState = this.animationState
    animationState.addListener({
      complete: (entry) => {
        // The one-shot lane (emotions and motions share it, like the legacy `oneShot`) reverts
        // on completion and frees the model for the next cue.
        // NOTICE: the name guard is load-bearing — `setEmptyAnimation` completes too, and
        // without it the revert ping-pongs forever (legacy manager: animation-manager.ts:114).
        if (entry.trackIndex === SPINE_EMOTION_TRACK && entry.animation?.name) {
          animationState.setEmptyAnimation(SPINE_EMOTION_TRACK, this.mixSeconds())
          this.clearEmotionTimer()
        }
        if (entry.trackIndex === SPINE_IDLE_TRACK) {
          const cycle = this.body.idleAnimations ?? []
          if (cycle.length > 0)
            this.playIdleCycle()
        }
      },
      end: (entry) => {
        // A replaced motion never "finished" (D-2 honesty: only completions echo).
        if (this.motionSlot && entry === this.motionEntryRef) {
          const slot = this.motionSlot
          this.motionSlot = undefined
          slot.settle(false)
        }
      },
    })
  }

  private motionEntryRef: TrackEntry | undefined

  private clearEmotionTimer(): void {
    if (this.emotionHoldTimer !== undefined) {
      globalThis.clearTimeout(this.emotionHoldTimer)
      this.emotionHoldTimer = undefined
    }
  }

  /**
   * Play an emotion over the idle (`animation-manager.ts:104-120` + the cue layer's hold rule): one-shot,
   * self-reverting on complete; `holdMs` additionally forces the revert if the animation runs long.
   */
  emote(key: string, options?: { intensity?: number, holdMs?: number }): boolean {
    if (!this.animationState || !this.skeleton)
      return false
    const names = this.animationNames()
    const preferred = EMOTION_ANIMATIONS[key as keyof typeof EMOTION_ANIMATIONS] ?? key
    const resolved = resolveAnimation(names, preferred)
    if (resolved === undefined)
      return false

    this.clearEmotionTimer()
    const entry = this.animationState.setAnimation(SPINE_EMOTION_TRACK, resolved, false)
    if (entry && options?.holdMs !== undefined && options.holdMs > 0) {
      this.emotionHoldTimer = globalThis.setTimeout(() => {
        this.emotionHoldTimer = undefined
        if (this.animationState && currentTrack(this.animationState, SPINE_EMOTION_TRACK) === entry)
          this.animationState.setEmptyAnimation(SPINE_EMOTION_TRACK, this.mixSeconds())
      }, options.holdMs)
    }
    return true
  }

  /**
   * Play one animation as a motion cue: the emotion track's one-shot lane (the idle loop survives under it,
   * the way the legacy tool's `oneShot` mode worked). `loop` (a repeating MOTION) never completes, so the
   * promise answers `false` and no completion echoes.
   */
  playMotion(key: string, loop: boolean): { finished: Promise<boolean> } {
    const names = this.animationNames()
    const resolved = resolveAnimation(names, key)
    if (resolved === undefined || !this.animationState) {
      return {
        finished: Promise.resolve(false),
      }
    }

    // A new motion replaces the previous one; its promise settles false through the `end` listener.
    this.clearEmotionTimer()
    const entry = this.animationState.setAnimation(SPINE_EMOTION_TRACK, resolved, loop)
    this.motionEntryRef = entry
    const finished = new Promise<boolean>((settle) => {
      this.motionSlot = { settle }
      if (loop) {
        // A loop resolves "performed, never finishing" immediately (the cue layer already knows not to echo).
        this.motionSlot = undefined
        settle(false)
      }
    })
    const listener: AnimationStateListener = {
      complete: (completed) => {
        if (completed !== entry || !this.motionSlot)
          return
        const slot = this.motionSlot
        this.motionSlot = undefined
        slot.settle(true)
      },
      end: (ended) => {
        if (ended !== entry || !this.motionSlot)
          return
        const slot = this.motionSlot
        this.motionSlot = undefined
        slot.settle(false)
      },
    }
    this.animationState.addListener(listener)
    // NOTICE: the listener is per-play and never removed — AnimationState holds weak-ish
    // lists and the closures are tiny. The legacy manager removed its listener on
    // completion; settling on the FIRST of complete/end keeps behavior identical.
    // Removal condition: a runtime-off way to detach one entry's listener.
    return { finished }
  }

  /** Set the idle loop from the profile (or empty it — the legacy `disabled` rule). */
  setIdle(name?: string): void {
    if (!this.animationState || !this.skeleton)
      return
    const requested = name ?? 'idle'
    const resolved = pickIdleAnimation(this.animationNames(), requested)
    if (resolved === undefined) {
      this.animationState.setEmptyAnimation(SPINE_IDLE_TRACK, this.mixSeconds())
      return
    }
    this.animationState.setAnimation(SPINE_IDLE_TRACK, resolved, true)
  }

  private playIdleCycle(): void {
    const cycle = this.body.idleAnimations ?? []
    const next = pickIdleCycleNext(cycle, this.currentIdleName())
    if (next === undefined)
      return
    const resolved = resolveAnimation(this.animationNames(), next) ?? pickIdleAnimation(this.animationNames(), next)
    if (resolved !== undefined && this.animationState)
      this.animationState.setAnimation(SPINE_IDLE_TRACK, resolved, true)
  }

  private currentIdleName(): string | undefined {
    return this.animationState
      ? currentTrack(this.animationState, SPINE_IDLE_TRACK)?.animation?.name
      : undefined
  }

  /** Back to the resting face: clear the emotion track and re-assert the profile idle. */
  rest(): void {
    this.clearEmotionTimer()
    if (!this.animationState)
      return
    this.animationState.setEmptyAnimation(SPINE_EMOTION_TRACK, this.mixSeconds())
    this.setIdle(this.body.idle)
  }

  stopMotion(): void {
    this.motionSlot = undefined
    this.rest()
  }

  // ------------------------------------------------------------------------- profile and settings

  /**
   * Apply a profile body: placement, speed, skin, idle. A variant change is NOT handled here — the renderer
   * reloads the runtime through `load()` first (`skipTransform` exists so the reload path can re-apply
   * without fighting the fresh skeleton's own setup).
   */
  applyProfile(body: SpineProfileBody, options?: { skipTransform?: boolean }): void {
    this.body = normalizeProfileBody(body)
    if (!this.skeleton)
      return
    if (!options?.skipTransform)
      this.applyTransform()
    // The fallback chain (requested → Normal → default → first) always runs: a profile without a skin still
    // shows the model's own default look, and the resolved name is never written back to the profile.
    const resolvedSkin = resolveSkinName(this.skinNames(), this.body.skin)
    if (resolvedSkin !== undefined)
      this.setSkinInternal(resolvedSkin)
    this.setIdle(this.body.idle)
    if ((this.body.idleAnimations?.length ?? 0) > 0)
      this.playIdleCycle()
    if (this.body.expression)
      this.emote(this.body.expression)
  }

  applySettings(settings: SpineViewSettings): void {
    this.settings = settings
    if (this.stateData)
      this.stateData.defaultMix = settings.mixDuration
    this.resize()
  }

  private applyTransform(): void {
    if (!this.skeleton)
      return
    const { scale: userScale, offsetX, offsetY } = profilePlacement(this.body)
    const placement = computePlacement({
      canvasWidth: this.canvasElement.width,
      canvasHeight: this.canvasElement.height,
      bounds: this.skeleton.data,
      scaleFactor: this.model0ScaleFactor,
      userScale,
      offsetX,
      offsetY,
    })
    this.skeleton.x = placement.x
    this.skeleton.y = placement.y
    this.skeleton.scaleX = placement.scale
    this.skeleton.scaleY = placement.scale
  }

  private setSkinInternal(name: string): void {
    if (!this.skeleton)
      return
    // NOTICE: the caller resolves the legacy skin fallback (Normal → first) through
    // `resolveSkinName`; the displayed skin is never written back to the profile
    // (`Model.vue:898`). Spine 4.3 accepts a name; 4.0–4.2 need a Skin object, so resolve
    // through the data here for one call shape across all runtimes.
    this.skeleton.setSkin(this.skeleton.data.findSkin(name))
    setupSkeletonSlots(this.skeleton)
  }

  /** Exact-name skin swap. The store-visible name is the caller's (panels write the profile). */
  setSkin(name: string): boolean {
    if (!this.skeleton || !this.skinNames().includes(name))
      return false
    this.setSkinInternal(name)
    return true
  }

  /** Apply an observed speech frame's mouth shape; never a cue. */
  setSpeechMouthOpen(value: number | undefined): void {
    this.speechMouthOpen = value
  }

  // ------------------------------------------------------------------------- the frame loop

  private tick(delta: number): void {
    if (!this.skeleton || !this.animationState || this.paused)
      return
    if (this.settings.maxFps > 0) {
      const now = globalThis.performance?.now?.() ?? Date.now()
      if (this.lastFrameTime !== 0 && now - this.lastFrameTime < 1000 / this.settings.maxFps) {
        this.frameElapsed += delta
        return
      }
      this.lastFrameTime = now
    }
    const speed = this.body.animationSpeed ?? 1
    this.animationState.update(delta * speed)
    this.animationState.apply(this.skeleton)
    if (this.speechMouthOpen !== undefined) {
      const mouthBone = this.skeleton.findBone('mouth') || this.skeleton.findBone('jaw') || this.skeleton.findBone('mouth_open')
      const pose: SpeechMouthBonePose | null | undefined = mouthBone
      if (pose) {
        const mouthOpen = Math.max(0, Math.min(1, this.speechMouthOpen))
        // Spine 4.3 moved local translation to `bone.pose`; 4.0–4.2 keep it on the bone and its data.
        const setupY = pose.pose ? pose.data?.setupPose?.y : pose.data?.y
        if (setupY !== undefined) {
          if (pose.pose)
            pose.pose.y = setupY - (mouthOpen * 15)
          else if (typeof pose.y === 'number')
            pose.y = setupY - (mouthOpen * 15)
        }
      }
    }
    // Spine 4.2 added Physics to the world-transform update; older runtimes take no argument (`Model.vue:568-572`).
    const physics: { update?: Physics } | undefined = this.spine?.Physics
    if (physics?.update !== undefined) {
      this.skeleton.updateWorldTransform(physics.update)
    }
    else {
      const update = this.skeleton.updateWorldTransform as (physics?: Physics) => void
      update()
    }
  }

  resize(): void {
    const cssWidth = this.element.clientWidth || 1
    const cssHeight = this.element.clientHeight || 1
    const resolution = Math.min(globalThis.devicePixelRatio ?? 1, 2) * this.settings.renderScale
    // NOTICE: lock CSS size before buffer size — SpineCanvas measures clientWidth for ResizeMode.Expand and
    // an unsized canvas collapses the buffer to its default 300×150 no matter what CSS later does
    // (`spine-preview.ts:71-76` recorded the same hazard from the other direction).
    this.canvasElement.style.width = '100%'
    this.canvasElement.style.height = '100%'
    this.canvasElement.width = Math.max(1, Math.round(cssWidth * resolution))
    this.canvasElement.height = Math.max(1, Math.round(cssHeight * resolution))
    this.applyTransform()
  }

  // ------------------------------------------------------------------------- queries and lifecycle

  get canvas(): HTMLCanvasElement {
    return this.canvasElement
  }

  currentVariant(): string {
    return this.activeVariant
  }

  variantNames(): string[] {
    return [...this.declaredVariants]
  }

  spineVersion(): string | undefined {
    return this.detectedVersion
  }

  model0Facts(): ReturnType<typeof parseModel0> {
    return this.model0
  }

  skinNames(): string[] {
    return this.skeleton?.data.skins.map(skin => skin.name) ?? []
  }

  animationEntries(): Array<{ name: string, durationMs?: number }> {
    if (!this.skeleton)
      return []
    const entries: Array<{ name: string, durationMs?: number }> = this.skeleton.data.animations
      .map(animation => ({
        name: animation.name,
        durationMs: Math.round(animation.duration * 1000),
      }))
    // model0 motion keys are playable names the animation list does not carry (`Model.vue:454-461`).
    for (const key of this.model0?.motionKeys ?? []) {
      if (key !== 'idle' && !entries.some(entry => entry.name === key))
        entries.push({ name: key })
    }
    return entries
  }

  resolvedEmotions(): string[] {
    const names = this.animationNames()
    return EMOTION_KEYS.filter(key => resolveAnimation(names, EMOTION_ANIMATIONS[key]) !== undefined)
  }

  setPaused(paused: boolean): void {
    this.paused = paused
  }

  setVisible(visible: boolean): void {
    this.hidden = !visible
    this.canvasElement.style.visibility = visible ? 'visible' : 'hidden'
  }

  /**
   * The model's bounding box in normalized viewport space, as a hit region (no pixel test — Spine draws
   * through WebGL and the buffer may be scaled; the bbox is what the legacy tactile mode approximated too).
   */
  occupiesPoint(point: { x: number, y: number }): boolean {
    if (!this.skeleton || this.hidden)
      return false
    const w = this.canvasElement.width
    const h = this.canvasElement.height
    const data = this.skeleton.data
    const s = this.skeleton.scaleX || 1
    const left = (w / 2 + this.skeleton.x + data.x * s) / w * 2 - 1
    const right = (w / 2 + this.skeleton.x + (data.x + data.width) * s) / w * 2 - 1
    // Screen Y is down in the buffer; NDC Y is up. Top of the model (larger world Y) is the smaller screen Y.
    const top = 1 - ((h / 2 - (this.skeleton.y + (data.y + data.height) * s)) / h) * 2
    const bottom = 1 - ((h / 2 - (this.skeleton.y + data.y * s)) / h) * 2
    return point.x >= Math.min(left, right) && point.x <= Math.max(left, right)
      && point.y >= Math.min(top, bottom) && point.y <= Math.max(top, bottom)
  }

  capture(): { dataUrl: string, width: number, height: number } | null {
    // preserveDrawingBuffer (load's webglConfig) is what makes this legal without a re-render.
    if (!this.skeleton)
      return null
    try {
      return {
        dataUrl: this.canvasElement.toDataURL('image/png'),
        width: this.canvasElement.width,
        height: this.canvasElement.height,
      }
    }
    catch {
      return null
    }
  }

  dispose(): void {
    this.disposeRuntime()
    if (this.canvasElement.parentElement === this.element)
      this.element.removeChild(this.canvasElement)
  }

  private disposeRuntime(): void {
    this.clearEmotionTimer()
    this.motionSlot = undefined
    if (this.spineCanvas) {
      try {
        this.spineCanvas.dispose()
      }
      catch (error) {
        console.warn('[spine] SpineCanvas dispose failed:', error)
      }
      this.spineCanvas = undefined
    }
    this.assets?.dispose()
    this.assets = undefined
    this.skeleton = undefined
    this.animationState = undefined
    this.stateData = undefined
    this.motionEntryRef = undefined
    this.firstFrameFired = false
    this.lastFrameTime = 0
  }
}

/** Natural dimensions of every texture page, by full path and bare filename (`Model.vue:322-340`). */
function measureImages(blobUrls: Record<string, string>): Promise<Record<string, { width: number, height: number }>> {
  const dimensions: Record<string, { width: number, height: number }> = {}
  const jobs = Object.entries(blobUrls)
    .filter(([path]) => /\.(?:png|jpe?g|webp)$/i.test(path))
    .map(([path, url]) => new Promise<void>((resolve) => {
      const img = new Image()
      img.onload = () => {
        const size = { width: img.naturalWidth, height: img.naturalHeight }
        dimensions[path] = size
        dimensions[basename(path)] = size
        resolve()
      }
      img.onerror = () => resolve()
      img.src = url
    }))
  return Promise.all(jobs).then(() => dimensions)
}

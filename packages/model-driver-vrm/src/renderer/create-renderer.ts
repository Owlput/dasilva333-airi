/**
 * The VRM renderer: one view, one model, and every piece of driver wiring a consumer needs around it.
 *
 * The concrete half of `VRMRenderer` (see `./interface`). It exists so the driver has exactly one place that
 * knows how to *make* a renderer: which storage keys a model, a profile and its VRMAs come from, how a live
 * appearance edit and a live view setting reach the view, how a thumbnail is written once, and where a caption
 * is drawn.
 *
 * Two kinds of caller create one, and neither path knows about the other:
 *
 *   - `mount/VRMMount.vue`, which forwards the host's cues through `applyCueEnvelope` and reports readiness;
 *   - direct control (the dev route's preview, later the settings slot), which owns its own element and calls
 *     the interface members — no mount id, no registry or manager involvement.
 *
 * Nothing here imports `session.ts`: a renderer is handed its `HostServices` and never reaches for the window's
 * singleton. The one thing it cannot derive — that writing a thumbnail makes some list stale — is a callback.
 */
import type {
  GazeMode,
  HostServices,
  ModelId,
  ModelProfileId,
  RendererMountPoint,
  RendererMountReadinessState,
  RendererPointerEvent,
  ResetScope,
  Unsubscribe,
} from '@proj-airi/stage-renderer-sdk'

import type { VRMProfileBody } from '../profile'
import type { StoredVRM, StoredVRMA } from '../storage'
import type { VRMLoadOutcome, VRMProfileOutcome, VRMRenderer, VRMRendererState } from './interface'

import {
  GazeMode as Gaze,
  RendererMountReadinessState as Readiness,
  RendererPointerPhase,
  RendererPointerSource,
  RendererPointerType,
  ResetScope as Scope,
} from '@proj-airi/stage-renderer-sdk'

import { resolveExpressionKey, resolveMotionKey } from '../annotations'
import { normalizeProfileBody } from '../profile'
import { readViewSettings, watchViewSettings } from '../settings'
import {
  base64ToBytes,
  listVrmaRecords,
  readModelBytes,
  readModelRecord,
  readProfile,
  readProfileBody,
  readVrmaBytes,
  watchProfileBody,
  writeModelPreview,
} from '../storage'
import { VRMView } from '../vrm/view'

export interface VRMRendererOptions {
  /** The window's container for this driver. A direct caller has the same one a mount does. */
  services: HostServices
  /** The element the canvas lives in. The renderer measures it and never asks for a size. */
  element: HTMLElement
  /** Readiness changes, from the first `MOUNTING` on. */
  onStateChange?: (state: VRMRendererState) => void
  /** The first frame of a loaded model was presented. */
  onFirstFrame?: () => void
  /** A thumbnail was written for the model just loaded, so any list of models is now stale. */
  onModelListChanged?: () => void
}

export function createVRMRenderer(options: VRMRendererOptions): VRMRenderer {
  const services = options.services
  const store = { storage: services.storage, sharedValue: services.sharedValue }
  const changeHandlers = new Set<(state: VRMRendererState) => void>()

  let readiness: RendererMountReadinessState = Readiness.UNMOUNTED
  let currentModelId: ModelId | undefined
  /**
   * The catalogue of the model on screen: its record, and the VRMAs compiled onto it.
   *
   * Held so a cue name is resolved *before* it reaches the view: a Studio alias maps back to the `clip#N` key or
   * the VRMA registration name, while the file's own names keep passing through verbatim (`../annotations`).
   * Read at load only — annotations are vocabulary, not per-frame state.
   */
  let loadedRecord: StoredVRM | undefined
  let loadedVrmAs: StoredVRMA[] = []
  /** The profile this renderer adopted; `reset(PROFILE)` restores this one. A try-on changes what is drawn, not this. */
  let adoptedProfileId: ModelProfileId | undefined
  let unwatchProfile: Unsubscribe | undefined
  let unwatchView: Unsubscribe | undefined
  let disposed = false
  /** Whether a `PLATFORM` pointer event has been seen (P3-D31). */
  let followsPlatform = false
  let resizeObserver: ResizeObserver | undefined

  // The caption is a DOM overlay, not a scene sprite: the legacy head-tethered caption was DOM too, and a VRM
  // head's screen position moves every frame — a child sprite of the head bone would swim with the springs.
  const caption = document.createElement('div')
  caption.style.cssText = 'position:absolute;left:50%;bottom:8px;transform:translateX(-50%);max-width:90%;padding:4px 10px;border-radius:8px;background:rgba(0,0,0,0.55);color:#fff;font-size:14px;line-height:1.35;text-align:center;pointer-events:none;display:none;'
  options.element.style.position = options.element.style.position || 'relative'
  options.element.append(caption)

  const view = new VRMView(options.element, {
    onFirstFrame: () => {
      options.onFirstFrame?.()
      void writePreviewIfNeeded()
    },
  })

  function snapshot(): VRMRendererState {
    return {
      readiness,
      ...(currentModelId
        ? { modelId: currentModelId }
        : {}),
      ...(adoptedProfileId
        ? { profileId: adoptedProfileId }
        : {}),
    }
  }

  function notify(): void {
    const state = snapshot()
    options.onStateChange?.(state)
    // A copy: a handler is allowed to unsubscribe itself while being notified.
    for (const handler of Array.from(changeHandlers))
      handler(state)
  }

  function moveTo(next: RendererMountReadinessState): void {
    if (readiness === next)
      return
    readiness = next
    notify()
  }

  /**
   * Write the model's row thumbnail, once.
   *
   * The skip lives here, not in `writeModelPreview` (P3-D21, same split as live2d): the storage helper is a plain
   * one-field attach, and the mount is what knows a thumbnail is only worth encoding for a model that lacks one.
   * The mount that renders the model is the author of its picture, not the importer — a re-mount must not
   * overwrite one someone chose.
   */
  async function writePreviewIfNeeded(): Promise<void> {
    const modelId = currentModelId
    if (!modelId)
      return
    const record = await readModelRecord(services.storage, modelId)
    if (!record || record.preview)
      return
    const dataUrl = await captureThumbnail()
    if (!dataUrl)
      return
    const written = await writeModelPreview(services.storage, modelId, dataUrl)
    if (written)
      options.onModelListChanged?.()
  }

  /**
   * A 256 px square copy of the live canvas.
   *
   * Downscaled before storage: a full-canvas PNG per model dwarfs the row it decorates, and every picker draws
   * small. The 2D copy is synchronous and reads the WebGL canvas while its buffer is still preserved.
   */
  async function captureThumbnail(): Promise<string | undefined> {
    const canvas = view.renderer.domElement
    const size = 256
    let target: HTMLCanvasElement | undefined
    try {
      const width = canvas.width
      const height = canvas.height
      if (width < 1 || height < 1)
        return undefined
      const scale = Math.min(size / width, size / height)
      const drawWidth = Math.max(1, Math.round(width * scale))
      const drawHeight = Math.max(1, Math.round(height * scale))
      target = document.createElement('canvas')
      target.width = size
      target.height = size
      const targetCtx = target.getContext('2d')
      if (!targetCtx)
        return undefined
      // drawImage accepts the WebGL canvas directly; no intermediate copy needed in Chromium.
      targetCtx.drawImage(canvas, (size - drawWidth) / 2, (size - drawHeight) / 2, drawWidth, drawHeight)
      return target.toDataURL('image/webp', 0.8)
    }
    catch {
      return undefined
    }
  }

  // ------------------------------------------------------------------------- profile following

  function followProfile(modelId: ModelId, profileId: ModelProfileId | undefined): void {
    unwatchProfile?.()
    unwatchProfile = undefined
    if (!profileId)
      return
    unwatchProfile = watchProfileBody(store, modelId, profileId, body => view.applyBody(body))
  }

  async function adoptedBody(): Promise<ReturnType<typeof normalizeProfileBody>> {
    if (!currentModelId || !adoptedProfileId)
      return normalizeProfileBody({})
    return (await readProfileBody(store, currentModelId, adoptedProfileId)) ?? normalizeProfileBody({})
  }

  // ------------------------------------------------------------------------- the interface members

  async function load(model: { modelId: ModelId, profileId?: ModelProfileId }): Promise<VRMLoadOutcome> {
    moveTo(Readiness.LOADING_MODEL)

    const record = await readModelRecord(services.storage, model.modelId)
    if (!record) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: { code: 'asset-missing', message: `No VRM model \`${model.modelId}\` in this driver's storage` },
      }
    }

    const bytes = await readModelBytes(services.storage, model.modelId)
    if (!bytes) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: { code: 'asset-missing', message: `VRM model \`${model.modelId}\` has no stored bytes` },
      }
    }

    // A named profile that does not exist is the host's §5.6 verdict, not a shrug: refuse before drawing.
    let profileBody: VRMProfileBody | undefined
    if (model.profileId) {
      const profile = await readProfile(services.storage, model.modelId, model.profileId)
      if (!profile) {
        moveTo(Readiness.MODEL_ERROR)
        return {
          ok: false,
          refusal: { code: 'profile-missing', message: `Profile \`${model.profileId}\` does not exist on VRM model \`${model.modelId}\`` },
        }
      }
      profileBody = await readProfileBody(store, model.modelId, model.profileId)
    }

    const loaded = await view.load(bytes)
    if (!loaded.ok) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: { code: 'internal', message: loaded.message ?? 'The VRM file could not be parsed' },
      }
    }

    // Custom VRMAs compile against the fresh rig; a motion key may name one as readily as a glTF clip.
    const vrmAs = await listVrmaRecords(services.storage, model.modelId)
    for (const vrma of vrmAs) {
      const vrmaBytes = await readVrmaBytes(services.storage, model.modelId, vrma.vrmaId)
      if (vrmaBytes)
        await view.addVrma(vrma.name, vrmaBytes)
    }

    currentModelId = model.modelId
    loadedRecord = record
    loadedVrmAs = vrmAs
    adoptedProfileId = model.profileId
    view.applyBody(profileBody ?? normalizeProfileBody({}))
    followProfile(model.modelId, model.profileId)

    moveTo(Readiness.MODEL_LOADED)
    return { ok: true }
  }

  async function applyProfile(profileId: ModelProfileId, opts?: { adopt?: boolean }): Promise<VRMProfileOutcome> {
    if (!currentModelId)
      return 'missing'
    const body = await readProfileBody(store, currentModelId, profileId)
    if (body === undefined)
      return 'missing'
    if (opts?.adopt !== false) {
      adoptedProfileId = profileId
      followProfile(currentModelId, profileId)
    }
    view.applyBody(body)
    notify()
    return 'applied'
  }

  const GAZE_MODES: Partial<Record<GazeMode, 'none' | 'pointer' | 'camera' | 'target'>> = {
    [Gaze.NONE]: 'none',
    [Gaze.POINTER]: 'pointer',
    [Gaze.CAMERA]: 'camera',
    [Gaze.TARGET]: 'target',
    // POINT_OF_INTEREST names a place inside the model; the VRM POI vocabulary ships with hit areas, deferred.
  }

  function setGazeMode(mode: GazeMode, point?: RendererMountPoint): boolean {
    const mapped = GAZE_MODES[mode]
    if (!mapped)
      return false
    return view.setGaze(mapped, point)
  }

  function setCaption(text: string): void {
    caption.textContent = text
    caption.style.display = text.length > 0
      ? 'block'
      : 'none'
  }

  async function reset(scope: ResetScope): Promise<boolean> {
    switch (scope) {
      case Scope.EXPRESSION:
        view.clearExpressions()
        return true
      case Scope.MOTION:
        view.stopMotion()
        return true
      case Scope.CAPTION:
        setCaption('')
        return true
      case Scope.GAZE:
        view.clearGazeOverride()
        return true
      case Scope.VIEW:
      case Scope.TRANSFORM:
        // Both mean "back to where the renderer keeps it", and the adopted body owns exactly those numbers.
        view.applyBody(await adoptedBody())
        return true
      case Scope.PROFILE: {
        if (!currentModelId || !adoptedProfileId)
          return false
        view.applyBody(await adoptedBody())
        return true
      }
      case Scope.ALL: {
        view.stopAll()
        view.clearGazeOverride()
        setCaption('')
        if (currentModelId && adoptedProfileId)
          view.applyBody(await adoptedBody())
        else
          view.applyBody(normalizeProfileBody({}))
        return true
      }
      case Scope.EFFECT:
      default:
        // The VRM driver declares no effect families; `false` keeps the honesty if a caller bypasses the cue layer.
        return false
    }
  }

  async function capture() {
    const frame = view.capture()
    if (!frame)
      return null
    const comma = frame.dataUrl.indexOf(',')
    if (comma < 0)
      return null
    const mime = frame.dataUrl.slice(5, comma) || 'image/png'
    return {
      mime,
      data: base64ToBytes(frame.dataUrl.slice(comma + 1)).buffer,
      width: frame.width,
      height: frame.height,
    }
  }

  function applyPointer(event: RendererPointerEvent): void {
    // One cursor, one measurement (P3-D31): once the platform has reported a position, the element's own
    // movements stop steering. Touch and pen are element-local by nature and always pass.
    const tactile = event.pointerType === RendererPointerType.TOUCH || event.pointerType === RendererPointerType.PEN
    if (event.source === RendererPointerSource.PLATFORM)
      followsPlatform = true
    else if (event.source === RendererPointerSource.ELEMENT && followsPlatform && !tactile)
      return

    if (event.phase === RendererPointerPhase.LEAVE) {
      // A leave means "no pointer" only for a renderer still steering by the element (P3-D31); the platform
      // cursor keeps answering outside the box, and its leave is this branch too — releasing there would
      // park the head while the cursor is visibly over the model.
      if (event.source === RendererPointerSource.ELEMENT && !followsPlatform)
        view.releasePointer()
      return
    }
    if (event.phase === RendererPointerPhase.MOVE || event.phase === RendererPointerPhase.ENTER)
      view.applyPointer(event.point)
  }

  function setPointerAt(point?: RendererMountPoint): void {
    if (!point || followsPlatform)
      return
    view.applyPointer(point)
  }

  // ------------------------------------------------------------------------- lifecycle

  void readViewSettings(store).then((settings) => {
    if (disposed)
      return
    view.setSettings(settings)
    unwatchView = watchViewSettings(store, next => view.setSettings(next))
  })

  if (globalThis.ResizeObserver) {
    resizeObserver = new ResizeObserver(() => view.resize())
    resizeObserver.observe(options.element)
  }

  // The WebGL context constructed synchronously above; the view is ready for its model now, and `LOAD` will
  // arrive from the host the moment it hears so.
  moveTo(Readiness.MOUNTING)
  moveTo(Readiness.READY_FOR_MODEL)

  function dispose(): void {
    if (disposed)
      return
    disposed = true
    unwatchProfile?.()
    unwatchView?.()
    resizeObserver?.disconnect()
    loadedRecord = undefined
    loadedVrmAs = []
    view.dispose()
    caption.remove()
    moveTo(Readiness.UNMOUNTED)
  }

  return {
    state: snapshot,
    load,
    // Names are the driver's vocabulary first, the model's own second: an alias resolves to its stable handle,
    // a known name passes through, and an unknown one fails exactly the way the view already failed it.
    applyExpression: (key, hold) => {
      const name = loadedRecord
        ? resolveExpressionKey(loadedRecord, key)
        : key
      return Promise.resolve(view.applyExpression(name, hold?.intensity ?? 1, hold?.holdMs))
    },
    applySpeechMouth: (mouthOpen) => {
      view.setSpeechMouthOpen(mouthOpen)
    },
    playMotion: (key, repeat) => {
      const name = loadedRecord
        ? resolveMotionKey(loadedRecord, loadedVrmAs, key)
        : key
      return view.playMotion(name, repeat !== undefined && repeat !== 1)
    },
    applyProfile,
    setGaze: setGazeMode,
    setCaption,
    reset,
    capture,
    occupiesPoint: point => view.occupiesPoint(point),
    hitTest: () => null,
    stopAll: () => {
      view.stopAll()
      setCaption('')
    },
    setVisible: visible => view.setVisible(visible),
    setPaused: paused => view.setPaused(paused),
    applyPointer,
    setPointerAt,
    dispose,
    onChange: (handler) => {
      changeHandlers.add(handler)
      return () => changeHandlers.delete(handler)
    },
  }
}

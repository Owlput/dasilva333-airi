/**
 * The MMD renderer: one view, one model, and every piece of driver wiring a consumer needs around it.
 *
 * The concrete half of `MMDRenderer` (see `./interface`). It exists so the driver has exactly one place that
 * knows how to *make* a renderer: which storage keys a model, a profile and its VMDs come from, how a live
 * appearance edit and a live view setting reach the view, how the discovered catalogue is written back once,
 * and how a thumbnail is captured.
 *
 * Two kinds of caller create one, and neither path knows about the other:
 *
 *   - `mount/MMDMount.vue`, which forwards the host's cues through `applyCueEnvelope` and reports readiness;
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

import type { MMDProfileBody } from '../profile'
import type { StoredMMD } from '../storage'
import type { MMDCatalogue, MMDLoadOutcome, MMDProfileOutcome, MMDRenderer, MMDRendererState } from './interface'

import { errorMessageFrom } from '@moeru/std'
import {
  GazeMode as Gaze,
  RendererMountReadinessState as Readiness,
  RendererPointerPhase,
  RendererPointerSource,
  RendererPointerType,
  ResetScope as Scope,
} from '@proj-airi/stage-renderer-sdk'

import { resolveMotionName, resolveSlotKey } from '../annotations'
import { MMDView } from '../mmd/view'
import { normalizeProfileBody } from '../profile'
import { readViewSettings, watchViewSettings } from '../settings'
import {
  base64ToBytes,
  listMotionRecords,
  readModelBytes,
  readModelRecord,
  readMotionBytes,
  readProfile,
  readProfileBody,
  watchProfileBody,
  writeModelCatalogue,
  writeModelPreview,
} from '../storage'

export interface MMDRendererOptions {
  /** The window's container for this driver. A direct caller has the same one a mount does. */
  services: HostServices
  /** The element the canvas lives in. The renderer measures it and never asks for a size. */
  element: HTMLElement
  /** Readiness changes, from the first `MOUNTING` on. */
  onStateChange?: (state: MMDRendererState) => void
  /** The first frame of a loaded model was presented. */
  onFirstFrame?: () => void
  /** A thumbnail was written for the model just loaded, so any list of models is now stale. */
  onModelListChanged?: () => void
}

export function createMMDRenderer(options: MMDRendererOptions): MMDRenderer {
  const services = options.services
  const store = { storage: services.storage, sharedValue: services.sharedValue }
  const changeHandlers = new Set<(state: MMDRendererState) => void>()

  let readiness: RendererMountReadinessState = Readiness.UNMOUNTED
  let currentModelId: ModelId | undefined
  /** The profile this renderer adopted; `reset(PROFILE)` restores this one. A try-on changes what is drawn, not this. */
  let adoptedProfileId: ModelProfileId | undefined
  /**
   * The catalogue (and Studio annotations) of the model on screen, with the VMD names registered at load, held
   * so a cue name resolves *before* the view (see `../annotations`). Read at load only — vocabulary, not
   * per-frame state; motions added after load answer by their own name without needing an alias rewrite.
   */
  let loadedRecord: StoredMMD | undefined
  let loadedMotionNames: string[] = []
  let unwatchProfile: Unsubscribe | undefined
  let unwatchView: Unsubscribe | undefined
  let disposed = false
  /** Whether a `PLATFORM` pointer event has been seen (P3-D31). */
  let followsPlatform = false
  let resizeObserver: ResizeObserver | undefined

  const view = new MMDView(options.element, {
    onFirstFrame: () => {
      options.onFirstFrame?.()
      void writePreviewIfNeeded()
    },
  })

  function snapshot(): MMDRendererState {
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
   * The skip lives here, not in `writeModelPreview` (P3-D21, same split as live2d and VRM): the storage helper
   * is a plain one-field attach, and the mount is what knows a thumbnail is only worth encoding for a model
   * that lacks one. Portrait framing (512×768) mirrors what the legacy preview rendered; a re-mount must not
   * overwrite a picture someone chose.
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

  async function captureThumbnail(): Promise<string | undefined> {
    const canvas = view.renderer.domElement
    const width = 512
    const height = 768
    let target: HTMLCanvasElement | undefined
    try {
      const sourceWidth = canvas.width
      const sourceHeight = canvas.height
      if (sourceWidth < 1 || sourceHeight < 1)
        return undefined
      const scale = Math.min(width / sourceWidth, height / sourceHeight)
      const drawWidth = Math.max(1, Math.round(sourceWidth * scale))
      const drawHeight = Math.max(1, Math.round(sourceHeight * scale))
      target = document.createElement('canvas')
      target.width = width
      target.height = height
      const targetCtx = target.getContext('2d')
      if (!targetCtx)
        return undefined
      targetCtx.drawImage(canvas, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight)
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
    unwatchProfile = watchProfileBody(store, modelId, profileId, body => view.applyProfile(body))
  }

  async function adoptedBody(): Promise<MMDProfileBody> {
    if (!currentModelId || !adoptedProfileId)
      return normalizeProfileBody({})
    return (await readProfileBody(store, currentModelId, adoptedProfileId)) ?? normalizeProfileBody({})
  }

  // ------------------------------------------------------------------------- the interface members

  async function load(model: { modelId: ModelId, profileId?: ModelProfileId }): Promise<MMDLoadOutcome> {
    moveTo(Readiness.LOADING_MODEL)

    const record = await readModelRecord(services.storage, model.modelId)
    if (!record) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: { code: 'asset-missing', message: `No MMD model \`${model.modelId}\` in this driver's storage` },
      }
    }

    const bytes = await readModelBytes(services.storage, model.modelId)
    if (!bytes) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: { code: 'asset-missing', message: `MMD model \`${model.modelId}\` has no stored bytes` },
      }
    }

    // A named profile that does not exist is the host's §5.6 verdict, not a shrug: refuse before drawing.
    let profileBody: MMDProfileBody | undefined
    if (model.profileId) {
      const profile = await readProfile(services.storage, model.modelId, model.profileId)
      if (!profile) {
        moveTo(Readiness.MODEL_ERROR)
        return {
          ok: false,
          refusal: { code: 'profile-missing', message: `Profile \`${model.profileId}\` does not exist on MMD model \`${model.modelId}\`` },
        }
      }
      profileBody = await readProfileBody(store, model.modelId, model.profileId)
    }

    try {
      await view.load(bytes, record.format)
    }
    catch (error) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: {
          code: 'internal',
          message: errorMessageFrom(error) ?? ('The MMD package could not be parsed'),
        },
      }
    }

    // Stored VMDs register against the fresh rig; a motion key names a VMD as readily as an archive motion.
    // A VMD that fails to compile (camera-only, rig mismatch) must not sink the load — the legacy mount just
    // warned; the panel reports per-motion status instead.
    const motionRecords = await listMotionRecords(services.storage, model.modelId)
    for (const motion of motionRecords) {
      const motionBytes = await readMotionBytes(services.storage, model.modelId, motion.motionId)
      if (!motionBytes)
        continue
      try {
        await view.addMotion(motion.name, motionBytes)
      }
      catch (error) {
        console.warn(`[mmd] motion "${motion.name}" failed to compile:`, error)
      }
    }

    currentModelId = model.modelId
    loadedRecord = record
    loadedMotionNames = motionRecords.map(motion => motion.name)
    adoptedProfileId = model.profileId
    view.applyProfile(profileBody ?? normalizeProfileBody({}))

    // Runtime discovery (caps.runtime): the record learns what this rig actually has the first time it renders.
    const catalogue = describeCatalogue()
    if (await writeModelCatalogue(services.storage, model.modelId, catalogue))
      options.onModelListChanged?.()

    followProfile(model.modelId, model.profileId)
    moveTo(Readiness.MODEL_LOADED)
    return { ok: true }
  }

  function describeCatalogue(): Pick<MMDCatalogue, 'morphs' | 'resolvedSlots' | 'gazeBones'> & { materials: string[] } {
    const described = view.describeExpressions()
    const slotByName = new Map(described.slots.map(entry => [entry.name, entry.slot]))
    return {
      morphs: described.rawMorphs.map(name => ({
        name,
        ...(slotByName.get(name)
          ? {
              slot: slotByName.get(name),
            }
          : {}),
      })),
      resolvedSlots: described.slots.map(entry => entry.slot),
      gazeBones: view.boneNames().filter(name => name === '頭' || name === '両目' || name === '左目' || name === '右目'),
      materials: view.listMaterials().map(material => material.name),
    }
  }

  async function applyProfile(profileId: ModelProfileId, opts?: { adopt?: boolean }): Promise<MMDProfileOutcome> {
    if (!currentModelId)
      return 'missing'
    const body = await readProfileBody(store, currentModelId, profileId)
    if (body === undefined)
      return 'missing'
    if (opts?.adopt !== false) {
      adoptedProfileId = profileId
      followProfile(currentModelId, profileId)
    }
    view.applyProfile(body)
    notify()
    return 'applied'
  }

  const GAZE_MODES: Partial<Record<GazeMode, 'none' | 'pointer' | 'camera' | 'target'>> = {
    [Gaze.NONE]: 'none',
    [Gaze.POINTER]: 'pointer',
    [Gaze.CAMERA]: 'camera',
    [Gaze.TARGET]: 'target',
    // POINT_OF_INTEREST names a place inside the model; the POI vocabulary ships with hit areas, deferred.
  }

  function setGazeMode(mode: GazeMode, point?: RendererMountPoint): boolean {
    const mapped = GAZE_MODES[mode]
    if (!mapped)
      return false
    return view.setGaze(mapped, point)
  }

  async function reset(scope: ResetScope): Promise<boolean> {
    switch (scope) {
      case Scope.EXPRESSION:
        view.rest()
        return true
      case Scope.MOTION:
        view.stopMotion()
        return true
      case Scope.GAZE:
        view.clearGazeOverride()
        return true
      case Scope.VIEW:
      case Scope.TRANSFORM:
        // Both mean "back to where the renderer keeps it", and the adopted body owns exactly those numbers.
        view.applyProfile(await adoptedBody())
        return true
      case Scope.PROFILE: {
        if (!currentModelId || !adoptedProfileId)
          return false
        view.applyProfile(await adoptedBody())
        return true
      }
      case Scope.ALL: {
        view.stopMotion()
        view.clearGazeOverride()
        view.applyProfile(currentModelId && adoptedProfileId
          ? await adoptedBody()
          : normalizeProfileBody({}))
        return true
      }
      case Scope.CAPTION:
      case Scope.EFFECT:
      default:
        // The MMD driver declares no caption surface and no effect families; `false` keeps the honesty if a
        // caller bypasses the cue layer.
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
    view.applySettings(settings)
    unwatchView = watchViewSettings(store, next => view.applySettings(next))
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
    view.dispose()
    loadedRecord = undefined
    loadedMotionNames = []
    moveTo(Readiness.UNMOUNTED)
  }

  return {
    state: snapshot,
    load,
    // Names are the driver's vocabulary first, the rig's own second: a Studio alias resolves back to the
    // slot or VMD name, a known name passes through, and an unknown one fails exactly as the view already
    // failed it (`../annotations`).
    applyExpression: (key, opts) => {
      const name = loadedRecord
        ? resolveSlotKey(loadedRecord, key)
        : key
      return Promise.resolve(view.emote(name, { intensity: opts?.intensity, holdMs: opts?.holdMs }))
    },
    applySpeechMouth: (mouthOpen, viseme) => {
      view.setSpeechMouthOpen(mouthOpen, viseme)
    },
    playMotion: (key, repeat) => {
      const name = loadedRecord
        ? resolveMotionName(loadedRecord, loadedMotionNames, key)
        : key
      return view.playMotion(name, repeat !== undefined && repeat !== 1).finished
    },
    applyProfile,
    setGaze: setGazeMode,
    reset,
    capture,
    occupiesPoint: point => view.occupiesPoint(point),
    hitTest: () => null,
    stopAll: () => view.stopMotion(),
    setVisible: visible => view.setVisible(visible),
    setPaused: paused => view.setPaused(paused),
    applyPointer,
    setPointerAt,
    addMotion: (name, bytes) => view.addMotion(name, bytes),
    removeMotion: name => view.removeMotion(name),
    catalogue: () => ({
      ...describeCatalogue(),
      // NOTICE: the duration read is hoisted, not repeated inside a conditional spread — the second
      // `motionDurationMs()` call re-parses nothing but defeated the bracket balance when this line was one
      // expression, and the union it returns types cleanly as `durationMs?: number` absent-vs-present.
      motions: view.motionNames().map((name) => {
        const durationMs = view.motionDurationMs(name)
        return durationMs === undefined
          ? { name }
          : { name, durationMs }
      }),
    }),
    materials: () => view.listMaterials(),
    dispose,
    onChange: (handler) => {
      changeHandlers.add(handler)
      return () => changeHandlers.delete(handler)
    },
  }
}

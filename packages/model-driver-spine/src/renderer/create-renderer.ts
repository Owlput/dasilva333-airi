/**
 * The Spine renderer: one view, one model, and every piece of driver wiring a consumer needs around it.
 *
 * The concrete half of `SpineRenderer` (see `./interface`). Same contract as the MMD factory: which storage
 * keys a model and its profiles come from, how live edits reach the view, how the discovered catalogue is
 * written back once, and how a thumbnail is captured. Nothing here imports `session.ts`, and nothing here
 * touches a spine-webgl module — that world lives entirely behind `spine/view.ts`.
 */
import type {
  HostServices,
  ModelId,
  ModelProfileId,
  RendererMountReadinessState,
  ResetScope,
  Unsubscribe,
} from '@proj-airi/stage-renderer-sdk'

import type { SpineProfileBody } from '../profile'
import type { StoredSpine } from '../storage'
import type { SpineCatalogue, SpineLoadOutcome, SpineProfileOutcome, SpineRenderer, SpineRendererState } from './interface'

import {
  RendererMountReadinessState as Readiness,
  ResetScope as Scope,
} from '@proj-airi/stage-renderer-sdk'

import { resolveEmotionKey, resolveMotionName } from '../annotations'
import { normalizeProfileBody } from '../profile'
import { readViewSettings, watchViewSettings } from '../settings'
import { SpineView } from '../spine/view'
import {
  base64ToBytes,
  readModelBytes,
  readModelRecord,
  readProfile,
  readProfileBody,
  watchProfileBody,
  writeModelCatalogue,
  writeModelPreview,
} from '../storage'

export interface SpineRendererOptions {
  /** The window's container for this driver. A direct caller has the same one a mount does. */
  services: HostServices
  /** The element the canvas lives in. The renderer measures it and never asks for a size. */
  element: HTMLElement
  /** Readiness changes, from the first `MOUNTING` on. */
  onStateChange?: (state: SpineRendererState) => void
  /** The first frame of a loaded model was presented. */
  onFirstFrame?: () => void
  /** A thumbnail was written for the model just loaded, so any list of models is now stale. */
  onModelListChanged?: () => void
}

export function createSpineRenderer(options: SpineRendererOptions): SpineRenderer {
  const services = options.services
  const store = { storage: services.storage, sharedValue: services.sharedValue }
  const changeHandlers = new Set<(state: SpineRendererState) => void>()

  let readiness: RendererMountReadinessState = Readiness.UNMOUNTED
  let currentModelId: ModelId | undefined
  /** The profile this renderer adopted; `reset(PROFILE)` restores this one. A try-on changes what is drawn, not this. */
  let adoptedProfileId: ModelProfileId | undefined
  /** The archive of the model currently on screen, so a variant switch reloads without a storage round-trip. */
  let loadedBytes: Uint8Array | undefined
  /**
   * The catalogue (and Studio annotations) of the model on screen, held so a cue name resolves *before* the view
   * (see `../annotations`). Read at load and variant switch only — vocabulary, not per-frame state.
   */
  let loadedRecord: StoredSpine | undefined
  let unwatchProfile: Unsubscribe | undefined
  let unwatchView: Unsubscribe | undefined
  let resizeObserver: ResizeObserver | undefined
  let disposed = false

  const view = new SpineView(options.element, {
    onFirstFrame: () => {
      options.onFirstFrame?.()
      void writePreviewIfNeeded()
    },
  })

  function snapshot(): SpineRendererState {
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
   * The skip lives here, not in `writeModelPreview` (P3-D21, like the other drivers): a re-mount must not
   * overwrite a picture someone chose. The encoding is the **live canvas** (the decision the MMD round
   * recorded and Spine keeps): porting the legacy offscreen 512×768 preview pipeline would mean a second
   * WebGL context and a second runtime instance per model — the live canvas already has both, and the row
   * only needs a look.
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
    const canvas = view.canvas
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
    unwatchProfile = watchProfileBody(store, modelId, profileId, body => void applyProfileBody(body))
  }

  async function adoptedBody(): Promise<SpineProfileBody> {
    if (!currentModelId || !adoptedProfileId)
      return normalizeProfileBody({})
    return (await readProfileBody(store, currentModelId, adoptedProfileId)) ?? normalizeProfileBody({})
  }

  /**
   * Apply a body, handling the one member that is not a live edit: a **variant** change reloads the runtime
   * (a different skeleton), everything else is transform/skin/track state the live instance applies.
   */
  async function applyProfileBody(body: SpineProfileBody): Promise<void> {
    if (body.variant !== undefined && body.variant !== view.currentVariant()) {
      if (loadedBytes) {
        const record = currentModelId
          ? await readModelRecord(services.storage, currentModelId)
          : undefined
        if (record) {
          try {
            await view.load(loadedBytes, record, body.variant)
          }
          catch {
            // A variant that no longer parses leaves the previous render up; the panel's skin list refreshes
            // from the catalogue the failed load already declined to write.
          }
        }
      }
      view.applyProfile(body)
      return
    }
    view.applyProfile(body)
  }

  // ------------------------------------------------------------------------- the interface members

  async function load(model: { modelId: ModelId, profileId?: ModelProfileId }): Promise<SpineLoadOutcome> {
    moveTo(Readiness.LOADING_MODEL)

    const record = await readModelRecord(services.storage, model.modelId)
    if (!record) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: { code: 'asset-missing', message: `No Spine model \`${model.modelId}\` in this driver's storage` },
      }
    }

    const bytes = await readModelBytes(services.storage, model.modelId)
    if (!bytes) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: { code: 'asset-missing', message: `Spine model \`${model.modelId}\` has no stored bytes` },
      }
    }

    // A named profile that does not exist is the host's §5.6 verdict, not a shrug: refuse before drawing.
    let profileBody: SpineProfileBody | undefined
    if (model.profileId) {
      const profile = await readProfile(services.storage, model.modelId, model.profileId)
      if (!profile) {
        moveTo(Readiness.MODEL_ERROR)
        return {
          ok: false,
          refusal: { code: 'profile-missing', message: `Profile \`${model.profileId}\` does not exist on Spine model \`${model.modelId}\`` },
        }
      }
      profileBody = await readProfileBody(store, model.modelId, model.profileId)
    }

    try {
      await view.load(bytes, record, profileBody?.variant)
    }
    catch (error) {
      moveTo(Readiness.MODEL_ERROR)
      return {
        ok: false,
        refusal: {
          code: 'internal',
          message: error instanceof Error
            ? error.message
            : 'The Spine archive could not be parsed',
        },
      }
    }

    currentModelId = model.modelId
    loadedBytes = bytes
    loadedRecord = record
    adoptedProfileId = model.profileId
    view.applyProfile(profileBody ?? normalizeProfileBody({}))

    // Runtime discovery (CapabilityDiscoveryMode.RUNTIME): the record learns what this skeleton has the first
    // time it renders.
    const catalogue = runtimeCatalogue()
    if (await writeModelCatalogue(services.storage, model.modelId, catalogue))
      options.onModelListChanged?.()

    followProfile(model.modelId, model.profileId)
    moveTo(Readiness.MODEL_LOADED)
    return { ok: true }
  }

  function runtimeCatalogue(): Pick<SpineCatalogue, 'animations' | 'skins' | 'resolvedEmotions'> {
    return {
      animations: view.animationEntries(),
      skins: view.skinNames(),
      resolvedEmotions: view.resolvedEmotions(),
    }
  }

  async function applyProfile(profileId: ModelProfileId, opts?: { adopt?: boolean }): Promise<SpineProfileOutcome> {
    if (!currentModelId)
      return 'missing'
    const body = await readProfileBody(store, currentModelId, profileId)
    if (body === undefined)
      return 'missing'
    if (opts?.adopt !== false) {
      adoptedProfileId = profileId
      followProfile(currentModelId, profileId)
    }
    await applyProfileBody(body)
    notify()
    return 'applied'
  }

  async function reset(scope: ResetScope): Promise<boolean> {
    switch (scope) {
      case Scope.EXPRESSION:
        view.rest()
        return true
      case Scope.MOTION:
        view.stopMotion()
        return true
      case Scope.VIEW:
      case Scope.TRANSFORM:
        // Both mean "back to where the adopted profile keeps it".
        await applyProfileBody(await adoptedBody())
        return true
      case Scope.PROFILE: {
        if (!currentModelId || !adoptedProfileId)
          return false
        await applyProfileBody(await adoptedBody())
        return true
      }
      case Scope.ALL: {
        view.stopMotion()
        await applyProfileBody(currentModelId && adoptedProfileId
          ? await adoptedBody()
          : normalizeProfileBody({}))
        return true
      }
      case Scope.GAZE:
      case Scope.CAPTION:
      case Scope.EFFECT:
      default:
        // The Spine driver declares no gaze, caption, or effect vocabulary; `false` keeps the honesty if a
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
    loadedBytes = undefined
    loadedRecord = undefined
    moveTo(Readiness.UNMOUNTED)
  }

  return {
    state: snapshot,
    load,
    // Names are the driver's vocabulary first, the skeleton's own second: a Studio alias resolves back to the
    // emotion key or animation name, a known name passes through, and an unknown one fails exactly as the view
    // already failed it (`../annotations`).
    applyExpression: (key, opts) => {
      const name = loadedRecord
        ? resolveEmotionKey(loadedRecord, key)
        : key
      return Promise.resolve(view.emote(name, { intensity: opts?.intensity, holdMs: opts?.holdMs }))
    },
    playMotion: (key, repeat) => {
      const name = loadedRecord
        ? resolveMotionName(loadedRecord, key)
        : key
      return view.playMotion(name, repeat !== undefined && repeat !== 1).finished
    },
    applyProfile,
    reset,
    capture,
    occupiesPoint: point => view.occupiesPoint(point),
    hitTest: () => null,
    stopAll: () => view.stopMotion(),
    setVisible: visible => view.setVisible(visible),
    setPaused: paused => view.setPaused(paused),
    setSkin: name => Promise.resolve(view.setSkin(name)),
    // A variant switch is a reload of the same bytes under another skeleton (the interface's own wording).
    // The renderer owns the archive bytes and the record, so the reload lives here, not in the view; the
    // adopted body is re-applied afterwards exactly like `applyProfileBody`'s variant branch, and the
    // catalogue is written back because a sibling skeleton can carry different animations and skins.
    setVariant: async (name) => {
      if (!loadedBytes || !currentModelId || !view.variantNames().includes(name))
        return false
      if (view.currentVariant() === name)
        return true
      const record = await readModelRecord(services.storage, currentModelId)
      if (!record)
        return false
      try {
        await view.load(loadedBytes, record, name)
      }
      catch {
        return false
      }
      loadedRecord = record
      view.applyProfile(await adoptedBody())
      if (await writeModelCatalogue(services.storage, currentModelId, runtimeCatalogue()))
        options.onModelListChanged?.()
      return true
    },
    catalogue: () => ({
      animations: view.animationEntries(),
      skins: view.skinNames(),
      variants: view.variantNames(),
      resolvedEmotions: view.resolvedEmotions(),
      ...(view.spineVersion() !== undefined
        ? {
            spineVersion: view.spineVersion(),
          }
        : {}),
      ...(view.model0Facts() !== undefined
        ? {
            model0: view.model0Facts(),
          }
        : {}),
    }),
    dispose,
    onChange: (handler) => {
      changeHandlers.add(handler)
      return () => changeHandlers.delete(handler)
    },
  }
}

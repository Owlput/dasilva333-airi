/**
 * The Live2D renderer: one view, one model, and every piece of driver wiring a consumer needs around it.
 *
 * This is the concrete half of `Live2DRenderer` (see `./interface`). It exists so the driver has exactly one place that
 * knows how to *make* a renderer: which storage keys a model and a profile come from, how a live appearance edit and a
 * live view setting reach the view, how a thumbnail is written once, and where the theme's shadow colour comes from.
 *
 * Two kinds of caller create one, and neither path knows about the other:
 *
 *   - `mount/Live2DMount.vue`, which forwards the host's cues through `applyCueEnvelope` and reports readiness;
 *   - direct control, which owns its own element and calls the members on `Live2DRenderer` — no mount id, no readiness
 *     report, no registry or manager involvement.
 *
 * The object it returns also implements `Live2DAuthoring` (the L-HACK panel's verbs: the deck, the swap, the drawables
 * and parts it can hide, and the parameter deck it can read). One object, because there is one view; two interfaces, so a
 * cue layer cannot swap a texture and an editor cannot play a motion.
 *
 * Nothing here imports `session.ts`: a renderer is handed its `HostServices` and never reaches for the window's
 * singleton. The one thing it cannot derive — that writing a thumbnail makes some list stale — is a callback.
 */
import type {
  HostServices,
  ModelId,
  ModelProfileId,
  RendererMountHitAreaChange,
  RendererMountPoint,
  RendererMountReadinessState,
  RendererPointerEvent,
  Unsubscribe,
} from '@proj-airi/stage-renderer-sdk'

import type { Live2DMotionPolicy } from '../motion'
import type { StoredLive2DModel } from '../storage'
import type { Live2DAuthoring, Live2DCapture, Live2DLoadOutcome, Live2DProfileOutcome, Live2DRenderer, Live2DRendererState } from './interface'

import {
  RendererMountReadinessState as Readiness,
  RendererPointerPhase,
  RendererPointerSource,
  RendererPointerType,
  ResetScope,
} from '@proj-airi/stage-renderer-sdk'

import { resolveExpressionKey, resolveMotionKey } from '../annotations'
import { atlasEdits, recordAtlasEdit } from '../authoring/edits'
import { Live2DView } from '../live2d/view'
import { isMotionAudioAudible, modelMotionKey, readModelMotionPolicy, watchModelMotionPolicy } from '../motion'
import { modelParametersKey, readModelParameters, readViewSettings, VIEW_SETTINGS_KEY, watchModelParameters, watchViewSettings } from '../settings'
import { profileBodyLiveKey, readModelBytes, readModelRecord, readProfileBody, watchProfileBody, writeModelPreview } from '../storage'

export interface Live2DRendererOptions {
  /** The window's container for this driver. A direct caller has the same one a mount does. */
  services: HostServices
  /** The element the canvas lives in. The renderer measures it and never asks for a size. */
  element: HTMLElement
  /**
   * Readiness and model changes, from the first `MOUNTING` on.
   *
   * An option as well as `onChange` because the first transitions happen *during* construction: a consumer that
   * subscribed afterwards would never see `MOUNTING`, and a consumer that needs to report the failure of a renderer
   * that never existed has nothing else to report it through.
   */
  onStateChange?: (state: Live2DRendererState) => void
  /** The first frame was presented. */
  onFirstFrame?: () => void
  /** Edge-triggered, never a stream: only a change of hit area is reported. */
  onHitAreaChange?: (change: RendererMountHitAreaChange) => void
  /** A thumbnail was written for the model just loaded, so any list of models is now stale. */
  onModelListChanged?: () => void
}

export function createLive2DRenderer(options: Live2DRendererOptions): Live2DRenderer & Live2DAuthoring {
  const services = options.services
  const changeHandlers = new Set<(state: Live2DRendererState) => void>()

  let readiness: RendererMountReadinessState = Readiness.UNMOUNTED
  let view: Live2DView | undefined
  /** The model on screen. Only set once a load has parsed it. */
  let currentModelId: ModelId | undefined
  /**
   * The catalogue of the model on screen, annotations included.
   *
   * Held so a cue name can be resolved *before* it reaches the view: a Studio alias (`callName`) maps back to the
   * raw key the live model understands, while the key itself keeps working verbatim (`../annotations`). The record
   * is only read at load, so a rename republishes at the next load — aliases are vocabulary, not per-frame state.
   */
  let loadedRecord: StoredLive2DModel | undefined
  /** The profile this renderer adopted; `reset(PROFILE)` restores this one. */
  let currentProfileId: ModelProfileId | undefined
  let unwatchProfile: Unsubscribe | undefined
  let unwatchViewSettings: Unsubscribe | undefined
  let unwatchParameters: Unsubscribe | undefined
  let unwatchMotion: Unsubscribe | undefined
  let unwatchTheme: Unsubscribe | undefined
  /**
   * Whether a motion's own audio belongs in this window.
   *
   * One model is drawn in several windows at once; a settings preview beside the stage would echo every motion's sound
   * (the legacy renderer's bug). The window kind is fixed for the life of the instance, so this is read once.
   */
  const motionAudioAudible = isMotionAudioAudible(services.runtime?.windowKind)
  /**
   * Whether this renderer has heard a platform-cursor position (P3-D31).
   *
   * One cursor can be measured twice — by the host's element events and by the platform — and the two disagree by the
   * window frame. Once the platform has a position, it is the one to follow: it is the measurement that keeps
   * answering outside the window, and steering by both would move the head twice per frame by the difference.
   */
  let followsPlatform = false
  let lastArea: string | null = null

  function snapshot(): Live2DRendererState {
    return {
      readiness,
      ...(currentModelId
        ? { modelId: currentModelId }
        : {}),
      ...(currentProfileId
        ? { profileId: currentProfileId }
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
    readiness = next
    notify()
  }

  /** Enter or leave one hit area, edge-triggered. */
  function setHitArea(area: string | null): void {
    if (area === lastArea)
      return
    if (lastArea)
      options.onHitAreaChange?.({ areaId: lastArea, entered: false })
    if (area)
      options.onHitAreaChange?.({ areaId: area, entered: true })
    lastArea = area
  }

  /**
   * Put one stored body on the view, and keep following it when it is adopted.
   *
   * The seed is live-first (`readProfileBody`): a renderer that starts while a panel is dragging begins from what the
   * drag produced, and the subscription then carries every later frame. `adopt: false` is a try-on — the look is
   * applied, the saved profile is left alone, so a reset still restores it.
   */
  async function applyProfile(profileId: ModelProfileId, profileOptions: { adopt?: boolean } = {}): Promise<Live2DProfileOutcome> {
    const renderer = view
    const showing = currentModelId
    if (!renderer || !showing)
      return 'missing'

    const body = await readProfileBody(services, showing, profileId)
    renderer.applyProfile(body)
    // A named profile this model does not have draws the default look and is reported as missing, and nothing is
    // adopted: a later `reset(PROFILE)` must not put a profile that does not exist back on the view.
    if (body === undefined)
      return 'missing'

    if (profileOptions.adopt ?? true) {
      currentProfileId = profileId
      // One live channel, from whichever window is dragging: a slider becomes visible without a cue per pixel and
      // without either side knowing about the other.
      unwatchProfile?.()
      unwatchProfile = watchProfileBody(services, showing, profileId, (value) => {
        if (currentProfileId === profileId)
          view?.applyProfile(value)
      })
      // Hydrate from any window still holding a draft: the subscription is live, and the request only asks holders to
      // retransmit what they already have (P3-D27).
      services.sharedValue.sync(profileBodyLiveKey(showing, profileId))
    }
    return 'applied'
  }

  /** Stop following a profile, and forget which one this renderer adopted. */
  function releaseProfile(): void {
    unwatchProfile?.()
    unwatchProfile = undefined
    currentProfileId = undefined
  }

  /**
   * Point this renderer at the driver's own settings.
   *
   * Read once, then followed: a panel in any window publishes a live value and this renderer applies it, without
   * either side knowing about the other. The theme is a service rather than storage (the host owns the accent), so it
   * arrives through `onChange` instead of a watch.
   */
  async function bindSettings(): Promise<void> {
    const renderer = view
    if (!renderer)
      return

    renderer.setTheme({ accentHue: services.theme.accentHue, isDark: services.theme.isDark })
    renderer.applyViewSettings(await readViewSettings(services))

    unwatchViewSettings?.()
    unwatchViewSettings = watchViewSettings(services, value => view?.applyViewSettings(value))
    // A window that was not listening when the knob moved holds the record, not the drag; one request repairs that.
    services.sharedValue.sync(VIEW_SETTINGS_KEY)

    unwatchTheme?.()
    unwatchTheme = services.theme.onChange(() => {
      view?.setTheme({ accentHue: services.theme.accentHue, isDark: services.theme.isDark })
    })
  }

  /**
   * Follow one model's pinned parameters.
   *
   * Per model, so it is re-pointed on every load rather than at creation: the parameters a user tuned for the last
   * model are not the ones this one understands, and leaving the old subscription live would keep writing them.
   */
  async function bindParameters(modelId: ModelId): Promise<void> {
    view?.applyParameterOverrides(await readModelParameters(services, modelId))
    unwatchParameters?.()
    unwatchParameters = watchModelParameters(services, modelId, value => view?.applyParameterOverrides(value))
    services.sharedValue.sync(modelParametersKey(modelId))
  }

  /**
   * Follow the motion policy of the model being shown.
   *
   * Per model, like the pinned parameters, and re-pointed on every load for the same reason: the rotation a user chose
   * for one model names motions another one does not have. The window's own silence is folded in here rather than in the
   * policy, because it is a fact about *this* window and not about the model: the stored record keeps the user's intent.
   */
  async function bindMotionPolicy(modelId: ModelId): Promise<void> {
    const apply = (policy: Live2DMotionPolicy) => {
      view?.applyMotionPolicy({ ...policy, sound: policy.sound && motionAudioAudible })
    }
    apply(await readModelMotionPolicy(services, modelId))
    unwatchMotion?.()
    unwatchMotion = watchModelMotionPolicy(services, modelId, apply)
    // A window that was not listening when the policy changed holds the record; one request repairs that.
    services.sharedValue.sync(modelMotionKey(modelId))
  }

  function releaseSettings(): void {
    unwatchViewSettings?.()
    unwatchViewSettings = undefined
    unwatchParameters?.()
    unwatchParameters = undefined
    unwatchMotion?.()
    unwatchMotion = undefined
    unwatchTheme?.()
    unwatchTheme = undefined
  }

  /**
   * Fill in this model's thumbnail once, from the renderer that drew it (D-8).
   *
   * Fire-and-forget: a load must not wait on an encode, and a preview is cosmetic. Written only when the record has
   * none, so a second renderer of the same model costs nothing; a failure leaves the row without one and a later
   * renderer tries again.
   */
  async function ensurePreview(modelId: ModelId, renderer: Live2DView): Promise<void> {
    const record = await readModelRecord(services.storage, modelId)
    if (!record || record.preview)
      return

    const preview = await renderer.capturePreview()
    if (!preview)
      return

    if (await writeModelPreview(services.storage, modelId, preview))
      options.onModelListChanged?.()
  }

  /** One point in this renderer's own box, and the hit area under it. */
  function setPointerAt(point?: RendererMountPoint): void {
    const current = view
    if (!current)
      return
    current.setPointer(point)
    setHitArea(point
      ? current.hitTest(point)?.areaId ?? null
      : null)
  }

  const renderer: Live2DRenderer & Live2DAuthoring = {
    state: snapshot,

    async load(model): Promise<Live2DLoadOutcome> {
      const current = view
      if (!current) {
        return {
          ok: false,
          refusal: { code: 'internal', message: 'The Live2D view is not running' },
        }
      }

      const bytes = await readModelBytes(services.storage, model.modelId)
      if (!bytes) {
        moveTo(Readiness.MODEL_ERROR)
        return {
          ok: false,
          refusal: { code: 'asset-missing', message: `No Live2D model \`${model.modelId}\` in this driver's storage` },
        }
      }

      moveTo(Readiness.LOADING_MODEL)
      try {
        await current.load(bytes, `${model.modelId}.zip`)
      }
      catch (error) {
        currentModelId = undefined
        loadedRecord = undefined
        moveTo(Readiness.MODEL_ERROR)
        return {
          ok: false,
          refusal: { code: 'internal', message: `Could not load the Live2D model: ${error instanceof Error
            ? error.message
            : String(error)}` },
        }
      }

      currentModelId = model.modelId
      loadedRecord = await readModelRecord(services.storage, model.modelId)
      releaseProfile()

      // A re-parse put the archive's own textures back, and the staged edits are the picture the user is looking at, so
      // they are re-applied rather than silently dropped: the export list must not describe something no longer on
      // screen. A staged payload that no longer decodes is refused by `replaceAtlas`, and that is not a load failure —
      // the model itself loaded fine, and one unreadable texture is not a reason to refuse the character.
      for (const [index, dataUrl] of atlasEdits(model.modelId)) {
        try {
          await current.replaceAtlas(index, dataUrl)
        }
        catch (error) {
          console.error('[live2d] a staged atlas edit could not be re-applied', error)
        }
      }

      // Appearance arrives with the load: a profile is what this renderer should look like, and no profile named at
      // all is the default look rather than a refusal. A named profile this model does not have is a refusal — the
      // binding's three ids disagree, which is §5.6 row 7 and the host's verdict to render (P3-D34). Silently drawing
      // the default look instead would make a broken binding look like a valid one.
      if (model.profileId) {
        if (await applyProfile(model.profileId) === 'missing') {
          releaseProfile()
          moveTo(Readiness.MODEL_ERROR)
          return {
            ok: false,
            refusal: { code: 'profile-missing', message: `No Live2D profile \`${model.profileId}\` for model \`${model.modelId}\`` },
          }
        }
      }
      else {
        current.applyProfile(undefined)
      }

      moveTo(Readiness.MODEL_LOADED)
      // Settings are per model where they are per model: the overrides and the motion policy follow the load, the view
      // knobs do not.
      void bindParameters(model.modelId).catch(() => {})
      void bindMotionPolicy(model.modelId).catch(() => {})
      // A thumbnail is cosmetic and must never delay the load, so it is generated after the move.
      void ensurePreview(model.modelId, current).catch(() => {})
      return { ok: true }
    },

    applyExpression: async (key, options) => {
      // A name is the driver's vocabulary first, the model's own second: an alias resolves to its key, a key
      // passes through untouched, and an unknown name fails the way the view already fails it.
      const name = loadedRecord
        ? resolveExpressionKey(loadedRecord, key)
        : key
      return view?.setExpression(name, options) ?? false
    },

    playMotion: async (key, repeat) => {
      const current = view
      if (!current)
        throw new Error('No model is loaded')
      const name = loadedRecord
        ? resolveMotionKey(loadedRecord, key)
        : key
      return current.playMotion(name, repeat)
    },

    applyProfile,

    setGaze: (mode, point) => view?.setGaze(mode, point) ?? false,

    setCaption: (text) => {
      view?.setCaption(text)
    },

    async reset(scope) {
      const current = view
      if (!current)
        return false

      // A profile lives in driver storage, not in the renderer, so the view cannot reset it: putting the saved body
      // back is the reset, and it is what ends a try-on.
      if (scope === ResetScope.PROFILE) {
        if (!currentModelId || !currentProfileId)
          return false
        await applyProfile(currentProfileId)
        return true
      }

      const applied = current.reset(scope)
      // `ALL` means "the saved state", and a profile's resting expression is part of it.
      if (applied && scope === ResetScope.ALL && currentModelId && currentProfileId)
        await applyProfile(currentProfileId)
      return applied
    },

    capture: async (): Promise<Live2DCapture | null> => view?.capture() ?? null,

    occupiesPoint: (point: RendererMountPoint) => view?.occupiesPoint(point) ?? false,

    hitTest: (point: RendererMountPoint) => view?.hitTest(point) ?? null,

    stopAll: () => view?.stopAll(),

    setVisible: (visible) => {
      view?.setVisible(visible)
    },

    setPaused: (paused) => {
      view?.setPaused(paused)
    },

    applyPointer(event: RendererPointerEvent) {
      const current = view
      if (!current)
        return

      const fromPlatform = event.source === RendererPointerSource.PLATFORM
      if (fromPlatform)
        followsPlatform = true
      else if (followsPlatform && event.pointerType === RendererPointerType.MOUSE)
        return

      if (event.phase === RendererPointerPhase.LEAVE || event.phase === RendererPointerPhase.CANCEL) {
        setPointerAt(undefined)
        return
      }

      setPointerAt(event.point)
    },

    setPointerAt,

    atlases: () => view?.atlases() ?? [],

    async replaceAtlas(index, url) {
      const current = view
      const showing = currentModelId
      if (!current || !showing)
        return false
      if (!await current.replaceAtlas(index, url))
        return false
      // Staged here rather than by the panel: a swap that succeeded is the event that makes the edit true, and a caller
      // that forgot to record one would export an archive missing the change it just showed on screen.
      recordAtlasEdit(showing, index, url)
      return true
    },

    drawables: () => view?.drawables() ?? [],

    setDrawableHidden: (id, hidden) => view?.setDrawableHidden(id, hidden) ?? false,

    parts: () => view?.parts() ?? [],

    setPartHidden: (id, hidden) => view?.setPartHidden(id, hidden) ?? false,

    parameters: () => view?.parameters() ?? [],

    dispose() {
      releaseSettings()
      releaseProfile()
      currentModelId = undefined
      loadedRecord = undefined
      view?.destroy()
      view = undefined
      lastArea = null
      followsPlatform = false
      moveTo(Readiness.UNMOUNTED)
      changeHandlers.clear()
    },

    onChange(handler) {
      changeHandlers.add(handler)
      return () => {
        changeHandlers.delete(handler)
      }
    },
  }

  // The canvas goes in the caller's element, sized from it: there is no size prop and no second owner of the box.
  moveTo(Readiness.MOUNTING)
  try {
    const created = new Live2DView(options.element, {
      onFirstFrame: () => options.onFirstFrame?.(),
      onHitAreaChange: change => options.onHitAreaChange?.(change),
    })
    view = created
    created.start()
    created.setVisible(true)
    created.setPaused(false)
  }
  catch (error) {
    view = undefined
    moveTo(Readiness.MOUNT_ERROR)
    throw error
  }

  void bindSettings().catch(() => {})
  moveTo(Readiness.READY_FOR_MODEL)

  return renderer
}

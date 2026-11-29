<script setup lang="ts">
/**
 * One Live2D mount (RFC 0002 §8, plan §6.3).
 *
 * The host mounts this component inside the box it owns and then does only two things: sends cues, and asks the
 * declared queries. Everything visible — the canvas, the model, the caption, the gaze — is this component's, and
 * two mounts of this driver share nothing (plan D-1: the legacy singleton must not reappear here).
 *
 * Cues arrive through `cues.handle`, *not* through a prop: the host addresses the window's provider entry, that
 * entry forwards the envelope to the mounts it registered, and this component answers with one `CueAck` per send.
 * Readiness is reported as the component's own claim (`state-change`), and the host starts the load only when it
 * hears `ready-for-model`.
 */
import type {
  ContractFailure,
  ContractResult,
  CueAck,
  CueEnvelope,
  CueOutcome,
  CueResult,
  CueSink,
  HostStorageInterface,
  ModelId,
  ModelProfileId,
  RendererMountDisposeStrategy,
  RendererMountHitArea,
  RendererMountHitAreaChange,
  RendererMountInteractionMode,
  RendererMountPoint,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
  RendererPointerEvent,
  RendererQualityHint,

  Unsubscribe,
} from '@proj-airi/stage-renderer-sdk'

import type { Live2DMountBinding } from '../session'

import {
  ContractFailureCode,
  CueKind,
  CueRejection,
  RendererMountReadinessState as Readiness,
  RendererPointerPhase,
  RendererPointerSource,
  RendererPointerType,
  ResetScope,
} from '@proj-airi/stage-renderer-sdk'
import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

import { parseLive2DActToken } from '../act'
import { Live2DView } from '../live2d/view'
import { LIVE2D_DRIVER_ID } from '../manifest'
import { live2dSession } from '../session'
import { modelParametersKey, readModelParameters, readViewSettings, VIEW_SETTINGS_KEY, watchModelParameters, watchViewSettings } from '../settings'
import { profileBodyLiveKey, readModelBytes, readModelRecord, readProfileBody, watchProfileBody, writeModelPreview } from '../storage'

const props = defineProps<{
  modelDriverId?: string
  mountId: string
  characterId?: string
  purpose: RendererMountPurpose
  surface: RendererMountSurfaceKind
  paused: boolean
  visible: boolean
  reducedMotion?: boolean
  qualityHint?: RendererQualityHint
  interactionMode?: RendererMountInteractionMode
}>()

const emit = defineEmits<{
  (event: 'state-change', state: RendererMountReadinessState): void
  (event: 'first-frame'): void
  (event: 'context-change', valid: boolean): void
  (event: 'disposed'): void
  (event: 'error', failure: ContractFailure): void
  (event: 'hit-area-change', change: RendererMountHitAreaChange): void
  (event: 'animation-finished', nonce: number): void
  (event: 'cue-rejected', payload: { nonce: number, index: number, kind: CueKind, reason: CueRejection }): void
}>()

const root = ref<HTMLElement>()
const view = shallowRef<Live2DView>()

let readiness: RendererMountReadinessState = Readiness.UNMOUNTED
let loaded = false
let pointerSubscription: (() => void) | undefined
let lastArea: string | null = null
/**
 * Whether this mount has heard a platform-cursor position (P3-D31).
 *
 * One cursor can be measured twice — by this element's own events and by the platform — and the two disagree by the
 * window frame. Once the platform has a position, it is the one this mount follows: it is the measurement that keeps
 * answering outside the window, and steering by both would move the head twice per frame by the difference.
 */
let followsPlatform = false
/** Which model and profile this mount shows, so a profile cue can be resolved without repeating a model id. */
let currentModelId: ModelId | undefined
let currentProfileId: ModelProfileId | undefined
let unwatchProfile: Unsubscribe | undefined
/** The three subscriptions the driver's own settings ride on: view knobs, this model's parameters, and the theme. */
let unwatchViewSettings: Unsubscribe | undefined
let unwatchParameters: Unsubscribe | undefined
let unwatchTheme: Unsubscribe | undefined

function moveTo(next: RendererMountReadinessState): void {
  readiness = next
  emit('state-change', next)
}

function failLoad(code: ContractFailureCode, message: string): { ok: false, error: ContractFailure } {
  const failure: ContractFailure = { code, message }
  emit('error', failure)
  return { ok: false, error: failure }
}

function resolved(kind: Exclude<CueKind, CueKind.CAPTURE>): CueOutcome {
  // A union discriminant is not assignable to the contract's distributed `{ kind: K }` union, so the value is
  // narrowed once here rather than cast at each call site.
  return { status: 'resolved', value: { kind } as CueResult }
}

function rejected(reason: CueRejection, message: string): CueOutcome {
  return { status: 'rejected', reason, message }
}

/**
 * Put one stored profile body on the view, and keep following it.
 *
 * The body is driver storage, not a cue payload: a `ProfileCue` names the profile and nothing else, exactly as the
 * contract says AIRI must not decompose a profile (D-9). `adopt` is false for a `persistent: false` try-on — the
 * look is applied but the mount's own state still names the saved profile, so a reset puts that one back.
 *
 * The seed is live-first (P3-D28): a mount that loads while the settings panel is dragging starts from what the
 * drag has produced, not from the last commit, and the subscription then carries every later frame.
 *
 * Resolves `false` when the profile does not exist, which the caller reports as `unknown-key`.
 */
async function applyProfile(
  modelId: ModelId,
  profileId: ModelProfileId,
  options: { adopt: boolean } = { adopt: true },
): Promise<boolean> {
  const services = live2dSession.hostServices()
  const renderer = view.value
  if (!services || !renderer)
    return false

  const body = await readProfileBody(services, modelId, profileId)
  renderer.applyProfile(body)

  if (!options.adopt)
    return body !== undefined

  currentModelId = modelId
  currentProfileId = profileId
  // One live channel, from whichever window is dragging: a slider becomes visible without a cue per pixel and
  // without either side knowing about the other.
  unwatchProfile?.()
  unwatchProfile = watchProfileBody(services, modelId, profileId, (value) => {
    if (currentProfileId === profileId)
      view.value?.applyProfile(value)
  })
  // Hydrate from any window still holding a draft: the subscription is live, and the request only asks holders to
  // retransmit what they already have (P3-D27).
  services.sharedValue.sync(profileBodyLiveKey(modelId, profileId))
  return body !== undefined
}

/** Stop following a profile, and forget which one this mount shows. */
function releaseProfile(): void {
  unwatchProfile?.()
  unwatchProfile = undefined
  currentProfileId = undefined
}

/**
 * Point this mount at the driver's own settings.
 *
 * Read once, then followed: a panel in any window publishes a live value and this mount applies it, without either
 * side knowing about the other. The theme is a service rather than storage (the host owns the accent), so it arrives
 * through `onChange` instead of a watch.
 */
async function bindSettings(): Promise<void> {
  const services = live2dSession.hostServices()
  const renderer = view.value
  if (!services || !renderer)
    return

  renderer.setTheme({ accentHue: services.theme.accentHue, isDark: services.theme.isDark })
  renderer.applyViewSettings(await readViewSettings(services))

  unwatchViewSettings?.()
  unwatchViewSettings = watchViewSettings(services, value => view.value?.applyViewSettings(value))
  // A window that was not listening when the knob moved holds the record, not the drag; one request repairs that.
  services.sharedValue.sync(VIEW_SETTINGS_KEY)

  unwatchTheme?.()
  unwatchTheme = services.theme.onChange(() => {
    view.value?.setTheme({ accentHue: services.theme.accentHue, isDark: services.theme.isDark })
  })
}

/**
 * Follow one model's pinned parameters.
 *
 * Per model, so it is re-pointed on every load rather than at mount: the parameters a user tuned for the last model are
 * not the ones this one understands, and leaving the old subscription live would keep writing them.
 */
async function bindParameters(modelId: ModelId): Promise<void> {
  const services = live2dSession.hostServices()
  if (!services)
    return
  view.value?.applyParameterOverrides(await readModelParameters(services, modelId))
  unwatchParameters?.()
  unwatchParameters = watchModelParameters(services, modelId, value => view.value?.applyParameterOverrides(value))
  services.sharedValue.sync(modelParametersKey(modelId))
}

function releaseSettings(): void {
  unwatchViewSettings?.()
  unwatchViewSettings = undefined
  unwatchParameters?.()
  unwatchParameters = undefined
  unwatchTheme?.()
  unwatchTheme = undefined
}

/**
 * Fill in this model's thumbnail once, from the mount that rendered it (D-8).
 *
 * Fire-and-forget: `ready-for-model` must not wait on an encode, and a preview is cosmetic. Written only when the
 * record has none, so a second mount of the same model costs nothing; a failure leaves the row without one and a
 * later mount tries again.
 */
async function ensurePreview(storage: HostStorageInterface, modelId: ModelId, current: Live2DView): Promise<void> {
  const record = await readModelRecord(storage, modelId)
  if (!record || record.preview)
    return

  const preview = await current.capturePreview()
  if (!preview)
    return

  if (await writeModelPreview(storage, modelId, preview))
    live2dSession.notifyModelsChanged()
}

/**
 * Apply one envelope.
 *
 * A load that breaks is the whole send's error (nothing else could be applied to a model that is not there); every
 * other cue is per-slot, so one unsupported key does not fail its neighbours. A refusal is not a failure: the ack
 * still resolves, with `rejected` in that slot (RFC §9.4).
 */
async function handle(envelope: CueEnvelope): Promise<ContractResult<CueAck>> {
  const results: CueOutcome[] = []

  for (let index = 0; index < envelope.cues.length; index += 1) {
    const cue = envelope.cues[index]

    if (cue.kind === CueKind.LOAD) {
      const storage = live2dSession.hostServices()?.storage
      if (!storage)
        return failLoad(ContractFailureCode.DRIVER_UNAVAILABLE, 'The Live2D provider entry is not activated in this window')

      const bytes = await readModelBytes(storage, cue.modelId)
      if (!bytes) {
        moveTo(Readiness.MODEL_ERROR)
        return failLoad(ContractFailureCode.ASSET_MISSING, `No Live2D model \`${cue.modelId}\` in this driver's storage`)
      }

      const current = view.value
      if (!current) {
        moveTo(Readiness.MODEL_ERROR)
        return failLoad(ContractFailureCode.DRIVER_UNAVAILABLE, 'The Live2D view is not running in this mount')
      }

      moveTo(Readiness.LOADING_MODEL)
      try {
        await current.load(bytes, `${cue.modelId}.zip`)
        loaded = true
        currentModelId = cue.modelId
        releaseProfile()
        // Appearance arrives with the load: a profile is what this mount should look like, and no profile named at all
        // is the default look rather than a refusal. A named profile that this model does not have is a refusal: the
        // binding's three ids disagree, which is the one inconsistent case in §5.6 and the host's verdict to render
        // (D4 row 7). Silently drawing the default look instead would make a broken binding look like a valid one.
        if (cue.profileId) {
          if (!await applyProfile(cue.modelId, cue.profileId)) {
            // `applyProfile` adopts what it was asked for even when it finds nothing, so a refused profile has to be
            // released or a later `RESET: PROFILE` would put a profile that does not exist back on the view.
            releaseProfile()
            loaded = false
            moveTo(Readiness.MODEL_ERROR)
            return failLoad(ContractFailureCode.PROFILE_MISSING, `No Live2D profile \`${cue.profileId}\` for model \`${cue.modelId}\``)
          }
        }
        else {
          current.applyProfile(undefined)
        }
        moveTo(Readiness.MODEL_LOADED)
        // Settings are per model where they are per model: the overrides follow the load, the view knobs do not.
        void bindParameters(cue.modelId).catch(() => {})
        // A thumbnail is cosmetic and must never delay the ready handshake, so it is generated after the move.
        void ensurePreview(storage, cue.modelId, current).catch(() => {})
        results.push(resolved(CueKind.LOAD))
      }
      catch (error) {
        loaded = false
        moveTo(Readiness.MODEL_ERROR)
        return failLoad(ContractFailureCode.INTERNAL, `Could not load the Live2D model: ${error instanceof Error ? error.message : String(error)}`)
      }
      continue
    }

    if (!loaded || readiness !== Readiness.MODEL_LOADED) {
      results.push(rejected(CueRejection.RENDERER_NOT_READY, 'The mount has no model loaded'))
      emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.RENDERER_NOT_READY })
      continue
    }

    const current = view.value
    if (!current) {
      results.push(rejected(CueRejection.NO_MODEL, 'The Live2D view was disposed'))
      emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.NO_MODEL })
      continue
    }

    switch (cue.kind) {
      case CueKind.EXPRESSION: {
        const applied = await current.setExpression(cue.key)
        results.push(applied ? resolved(cue.kind) : rejected(CueRejection.UNKNOWN_KEY, `No expression \`${cue.key}\``))
        if (!applied)
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNKNOWN_KEY })
        break
      }

      case CueKind.MOTION: {
        try {
          const finished = await current.playMotion(cue.key, cue.repeat)
          results.push(resolved(cue.kind))
          // Completion echoes the transaction, not the motion name: two motions in flight must be distinguishable
          // (D-2). A motion that was replaced never reaches here, which is why this is emitted after the await.
          if (finished)
            emit('animation-finished', envelope.nonce)
        }
        catch (error) {
          results.push(rejected(CueRejection.UNKNOWN_KEY, error instanceof Error ? error.message : String(error)))
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNKNOWN_KEY })
        }
        break
      }

      case CueKind.ACT: {
        // The token travels verbatim and this driver projects it (RFC 0002 §9.8). An unprojectable token is refused
        // with `unknown-key` rather than guessed at: the vocabulary is the driver's, and the published list is what a
        // token was checked against.
        const act = parseLive2DActToken(cue.actToken)
        if (!act) {
          results.push(rejected(CueRejection.UNKNOWN_KEY, `\`${cue.actToken}\` is not an ACT token this driver can perform`))
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNKNOWN_KEY })
          break
        }

        if (act.kind === 'emotion') {
          const applied = await current.setExpression(act.key)
          results.push(applied ? resolved(cue.kind) : rejected(CueRejection.UNKNOWN_KEY, `No expression \`${act.key}\``))
          if (!applied)
            emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNKNOWN_KEY })
          break
        }

        try {
          const finished = await current.playMotion(act.key)
          results.push(resolved(cue.kind))
          // A motion started by a token still echoes the transaction, so a caller can tell two in-flight motions apart
          // (D-2); it is the same `animation-finished` a `MotionCue` emits.
          if (finished)
            emit('animation-finished', envelope.nonce)
        }
        catch (error) {
          results.push(rejected(CueRejection.UNKNOWN_KEY, error instanceof Error ? error.message : String(error)))
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNKNOWN_KEY })
        }
        break
      }

      case CueKind.PROFILE: {
        const modelId = currentModelId
        if (!modelId) {
          results.push(rejected(CueRejection.NO_MODEL, 'No Live2D model is loaded'))
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.NO_MODEL })
          break
        }
        // `persistent: false` is a try-on: applied now, but the mount's saved profile stays what a reset restores.
        const applied = await applyProfile(modelId, cue.profileId, { adopt: envelope.persistent !== false })
        results.push(applied
          ? resolved(cue.kind)
          : rejected(CueRejection.UNKNOWN_KEY, `No profile \`${cue.profileId}\` for this model`))
        if (!applied)
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNKNOWN_KEY })
        break
      }

      case CueKind.GAZE: {
        const applied = current.setGaze(cue.mode, cue.point)
        results.push(applied ? resolved(cue.kind) : rejected(CueRejection.UNSUPPORTED_CUE, `Gaze mode \`${cue.mode}\` is not supported`))
        if (!applied)
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNSUPPORTED_CUE })
        break
      }

      case CueKind.CAPTION: {
        current.setCaption(cue.text)
        results.push(resolved(cue.kind))
        break
      }

      case CueKind.RESET: {
        // A profile lives in driver storage, not in the renderer, so the view cannot reset it: putting the saved
        // body back is the reset, and it is what ends a try-on.
        if (cue.scope === ResetScope.PROFILE) {
          if (!currentModelId || !currentProfileId) {
            results.push(rejected(CueRejection.UNSUPPORTED_CUE, 'This mount shows no saved Live2D profile'))
            emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNSUPPORTED_CUE })
            break
          }
          await applyProfile(currentModelId, currentProfileId)
          results.push(resolved(cue.kind))
          break
        }

        const applied = current.reset(cue.scope)
        // `ALL` means "the saved state", and a profile's resting expression is part of it.
        if (applied && cue.scope === ResetScope.ALL && currentModelId && currentProfileId)
          await applyProfile(currentModelId, currentProfileId)
        results.push(applied ? resolved(cue.kind) : rejected(CueRejection.UNSUPPORTED_CUE, `Reset scope \`${cue.scope}\` is not supported`))
        if (!applied)
          emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNSUPPORTED_CUE })
        break
      }

      case CueKind.CAPTURE: {
        const captured = await current.capture()
        if (!captured)
          return failLoad(ContractFailureCode.INTERNAL, 'The Live2D view could not capture a frame')
        results.push({ status: 'resolved', value: { kind: CueKind.CAPTURE, ...captured } })
        break
      }

      default: {
        results.push(rejected(CueRejection.UNSUPPORTED_CUE, `\`${cue.kind}\` is not declared by this driver`))
        emit('cue-rejected', { nonce: envelope.nonce, index, kind: cue.kind, reason: CueRejection.UNSUPPORTED_CUE })
      }
    }
  }

  return {
    ok: true,
    value: {
      nonce: envelope.nonce,
      modelDriverId: LIVE2D_DRIVER_ID,
      mountId: props.mountId,
      results,
      handled: results.every(outcome => outcome.status === 'resolved'),
    },
  }
}

const sink: CueSink = { handle }

/** Enter or leave one hit area, edge-triggered: only a change is reported, never the stream that caused it. */
function setHitArea(area: string | null): void {
  if (area === lastArea)
    return
  if (lastArea)
    emit('hit-area-change', { areaId: lastArea, entered: false })
  if (area)
    emit('hit-area-change', { areaId: area, entered: true })
  lastArea = area
}

/**
 * Pointer input: the gaze, and the edge-triggered hit-area changes.
 *
 * The host owns the pointer and converts it once per mount; this subscription is how a *renderer*-caused change is
 * noticed — the model turned, and the region under a still pointer is no longer the same one. Only edges are
 * emitted, never a per-move stream (RFC §8.5, D-3).
 *
 * One cursor, one measurement. The platform cursor and this element's own mouse events describe the same physical
 * pointer and do not agree exactly, so as soon as the platform has reported a position this mount ignores the
 * element's mouse positions entirely — and with them its `leave`, because the cursor leaving the element is precisely
 * when the platform source is the only one still answering (P3-D31). Touch and pen have no platform cursor, so they
 * always pass: a finger is not the mouse this preference is about.
 *
 * Until then — a browser window, or a desktop window whose platform source has not fired yet — the element's events
 * are the input, and a leave is not a position: it clears the gaze rather than keeping the last one. Without that, the
 * model would look at the place the cursor used to be forever, and never drift again, because a pointer target always
 * outranks the drift.
 */
function onPointer(event: RendererPointerEvent): void {
  const current = view.value
  if (!current)
    return

  const fromPlatform = event.source === RendererPointerSource.PLATFORM
  if (fromPlatform)
    followsPlatform = true
  else if (followsPlatform && event.pointerType === RendererPointerType.MOUSE)
    return

  if (event.phase === RendererPointerPhase.LEAVE || event.phase === RendererPointerPhase.CANCEL) {
    current.setPointer(undefined)
    setHitArea(null)
    return
  }

  // The view keeps the point and moves its gaze toward it in its own frame loop: the stream is the input, the value it
  // interpolates is the renderer's (`RendererPointerService`).
  current.setPointer(event.point)
  setHitArea(current.hitTest(event.point)?.areaId ?? null)
}

const binding: Live2DMountBinding = {
  mountId: props.mountId,
  surface: props.surface,
  purpose: props.purpose,
  sink,
  readiness: () => readiness,
  occupiesPoint: point => view.value?.occupiesPoint(point) ?? false,
  hitTest: point => view.value?.hitTest(point) ?? null,
  stopAll: () => view.value?.stopAll(),
  dispose: (_strategy: RendererMountDisposeStrategy) => {
    releaseProfile()
    view.value?.destroy()
    view.value = undefined
    loaded = false
  },
}

onMounted(() => {
  // A mount is unaddressable until the registry issues its id, and readiness must not begin before that. The host
  // hands the id in as a prop once it is issued, which is this component's first moment to exist at all.
  moveTo(Readiness.MOUNTING)

  const element = root.value
  if (!element) {
    moveTo(Readiness.MOUNT_ERROR)
    emit('error', { code: ContractFailureCode.INTERNAL, message: 'The Live2D mount has no container element' })
    return
  }

  try {
    const renderer = new Live2DView(element, {
      onFirstFrame: () => emit('first-frame'),
      onHitAreaChange: change => emit('hit-area-change', change),
    })
    view.value = renderer
    renderer.start()
    renderer.setVisible(props.visible)
    renderer.setPaused(props.paused)
  }
  catch (error) {
    moveTo(Readiness.MOUNT_ERROR)
    emit('error', { code: ContractFailureCode.INTERNAL, message: `The Live2D renderer could not start: ${error instanceof Error ? error.message : String(error)}` })
    return
  }

  live2dSession.registerMount(binding)
  pointerSubscription = live2dSession.hostServices()?.pointer.subscribe(props.mountId, onPointer)
  void bindSettings().catch(() => {})
  moveTo(Readiness.READY_FOR_MODEL)
})

onUnmounted(() => {
  pointerSubscription?.()
  pointerSubscription = undefined
  releaseSettings()
  releaseProfile()
  currentModelId = undefined
  live2dSession.unregisterMount(props.mountId)
  view.value?.destroy()
  view.value = undefined
  loaded = false
  lastArea = null
  followsPlatform = false
  moveTo(Readiness.UNMOUNTED)
  emit('disposed')
})

watch(() => props.paused, paused => view.value?.setPaused(paused))
watch(() => props.visible, visible => view.value?.setVisible(visible))

defineExpose({
  cues: sink,
  occupiesPoint: (point: RendererMountPoint): boolean => view.value?.occupiesPoint(point) ?? false,
  hitTest: (point: RendererMountPoint): RendererMountHitArea | null => view.value?.hitTest(point) ?? null,
  stopAll: () => view.value?.stopAll(),
  dispose: (strategy: RendererMountDisposeStrategy) => binding.dispose(strategy),
})
</script>

<template>
  <div ref="root" class="h-full w-full" />
</template>

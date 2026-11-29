<script setup lang="ts">
/**
 * One Live2D mount (RFC 0002 §8, plan §6.3).
 *
 * This component is a **frame**, and that is the point of `renderer/`: it owns the mount's identity, the readiness the
 * host is told, the pointer subscription and the lifecycle — and it owns no rendering. Every operation a cue can ask
 * for is a member of `Live2DRenderer`, reached through `applyCueEnvelope`; the same members are what driver code calls
 * directly when it draws a view of its own. That split is why the cue switch lives in a plain module: it is one
 * translation onto the renderer, not a second renderer.
 *
 * Cues arrive through `cues.handle`, *not* through a prop: the host addresses the window's provider entry, that entry
 * forwards the envelope to the mounts it registered, and this component answers with one `CueAck` per send. Readiness is
 * reported as the component's own claim (`state-change`) — relayed from the renderer, which is the thing that knows —
 * and the host starts the load only when it hears `ready-for-model`.
 */
import type {
  ContractFailure,
  ContractResult,
  CueAck,
  CueEnvelope,
  CueKind,
  CueRejection,
  CueSink,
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
} from '@proj-airi/stage-renderer-sdk'

import type { Live2DInspectableRenderer } from '../authoring/live'
import type { Live2DMountBinding } from '../session'

import {
  ContractFailureCode,
  RendererMountReadinessState as Readiness,
} from '@proj-airi/stage-renderer-sdk'
import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

import { registerLiveRenderer } from '../authoring/live'
import { createLive2DRenderer } from '../renderer/create-renderer'
import { applyCueEnvelope } from '../renderer/cues'
import { live2dSession } from '../session'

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
const renderer = shallowRef<Live2DInspectableRenderer>()

let pointerSubscription: (() => void) | undefined
/**
 * The undo for this mount's entry in the driver's own live-renderer index.
 *
 * The index is how a driver-owned panel finds the drawing it inspects (P3-D37). It is withdrawn here and not by the
 * panel, because this component is what owns the renderer's lifetime.
 */
let withdrawRenderer: (() => void) | undefined

/**
 * The sink the provider entry forwards this mount's envelopes to.
 *
 * A `CueEnvelope` is the host's packaged intent, so this is the one place the two vocabularies meet: the envelope is
 * translated (never stored) and the acknowledgement carries this mount's id, which the renderer does not know.
 */
const sink: CueSink = {
  handle: (envelope: CueEnvelope): Promise<ContractResult<CueAck>> => {
    const current = renderer.value
    if (!current) {
      // A mount exists but its renderer does not: the honest answer is the driver's window half is missing, and no
      // slot was applied. The host sees this as a failed send rather than as a refusal of each cue.
      return Promise.resolve({
        ok: false,
        error: { code: ContractFailureCode.DRIVER_UNAVAILABLE, message: 'The Live2D renderer is not running in this mount' },
      })
    }
    return applyCueEnvelope(current, envelope, {
      mountId: props.mountId,
      onCueRejected: payload => emit('cue-rejected', payload),
      onAnimationFinished: nonce => emit('animation-finished', nonce),
    })
  },
}

const binding: Live2DMountBinding = {
  mountId: props.mountId,
  surface: props.surface,
  purpose: props.purpose,
  sink,
  // A mount that has not created its renderer yet is `unmounted`, not ready: the descriptor must not promise a load
  // that would arrive before there is a canvas to draw it in.
  readiness: () => renderer.value?.state().readiness ?? Readiness.UNMOUNTED,
  occupiesPoint: point => renderer.value?.occupiesPoint(point) ?? false,
  hitTest: point => renderer.value?.hitTest(point) ?? null,
  stopAll: () => renderer.value?.stopAll(),
  dispose: (_strategy: RendererMountDisposeStrategy) => {
    withdrawRenderer?.()
    withdrawRenderer = undefined
    renderer.value?.dispose()
    renderer.value = undefined
  },
}

onMounted(() => {
  const element = root.value
  if (!element) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: 'The Live2D mount has no container element' })
    return
  }

  const services = live2dSession.hostServices()
  if (!services) {
    // A mount is mounted by a window whose provider entry is already running, so this is a broken boot rather than a
    // transient: the renderer cannot read the model it is about to be told to load, and saying so is better than an
    // empty box that answers every cue with a refusal.
    emit('error', { code: ContractFailureCode.DRIVER_UNAVAILABLE, message: 'The Live2D provider entry is not running in this window' })
    return
  }

  try {
    renderer.value = createLive2DRenderer({
      services,
      element,
      // The renderer starts in `mounting` and reaches `ready-for-model` on its own; before that the host has no mount
      // to address, which is why nothing here can be called by the host first.
      onStateChange: state => emit('state-change', state.readiness),
      onFirstFrame: () => emit('first-frame'),
      onHitAreaChange: change => emit('hit-area-change', change),
      onModelListChanged: () => live2dSession.notifyModelsChanged(),
    })
  }
  catch (error) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: `The Live2D renderer could not start: ${error instanceof Error ? error.message : String(error)}` })
    return
  }

  const current = renderer.value
  current.setVisible(props.visible)
  current.setPaused(props.paused)

  // Registered in the same tick as `ready-for-model`: the host learns the state over IPC, so a cue can only arrive on a
  // later task, after this line.
  live2dSession.registerMount(binding)

  // The driver's own index of what it is drawing in this window, so driver-owned UI (the L-HACK panel) can reach this
  // renderer. Nothing on the host side learns that a renderer — or this index — exists (P3-D36).
  withdrawRenderer = registerLiveRenderer(props.surface, current)

  pointerSubscription = services.pointer.subscribe(props.mountId, (event: RendererPointerEvent) => {
    renderer.value?.applyPointer(event)
  })
})

onUnmounted(() => {
  pointerSubscription?.()
  pointerSubscription = undefined
  live2dSession.unregisterMount(props.mountId)
  withdrawRenderer?.()
  withdrawRenderer = undefined
  // `dispose` releases the driver's own subscriptions, destroys the view and reports `unmounted`; the host is told the
  // mount is gone by the frame's `unregisterMount`, not by this state change.
  renderer.value?.dispose()
  renderer.value = undefined
  emit('disposed')
})

watch(() => props.paused, paused => renderer.value?.setPaused(paused))
watch(() => props.visible, visible => renderer.value?.setVisible(visible))

defineExpose({
  cues: sink,
  occupiesPoint: (point: RendererMountPoint): boolean => renderer.value?.occupiesPoint(point) ?? false,
  hitTest: (point: RendererMountPoint): RendererMountHitArea | null => renderer.value?.hitTest(point) ?? null,
  stopAll: () => renderer.value?.stopAll(),
  dispose: (strategy: RendererMountDisposeStrategy) => binding.dispose(strategy),
})
</script>

<template>
  <div ref="root" class="h-full w-full" />
</template>

<script setup lang="ts">
/**
 * One Spine mount (RFC 0002 §8, plan §6.1).
 *
 * A **frame** and nothing else: it owns the mount's identity, the readiness the host is told, and the
 * lifecycle — no rendering. Every operation a cue can ask for is a member of `SpineRenderer`, reached
 * through `applyCueEnvelope`; the same members are what driver code calls directly when it draws a view of
 * its own.
 *
 * Unlike the MMD mount this one never subscribes to the host pointer stream: the Spine renderer has no gaze
 * or pointer-follow vocabulary (the manifest declares neither), so subscribing would start a channel with no
 * consumer.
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
  RendererMountInteractionMode,
  RendererMountPoint,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
  RendererQualityHint,
} from '@proj-airi/stage-renderer-sdk'

import type { SpineMountBinding } from '../session'

import { errorMessageFrom } from '@moeru/std'
import {
  ContractFailureCode,
  RendererMountReadinessState as Readiness,
} from '@proj-airi/stage-renderer-sdk'
import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

import { createSpineRenderer } from '../renderer/create-renderer'
import { applyCueEnvelope } from '../renderer/cues'
import { spineSession } from '../session'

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
  (event: 'stateChange', state: RendererMountReadinessState): void
  (event: 'firstFrame'): void
  (event: 'context-change', valid: boolean): void
  (event: 'disposed'): void
  (event: 'error', failure: ContractFailure): void
  (event: 'animationFinished', nonce: number): void
  (event: 'cueRejected', payload: { nonce: number, index: number, kind: CueKind, reason: CueRejection }): void
}>()

const root = ref<HTMLElement>()
const renderer = shallowRef<ReturnType<typeof createSpineRenderer>>()
let speechSubscription: (() => void) | undefined

/**
 * The sink the provider entry forwards this mount's envelopes to — the one place the two vocabularies meet.
 * The acknowledgement carries this mount's id, which the renderer does not know.
 */
const sink: CueSink = {
  handle: (envelope: CueEnvelope): Promise<ContractResult<CueAck>> => {
    const current = renderer.value
    if (!current) {
      // A mount exists but its renderer does not: the honest answer is the driver's window half is missing,
      // and no slot was applied.
      return Promise.resolve({
        ok: false,
        error: { code: ContractFailureCode.DRIVER_UNAVAILABLE, message: 'The Spine renderer is not running in this mount' },
      })
    }
    return applyCueEnvelope(current, envelope, {
      mountId: props.mountId,
      onCueRejected: payload => emit('cueRejected', payload),
      onAnimationFinished: nonce => emit('animationFinished', nonce),
    })
  },
}

const binding: SpineMountBinding = {
  mountId: props.mountId,
  surface: props.surface,
  purpose: props.purpose,
  sink,
  // A mount that has not created its renderer yet is `unmounted`, not ready: the descriptor must not promise
  // a load that would arrive before there is a canvas to draw it in.
  readiness: () => renderer.value?.state().readiness ?? Readiness.UNMOUNTED,
  occupiesPoint: point => renderer.value?.occupiesPoint(point) ?? false,
  hitTest: point => renderer.value?.hitTest(point) ?? null,
  stopAll: () => renderer.value?.stopAll(),
  dispose: (_strategy: RendererMountDisposeStrategy) => {
    renderer.value?.dispose()
    renderer.value = undefined
  },
}

onMounted(() => {
  const element = root.value
  if (!element) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: 'The Spine mount has no container element' })
    return
  }

  const services = spineSession.hostServices()
  if (!services) {
    // A mount is mounted by a window whose provider entry is already running, so this is a broken boot
    // rather than a transient: saying so beats an empty box that answers every cue with a refusal.
    emit('error', { code: ContractFailureCode.DRIVER_UNAVAILABLE, message: 'The Spine provider entry is not running in this window' })
    return
  }

  try {
    renderer.value = createSpineRenderer({
      services,
      element,
      onStateChange: state => emit('stateChange', state.readiness),
      onFirstFrame: () => emit('firstFrame'),
      onModelListChanged: () => spineSession.notifyModelsChanged(),
    })
  }
  catch (error) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: `The Spine renderer could not start: ${errorMessageFrom(error) ?? (String(error))}` })
    return
  }

  const current = renderer.value
  current.setVisible(props.visible)
  current.setPaused(props.paused)

  // Registered in the same tick as `ready-for-model`: the host learns the state over IPC, so a cue can only
  // arrive on a later task, after this line.
  spineSession.registerMount(binding)
  speechSubscription = services.speech?.subscribe((frame) => {
    renderer.value?.applySpeechMouth(frame.mouthOpen, frame.viseme)
  })
})

onUnmounted(() => {
  speechSubscription?.()
  speechSubscription = undefined
  spineSession.unregisterMount(props.mountId)
  // `dispose` releases the driver's own subscriptions, destroys the context and reports `unmounted`; the host
  // is told the mount is gone by this frame's `unregisterMount`, not by this state change.
  renderer.value?.dispose()
  renderer.value = undefined
  emit('disposed')
})

watch(() => props.paused, paused => renderer.value?.setPaused(paused))
watch(() => props.visible, visible => renderer.value?.setVisible(visible))

defineExpose({
  cues: sink,
  occupiesPoint: (point: RendererMountPoint): boolean => renderer.value?.occupiesPoint(point) ?? false,
  hitTest: (point: RendererMountPoint) => renderer.value?.hitTest(point) ?? null,
  stopAll: () => renderer.value?.stopAll(),
  dispose: (strategy: RendererMountDisposeStrategy) => binding.dispose(strategy),
})
</script>

<template>
  <div ref="root" class="h-full w-full" />
</template>

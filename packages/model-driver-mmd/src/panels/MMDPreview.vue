<script setup lang="ts">
import type { ModelDriverPreviewEmits, ModelDriverPreviewProps, RendererMountPoint } from '@proj-airi/stage-renderer-sdk'

import type { MMDLoadRefusal, MMDRenderer } from '../renderer/interface'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { createMMDRenderer } from '../renderer/create-renderer'
import { mmdSession } from '../session'
import { attachMMDPreview, detachMMDPreview, syncMMDPreviewState } from './preview-context'

const props = defineProps<ModelDriverPreviewProps>()
const emit = defineEmits<ModelDriverPreviewEmits>()

const root = ref<HTMLElement>()
let renderer: MMDRenderer | undefined
let generation = 0

function failureFor(refusal: MMDLoadRefusal) {
  const code = refusal.code === 'asset-missing'
    ? ContractFailureCode.ASSET_MISSING
    : refusal.code === 'profile-missing'
      ? ContractFailureCode.PROFILE_MISSING
      : ContractFailureCode.INTERNAL
  return { code, message: refusal.message }
}

async function loadModel(): Promise<void> {
  const current = renderer
  if (!current)
    return
  const attempt = ++generation
  try {
    const outcome = await current.load({
      modelId: props.modelId,
      ...(props.profileId ? { profileId: props.profileId } : {}),
    })
    if (attempt !== generation)
      return
    if (!outcome.ok) {
      const failure = failureFor(outcome.refusal)
      emit('loadFailed', failure.message)
      emit('error', failure)
    }
  }
  catch (cause) {
    if (attempt !== generation)
      return
    const failure = {
      code: ContractFailureCode.INTERNAL,
      message: `The MMD preview could not load the model: ${errorMessageFrom(cause) ?? String(cause)}`,
    }
    emit('loadFailed', failure.message)
    emit('error', failure)
  }
}

async function captureFrame(): Promise<Blob | null> {
  const captured = await renderer?.capture()
  return captured ? new Blob([captured.data], { type: captured.mime }) : null
}

function pointerPoint(event: PointerEvent): RendererMountPoint | undefined {
  const box = root.value?.getBoundingClientRect()
  return box ? { x: event.clientX - box.left, y: event.clientY - box.top } : undefined
}

function onPointerMove(event: PointerEvent): void {
  renderer?.setPointerAt(pointerPoint(event))
}

function clearPointer(): void {
  renderer?.setPointerAt(undefined)
}

onMounted(() => {
  const element = root.value
  if (!element) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: 'The MMD preview has no container element' })
    return
  }

  try {
    const current = createMMDRenderer({
      services: props.services,
      element,
      onStateChange: (state) => {
        syncMMDPreviewState(state)
        emit('stateChange', state.readiness)
      },
      onModelListChanged: () => mmdSession.notifyModelsChanged(),
    })
    renderer = current
    attachMMDPreview(current)
    void loadModel()
  }
  catch (cause) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: `The MMD preview could not start: ${errorMessageFrom(cause) ?? String(cause)}` })
  }
})

watch(() => [props.modelId, props.profileId], () => void loadModel())

onBeforeUnmount(() => {
  generation += 1
  if (renderer) {
    renderer.setPointerAt(undefined)
    detachMMDPreview(renderer)
    renderer.dispose()
    renderer = undefined
  }
})

defineExpose({ captureFrame })
</script>

<template>
  <div ref="root" class="h-full w-full" @pointermove="onPointerMove" @pointerleave="clearPointer" />
</template>

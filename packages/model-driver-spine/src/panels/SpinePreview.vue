<script setup lang="ts">
import type { ModelDriverPreviewEmits, ModelDriverPreviewProps } from '@proj-airi/stage-renderer-sdk'

import type { SpineLoadRefusal, SpineRenderer } from '../renderer/interface'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { createSpineRenderer } from '../renderer/create-renderer'
import { spineSession } from '../session'
import { attachSpinePreview, detachSpinePreview, syncSpinePreviewState } from './preview-context'

const props = defineProps<ModelDriverPreviewProps>()
const emit = defineEmits<ModelDriverPreviewEmits>()

const root = ref<HTMLElement>()
let renderer: SpineRenderer | undefined
let generation = 0

function failureFor(refusal: SpineLoadRefusal) {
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
      message: `The Spine preview could not load the model: ${errorMessageFrom(cause) ?? String(cause)}`,
    }
    emit('loadFailed', failure.message)
    emit('error', failure)
  }
}

async function captureFrame(): Promise<Blob | null> {
  const captured = await renderer?.capture()
  return captured ? new Blob([captured.data], { type: captured.mime }) : null
}

onMounted(() => {
  const element = root.value
  if (!element) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: 'The Spine preview has no container element' })
    return
  }

  try {
    const current = createSpineRenderer({
      services: props.services,
      element,
      onStateChange: (state) => {
        syncSpinePreviewState(state)
        emit('stateChange', state.readiness)
      },
      onModelListChanged: () => spineSession.notifyModelsChanged(),
    })
    renderer = current
    attachSpinePreview(current)
    void loadModel()
  }
  catch (cause) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: `The Spine preview could not start: ${errorMessageFrom(cause) ?? String(cause)}` })
  }
})

watch(() => [props.modelId, props.profileId], () => void loadModel())

onBeforeUnmount(() => {
  generation += 1
  if (renderer) {
    detachSpinePreview(renderer)
    renderer.dispose()
    renderer = undefined
  }
})

defineExpose({ captureFrame })
</script>

<template>
  <div ref="root" class="h-full w-full" />
</template>

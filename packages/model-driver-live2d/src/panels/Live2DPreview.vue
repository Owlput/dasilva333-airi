<script setup lang="ts">
import type { ModelDriverPreviewEmits, ModelDriverPreviewProps, RendererMountPoint } from '@proj-airi/stage-renderer-sdk'

import type { Live2DInspectableRenderer } from '../authoring/live'
import type { Live2DCapture, Live2DLoadRefusal } from '../renderer/interface'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { createLive2DRenderer } from '../renderer/create-renderer'
import { live2dSession } from '../session'
import { attachLive2DPreview, detachLive2DPreview, syncLive2DPreviewState } from './preview-context'

const props = withDefaults(defineProps<ModelDriverPreviewProps & {
  /** Devtools/polaroid previews own a separate renderer and must not replace the settings preview's context. */
  shareState?: boolean
}>(), { shareState: true })
const emit = defineEmits<ModelDriverPreviewEmits>()

const root = ref<HTMLElement>()
let renderer: Live2DInspectableRenderer | undefined
let generation = 0

function failureFor(refusal: Live2DLoadRefusal) {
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
      message: `The Live2D preview could not load the model: ${errorMessageFrom(cause) ?? String(cause)}`,
    }
    emit('loadFailed', failure.message)
    emit('error', failure)
  }
}

/** Driver-local handle for the devtools photo booth; not part of the SDK preview contract. */
function capture(): Promise<Live2DCapture | null> {
  return renderer?.capture() ?? Promise.resolve(null)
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
    emit('error', { code: ContractFailureCode.INTERNAL, message: 'The Live2D preview has no container element' })
    return
  }

  try {
    const current = createLive2DRenderer({
      services: props.services,
      element,
      onStateChange: (state) => {
        if (props.shareState)
          syncLive2DPreviewState(state)
        emit('stateChange', state.readiness)
      },
      onModelListChanged: () => live2dSession.notifyModelsChanged(),
    })
    renderer = current
    if (props.shareState)
      attachLive2DPreview(current)
    void loadModel()
  }
  catch (cause) {
    emit('error', { code: ContractFailureCode.INTERNAL, message: `The Live2D preview could not start: ${errorMessageFrom(cause) ?? String(cause)}` })
  }
})

watch(() => [props.modelId, props.profileId], () => void loadModel())

onBeforeUnmount(() => {
  generation += 1
  if (renderer) {
    renderer.setPointerAt(undefined)
    if (props.shareState)
      detachLive2DPreview(renderer)
    renderer.dispose()
    renderer = undefined
  }
})

defineExpose({ capture })
</script>

<template>
  <div ref="root" class="h-full w-full" @pointermove="onPointerMove" @pointerleave="clearPointer" />
</template>

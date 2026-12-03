<script setup lang="ts">
import type { DisplayModel } from '../../../../stores/display-models'

import { Button, Callout } from '@proj-airi/ui'
import { useLocalStorage } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRouter } from 'vue-router'

import { useAiriCardStore } from '../../../../stores/modules'
import { useSettings } from '../../../../stores/settings'
import { ModelAssignmentModal } from '../../dialogs/model-assignment'
import { ModelSelectorDialog } from '../../dialogs/model-selector'

/**
 * The legacy controls: model choice through `modules.displayModelId` and the per-format panels, for a window with no
 * model-driver host (P3-D26). A driver window binds through `DriverModelDialog` and sets a model through the driver's
 * own panels instead.
 */
const props = defineProps<{
  palette: string[]

  initialTab?: 'library' | 'explore' | 'cloud'
}>()
const emits = defineEmits<{
  (e: 'extractColorsFromModel'): void
}>()

/** Whether the model picker is open, held by the page: the picker pauses the preview in the other column. */
const open = defineModel<boolean>('open', { default: false })

const Live2D = defineAsyncComponent(() => import('./live2d.vue'))
const VRM = defineAsyncComponent(() => import('./vrm.vue'))
const Spine = defineAsyncComponent(() => import('./spine.vue'))
const MMD = defineAsyncComponent(() => import('./mmd.vue'))

const router = useRouter()
const modelSelectorTab = ref<'library' | 'explore' | 'cloud'>(props.initialTab || 'library')
const modelAssignmentOpen = ref(false)
const modelSupportCalloutDismissed = useLocalStorage('airi-model-support-callout-dismissed', false)

const settingsStore = useSettings()
const { stageModelSelected, stageModelSelectedDisplayModel, stageModelRenderer } = storeToRefs(settingsStore)

const airiCardStore = useAiriCardStore()
const { activeCardId } = storeToRefs(airiCardStore)

const currentSelectedDisplayModel = computed<DisplayModel | undefined>(() => stageModelSelectedDisplayModel.value)

function openModelSelector(tab: 'library' | 'explore' | 'cloud' = 'library') {
  if (tab === 'explore') {
    router.push('/settings/models/explore')
    return
  }
  modelSelectorTab.value = tab
  open.value = true
}

async function handleModelPick(selectedModel: DisplayModel | undefined) {
  stageModelSelected.value = selectedModel?.id ?? ''
  await settingsStore.updateStageModel()
}

defineExpose({ openModelSelector })
</script>

<template>
  <div v-if="!modelSupportCalloutDismissed" class="relative">
    <Callout label="We support both 2D and 3D models">
      <p>
        Click <button type="button" class="cursor-pointer font-semibold underline hover:text-primary-600 dark:hover:text-primary-300" @click="openModelSelector('library')">
          Select Model
        </button> to import models into your catalog. We support <strong>Live2D</strong> (Cubism 3.0 to 5.0 <code>.zip</code>), <strong>MMD</strong> (PMX files in <code>.zip</code>), <strong>Spine</strong> (3.8 to 4.2 <code>.zip</code>), and <strong>VRM</strong> (both 0.x and 1.x <code>.vrm</code>).
      </p>
      <p>
        Custom animation uploads are also supported for VRM and MMD via <code>.vrma</code> and <code>.vmd</code> motion files. Check out <button type="button" class="cursor-pointer font-semibold underline hover:text-primary-600 dark:hover:text-primary-300" @click="router.push('/settings/models/explore')">
          Discover Avatars
        </button> to discover and download new community models!
      </p>
    </Callout>
    <div
      class="absolute right-2 top-2 cursor-pointer text-neutral-500 transition hover:text-neutral-700"
      i-solar:eye-closed-bold-duotone
      @click="modelSupportCalloutDismissed = true"
    />
  </div>

  <!-- `Apply to Character` writes the frozen `modules.displayModelId`, which D10 forbids outside the revert transaction. -->
  <div :class="['flex w-full gap-2']">
    <ModelSelectorDialog v-model:show="open" :selected-model="currentSelectedDisplayModel" :initial-tab="modelSelectorTab" @pick="handleModelPick">
      <Button variant="secondary" class="flex-1">
        Select Model
      </Button>
    </ModelSelectorDialog>
    <ModelAssignmentModal
      v-model:show="modelAssignmentOpen"
      :selected-model="currentSelectedDisplayModel"
      :model-id="stageModelSelected"
    >
      <Button
        variant="secondary"
        class="flex-1"
        :disabled="!activeCardId"
      >
        Apply to Character...
      </Button>
    </ModelAssignmentModal>
  </div>

  <Live2D
    v-if="stageModelRenderer === 'live2d'"
    :palette="palette"
    :model-id="stageModelSelected"
    @extract-colors-from-model="emits('extractColorsFromModel')"
  />
  <VRM
    v-if="stageModelRenderer === 'vrm'"
    :palette="palette"
    :model-id="stageModelSelected"
    @extract-colors-from-model="emits('extractColorsFromModel')"
  />
  <Spine
    v-if="stageModelRenderer === 'spine'"
    :palette="palette"
    :model-id="stageModelSelected"
    @extract-colors-from-model="emits('extractColorsFromModel')"
  />
  <MMD
    v-if="stageModelRenderer === 'mmd'"
    :palette="palette"
    :model-id="stageModelSelected"
    @extract-colors-from-model="emits('extractColorsFromModel')"
  />
</template>

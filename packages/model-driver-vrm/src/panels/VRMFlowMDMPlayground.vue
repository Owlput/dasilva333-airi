<script setup lang="ts">
import type { HostServices } from '@proj-airi/stage-renderer-sdk'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout, FieldInput, SettingsGroup } from '@proj-airi/ui'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { generateFlowmdmMotion, lookupInferenceApi } from '../motion/generate'

const props = defineProps<{
  services: HostServices
  readOnly?: boolean
}>()

const { t } = useI18n()

const prompt = ref('a person doing jumping jacks')
const seqLen = ref<'60' | '120'>('60')
const generating = ref(false)
const prewarming = ref(false)
const prewarmDone = ref(false)
const status = ref('')
const error = ref<string>()
const logs = ref<string[]>([])
const result = ref<{ buffer: Uint8Array, name: string }>()

const hasInference = computed(() => lookupInferenceApi(props.services.sdkLookup) !== undefined)
const busy = computed(() => generating.value || prewarming.value)

function requireInference() {
  const inference = lookupInferenceApi(props.services.sdkLookup)
  if (!inference)
    throw new Error(t('model-drivers.vrm.motion.playground-no-inference'))
  return inference
}

function addLog(message: string) {
  logs.value.push(message)
}

function download() {
  if (!result.value)
    return
  const url = URL.createObjectURL(new Blob([result.value.buffer as BlobPart], { type: 'model/gltf-binary' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = result.value.name
  anchor.click()
  URL.revokeObjectURL(url)
}

async function generate() {
  if (!prompt.value.trim() || busy.value)
    return
  generating.value = true
  error.value = undefined
  result.value = undefined
  logs.value = []
  status.value = ''
  try {
    requireInference()
    const motion = await generateFlowmdmMotion(prompt.value.trim(), {
      sdkLookup: props.services.sdkLookup,
      seqLen: Number(seqLen.value),
      onLog: addLog,
      onProgress: (progress) => {
        status.value = progress.message ?? `${progress.percent}%`
      },
    })
    result.value = { buffer: motion.buffer, name: `${motion.name}_${Date.now()}.vrma` }
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    generating.value = false
  }
}

async function prewarm() {
  if (busy.value)
    return
  prewarming.value = true
  prewarmDone.value = false
  error.value = undefined
  status.value = ''
  logs.value = []
  try {
    requireInference()
    await generateFlowmdmMotion('wave hello', {
      sdkLookup: props.services.sdkLookup,
      onLog: addLog,
      onProgress: (progress) => {
        status.value = progress.message ?? `${progress.percent}%`
      },
    })
    prewarmDone.value = true
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    prewarming.value = false
  }
}
</script>

<template>
  <SettingsGroup
    :title="t('model-drivers.vrm.motion.playground')"
    icon="i-solar:test-tube-bold-duotone"
    :description="t('model-drivers.vrm.motion.playground-hint')"
  >
    <Callout v-if="!hasInference" theme="orange" :label="t('model-drivers.vrm.motion.playground-no-inference')" />

    <FieldInput
      v-model="prompt"
      :label="t('model-drivers.vrm.motion.playground-prompt')"
      :placeholder="t('model-drivers.vrm.motion.playground-placeholder')"
    />

    <div class="flex flex-wrap items-center gap-2">
      <Button
        v-for="length in (['60', '120'] as const)"
        :key="length"
        size="sm"
        :variant="seqLen === length ? 'primary' : 'secondary'"
        :disabled="busy || props.readOnly"
        @click="seqLen = length"
      >
        {{ t('model-drivers.vrm.motion.playground-length', { count: length }) }}
      </Button>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        icon="i-solar:magic-stick-3-bold-duotone"
        :disabled="busy || props.readOnly || !prompt.trim()"
        @click="generate"
      >
        {{ generating ? t('model-drivers.vrm.motion.playground-generating') : t('model-drivers.vrm.motion.playground-generate') }}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        icon="i-solar:cpu-bolt-bold-duotone"
        :disabled="busy || props.readOnly"
        @click="prewarm"
      >
        {{ prewarming ? t('model-drivers.vrm.motion.playground-prewarming') : prewarmDone ? t('model-drivers.vrm.motion.playground-prewarmed') : t('model-drivers.vrm.motion.playground-prewarm') }}
      </Button>
    </div>

    <p v-if="status" class="text-xs text-neutral-500 dark:text-neutral-400">
      {{ status }}
    </p>
    <Callout v-if="error" theme="orange" :label="error" />

    <div v-if="result" class="flex items-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-2">
      <div class="i-solar:check-circle-bold text-emerald-500" />
      <span class="min-w-0 flex-1 truncate text-xs text-emerald-700 dark:text-emerald-300">{{ result.name }}</span>
      <Button size="sm" variant="secondary" icon="i-solar:download-minimalistic-bold-duotone" @click="download">
        {{ t('model-drivers.vrm.motion.playground-download') }}
      </Button>
    </div>

    <div v-if="logs.length > 0" class="max-h-32 overflow-y-auto rounded-xl bg-neutral-900 p-3 text-xs text-neutral-300 font-mono">
      <div v-for="(line, index) in logs" :key="index">
        {{ line }}
      </div>
    </div>
  </SettingsGroup>
</template>

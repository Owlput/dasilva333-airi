<script setup lang="ts">
import { errorMessageFrom } from '@moeru/std'
import { useDownload } from '@proj-airi/stage-ui/composables/download'
import { Button, FieldInput } from '@proj-airi/ui'
import { ref } from 'vue'
import { RouterLink } from 'vue-router'
import { toast } from 'vue-sonner'

// This page is FlowMDM's playground: it calls the provider-generic FlowMDM
// helper in the inference SDK. Which engine AIRI uses is the driver's own
// setting, picked in the driver's Motion panel (Settings → Model → VRM → Motion).

interface MotionResult {
  buffer: Uint8Array
  fileName: string
}

// Motion Playground State
const prompt = ref('a person doing jumping jacks')
const outputLength = ref<'60' | '120'>('60')
const isGenerating = ref(false)
const statusLogs = ref<string[]>([])
const lastResult = ref<MotionResult | null>(null)

function addLog(msg: string) {
  const timestamp = new Date().toLocaleTimeString()
  statusLogs.value.push(`[${timestamp}] ${msg}`)
}

function download(result: MotionResult) {
  useDownload(new Blob([result.buffer.buffer as ArrayBuffer], { type: 'model/gltf-binary' }), result.fileName).download()
}

async function handleGenerateMotion() {
  if (!prompt.value.trim())
    return

  isGenerating.value = true
  lastResult.value = null
  statusLogs.value = []

  addLog(`Initiating Motion Generation for prompt: "${prompt.value}"`)

  try {
    const { generateFlowmdmMotion } = await import('@proj-airi/inference-sdk/flowmdm-motion')
    const motion = await generateFlowmdmMotion(prompt.value, {
      seqLen: Number(outputLength.value),
      onLog: addLog,
      // Provider progress, as the provider reports it — no local percentage math.
      onProgress: (progress) => {
        if (progress.message)
          addLog(progress.message)
      },
    })
    const result: MotionResult = { buffer: motion.buffer, fileName: `${motion.name}_${Date.now()}.vrma` }

    lastResult.value = result

    // Rewired (redesign v24): the legacy custom-VRMA library is gone with the detached renderer, and motion
    // catalogues are the drivers' own storage. The generated file downloads straight to disk — the user
    // hands it to the driver's VRM Motion panel, which imports .vrma into `model.{id}.vrma.*`.
    download(result)
    addLog(`Downloaded motion file: ${result.fileName}`)
    toast.success('Motion generated — import it in Settings → Model (Motion panel) to put it on the stage!')
  }
  catch (err: unknown) {
    const message = errorMessageFrom(err) || String(err)
    addLog(`[ERROR] ${message}`)
    toast.error(`Generation failed: ${message}`)
  }
  finally {
    isGenerating.value = false
  }
}

function handleManualDownload() {
  if (lastResult.value) {
    download(lastResult.value)
    toast.success('File downloaded!')
  }
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Header -->
    <div class="space-y-1">
      <RouterLink
        to="/settings/modules/text-to-motion"
        class="inline-flex items-center gap-1.5 text-xs text-neutral-400 font-medium transition-colors dark:text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300"
      >
        <div class="i-solar:alt-arrow-left-bold text-xs" />
        <span>Text to Motion Settings</span>
      </RouterLink>
      <div class="flex items-center justify-between">
        <h2 class="text-lg text-neutral-800 font-bold md:text-2xl dark:text-neutral-100">
          FlowMDM (Local WebGPU)
        </h2>
      </div>
      <p class="text-xs text-neutral-400 dark:text-neutral-500">
        On-device 3D motion diffusion running natively in browser WebGPU. Requires no API keys.
      </p>
    </div>

    <!-- Details Card -->
    <div class="border border-neutral-200 rounded-2xl bg-white p-6 space-y-4 dark:border-neutral-800 dark:bg-neutral-900/40">
      <h3 class="flex items-center gap-2 text-base text-neutral-800 font-bold dark:text-neutral-100">
        <div class="i-solar:info-square-bold-duotone text-primary-500" />
        Model Pipeline Overview
      </h3>

      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div class="border-neutral-150 border rounded-xl bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-800/40">
          <div class="text-xs text-neutral-400 font-medium dark:text-neutral-500">
            CLIP Text Encoder
          </div>
          <div class="mt-1 text-sm text-neutral-700 font-bold dark:text-neutral-200">
            Xenova/clip-vit-base-patch32
          </div>
          <div class="mt-1 text-xs text-neutral-400 dark:text-neutral-500">
            Encodes prompt to 512-dim embedding matrix (via @xenova/transformers).
          </div>
        </div>

        <div class="border-neutral-150 border rounded-xl bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-800/40">
          <div class="text-xs text-neutral-400 font-medium dark:text-neutral-500">
            FlowMDM ONNX Denoiser
          </div>
          <div class="mt-1 text-sm text-neutral-700 font-bold dark:text-neutral-200">
            dasilva333/flowmdm-onnx (86.8 MB)
          </div>
          <div class="mt-1 text-xs text-neutral-400 dark:text-neutral-500">
            50-step DDIM Gaussian motion diffusion running on WebGPU.
          </div>
        </div>
      </div>
    </div>

    <!-- Provider Playground Card -->
    <div class="border border-neutral-200 rounded-2xl bg-white p-6 space-y-6 dark:border-neutral-800 dark:bg-neutral-900/40">
      <div>
        <h3 class="flex items-center gap-2 text-base text-neutral-800 font-bold dark:text-neutral-100">
          <div class="i-solar:test-tube-bold-duotone text-primary-500" />
          Motion Provider Playground
        </h3>
        <p class="mt-1 text-xs text-neutral-400 dark:text-neutral-500">
          Test text-to-motion generation and download generated animation files directly.
        </p>
      </div>

      <div class="space-y-4">
        <FieldInput
          v-model="prompt"
          label="Prompt Input"
          description="Describe the motion action to generate."
          placeholder="a person doing jumping jacks"
        />

        <!-- Length selector (the engine emits VRMA only) -->
        <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label class="mb-1.5 block text-xs text-neutral-700 font-medium dark:text-neutral-300">
              Output Length
            </label>
            <div class="flex gap-2">
              <button
                v-for="len in [
                  { id: '60', label: '60 frames (3.0s)' },
                  { id: '120', label: '120 frames (6.0s)' },
                ]"
                :key="len.id"
                type="button"
                :class="[
                  'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                  outputLength === len.id
                    ? 'bg-primary-500 text-white dark:bg-primary-600'
                    : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-700',
                ]"
                @click="outputLength = len.id as any"
              >
                {{ len.label }}
              </button>
            </div>
          </div>
        </div>

        <!-- Action Button + Download Checkbox -->
        <div class="flex flex-col gap-2 pt-2">
          <div class="flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              size="md"
              :label="isGenerating ? 'Generating Motion...' : '⚡ Generate Motion'"
              :loading="isGenerating"
              :disabled="isGenerating || !prompt.trim()"
              @click="handleGenerateMotion"
            />
          </div>

          <!-- NOTICE (redesign v24): the backup checkbox died with the library — the download IS the delivery now. -->
        </div>

        <!-- Result Actions (appears after generation) -->
        <div v-if="lastResult" class="flex items-center gap-3 border border-emerald-500/30 rounded-xl bg-emerald-500/10 px-4 py-3 dark:border-emerald-500/20">
          <div class="i-solar:check-circle-bold text-lg text-emerald-500" />
          <div class="min-w-0 flex-1">
            <div class="truncate text-xs text-emerald-700 font-bold dark:text-emerald-300">
              {{ lastResult.fileName }}
            </div>
            <div class="text-[10px] text-emerald-600/70 dark:text-emerald-400/70">
              Downloaded — import via Settings → Model, Motion panel
            </div>
          </div>
          <button
            class="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs text-white font-bold transition-colors hover:bg-emerald-500"
            @click="handleManualDownload"
          >
            <div class="i-solar:download-minimalistic-bold" />
            Download .vrma
          </button>
        </div>

        <!-- Download & Status Log -->
        <div v-if="statusLogs.length > 0" class="border-neutral-150 border rounded-xl bg-neutral-900 p-4 text-xs text-neutral-200 font-mono space-y-3 dark:border-neutral-800">
          <div class="flex items-center justify-between text-neutral-400">
            <span>Status Log</span>
            <button
              v-if="lastResult"
              class="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs text-white font-bold transition-colors hover:bg-emerald-500"
              @click="handleManualDownload"
            >
              <div class="i-solar:download-minimalistic-bold" />
              Download {{ lastResult.fileName }}
            </button>
          </div>

          <div class="max-h-40 overflow-y-auto space-y-1">
            <div v-for="(log, idx) in statusLogs" :key="idx" class="text-neutral-300">
              {{ log }}
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: FlowMDM Settings
  subtitleKey: Motion Provider Settings
  stageTransition:
    name: slide
</route>

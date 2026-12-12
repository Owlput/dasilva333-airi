import type { ChatProvider } from '@xsai-ext/providers/utils'

import type { VRMAMotionSpec } from '../../utils/vrmaSchema'

import { DEFAULT_FLOWMDM_STEPS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { useStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { ensureEnginesLoaded, requireEngineCapability, resolveProvider } from '../../libs/inference'
import { buildVRMA, VRMA_SYSTEM_PROMPT, VRMAMotionSpecSchema } from '../../utils'
import { useLLM } from '../llm'
import { useProvidersStore } from '../providers'
import { useConsciousnessStore } from './consciousness'

export type TextToMotionMode = 'procedural' | 'flowmdm'

export interface MotionGenerationResult {
  buffer: Uint8Array
  fileName: string
  format: 'vrma' | 'vmd' | 'motion_json'
}

export interface ModelDownloadProgress {
  percentage: number
  file: string
  status: string
  isDownloading: boolean
}

export const useTextToMotionStore = defineStore('text-to-motion', () => {
  const mode = useStorage<TextToMotionMode>('airi:text-to-motion:mode', 'procedural')

  const downloadProgress = ref<ModelDownloadProgress>({
    percentage: 0,
    file: '',
    status: '',
    isDownloading: false,
  })

  function setMode(newMode: TextToMotionMode) {
    mode.value = newMode
  }

  function isWebGPUSupported(): boolean {
    return typeof navigator !== 'undefined' && 'gpu' in navigator && !!navigator.gpu
  }

  const enabled = computed(() => true)
  const configured = computed(() => true)

  /**
   * Centralized Motion Generation Entry Point
   * Handles routing between procedural (LLM) and flowmdm (WebGPU) modes.
   */
  async function generateMotion(
    prompt: string,
    options?: {
      format?: 'vrma' | 'vmd' | 'motion_json'
      outputLength?: number
      /** DDIM steps; fewer is faster and coarser. Defaults to the pipeline's tuned count. */
      numSteps?: number
      onLog?: (msg: string) => void
    },
  ): Promise<MotionGenerationResult> {
    const format = options?.format || 'vrma'
    const log = options?.onLog || (() => {})

    // Route: FlowMDM (Local WebGPU ONNX Pipeline)
    if (mode.value === 'flowmdm') {
      log('Initiating FlowMDM WebGPU pipeline...')

      if (!isWebGPUSupported()) {
        log('[WARN] WebGPU is not supported on this device/browser. Falling back to WASM...')
      }

      const seqLen = options?.outputLength || 60
      // The step count is this caller's choice, not a worker constant, so the
      // denominator of the progress bar below is known before the run starts.
      const numSteps = options?.numSteps ?? DEFAULT_FLOWMDM_STEPS

      downloadProgress.value = {
        percentage: 10,
        file: 'Xenova/clip-vit-base-patch32',
        status: 'Loading CLIP Text Encoder...',
        isDownloading: true,
      }

      // CLIP encoding, the ONNX session and the denoising loop all run in the
      // worker. This store only paints what the worker reports — which is also
      // why a generation can no longer wedge the UI thread mid-diffusion. The
      // stage log arrives through `onProgress`: a `progress` event carries no
      // artifact, so it is not one of the stream's items.
      // FlowMDM is an engine this app pulls on demand.
      await ensureEnginesLoaded()
      const features = (await settle((await resolveProvider('flowmdm')).invoke({ prompt, seqLen, numSteps }, {
        profileId: DEFAULT_PROVIDER_PROFILE_ID,
        onProgress: (progress) => {
          // The engine normalizes the worker's log lines and DDIM steps into one
          // progress stream: a log line is a message with no percentage.
          const message = progress.message ?? ''
          log(message)
          if (downloadProgress.value.isDownloading) {
            downloadProgress.value = {
              ...downloadProgress.value,
              ...(progress.percent >= 0
                ? { percentage: 50 + Math.round(progress.percent * 0.4), file: 'dasilva333/flowmdm-onnx' }
                : {}),
              status: message,
            }
          }
        },
      }))).features

      downloadProgress.value = {
        percentage: 90,
        file: '',
        status: 'Exporting HumanML3D to VRMA...',
        isDownloading: true,
      }

      // HumanML3D features -> VRMA bytes. Supplied by the app; see `libs/inference/host.ts`.
      const exportMotionToVRMA = await requireEngineCapability('exportMotionToVRMA')
      const buffer = exportMotionToVRMA(features, seqLen, log)

      downloadProgress.value = {
        percentage: 100,
        file: '',
        status: 'Complete',
        isDownloading: false,
      }

      const cleanName = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) || 'flowmdm_motion'
      log(`FlowMDM Motion exported successfully. Format: ${format.toUpperCase()}`)

      return {
        buffer,
        fileName: `${cleanName}_${Date.now()}.${format === 'motion_json' ? 'json' : format}`,
        format,
      }
    }

    // Procedural LLM Route
    log('Using Procedural LLM Motion Generator...')
    const consciousnessStore = useConsciousnessStore()
    const providersStore = useProvidersStore()
    const llmStore = useLLM()

    const providerId = consciousnessStore.activeProvider
    const model = consciousnessStore.activeModel

    if (!providerId || !model) {
      throw new Error('No active LLM provider or model is configured for procedural motion generation.')
    }

    const provider = await providersStore.getProviderInstance<ChatProvider>(providerId)
    if (!provider) {
      throw new Error(`Failed to resolve provider instance for "${providerId}".`)
    }

    log('Querying LLM for motion specification schema...')
    const messages = [
      { role: 'system' as const, content: VRMA_SYSTEM_PROMPT },
      { role: 'user' as const, content: `Create a motion animation for: ${prompt}` },
    ]

    const spec = await llmStore.generateObject<VRMAMotionSpec>(model, provider, {
      messages,
      schema: VRMAMotionSpecSchema,
      maxAttempts: 3,
    })

    log('Compiling motion spec to VRMA binary buffer...')
    const buffer = new Uint8Array(buildVRMA(spec))

    const fileName = `${spec.name || 'motion'}_${Date.now()}.${format === 'motion_json' ? 'json' : format}`
    log(`Procedural motion generated: ${fileName}`)

    return {
      buffer,
      fileName,
      format,
    }
  }

  /**
   * Download a motion generation result to disk via browser download prompt.
   */
  function downloadResultToDisk(result: MotionGenerationResult) {
    const blob = new Blob([result.buffer.buffer as ArrayBuffer], { type: 'model/gltf-binary' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = result.fileName
    a.click()
    URL.revokeObjectURL(url)
  }

  /**
   * Save a motion generation result to the custom VRM animations library.
   * Accepts the addCustomAnimation function from useCustomVrmAnimationsStore
   * to avoid coupling stage-ui with stage-ui-three.
   */
  async function saveResultToLibrary(
    result: MotionGenerationResult,
    addCustomAnimation: (file: File) => Promise<string>,
  ): Promise<string> {
    const file = new File(
      [result.buffer.buffer as ArrayBuffer],
      result.fileName,
      { type: 'model/gltf-binary' },
    )
    return addCustomAnimation(file)
  }

  return {
    mode,
    enabled,
    configured,
    downloadProgress,
    setMode,
    isWebGPUSupported,
    generateMotion,
    downloadResultToDisk,
    saveResultToLibrary,
  }
})

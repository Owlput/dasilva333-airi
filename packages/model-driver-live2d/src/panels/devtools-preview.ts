/**
 * Shared state for the Live2D devtools panels.
 *
 * The panels draw their preview with the driver's own `Live2DPreview`, which creates and holds a raw renderer.
 * This composable only supplies the picker/storage state around it: there is no host-mounted preview, no mount
 * id and no cue envelope. The preview exposes one driver-local capture handle to this devtools composable; no
 * host contract names or proxies it.
 */
import type {
  ContractFailure,
  HostServices,
  ModelId,
  ModelProfileId,
  ModelSelection,
  RendererMountReadinessState,
} from '@proj-airi/stage-renderer-sdk'

import type { Live2DCapture } from '../renderer/interface'

import { errorMessageFrom } from '@moeru/std'
import { RendererMountReadinessState as Readiness } from '@proj-airi/stage-renderer-sdk'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'

import { listModelRecords } from '../storage'

export interface Live2DDevtoolsPreviewOptions {
  services: HostServices
  modelId: ModelId
  profileId?: ModelProfileId
}

export interface Live2DDevtoolsCapture {
  data: ArrayBuffer
  mime: string
}

interface Live2DDevtoolsPreviewHandle {
  capture: () => Promise<Live2DCapture | null>
}

export function useLive2DDevtoolsPreview(options: Live2DDevtoolsPreviewOptions) {
  const selected = ref<ModelSelection | undefined>(
    options.profileId ? { modelId: options.modelId, profileId: options.profileId } : undefined,
  )
  const rows = ref(0)
  const readiness = ref<RendererMountReadinessState>(Readiness.UNMOUNTED)
  const previewRef = shallowRef<Live2DDevtoolsPreviewHandle>()
  const log = ref<string[]>([])
  const mountError = ref<string>()
  const model = computed(() => selected.value)

  function say(line: string) {
    log.value = [line, ...log.value].slice(0, 50)
  }

  async function readRows() {
    try {
      const records = await listModelRecords(options.services.storage)
      rows.value = records.length

      if (!selected.value && records[0]) {
        const record = records[0]
        const profile = record.profiles[0]
        if (profile)
          selected.value = { modelId: record.modelId, profileId: profile.profileId }
      }
    }
    catch (error) {
      say(`storage read failed: ${errorMessageFrom(error) ?? String(error)}`)
    }
  }

  function onStateChange(state: RendererMountReadinessState) {
    readiness.value = state
    say(`state ${state}`)
  }

  function onMountError(failure: ContractFailure) {
    mountError.value = failure.message
    say(`preview error: ${failure.message}`)
  }

  function onLoadFailed(message: string) {
    mountError.value = message
    say(`load failed: ${message}`)
  }

  function onSelect(selection: ModelSelection) {
    mountError.value = undefined
    selected.value = selection
    say(`selected ${selection.modelId}/${selection.profileId}`)
  }

  function setPreviewRef(instance: unknown) {
    previewRef.value = (instance ?? undefined) as Live2DDevtoolsPreviewHandle | undefined
  }

  async function capture(): Promise<Live2DDevtoolsCapture | undefined> {
    if (!previewRef.value || readiness.value !== Readiness.MODEL_LOADED)
      return

    try {
      const frame = await previewRef.value.capture()
      if (!frame) {
        say('capture refused')
        return
      }
      return { data: frame.data, mime: frame.mime }
    }
    catch (error) {
      say(`capture threw: ${errorMessageFrom(error) ?? String(error)}`)
    }
  }

  watch([() => options.modelId, () => options.profileId], ([modelId, profileId]) => {
    if (profileId)
      selected.value = { modelId, profileId }
  })

  onMounted(() => {
    void readRows()
  })

  return {
    selected,
    model,
    rows,
    readiness,
    previewRef,
    setPreviewRef,
    log,
    mountError,
    onStateChange,
    onMountError,
    onLoadFailed,
    onSelect,
    capture,
  }
}

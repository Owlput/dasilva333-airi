/**
 * Shared state for the Live2D devtools panels.
 *
 * The standalone devtools pages used the host adapter for rows, an entry, a mounted preview and cues. A driver
 * panel has the same capabilities through its own code: the driver reads its storage, and the package's own
 * `Live2DMount` registers in `live2dSession`, so the panel can address it directly. This composable keeps that
 * plumbing out of the two panel bodies.
 */
import type {
  ContractFailure,
  CueEnvelope,
  CueSink,
  HostServices,
  ModelId,
  ModelProfileId,
  ModelSelection,
  RendererMountReadinessState,
} from '@proj-airi/stage-renderer-sdk'

import { errorMessageFrom } from '@moeru/std'
import {
  CueKind,
  CueSource,
  RendererMountReadinessState as Readiness,
  RendererMountPurpose,
  RendererMountSurfaceKind,
} from '@proj-airi/stage-renderer-sdk'
import { computed, onMounted, ref, watch } from 'vue'

import { listModelRecords } from '../storage'

export interface Live2DDevtoolsPreviewOptions {
  services: HostServices
  modelId: ModelId
  profileId?: ModelProfileId
}

export interface Live2DDevtoolsMount {
  cues: CueSink
}

export interface Live2DDevtoolsCapture {
  data: ArrayBuffer | ArrayBufferView
  mime: string
}

export function useLive2DDevtoolsPreview(options: Live2DDevtoolsPreviewOptions) {
  const mountId = `live2d-devtools-${Math.random().toString(36).slice(2)}`
  const selected = ref<ModelSelection | undefined>(
    options.profileId ? { modelId: options.modelId, profileId: options.profileId } : undefined,
  )
  const rows = ref(0)
  const readiness = ref<RendererMountReadinessState>(Readiness.UNMOUNTED)
  const mountRef = ref<Live2DDevtoolsMount>()
  const log = ref<string[]>([])
  const mountError = ref<string>()
  const model = computed(() => selected.value)
  let loadedKey: string | undefined
  let nonce = 0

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

  async function loadSelectedIfReady() {
    const current = selected.value
    const sink = mountRef.value?.cues
    const ready = readiness.value === Readiness.READY_FOR_MODEL || readiness.value === Readiness.MODEL_LOADED
    if (!current || !sink || !ready)
      return

    const key = `${current.modelId}/${current.profileId}`
    if (loadedKey === key)
      return

    loadedKey = key
    const envelope: CueEnvelope = {
      cues: [{ kind: CueKind.LOAD, modelId: current.modelId, profileId: current.profileId }],
      source: CueSource.HOST,
      override: true,
      nonce: ++nonce,
      at: Date.now(),
      target: {
        modelDriverId: options.services.modelDriverId,
        surface: RendererMountSurfaceKind.PREVIEW,
        purpose: RendererMountPurpose.PREVIEW,
      },
    }

    try {
      const answer = await sink.handle(envelope)
      if (!answer.ok) {
        loadedKey = undefined
        say(`load failed: ${answer.error.message}`)
        return
      }
      if (!answer.value.handled) {
        loadedKey = undefined
        say('load refused: no mount accepted the model')
        return
      }
      say(`loaded ${key}`)
    }
    catch (error) {
      loadedKey = undefined
      say(`load threw: ${errorMessageFrom(error) ?? String(error)}`)
    }
  }

  function onStateChange(state: RendererMountReadinessState) {
    readiness.value = state
    void loadSelectedIfReady()
  }

  function onMountError(failure: ContractFailure) {
    mountError.value = failure.message
    say(`mount error: ${failure.message}`)
  }

  function onSelect(selection: ModelSelection) {
    selected.value = selection
    loadedKey = undefined
    say(`selected ${selection.modelId}/${selection.profileId}`)
    void loadSelectedIfReady()
  }

  function setMountRef(instance: unknown) {
    mountRef.value = (instance ?? undefined) as Live2DDevtoolsMount | undefined
  }

  async function capture(): Promise<Live2DDevtoolsCapture | undefined> {
    const sink = mountRef.value?.cues
    if (!sink || readiness.value !== Readiness.MODEL_LOADED)
      return

    const envelope: CueEnvelope = {
      cues: [{ kind: CueKind.CAPTURE }],
      source: CueSource.HOST,
      override: true,
      nonce: ++nonce,
      at: Date.now(),
      target: {
        modelDriverId: options.services.modelDriverId,
        surface: RendererMountSurfaceKind.PREVIEW,
        purpose: RendererMountPurpose.PREVIEW,
      },
    }

    try {
      const answer = await sink.handle(envelope)
      if (!answer.ok) {
        say(`capture failed: ${answer.error.message}`)
        return
      }
      const captured = answer.value.results.find(result => result.status === 'resolved' && result.value.kind === CueKind.CAPTURE)
      if (!captured || captured.status !== 'resolved' || captured.value.kind !== CueKind.CAPTURE) {
        say('capture refused')
        return
      }
      return { data: captured.value.data, mime: captured.value.mime }
    }
    catch (error) {
      say(`capture threw: ${errorMessageFrom(error) ?? String(error)}`)
    }
  }

  watch(selected, () => {
    loadedKey = undefined
    void loadSelectedIfReady()
  })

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
    mountRef,
    setMountRef,
    mountId,
    log,
    mountError,
    onStateChange,
    onMountError,
    onSelect,
    capture,
  }
}

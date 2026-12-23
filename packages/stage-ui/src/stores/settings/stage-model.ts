import type { DisplayModel, DisplayModelFile } from '../display-models'

import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { refManualReset, useEventListener } from '@vueuse/core'
import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import { DisplayModelFormat, useDisplayModelsStore } from '../display-models'

export type StageModelRenderer = 'live2d' | 'vrm' | 'spine' | 'mmd' | 'disabled' | undefined
export type GunslingerStance = 'off' | 'cat' | 'blk' | 'gray'

// HMR epoch (Strategy C): bumped by the single dispose ledger at the bottom of
// this module. Guards the selection watcher below against double model loads
// from a superseded generation. See docs/project-hmr-resilience-architecture.md.
let stageModelEpoch = 0

interface StageMatePositionPayload {
  modelId: string
  x: number
  y: number
  scale?: number
}

function isStageMatePositionPayload(value: unknown): value is StageMatePositionPayload {
  return typeof value === 'object'
    && value !== null
    && 'modelId' in value
    && typeof value.modelId === 'string'
    && 'x' in value
    && typeof value.x === 'number'
    && 'y' in value
    && typeof value.y === 'number'
    && (!('scale' in value) || value.scale === undefined || typeof value.scale === 'number')
}

/**
 * Whether this window is the Control Strip — the frameless floating bar, not a stage surface.
 *
 * The strip mirrors window state and draws no character, so it never resolves a stage model. Detected with the
 * predicate this module has always used (Electron plus the root hash); on the web build the root window renders the
 * stage, so `window.electron` keeps it out of the Control Strip branch there.
 */
export function isControlStripWindow(): boolean {
  return typeof window !== 'undefined'
    && Boolean(window.electron)
    && (window.location.hash === '#/' || window.location.hash === '')
}

export const useSettingsStageModel = defineStore('settings-stage-model', () => {
  let stageModelUpdateQueue: Promise<void> = Promise.resolve()
  const stageModelStorageKey = 'settings/stage/model'
  const gunslingerStanceStorageKey = 'settings/stage/gunslinger-stance'

  const stageModelSelectedState = useLocalStorageManualReset<string>(stageModelStorageKey, 'preset-live2d-1')
  const stageModelSelected = computed<string>({
    get: () => stageModelSelectedState.value,
    set: (value) => {
      stageModelSelectedState.value = value
    },
  })
  const stageModelSelectedDisplayModel = refManualReset<DisplayModel | undefined>(undefined)
  const stageModelSelectedUrl = refManualReset<string | undefined>(undefined)
  const stageModelSelectedFile = refManualReset<File | undefined>(undefined)
  const stageModelRenderer = refManualReset<StageModelRenderer>(undefined)

  const gunslingerStanceState = useLocalStorageManualReset<GunslingerStance>(gunslingerStanceStorageKey, 'off')
  const gunslingerStance = computed<GunslingerStance>({
    get: () => gunslingerStanceState.value,
    set: (val) => {
      gunslingerStanceState.value = val
    },
  })

  function cycleGunslingerStance(): GunslingerStance {
    const sequence: GunslingerStance[] = ['off', 'cat', 'blk', 'gray']
    const nextIdx = (sequence.indexOf(gunslingerStanceState.value) + 1) % sequence.length
    const next = sequence[nextIdx]
    gunslingerStanceState.value = next
    return next
  }

  const stageViewControlsEnabled = useLocalStorageManualReset<boolean>('settings/stage/view-controls-enabled', true)
  const stageViewControlsMode = ref<'x' | 'y' | 'z' | 'scale'>('scale')
  const lastReloadReason = ref<string | undefined>(undefined)
  const mmdTextureMap = ref<Map<string, string | ImageBitmap>>(new Map())

  function isSameFile(f1?: Blob | File, f2?: Blob | File) {
    if (f1 === f2)
      return true
    if (!f1 || !f2)
      return false
    if (f1.size !== f2.size)
      return false
    if (f1.type !== f2.type)
      return false

    const name1 = (f1 as File).name
    const name2 = (f2 as File).name
    if (name1 && name2 && name1 !== name2)
      return false

    const mod1 = (f1 as File).lastModified
    const mod2 = (f2 as File).lastModified
    if (mod1 && mod2 && mod1 !== mod2)
      return false

    return true
  }

  function revokeStageModelUrl(url?: string) {
    if (url?.startsWith('blob:')) {
      // Graceful delayed revocation: allow in-flight GLTFLoader/texture decoders to complete cleanly
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url)
        }
        catch {}
      }, 5000)
    }
  }

  function cleanupMmdTextures() {
    for (const value of mmdTextureMap.value.values()) {
      if (value instanceof ImageBitmap) {
        value.close()
      }
      else if (typeof value === 'string' && value.startsWith('blob:')) {
        URL.revokeObjectURL(value)
      }
    }
    mmdTextureMap.value.clear()
  }

  function replaceStageModelUrl(nextUrl?: string) {
    if (stageModelSelectedUrl.value === nextUrl)
      return

    revokeStageModelUrl(stageModelSelectedUrl.value)
    stageModelSelectedUrl.value = nextUrl
  }

  async function performUpdateStageModel() {
    const selectedModelId = stageModelSelectedState.value

    // NOTICE: Text-only companions resolve to `displayModelId === 'none'`.
    // Bail out here so booting or switching to them never emits a spurious
    // "Model not found (none)" toast from the lookup below.
    if (!selectedModelId || selectedModelId === 'none') {
      replaceStageModelUrl(undefined)
      cleanupMmdTextures()
      stageModelSelectedDisplayModel.value = undefined
      stageModelSelectedFile.value = undefined
      stageModelRenderer.value = 'disabled'
      return
    }

    // NOTICE: The Control Strip draws no stage. The Actor Stage window resolves and
    // mounts the character via the model-driver host. Resolving here only pulled the
    // display-model catalog and binaries into a window that needed a renderer label.
    // Return before catalog access so that window never instantiates the store.
    if (isControlStripWindow())
      return

    try {
      const displayModelsStore = useDisplayModelsStore()
      // NOTICE: the shell used to load the catalog before the first resolution, so
      // the lookup below could assume a populated list. A surface that hydrates on
      // mount can now be the first — await the catalog here or a preset reads as a
      // missing model.
      await displayModelsStore.ensureLoaded()
      const model = await displayModelsStore.getDisplayModel(selectedModelId)
      const modelFile = model?.type === 'file' ? model.file : undefined

      console.info('[StageModel:performUpdateStageModel] Fetched model from displayModelsStore:', {
        selectedModelId,
        modelFound: !!model,
        modelType: model?.type,
        modelFormat: model?.format,
        file: modelFile,
        fileType: typeof modelFile,
        fileIsFile: modelFile instanceof File,
        fileIsBlob: modelFile instanceof Blob,
        fileHasArrayBuffer: typeof modelFile?.arrayBuffer === 'function',
        fileKeys: modelFile && typeof modelFile === 'object'
          ? Object.keys(modelFile)
          : [],
      })

      if (!model) {
        console.warn(`[StageModel] Model with ID "${selectedModelId}" not found — absent from IndexedDB or unreadable.`)
        toast.error(`Model not found (${selectedModelId}). Preserving current stage model.`)
        return
      }

      if (model.type === 'file') {
        if (!model.file || typeof model.file.arrayBuffer !== 'function') {
          console.warn(`[StageModel] Model file is missing or is not a valid Blob/File instance for model ${model.id}:`, model.file)
          toast.error(`Failed to load model "${model.name || model.id}": file is missing or corrupt.`)
          return
        }

        // If we already have a URL for this exact model and file, don't re-create it.
        // Re-creating the URL triggers replaceStageModelUrl which revokes the active one.
        const isSameModel = stageModelSelectedDisplayModel.value?.id === model.id
        const isSameFileData = isSameFile(stageModelSelectedFile.value, model.file)
        if ((isSameModel || isSameFileData) && stageModelSelectedUrl.value?.startsWith('blob:')) {
          stageModelSelectedDisplayModel.value = model
          stageModelSelectedFile.value = model.file
          // Update renderer just in case
          switch (model.format) {
            case DisplayModelFormat.Live2dZip:
              stageModelRenderer.value = 'live2d'
              break
            case DisplayModelFormat.VRM:
              stageModelRenderer.value = 'vrm'
              break
            case DisplayModelFormat.SpineZip:
              stageModelRenderer.value = 'spine'
              break
            case DisplayModelFormat.PMXZip:
            case DisplayModelFormat.PMXDirectory:
            case DisplayModelFormat.PMD:
              stageModelRenderer.value = 'mmd'
              break
            default:
              stageModelRenderer.value = 'disabled'
              break
          }
          return
        }

        if (model.format === DisplayModelFormat.PMXZip || model.format === DisplayModelFormat.PMD) {
          try {
            const textureFiles = await displayModelsStore.getDisplayModelTextures(model.id)

            cleanupMmdTextures()

            const map = new Map<string, string | ImageBitmap>()
            await Promise.all(textureFiles.map(async (tex) => {
              const pathKey = tex.relativePath.toLowerCase()
              if (pathKey.endsWith('.tga')) {
                map.set(pathKey, URL.createObjectURL(tex.file))
                return
              }
              try {
                const bitmap = await createImageBitmap(tex.file)
                map.set(pathKey, bitmap)
              }
              catch (e) {
                console.warn(`[StageModel] Failed to pre-decode ${tex.relativePath}, falling back to Blob URL:`, e)
                map.set(pathKey, URL.createObjectURL(tex.file))
              }
            }))
            mmdTextureMap.value = map

            const nextUrl = `${URL.createObjectURL(model.file)}#${model.file.name}`
            replaceStageModelUrl(nextUrl)
            stageModelSelectedFile.value = model.file
          }
          catch (e) {
            console.error('[StageModel] Failed to load MMD textures:', e)
            const nextUrl = URL.createObjectURL(model.file)
            replaceStageModelUrl(nextUrl)
            stageModelSelectedFile.value = model.file
          }
        }
        else {
          const nextUrl = URL.createObjectURL(model.file)
          replaceStageModelUrl(nextUrl)
          stageModelSelectedFile.value = model.file
        }
      }
      else if (model.type === 'url') {
        // For URL types, we only update if it actually changed
        if (stageModelSelectedUrl.value !== model.url) {
          replaceStageModelUrl(model.url)
        }
        stageModelSelectedFile.value = undefined
      }

      switch (model.format) {
        case DisplayModelFormat.Live2dZip:
          stageModelRenderer.value = 'live2d'
          break
        case DisplayModelFormat.VRM:
          stageModelRenderer.value = 'vrm'
          break
        case DisplayModelFormat.SpineZip:
          stageModelRenderer.value = 'spine'
          break
        case DisplayModelFormat.PMXZip:
        case DisplayModelFormat.PMXDirectory:
        case DisplayModelFormat.PMD:
          stageModelRenderer.value = 'mmd'
          break
        default:
          stageModelRenderer.value = 'disabled'
          break
      }

      stageModelSelectedDisplayModel.value = model

      // Sync VRM model to Stage-Mate disk cache via Option A (Query-First Cache Gate)
      if (model.format === DisplayModelFormat.VRM && model.type === 'file' && model.file) {
        syncVrmToStageMate(model).catch((err) => {
          console.warn('[StageModel] Stage-Mate cache sync warning:', err)
        })
      }
    }
    catch (error) {
      console.error('[StageModel] Failed to update stage model:', error)
      toast.error(`Failed to load stage model. Preserving current model.`)
    }
  }

  // A resolution in flight for the same id absorbs further requests. Boot sends it three
  // times (two card watchers, then stage mount) before any await settles; otherwise the
  // queue re-read the model from IndexedDB and minted another blob URL. Only concurrent
  // duplicates collapse; an explicit refresh still runs after settle.
  let resolutionInFlight: { id: string, task: Promise<void> } | null = null

  async function updateStageModel(reason?: string): Promise<void> {
    if (reason)
      lastReloadReason.value = reason

    const selectedId = stageModelSelectedState.value
    if (resolutionInFlight && resolutionInFlight.id === selectedId)
      return resolutionInFlight.task

    const task = stageModelUpdateQueue.then(async () => {
      await performUpdateStageModel()
    }).catch((err) => {
      console.error('[StageModel] Queue error:', err)
    })

    stageModelUpdateQueue = task
    resolutionInFlight = { id: selectedId, task }
    void task.finally(() => {
      if (resolutionInFlight?.task === task)
        resolutionInFlight = null
    })
    return task
  }

  async function initializeStageModel(reason?: string) {
    await updateStageModel(reason || 'initialization')
  }

  let inFlightSyncModelId = ''
  async function syncVrmToStageMate(model: DisplayModelFile): Promise<void> {
    if (typeof window === 'undefined' || !window.electron || !model.file)
      return

    if (inFlightSyncModelId === model.id)
      return

    inFlightSyncModelId = model.id

    try {
      const { useElectronEventaInvoke } = await import('@proj-airi/electron-vueuse')
      const { electronStageMateEnsureModel, electronStageMateSaveModel } = await import('@proj-airi/stage-shared')
      const { usePositioningStore } = await import('./positioning')
      const positioningStore = usePositioningStore()
      const pos = positioningStore.getPosition(model.id)
      const rawPos = pos
        ? {
            x: Number(pos.x ?? 0),
            y: Number(pos.y ?? 0),
            scale: Number(pos.scale ?? 1),
          }
        : { x: 0, y: 0, scale: 1 }

      const ensureModel = useElectronEventaInvoke(electronStageMateEnsureModel)
      const saveModel = useElectronEventaInvoke(electronStageMateSaveModel)

      const checkRes = await ensureModel({
        modelId: String(model.id),
        modelName: String(model.name || 'model.vrm'),
        position: rawPos,
      })

      if (checkRes?.status === 'need_binary') {
        console.info(`[StageModel] Stage-Mate cache MISS for ${model.id}. Transferring binary to Main process...`)
        const arrayBuffer = await model.file.arrayBuffer()
        await saveModel({
          modelId: String(model.id),
          modelName: String(model.name || 'model.vrm'),
          data: new Uint8Array(arrayBuffer),
          position: rawPos,
        })
        console.info(`[StageModel] Stage-Mate cache saved for ${model.id}.`)
      }
      else {
        console.info(`[StageModel] Stage-Mate cache HIT for ${model.id}. Zero binary transferred across IPC.`)
      }
    }
    catch (err) {
      console.warn('[StageModel] Failed to sync model with Stage-Mate:', err)
    }
    finally {
      if (inFlightSyncModelId === model.id) {
        setTimeout(() => {
          if (inFlightSyncModelId === model.id)
            inFlightSyncModelId = ''
        }, 500)
      }
    }
  }

  // Named (not inline) so the HMR dispose ledger below can remove exactly this
  // listener. An inline arrow would be unremovable, duplicating positioning
  // writes on every reload of this module.
  const handleStageMatePositionChanged = async (_event: unknown, data: unknown) => {
    if (!isStageMatePositionPayload(data))
      return
    try {
      const { usePositioningStore } = await import('./positioning')
      const positioningStore = usePositioningStore()
      positioningStore.setPosition(data.modelId, {
        x: data.x,
        y: data.y,
        scale: data.scale ?? 1,
      })
    }
    catch {}
  }

  if (typeof window !== 'undefined' && window.electron?.ipcRenderer) {
    window.electron.ipcRenderer.on('stage-mate:model-position-changed', handleStageMatePositionChanged)
    // Stash on shared hot.data so the dispose ledger below removes exactly
    // this generation's listener (setup-scope closures are otherwise unreachable).
    const hotData = import.meta.hot?.data as { stageMatePositionHandler?: typeof handleStageMatePositionChanged } | undefined
    if (hotData)
      hotData.stageMatePositionHandler = handleStageMatePositionChanged
  }

  useEventListener('unload', () => {
    revokeStageModelUrl(stageModelSelectedUrl.value)
    cleanupMmdTextures()
  })

  // Epoch-guarded: a superseded generation's watcher must not fire heavy
  // model reloads (IndexedDB fetch + blob URL churn) after HMR re-evaluation.
  const setupEpoch = stageModelEpoch
  watch(stageModelSelectedState, (_newValue, _oldValue) => {
    if (setupEpoch !== stageModelEpoch)
      return
    void updateStageModel('manual selection')
  })

  async function resetState() {
    revokeStageModelUrl(stageModelSelectedUrl.value)

    stageModelSelectedState.reset()
    stageModelSelectedDisplayModel.reset()
    stageModelSelectedUrl.reset()
    stageModelSelectedFile.reset()
    stageModelRenderer.reset()
    stageViewControlsEnabled.reset()
    stageViewControlsMode.value = 'scale'
    cleanupMmdTextures()

    await updateStageModel('reset state')
  }

  return {
    stageModelRenderer,
    stageModelSelected,
    stageModelSelectedUrl,
    stageModelSelectedFile,
    stageModelSelectedDisplayModel,
    stageViewControlsEnabled,
    stageViewControlsMode,
    gunslingerStance,
    cycleGunslingerStance,
    lastReloadReason,
    mmdTextureMap,

    initializeStageModel,
    updateStageModel,
    resetState,
  }
})

// Not a pure Phase-0B store: it owns an ipcRenderer listener, Blob URLs, and
// ImageBitmaps, so accept duplicates native listeners per reload. Use Accept, a single
// dispose ledger (Strategy E), and an epoch guard (Strategy C). Blob/ImageBitmap refs
// transfer via Pinia state; the unload listener is idempotent. Production is a no-op.
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useSettingsStageModel, import.meta.hot))

  import.meta.hot.dispose(() => {
    stageModelEpoch++
    try {
      const ipc = (typeof window !== 'undefined'
        ? window.electron?.ipcRenderer
        : undefined) as
        | { removeListener: (channel: string, listener: (...args: unknown[]) => void) => void }
        | undefined
      const stashed = (import.meta.hot?.data as { stageMatePositionHandler?: (...args: unknown[]) => void } | undefined)?.stageMatePositionHandler
      if (typeof ipc?.removeListener === 'function' && stashed)
        ipc.removeListener('stage-mate:model-position-changed', stashed)
    }
    catch (err) {
      console.warn('[StageModel:HMR] Listener removal during HMR dispose failed:', err)
    }
  })
}

import { debug } from '@proj-airi/stage-shared'
import { useBroadcastChannel } from '@vueuse/core'
import { toRaw, watch } from 'vue'

import { useBackgroundStore } from '../stores/background'

/**
 * The selfie request a stage receives over `airi:stage-capture`, raised from anywhere that is not the stage itself:
 * the Control Strip's selfie button, the card grid's avatar snapshot and Discord's image replies all post it and none
 * of them draw the character, so the request has to address whichever window does.
 */
export interface StageCaptureRequest {
  characterId: string
  includeBg: boolean
  channelId?: string
}

export interface UseStageCaptureOptions {
  /**
   * The canvas the stage currently draws into, if it has one. Only the legacy scene can answer: a driver mount's
   * pixels arrive through the capture cue instead, so this is the compositing fallback's source and nothing else.
   */
  canvasElement: () => HTMLCanvasElement | undefined
  /**
   * A model-only frame from whichever renderer draws in this window 鈥?the driver's `CAPTURE` cue when there is one,
   * the legacy scene otherwise. The caller owns that switch (P3-D26); this composable only decides *when* to ask.
   */
  captureModelFrame: () => Promise<Blob | null>
}

interface ElectronStageWindow extends Window {
  electron?: {
    ipcRenderer?: {
      invoke: (channel: string) => Promise<ArrayBuffer | null>
    }
  }
}

/**
 * Listens for the stage's selfie requests and turns one into a stored background.
 *
 * Three sources, in order of preference:
 *
 * 1. **The Electron window screenshot** (`stage:capture-window`), cropped around the character. This is the only path
 *    that includes the live background *and* whatever the stage window composites on top (particles, overlays).
 * 2. **Compositing the model canvas over the active background image**, when the IPC is unavailable or failed 鈥?a
 *    browser has no window screenshot, so web and Pocket always take this branch when a background is set.
 * 3. **A model-only frame** from `captureModelFrame()`, which is what both of the above fall back to.
 *
 * The result is written as a `selfie` background (with `discordChannelId` when the request came from Discord), which
 * is what every consumer of the channel actually wanted: none of them wants a `Blob`.
 */
export function useStageCapture(options: UseStageCaptureOptions) {
  const backgroundStore = useBackgroundStore()
  const { data: stageCaptureSignal } = useBroadcastChannel<StageCaptureRequest, StageCaptureRequest>({ name: 'airi:stage-capture' })

  watch(stageCaptureSignal, async (val) => {
    // The channel's payload is a plain object from another window; `toRaw` keeps a reactive proxy out of the flow.
    const request = toRaw(val)
    debug('[stage-capture] received stage capture broadcast signal (raw):', request)
    if (!request?.characterId) {
      debug('[stage-capture] Broadcast signal missing characterId. val:', request)
      return
    }

    try {
      const includeBg = request.includeBg ?? true
      let blob: Blob | null = null

      if (includeBg) {
        const electronWindow = typeof window !== 'undefined' ? window as ElectronStageWindow : undefined
        if (electronWindow?.electron?.ipcRenderer) {
          debug('[stage-capture] Taking stage window screenshot via Electron IPC')
          try {
            const buffer = await electronWindow.electron.ipcRenderer.invoke('stage:capture-window')
            if (buffer) {
              const rawBlob = new Blob([buffer], { type: 'image/png' })
              const windowWidth = window.innerWidth
              const windowHeight = window.innerHeight
              const cropSize = Math.min(windowWidth * 0.95, windowHeight * 0.95)
              const cropLeft = (windowWidth - cropSize) / 2
              const cropTop = Math.min(windowHeight * 0.15, windowHeight - cropSize)

              debug('[stage-capture] Cropping window screenshot to:', { cropLeft, cropTop, cropSize })
              blob = await cropScreenshot(rawBlob, cropLeft, cropTop, cropSize)
            }
          }
          catch (ipcErr) {
            console.error('[stage-capture] Failed capturing stage window via IPC:', ipcErr)
          }
        }

        // IPC is unavailable or failed: put the model frame on the active background ourselves.
        if (!blob && backgroundStore.activeBackgroundUrl) {
          const canvas = options.canvasElement()
          if (canvas) {
            debug('[stage-capture] Fallback: Compositing model canvas with background:', backgroundStore.activeBackgroundUrl)
            blob = await compositeOverBackground(canvas, backgroundStore.activeBackgroundUrl)
          }
        }
      }

      if (!blob) {
        debug('[stage-capture] Fetching standard model-only frame capture')
        blob = await options.captureModelFrame()
      }

      debug('[stage-capture] captureModelFrame completed. Returned blob:', blob)
      if (!blob) {
        debug('[stage-capture] captureModelFrame returned a falsy or empty blob:', blob)
        return
      }

      const title = `Selfie - ${new Date().toLocaleString()}`
      const metadata = request.channelId
        ? { discordChannelId: request.channelId }
        : undefined
      await backgroundStore.addBackground('selfie', blob, title, undefined, request.characterId, undefined, undefined, undefined, metadata)
      debug('[stage-capture] successfully added selfie background to store.')
    }
    catch (err) {
      console.error('[stage-capture] error during stage capture flow:', err)
    }
  })
}

/** Draws `modelCanvas` over `bgUrl`, both cover-fitted to the model canvas' size. */
async function compositeOverBackground(modelCanvas: HTMLCanvasElement, bgUrl: string): Promise<Blob | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = modelCanvas.width
      canvas.height = modelCanvas.height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(null)
        return
      }

      // Draw background keeping cover aspect ratio
      const canvasRatio = canvas.width / canvas.height
      const imgRatio = img.width / img.height
      let drawWidth = canvas.width
      let drawHeight = canvas.height
      let offsetX = 0
      let offsetY = 0

      if (imgRatio > canvasRatio) {
        drawWidth = canvas.height * imgRatio
        offsetX = (canvas.width - drawWidth) / 2
      }
      else {
        drawHeight = canvas.width / imgRatio
        offsetY = (canvas.height - drawHeight) / 2
      }

      ctx.drawImage(img, offsetX, offsetY, drawWidth, drawHeight)

      // Draw model canvas on top
      ctx.drawImage(modelCanvas, 0, 0)

      canvas.toBlob(resolve, 'image/png')
    }
    img.onerror = () => {
      console.error('[stage-capture] Failed to load background image for composition:', bgUrl)
      resolve(null)
    }
    img.src = bgUrl
  })
}

/** Crops the centred square out of a device-pixel-ratio window screenshot. */
async function cropScreenshot(screenshotBlob: Blob, cropLeft: number, cropTop: number, cropSize: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const dpr = img.width / window.innerWidth
      const canvas = document.createElement('canvas')
      canvas.width = cropSize * dpr
      canvas.height = cropSize * dpr
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(null)
        return
      }

      const sX = cropLeft * dpr
      const sY = cropTop * dpr
      const sWidth = cropSize * dpr
      const sHeight = cropSize * dpr

      ctx.drawImage(img, sX, sY, sWidth, sHeight, 0, 0, cropSize * dpr, cropSize * dpr)
      canvas.toBlob(resolve, 'image/png')
    }
    img.onerror = () => {
      console.error('[stage-capture] Failed to load screenshot for cropping')
      resolve(null)
    }
    img.src = URL.createObjectURL(screenshotBlob)
  })
}

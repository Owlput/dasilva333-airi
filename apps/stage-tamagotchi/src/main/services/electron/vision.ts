import type { createContext } from '@moeru/eventa/adapters/electron/main'

import process from 'node:process'

import { defineInvokeHandler } from '@moeru/eventa'
import { getElectronScreenCaptureMainRuntime } from '@proj-airi/multimodal-sdk'
import { visionCaptureScreen, visionCheckPermission, visionGetPrimaryDisplaySize, visionRequestPermission } from '@proj-airi/stage-shared'
import { screen } from 'electron'

/**
 * Screen capture service that provides high-level screen/window capture
 * functionality via Eventa/IPC.
 */
export function createVisionService(params: { context: ReturnType<typeof createContext>['context'] }) {
  // Global permission checks (available to all windows)
  defineInvokeHandler(params.context, visionCheckPermission, async () => {
    try {
      return getElectronScreenCaptureMainRuntime().checkMacOSScreenCapturePermission()
    }
    catch {
      return 'granted' // Fallback for non-macOS
    }
  })

  defineInvokeHandler(params.context, visionRequestPermission, async () => {
    try {
      getElectronScreenCaptureMainRuntime().requestMacOSScreenCapturePermission()
    }
    catch {
      // Ignore on non-macOS
    }
  })

  defineInvokeHandler(params.context, visionGetPrimaryDisplaySize, async () => {
    try {
      const display = screen.getPrimaryDisplay()
      return {
        width: display.size.width,
        height: display.size.height,
        scaleFactor: display.scaleFactor,
      }
    }
    catch {
      return null
    }
  })

  let mainProcessCaptureCount = 0

  // NOTICE: NativeImage/GPU-compositor pressure lives in the main process heap,
  // which renderer performance.memory probes cannot see (flat 200-550MB V8
  // while system memory ballooned). Log main RSS + system memory every N
  // captures so airi.log shows the native side of the 2-5s polling loop.
  let captureTickCount = 0
  const MAIN_PROBE_EVERY_TICKS = 30

  function logMainMemoryProbe(): void {
    try {
      const mu = process.memoryUsage()
      const sys = process.getSystemMemoryInfo()
      const toMB = (kb: number) => Math.round(kb / 1024)
      console.info(
        `[MEM-PROBE] [vision-main] tick=${captureTickCount} | RSS: ${toMB(mu.rss)} MB (heap ${toMB(mu.heapUsed)}/${toMB(mu.heapTotal)} MB, external ${toMB(mu.external)} MB) | System free: ${toMB(sys.free)} MB / ${toMB(sys.total)} MB, swapFree: ${toMB(sys.swapFree)} MB`,
      )
    }
    catch {
      // getSystemMemoryInfo unavailable (non-Electron test harness) — skip silently
    }
  }

  defineInvokeHandler(params.context, visionCaptureScreen, async (options) => {
    console.info('[Vision Service] visionCaptureScreen requested:', JSON.stringify(options))
    captureTickCount++
    if (captureTickCount % MAIN_PROBE_EVERY_TICKS === 0)
      logMainMemoryProbe()
    try {
      mainProcessCaptureCount++
      if (mainProcessCaptureCount % 20 === 0) {
        const mem = process.memoryUsage()
        console.info(`[Vision Service:MEM] [MAIN-PROC] Capture #${mainProcessCaptureCount} | RSS: ${(mem.rss / 1024 / 1024).toFixed(1)} MB | Heap: ${(mem.heapUsed / 1024 / 1024).toFixed(1)} / ${(mem.heapTotal / 1024 / 1024).toFixed(1)} MB | External: ${(mem.external / 1024 / 1024).toFixed(1)} MB | ArrayBuffers: ${((mem.arrayBuffers || 0) / 1024 / 1024).toFixed(1)} MB`)
      }

      const result = await getElectronScreenCaptureMainRuntime().captureElectronScreenSnapshot(options)
      if (!result)
        console.warn('[Vision Service] Screen capture returned no image.')

      return result
    }
    catch (err) {
      console.error('[Vision Service] Capture failed in Main process:', err)
      return null
    }
  })
}

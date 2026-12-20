import type { ElectronScreenSnapshot, ElectronScreenSnapshotOptions } from '@proj-airi/multimodal-sdk'
import type { DesktopCapturerSource, SourcesOptions } from 'electron'

import { desktopCapturer, screen } from 'electron'

export type { ElectronScreenSnapshot, ElectronScreenSnapshotOptions } from '@proj-airi/multimodal-sdk'

function resolveThumbnailSize(options?: ElectronScreenSnapshotOptions): { width: number, height: number } {
  // Hard ceiling to protect Chromium's GPU compositor and Web Worker VRAM from runaway allocation.
  const MAX_CAPTURE_WIDTH = 1920
  const MAX_CAPTURE_HEIGHT = 1080

  if (!options?.native && options?.width && options?.height) {
    const scale = Math.min(1, MAX_CAPTURE_WIDTH / options.width, MAX_CAPTURE_HEIGHT / options.height)
    return {
      width: Math.max(1, Math.round(options.width * scale)),
      height: Math.max(1, Math.round(options.height * scale)),
    }
  }

  try {
    const display = screen.getPrimaryDisplay()
    const scaleFactor = display.scaleFactor || 1
    let physicalWidth = Math.round(display.size.width * scaleFactor)
    let physicalHeight = Math.round(display.size.height * scaleFactor)

    if (!options?.native) {
      const percent = options?.downscalePercent
      if (percent != null && percent > 0 && percent < 100) {
        physicalWidth = Math.round(physicalWidth * percent / 100)
        physicalHeight = Math.round(physicalHeight * percent / 100)
      }
    }

    const scale = Math.min(1, MAX_CAPTURE_WIDTH / physicalWidth, MAX_CAPTURE_HEIGHT / physicalHeight)
    return {
      width: Math.max(1, Math.round(physicalWidth * scale)),
      height: Math.max(1, Math.round(physicalHeight * scale)),
    }
  }
  catch {
    return { width: 1920, height: 1080 }
  }
}

/** Captures one desktop source thumbnail through Electron's native desktopCapturer. */
export async function captureElectronScreenSnapshot(options: ElectronScreenSnapshotOptions = {}): Promise<ElectronScreenSnapshot | null> {
  const types: ('screen' | 'window')[] = options.type === 'window'
    ? ['window']
    : ['screen']
  const thumbnailSize = resolveThumbnailSize(options)
  const sources = await desktopCapturer.getSources({ types, thumbnailSize })

  if (sources.length === 0)
    return null

  let selectedSource: DesktopCapturerSource | undefined = options.sourceId
    ? sources.find(source => source.id === options.sourceId)
    : sources[0]

  // Fallback: if sources[0] is problematic, find a screen source with a valid-looking id.
  if (!selectedSource) {
    selectedSource = sources.find(source => source.name.toLowerCase().includes('screen') || source.id.startsWith('screen:')) || sources[0]
  }
  if (!selectedSource)
    return null

  try {
    if (selectedSource.thumbnail.isEmpty())
      return null

    const dataUrl = selectedSource.thumbnail.toDataURL()
    // If the dataUrl is too short, it is likely a transparent or failed capture.
    if (!dataUrl || dataUrl.length < 1000)
      return null

    return {
      dataUrl,
      timestamp: Date.now(),
    }
  }
  finally {
    // Explicitly dereference and empty sources to release native bitmap handles in Chromium's GPU process.
    sources.length = 0
    selectedSource = undefined
  }
}

/** Lists desktop capture sources through Electron's native desktopCapturer. */
export function listElectronDesktopSources(options: SourcesOptions): Promise<DesktopCapturerSource[]> {
  return desktopCapturer.getSources(options)
}

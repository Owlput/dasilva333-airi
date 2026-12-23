import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { BrowserWindow, IpcMainEvent } from 'electron'

import type { WidgetsWindowManager } from '../../../windows/widgets'

import { defineInvokeHandlers } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import { artistryComfyHealthCheck, artistryGenerateHeadless } from '@proj-airi/stage-shared'

import { widgetsAdd, widgetsClear, widgetsFetch, widgetsHideWindow, widgetsOpenWindow, widgetsPrepareWindow, widgetsRemove, widgetsUpdate } from '../../../../shared/eventa'
import { generateHeadless } from './artistry-bridge'

interface InvokeOptions {
  raw?: { ipcMainEvent?: IpcMainEvent }
}

interface ComfySystemStats {
  devices?: Array<{ name?: string, vram_total?: number }>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isComfySystemStats(value: unknown): value is ComfySystemStats {
  if (!isRecord(value))
    return false
  if (value.devices === undefined)
    return true
  if (!Array.isArray(value.devices))
    return false
  return value.devices.every(device =>
    isRecord(device)
    && (device.name === undefined || typeof device.name === 'string')
    && (device.vram_total === undefined || typeof device.vram_total === 'number'))
}

function isFromWindow(options: InvokeOptions | undefined, window: BrowserWindow) {
  const sender = options?.raw?.ipcMainEvent?.sender
  if (!sender)
    return false

  if (sender.id === window.webContents.id)
    return true

  if (window.webContents.devToolsWebContents && sender.id === window.webContents.devToolsWebContents.id)
    return true

  return false
}

export function createWidgetsService(params: { context: ReturnType<typeof createContext>['context'], widgetsManager: WidgetsWindowManager, window: BrowserWindow }) {
  defineInvokeHandlers(params.context, {
    widgetsPrepareWindow,
    widgetsOpenWindow,
    widgetsAdd,
    widgetsUpdate,
    widgetsRemove,
    widgetsClear,
    widgetsFetch,
    widgetsHideWindow,
    artistryGenerateHeadless,
    artistryComfyHealthCheck,
  }, {
    widgetsPrepareWindow: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return params.widgetsManager!.prepareWidgetWindow(payload ?? undefined)
    },
    widgetsOpenWindow: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return params.widgetsManager!.openWindow(payload ?? undefined)
    },
    widgetsAdd: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return payload
        ? params.widgetsManager!.pushWidget(payload)
        : undefined
    },
    widgetsUpdate: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return payload
        ? params.widgetsManager!.updateWidget(payload)
        : undefined
    },
    widgetsRemove: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return payload?.id
        ? params.widgetsManager!.removeWidget(payload.id)
        : undefined
    },
    widgetsClear: async (_payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return params.widgetsManager!.clearWidgets()
    },
    widgetsFetch: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return payload?.id
        ? params.widgetsManager!.getWidgetSnapshot(payload.id)
        : undefined
    },
    widgetsHideWindow: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return undefined
      return params.widgetsManager!.hideWindow(payload ?? undefined)
    },
    artistryGenerateHeadless: async (payload, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        return { error: 'Unauthorized window' }
      if (!payload)
        return { error: 'Payload missing' }
      try {
        return await generateHeadless(payload)
      }
      catch (error: unknown) {
        return { error: errorMessageFrom(error) ?? String(error) }
      }
    },
    artistryComfyHealthCheck: async (payload: { url: string }, options) => {
      if (!isFromWindow(options as InvokeOptions, params.window))
        throw new Error('Unauthorized window')
      const url = payload?.url
      if (!url)
        throw new Error('Missing URL')
      try {
        const resp = await fetch(`${url}/system_stats`)
        if (!resp.ok)
          throw new Error(`HTTP ${resp.status}`)
        const data: unknown = await resp.json()
        if (!isComfySystemStats(data))
          throw new Error('Invalid ComfyUI system stats response')
        const gpus = data.devices?.map(d => d.name).join(', ') || 'Unknown GPU'
        const vram = data.devices?.[0]?.vram_total
        const vramStr = vram
          ? `${(vram / 1024 / 1024 / 1024).toFixed(1)} GB`
          : ''
        return { gpus, vramStr }
      }
      catch (e: unknown) {
        const message = errorMessageFrom(e) ?? String(e)
        if (message.includes('fetch') || message.includes('CORS') || message.includes('Forbidden') || message.includes('fetch failed')) {
          throw new Error('CORS')
        }
        throw e
      }
    },
  })
}

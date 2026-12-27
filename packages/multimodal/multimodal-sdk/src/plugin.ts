import type { AudioCaptureRuntime, BrowserCaptureRuntime, ElectronScreenCaptureMainRuntime, ElectronScreenCaptureRendererRuntime, ImageFileSourceRuntime, MultimodalInputRuntime, SpeechAnalysisRuntime } from './runtime'
import type { GraphNodeDefinition } from './types'

import { registerMultimodalGraphNodes } from './graph-nodes'
import {
  registerAudioCaptureRuntime,
  registerBrowserCaptureRuntime,
  registerElectronScreenCaptureMainRuntime,
  registerElectronScreenCaptureRendererRuntime,
  registerImageFileSourceRuntime,
  registerMultimodalInputRuntime,
  registerSpeechAnalysisRuntime,
} from './runtime'

/** Bumped when the multimodal runtime plugin contract changes incompatibly. */
export const MULTIMODAL_RUNTIME_PLUGIN_API = 3

/** The SDK key the plugin host hands runtime contribution modules to. */
export const MULTIMODAL_SDK_KEY = 'multimodal'

/**
 * The host-owned registration interface a runtime plugin is handed at install.
 * The host and its exposed SDK share one module instance; a self-contained
 * plugin bundle has its own. The plugin must therefore register through this
 * object instead of calling the bundled registry functions directly.
 */
export interface MultimodalRuntimeRegistrar {
  registerBrowserCaptureRuntime: (runtime: BrowserCaptureRuntime) => () => void
  registerAudioCaptureRuntime: (runtime: AudioCaptureRuntime) => () => void
  registerImageFileSourceRuntime: (runtime: ImageFileSourceRuntime) => () => void
  registerElectronScreenCaptureMainRuntime: (runtime: ElectronScreenCaptureMainRuntime) => () => void
  registerElectronScreenCaptureRendererRuntime: (runtime: ElectronScreenCaptureRendererRuntime) => () => void
  registerMultimodalInputRuntime: (runtime: MultimodalInputRuntime) => () => void
  registerSpeechAnalysisRuntime: (runtime: SpeechAnalysisRuntime) => () => void
  /**
   * Contribute graph nodes that process multimodal inputs, such as a sink.
   * New `MediaHost` instances mount them; existing hosts keep their snapshot.
   */
  registerGraphNodes: (definitions: readonly GraphNodeDefinition<never>[]) => () => void
}

export interface MultimodalRuntimePlugin {
  apiVersion: number
  id: string
  /**
   * Register the runtime contribution through the host-supplied registrar and
   * return its withdrawal. The plugin host calls this on hand-off and calls
   * the withdrawal on disable/reload.
   */
  install: (registrar: MultimodalRuntimeRegistrar) => () => void
}

export type MultimodalRuntimeContribution
  = | BrowserCaptureRuntime
    | AudioCaptureRuntime
    | ImageFileSourceRuntime
    | ElectronScreenCaptureMainRuntime
    | ElectronScreenCaptureRendererRuntime
    | MultimodalInputRuntime
    | SpeechAnalysisRuntime

export function defineMultimodalRuntimePlugin(
  plugin: Omit<MultimodalRuntimePlugin, 'apiVersion'>,
): MultimodalRuntimePlugin {
  return { apiVersion: MULTIMODAL_RUNTIME_PLUGIN_API, ...plugin }
}

export function isMultimodalRuntimePlugin(value: unknown): value is MultimodalRuntimePlugin {
  if (typeof value !== 'object' || value === null)
    return false
  const candidate = value as Partial<MultimodalRuntimePlugin>
  return typeof candidate.apiVersion === 'number'
    && typeof candidate.id === 'string'
    && typeof candidate.install === 'function'
}

function pluginOf(module: unknown): MultimodalRuntimePlugin | undefined {
  if (typeof module === 'object' && module !== null) {
    const named = (module as { multimodalPlugin?: unknown }).multimodalPlugin
    if (isMultimodalRuntimePlugin(named))
      return named
  }
  if (isMultimodalRuntimePlugin(module))
    return module
  if (typeof module === 'object' && module !== null) {
    const exported = (module as { default?: unknown }).default
    if (isMultimodalRuntimePlugin(exported))
      return exported
  }
  return undefined
}

export interface MultimodalRuntimeHookInfo {
  address: string
}

export interface MultimodalRuntimeSdkHook {
  handoffTimeoutMs: number
  disableTimeoutMs: number
  onHandoffInProcess: (namespace: unknown, info: MultimodalRuntimeHookInfo) => void
  onDisable: (info: MultimodalRuntimeHookInfo) => void
}

/**
 * The destination interpretation of a multimodal runtime plugin hand-off. The
 * return shape matches the plugin SDK's structural `SdkHook`, without importing
 * the platform SDK into the contract package.
 */
export function createMultimodalRuntimeSdkHook(): MultimodalRuntimeSdkHook {
  const installed = new Map<string, () => void>()
  const registrar: MultimodalRuntimeRegistrar = {
    registerBrowserCaptureRuntime,
    registerAudioCaptureRuntime,
    registerImageFileSourceRuntime,
    registerElectronScreenCaptureMainRuntime,
    registerElectronScreenCaptureRendererRuntime,
    registerMultimodalInputRuntime,
    registerSpeechAnalysisRuntime,
    registerGraphNodes: registerMultimodalGraphNodes,
  }

  function withdraw(address: string): void {
    const dispose = installed.get(address)
    if (!dispose)
      return
    installed.delete(address)
    dispose()
  }

  return {
    handoffTimeoutMs: 15_000,
    disableTimeoutMs: 5_000,

    onHandoffInProcess: (namespace, info) => {
      const plugin = pluginOf(namespace)
      if (!plugin) {
        throw new TypeError(`"${info.address}" declares the ${MULTIMODAL_SDK_KEY} SDK but hands off no MultimodalRuntimePlugin (apiVersion ${MULTIMODAL_RUNTIME_PLUGIN_API})`)
      }
      if (plugin.apiVersion !== MULTIMODAL_RUNTIME_PLUGIN_API) {
        throw new TypeError(`"${info.address}" was authored against multimodal runtime plugin api ${plugin.apiVersion}; this app speaks ${MULTIMODAL_RUNTIME_PLUGIN_API}`)
      }

      withdraw(info.address)
      const dispose = plugin.install(registrar)
      if (typeof dispose !== 'function')
        throw new TypeError(`"${info.address}" did not return a runtime withdrawal from install()`)

      installed.set(info.address, dispose)
    },

    onDisable: (info) => {
      withdraw(info.address)
    },
  }
}

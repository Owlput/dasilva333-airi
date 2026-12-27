/**
 * The inference-provider runtime-plugin hand-off.
 *
 * A runtime plugin is emitted as a self-contained module with its own copy of
 * this SDK. It therefore registers through the host-supplied registrar instead
 * of importing the module-level provider directory directly: the directory the
 * application reads must be the one the host wrote.
 */

import type { ProviderRegistration } from './provider-contract'

import { registerProvider, unregisterProvider } from './provider-contract'

/** Bumped when the runtime-plugin contract changes incompatibly. */
export const INFERENCE_RUNTIME_PLUGIN_API = 1

/** The plugin-platform SDK key for inference-provider contributions. */
export const INFERENCE_PROVIDER_SDK_KEY = 'inference'

export interface InferenceRuntimeRegistrar {
  /**
   * Register a provider in the host's inference directory. The returned
   * withdrawal removes this exact registration; replacing it with another one
   * and then withdrawing the old owner leaves the replacement in place.
   */
  registerProvider: (registration: ProviderRegistration) => () => void
}

export interface InferenceRuntimePlugin {
  apiVersion: number
  id: string
  install: (registrar: InferenceRuntimeRegistrar) => () => void
}

export function defineInferenceRuntimePlugin(
  plugin: Omit<InferenceRuntimePlugin, 'apiVersion'>,
): InferenceRuntimePlugin {
  return { apiVersion: INFERENCE_RUNTIME_PLUGIN_API, ...plugin }
}

function isInferenceRuntimePlugin(value: unknown): value is InferenceRuntimePlugin {
  return typeof value === 'object'
    && value !== null
    && typeof (value as Partial<InferenceRuntimePlugin>).apiVersion === 'number'
    && typeof (value as Partial<InferenceRuntimePlugin>).id === 'string'
    && typeof (value as Partial<InferenceRuntimePlugin>).install === 'function'
}

/**
 * A multi-SDK plugin cannot make both contributions its default export. It may
 * expose this one as the named `inferencePlugin`; single-purpose plugins may
 * still default-export it.
 */
function pluginOf(module: unknown): InferenceRuntimePlugin | undefined {
  if (typeof module !== 'object' || module === null)
    return undefined

  const namespace = module as { default?: unknown, inferencePlugin?: unknown }
  if (isInferenceRuntimePlugin(namespace.inferencePlugin))
    return namespace.inferencePlugin
  if (isInferenceRuntimePlugin(namespace.default))
    return namespace.default
  return undefined
}

export interface InferenceProviderSdkHookInfo {
  address: string
}

export interface InferenceProviderSdkHook {
  handoffTimeoutMs: number
  disableTimeoutMs: number
  onHandoffInProcess: (namespace: unknown, info: InferenceProviderSdkHookInfo) => void
  onDisable: (info: InferenceProviderSdkHookInfo) => void
}

/**
 * Destination interpretation of the `inference` SDK hand-off. Ownership is the
 * platform record address: disabling that record withdraws exactly the
 * registrations its install handed over.
 */
export function createInferenceProviderSdkHook(): InferenceProviderSdkHook {
  const installed = new Map<string, () => void>()
  const registrar: InferenceRuntimeRegistrar = {
    registerProvider: (registration) => {
      registerProvider(registration)
      return () => {
        unregisterProvider(registration.manifest.id, registration)
      }
    },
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
        throw new TypeError(`"${info.address}" declares the ${INFERENCE_PROVIDER_SDK_KEY} SDK but hands off no InferenceRuntimePlugin (apiVersion ${INFERENCE_RUNTIME_PLUGIN_API})`)
      }
      if (plugin.apiVersion !== INFERENCE_RUNTIME_PLUGIN_API) {
        throw new TypeError(`"${info.address}" was authored against inference runtime plugin api ${plugin.apiVersion}; this app speaks ${INFERENCE_RUNTIME_PLUGIN_API}`)
      }

      withdraw(info.address)
      const dispose: unknown = plugin.install(registrar)
      if (typeof dispose !== 'function')
        throw new TypeError(`"${info.address}" did not return a runtime withdrawal from install()`)

      installed.set(info.address, dispose as () => void)
    },

    onDisable: (info) => {
      withdraw(info.address)
    },
  }
}

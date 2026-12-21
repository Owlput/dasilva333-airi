/**
 * The storage SDK's plugin hand-over seam.
 *
 * A plugin declares `storage` in its manifest SDK keys and exports a
 * `storagePlugin` contribution alongside its main export. The hook receives the
 * module namespace after the plugin platform has loaded and authorized it; the
 * host policy supplies an already-issued handle. A manifest key or namespace
 * name never grants storage (RFC 0010 §6.1).
 *
 * This module imports nothing from the plugin platform: the hook contracts are
 * structural, exactly like the providers and model-drivers hooks.
 */

import type { StorageHandle } from './types'

export const STORAGE_SDK_KEY = 'storage'
export const STORAGE_PLUGIN_API = 1

export type StoragePluginWithdrawal = () => void | Promise<void>

/** What a plugin contributes to the `storage` SDK hand-off. */
export interface StoragePlugin {
  apiVersion: number
  id: string
  /** Receive the host-issued handle for this plugin; return a withdrawal for disable/reload. */
  install: (handle: StorageHandle) => void | StoragePluginWithdrawal
}

export function defineStoragePlugin(plugin: Omit<StoragePlugin, 'apiVersion'>): StoragePlugin {
  return {
    apiVersion: STORAGE_PLUGIN_API,
    ...plugin,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isStoragePlugin(value: unknown): value is StoragePlugin {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.apiVersion === 'number'
    && typeof value.install === 'function'
}

/** Find the storage contribution in a plugin module namespace. */
export function storagePluginOf(namespace: unknown): StoragePlugin | null {
  if (isStoragePlugin(namespace))
    return namespace
  if (!isRecord(namespace))
    return null
  for (const candidate of [namespace.storagePlugin, namespace.default]) {
    if (isStoragePlugin(candidate))
      return candidate
  }
  return null
}

/** Structural `HandoffInfo`: the hook keys grants by the platform's record address. */
export interface StorageHandoffInfo {
  address: string
  id: string | null
  name: string
}

export interface StorageGrant {
  handle: StorageHandle
  /** Release or revoke the grant after the plugin's withdrawal, on disable or replacement. */
  dispose?: () => void | Promise<void>
}

export interface CreateStorageSdkHookOptions {
  /**
   * Host policy. The grant must be issued for a host-verified identity/grant;
   * the plugin-supplied id is not proof and must not select another namespace.
   * Returning `undefined` means no secure handle is available to this plugin.
   */
  grant: (info: StorageHandoffInfo) => StorageGrant | undefined | Promise<StorageGrant | undefined>
  handoffTimeoutMs?: number
  disableTimeoutMs?: number
}

/** Structural `SdkHook` for the plugin platform. */
export interface StorageSdkHook {
  handoffTimeoutMs: number
  disableTimeoutMs: number
  onHandoffInProcess: (namespace: unknown, info: StorageHandoffInfo) => Promise<void>
  onDisable: (info: StorageHandoffInfo) => Promise<void>
}

interface Installation {
  withdraw: StoragePluginWithdrawal
  dispose?: () => void | Promise<void>
}

export function createStorageSdkHook(options: CreateStorageSdkHookOptions): StorageSdkHook {
  const installations = new Map<string, Installation>()

  async function withdraw(address: string): Promise<void> {
    const current = installations.get(address)
    if (!current)
      return
    installations.delete(address)

    let failure: unknown
    try {
      await current.withdraw()
    }
    catch (error) {
      failure = error
    }
    try {
      await current.dispose?.()
    }
    catch (error) {
      failure ??= error
    }
    if (failure !== undefined)
      throw failure
  }

  return {
    handoffTimeoutMs: options.handoffTimeoutMs ?? 15_000,
    disableTimeoutMs: options.disableTimeoutMs ?? 5_000,

    async onHandoffInProcess(namespace, info) {
      const plugin = storagePluginOf(namespace)
      if (!plugin)
        throw new TypeError(`"${info.address}" declares the storage SDK but exports no storagePlugin`)
      if (plugin.apiVersion !== STORAGE_PLUGIN_API)
        throw new TypeError(`"${info.address}" storagePlugin API ${plugin.apiVersion} is not supported (expected ${STORAGE_PLUGIN_API})`)

      await withdraw(info.address)
      const grant = await options.grant(info)
      if (!grant)
        throw new Error(`No secure storage handle was granted to "${info.address}"`)

      try {
        const withdrawal = plugin.install(grant.handle)
        installations.set(info.address, {
          withdraw: typeof withdrawal === 'function'
            ? withdrawal
            : async () => {},
          dispose: grant.dispose,
        })
      }
      catch (error) {
        await grant.dispose?.()
        throw error
      }
    },

    async onDisable(info) {
      await withdraw(info.address)
    },
  }
}

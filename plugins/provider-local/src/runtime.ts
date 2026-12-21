import type { StorageHandle } from '@proj-airi/storage-sdk/types'

let secureStorage: StorageHandle | undefined

/** Set by the storage SDK plugin handoff; cleared by its withdrawal. */
export function configureProviderLocalSecureStorage(handle?: StorageHandle): void {
  secureStorage = handle
}

/** The host-issued secure handle, or undefined when storage was not granted. */
export function getProviderLocalSecureStorage(): StorageHandle | undefined {
  return secureStorage
}

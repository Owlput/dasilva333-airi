import type { PlatformInstance } from './types'

let active: PlatformInstance | undefined

/**
 * The app shell registers the platform it started so shared pages can use the
 * explicit inference/multimodal SDK handles without importing app code.
 */
export function setActivePlatformInstance(instance: PlatformInstance): () => void {
  active = instance
  return () => {
    if (active === instance)
      active = undefined
  }
}

export function getActivePlatformInstance(): PlatformInstance | undefined {
  return active
}

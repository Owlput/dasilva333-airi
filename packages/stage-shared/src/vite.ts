import { errorMessageFrom } from '@moeru/std'

/**
 * Helper to retry an async function multiple times with optional backoff.
 */
export async function withRetry<T>(fn: () => Promise<T>, retries = 3, delay = 1000): Promise<T> {
  try {
    return await fn()
  }
  catch (error) {
    if (retries <= 0)
      throw error
    console.warn(`[Retry] Action failed, retrying in ${delay}ms... (${retries} retries left)`)
    await new Promise(resolve => setTimeout(resolve, delay))
    return withRetry(fn, retries - 1, delay * 2)
  }
}

/**
 * Wraps a Vite plugin's configResolved hook to make it resilient to failures.
 * If the hook fails (e.g. download error), it will retry and ultimately let the build proceed.
 */
export function resilient<T extends object>(plugin: T): T {
  const resilientPlugin = plugin as T & {
    name?: string
    configResolved?: (this: T, config: unknown) => unknown
  }
  const originalHook = resilientPlugin.configResolved
  if (!originalHook)
    return plugin

  resilientPlugin.configResolved = async (config) => {
    try {
      await withRetry(async () => originalHook.call(resilientPlugin, config), 3, 2000)
    }
    catch (error: unknown) {
      console.error(`[ResilientPlugin] ${resilientPlugin.name} failed after all retries:`, errorMessageFrom(error) ?? String(error))
      console.warn(`[ResilientPlugin] Proceeding without ${resilientPlugin.name} assets.`)
    }
  }
  return plugin
}

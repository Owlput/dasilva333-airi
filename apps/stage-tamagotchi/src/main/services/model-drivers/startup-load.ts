import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

type ModelDriverStartupPlatform = Pick<PluginPlatform, 'ensureLoaded' | 'ensureSdk' | 'sdkAddresses'>

/**
 * Load driver plugins for one desktop host start. The active card's driver is
 * awaited first; after that the rest load sequentially in listing order.
 * Repeated calls share the same promise because every window asks on startup.
 */
export function createModelDriverStartupLoader(
  platform: ModelDriverStartupPlatform,
  options: { warn?: (message: string, error?: unknown) => void } = {},
) {
  let prepare: Promise<void> | undefined
  let deferred: Promise<void> | undefined

  return (startupDriverId?: string): Promise<void> => {
    prepare ??= (async () => {
      const addresses = platform.sdkAddresses('model-drivers')
      const startup = startupDriverId && addresses.includes(startupDriverId)
        ? startupDriverId
        : undefined

      if (startup) {
        try {
          if (await platform.ensureLoaded(startup) === null) {
            options.warn?.(`The active card's driver \`${startup}\` did not load`)
          }
        }
        catch (error) {
          options.warn?.(`The active card's driver \`${startup}\` failed to load`, error)
        }
      }

      deferred ??= platform.ensureSdk('model-drivers').then((failed) => {
        if (failed.length > 0)
          options.warn?.(`Some model-driver plugins did not load: ${failed.join(', ')}`)
      }).catch((error) => {
        options.warn?.('The deferred model-driver plugin pass failed', error)
      })
    })()

    return prepare
  }
}

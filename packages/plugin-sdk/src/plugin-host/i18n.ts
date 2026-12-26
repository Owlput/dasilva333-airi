import type { SdkHook } from './hooks'

/**
 * The generic i18n SDK key. A plugin opts in through its manifest's sdkKeys
 * and exports `locales`: message trees keyed by locale. The hook owns only
 * collection and withdrawal; merging into a host's vue-i18n instance remains
 * the host's job.
 */
export const I18N_SDK_KEY = 'i18n'

export type PluginLocaleBundle = Record<string, unknown>

export interface PluginLocaleContribution {
  address: string
  locales: PluginLocaleBundle
}

export interface CreateI18nSdkHookOptions {
  /** Called whenever the collected bundles change. */
  onChange?: () => void
}

export interface I18nSdkHookHandle {
  hook: SdkHook
  localeContributions: () => PluginLocaleContribution[]
  localeBundles: () => PluginLocaleBundle[]
}

function isLocaleBundle(value: unknown): value is PluginLocaleBundle {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Read the optional `locales` export from an in-process plugin namespace. */
export function pluginLocalesOf(namespace: unknown): PluginLocaleBundle | undefined {
  if (!namespace || typeof namespace !== 'object')
    return undefined
  const ns = namespace as Record<string, unknown>
  if (isLocaleBundle(ns.locales))
    return ns.locales
  const fallback = ns.default
  if (isLocaleBundle(fallback) && isLocaleBundle(fallback.locales))
    return fallback.locales
  return undefined
}

export function createI18nSdkHook(options: CreateI18nSdkHookOptions = {}): I18nSdkHookHandle {
  const contributions = new Map<string, PluginLocaleBundle>()
  const notify = () => options.onChange?.()

  const adopt = (namespace: unknown, address: string) => {
    const locales = pluginLocalesOf(namespace)
    if (!locales) {
      if (contributions.delete(address))
        notify()
      return
    }
    if (contributions.get(address) === locales)
      return
    contributions.set(address, locales)
    notify()
  }

  const hook: SdkHook = {
    onHandoffInProcess: (namespace, info) => adopt(namespace, info.address),
    onDisable: (info) => {
      if (contributions.delete(info.address))
        notify()
    },
  }

  return {
    hook,
    localeContributions: () => [
      ...contributions.entries(),
    ].map(([address, locales]) => ({ address, locales })),
    localeBundles: () => [
      ...contributions.values(),
    ],
  }
}

import type { LocaleMessages } from 'vue-i18n'

import en from '@proj-airi/i18n/locales/en'

import { createI18n } from 'vue-i18n'

// NOTICE: only English ships in the boot chunk. Each locale aggregates
// base/settings/stage/onboarding/tamagotchi/docs; eagerly importing the
// `@proj-airi/i18n/locales` aggregate pinned all 10 languages (~290 KB gzip)
// into the entry. Explicit dynamic imports avoid a variable export path.
const localeLoaders = {
  'en': () => import('@proj-airi/i18n/locales/en'),
  'es': () => import('@proj-airi/i18n/locales/es'),
  'fr': () => import('@proj-airi/i18n/locales/fr'),
  'id': () => import('@proj-airi/i18n/locales/id'),
  'ja': () => import('@proj-airi/i18n/locales/ja'),
  'ko': () => import('@proj-airi/i18n/locales/ko'),
  'ru': () => import('@proj-airi/i18n/locales/ru'),
  'vi': () => import('@proj-airi/i18n/locales/vi'),
  'zh-Hans': () => import('@proj-airi/i18n/locales/zh-Hans'),
  'zh-Hant': () => import('@proj-airi/i18n/locales/zh-Hant'),
} as const

export type Locale = keyof typeof localeLoaders

const languageRemap: Record<string, string> = {
  'zh-CN': 'zh-Hans',
  'zh-TW': 'zh-Hant',
  'zh-HK': 'zh-Hans', // TODO: remove this when zh-Hant is supported
  'zh-Hant': 'zh-Hans', // TODO: remove this when zh-Hant is supported
  'en-US': 'en',
  'en-GB': 'en',
  'en-AU': 'en',
  'en': 'en',
  'es-ES': 'es',
  'es-MX': 'es',
  'es-AR': 'es',
  'es': 'es',
  'vi': 'vi',
  'vi-VN': 'vi',
  'ru': 'ru',
  'ru-RU': 'ru',
  'fr': 'fr',
  'fr-FR': 'fr',
}

function normalizeLocale(language: string | null | undefined): Locale {
  const mapped = language ? languageRemap[language] : undefined
  const candidate = mapped ?? language ?? 'en'
  return candidate in localeLoaders
    ? candidate as Locale
    : 'en'
}

export function getLocale(): Locale {
  return normalizeLocale(localStorage.getItem('settings/language') || navigator.language || 'en')
}

// NOTICE: the schema is deliberately erased to a loose locale map: locale subtrees
// are not structurally identical (e.g. only `en` has docs/versions.yaml yet), and a
// literal-typed `messages` would pin i18n.global.locale to 'en' and block switching.
const bootMessages = { en } as Partial<Record<Locale, LocaleMessages<object>>>

export const i18n = createI18n({
  legacy: false,
  locale: 'en',
  fallbackLocale: 'en',
  messages: bootMessages,
})

// Plugins deliver locale records through the plugin SDK's i18n hook (P3-D23). Bundles
// are already namespaced and deep-merged. Re-run after every lazy locale load:
// `setLocaleMessage` replaces the tree, so a boot-time merge would be lost on
// a later language switch.
let pluginLocaleBundles: Array<Record<string, unknown>> = []

export function installPluginLocales(bundles: readonly Record<string, unknown>[]): void {
  pluginLocaleBundles = [...bundles]
  mergePluginLocales()
}

function mergePluginLocales() {
  for (const bundle of pluginLocaleBundles) {
    for (const [locale, driverMessages] of Object.entries(bundle)) {
      if (driverMessages && typeof driverMessages === 'object')
        i18n.global.mergeLocaleMessage(locale, driverMessages as LocaleMessages<object>)
    }
  }
}

/**
 * Resolve a raw language value (setting value or navigator locale), lazy-load its
 * message subtree, and make it active. Falls back to `en` for unknown locales.
 */
export async function setLocale(language: string | null | undefined): Promise<void> {
  const locale = normalizeLocale(language)
  if (!i18n.global.availableLocales.includes(locale)) {
    const messages = (await localeLoaders[locale]()).default
    i18n.global.setLocaleMessage(locale, messages)
    // The replace just above dropped any driver records for this locale (boot only had `en`); re-merge.
    mergePluginLocales()
  }
  i18n.global.locale.value = locale
}

// The saved preference may not be English; load it right after boot without
// blocking first paint on the network.
const initialLocale = getLocale()
if (initialLocale !== 'en')
  void setLocale(initialLocale)

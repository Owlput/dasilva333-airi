import messages from '@proj-airi/i18n/locales'

import { createI18n } from 'vue-i18n'

import { installedDriverLocales } from '../libs/model-drivers/locales'

const languageRemap: Record<string, string> = {
  'zh-CN': 'zh-Hans',
  'zh-TW': 'zh-Hant',
  'zh-HK': 'zh-Hant',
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
}

function getLocale() {
  let language = localStorage.getItem('settings/language')
  const languages = Object.keys(messages!)

  if (languageRemap[language || 'en'] != null) {
    language = languageRemap[language || 'en']
  }
  if (language && languages.includes(language))
    return language

  return 'en'
}

export const i18n = createI18n({
  legacy: false,
  locale: getLocale(),
  fallbackLocale: 'en',
  messages,
})

// Drivers ship locale records for their own UI (P3-D23). Merge them after the
// instance exists: each bundle is namespaced (e.g. `model-drivers.live2d.*`),
// and deep merging keeps drivers from colliding. Missing languages still fall
// back through `fallbackLocale`.
for (const bundle of installedDriverLocales) {
  for (const [locale, driverMessages] of Object.entries(bundle))
    i18n.global.mergeLocaleMessage(locale, driverMessages)
}

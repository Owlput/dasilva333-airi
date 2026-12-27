import type { Plugin } from 'vue'

import { autoAnimatePlugin } from '@formkit/auto-animate/vue'
import { defineSetupVue3 } from '@histoire/plugin-vue'
import { useTheme } from '@proj-airi/ui'
import { useMutationObserver } from '@vueuse/core'
import { MotionPlugin } from '@vueuse/motion'

import ThemeColorsHueControl from './components/ThemeColorsHueControl.vue'

import 'uno.css'
import '@unocss/reset/tailwind.css'
import './styles/main.css'
// Fonts
import '@proj-airi/font-cjkfonts-allseto/index.css'
import '@proj-airi/font-xiaolai/index.css'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/jura'
import '@fontsource-variable/quicksand'
import '@fontsource-variable/urbanist'
import '@fontsource/dm-mono'
import '@fontsource/dm-serif-display'
import '@fontsource/gugi'
import '@fontsource/kiwi-maru'
import '@fontsource/m-plus-rounded-1c'
import '@fontsource/sniglet'

export const setupVue3 = defineSetupVue3(({ app }) => {
  const { isDark } = useTheme()
  const root = document.documentElement
  const syncHistoireTheme = () => {
    isDark.value = root.classList.contains('htw-dark')
  }
  syncHistoireTheme()
  useMutationObserver(root, syncHistoireTheme, { attributes: true, attributeFilter: ['class'] })

  // UI components using `v-auto-animate` rely on the host app registering it.
  app.use(autoAnimatePlugin as Plugin)

  // UI components using `v-motion` rely on the host app registering it.
  app.use(MotionPlugin)

  app.component('ThemeColorsHueControl', ThemeColorsHueControl)
})

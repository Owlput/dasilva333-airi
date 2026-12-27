import { join } from 'node:path'

import Vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'

import { defineConfig } from 'vite'

// For Histoire
export default defineConfig({
  plugins: [
    Vue(),
    UnoCSS(),
  ],
  server: {
    fs: {
      allow: [
        join('..', '..'),
      ],
    },
  },
  optimizeDeps: {
    include: [
      '@shikijs/rehype',
      'dompurify',
      'rehype-katex',
      'rehype-stringify',
      'remark-breaks',
      'remark-math',
      'remark-parse',
      'remark-rehype',
      'shiki',
      'unified',
    ],
  },
})

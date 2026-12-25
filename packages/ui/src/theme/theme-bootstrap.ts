// eslint-disable-next-line no-restricted-syntax -- Vite's native config loader needs this explicit extension.
import { resolveThemeMode, THEME_STORAGE_KEY } from './theme-mode.ts'

const themeBootstrapAttribute = 'data-airi-theme-bootstrap'

export function createThemeBootstrapScript(): string {
  return `;(function () {
  let setting = 'auto'
  try {
    setting = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)}) || 'auto'
  }
  catch {}
  const prefersDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
  const scheme = (${resolveThemeMode.toString()})(prefersDark, setting)
  document.documentElement.style.setProperty('--airi-color-scheme', scheme)
  for (const meta of document.querySelectorAll('meta[name="theme-color"]'))
    meta.setAttribute('content', scheme === 'dark' ? 'rgb(18,18,18)' : 'rgb(255,255,255)')
})()`
}

/**
 * App-shell-only Vite plugin. It injects the pre-paint theme seed into the main
 * app HTML entry only; package builds and Electron auxiliary windows stay clean.
 */
export function themeBootstrapPlugin() {
  const script = createThemeBootstrapScript()
  return {
    name: 'airi-theme-bootstrap',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string }) {
        if (ctx.filename && !ctx.filename.endsWith('index.html'))
          return html
        if (html.includes(themeBootstrapAttribute))
          return html

        return {
          html,
          tags: [{
            tag: 'script',
            attrs: { [themeBootstrapAttribute]: '' },
            children: script,
            injectTo: 'head' as const,
          }],
        }
      },
    },
  }
}

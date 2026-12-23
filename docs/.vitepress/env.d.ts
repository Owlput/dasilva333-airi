import type { SiteConfig } from 'vitepress'

declare global {
  interface Window {
    _carbonads?: {
      refresh: () => void
    }
  }

  // VitePress exposes the resolved site config to its data loaders as a global.
  const VITEPRESS_CONFIG: SiteConfig
}

export {}

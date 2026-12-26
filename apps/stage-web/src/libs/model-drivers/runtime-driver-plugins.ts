import type { ServedPluginsSource } from '@proj-airi/plugin-sdk/plugin-host/web'

import { createPluginsApiSource } from '@proj-airi/plugin-sdk/plugin-host/web'

/**
 * First-party drivers are served plugin records: the build emits a static listing in the
 * same shape as `/api/plugins`, plus an `index.json` and one artifact directory per driver.
 * They use the same manifests-only discovery and URL byte loading as any served plugin.
 */
export function createRuntimeDriverPluginSource(): ServedPluginsSource {
  const directory = new URL(`${import.meta.env.BASE_URL}runtime-drivers/`, window.location.origin)

  return createPluginsApiSource({
    id: 'bundled-driver-plugins',
    category: 'bundled',
    listUrl: new URL('index.json', directory).href,
    artifactUrl: (slug, relpath) => new URL(`${slug}/${relpath}`, directory).href,
  })
}

import type { ServedPluginsSource } from '@proj-airi/plugin-sdk/plugin-host/web'

import { createPluginsApiSource } from '@proj-airi/plugin-sdk/plugin-host/web'

/**
 * The first-party plugin root, emitted as static target packages by the build.
 * The listing only carries transport addresses; manifests and target selection
 * stay with the plugin SDK.
 */
export function createBundledRuntimePluginSource(): ServedPluginsSource {
  const directory = new URL(`${import.meta.env.BASE_URL}runtime-plugins/`, window.location.origin)

  return createPluginsApiSource({
    id: 'bundled-runtime-plugins',
    category: 'bundled',
    listUrl: new URL('index.json', directory).href,
    artifactUrl: (slug, relpath) => new URL(`${slug}/${relpath}`, directory).href,
  })
}

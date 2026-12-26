import type { ServedPluginsSource } from '@proj-airi/plugin-sdk/plugin-host/web'

import { createPluginsApiSource } from '@proj-airi/plugin-sdk/plugin-host/web'

/** The emitted first-party runtime root, addressed by its generated listing. */
export function createBundledRuntimePluginSource(): ServedPluginsSource {
  const directory = new URL(`${import.meta.env.BASE_URL}runtime-plugins/`, window.location.origin)

  return createPluginsApiSource({
    id: 'bundled-runtime-plugins',
    category: 'bundled',
    listUrl: new URL('index.json', directory).href,
    artifactUrl: (slug, relpath) => new URL(`${slug}/${relpath}`, directory).href,
  })
}

import type { PluginSource } from '@proj-airi/plugin-sdk/plugin-host'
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

export interface WebRuntimePluginSources {
  listUrl: string
  sources: PluginSource[]
}

/**
 * The one source set every web plugin platform consumes: the generated
 * first-party root plus the server's user plugin tree. The provider/driver
 * platform and the multimodal runtime host must use the same instances, not
 * two different interpretations of “discovered plugins”.
 */
export function createWebRuntimePluginSources(): WebRuntimePluginSources {
  const listUrl = `${window.location.origin}/api/plugins`
  return {
    listUrl,
    sources: [
      createBundledRuntimePluginSource(),
      createPluginsApiSource({ listUrl }),
    ],
  }
}

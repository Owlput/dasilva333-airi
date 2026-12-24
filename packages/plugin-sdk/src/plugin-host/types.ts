/**
 * §4.1 — the plugin SDK re-ships the canonical grammar from its types entry.
 * The grammar itself lives in `@proj-airi/plugin-protocol`; this module adds
 * no truth of its own.
 */
export {
  announceV1Schema,
  manifestV1Schema,
  PLUGIN_API_VERSION,
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_MANIFEST_KIND,
  PLUGIN_RUNTIMES,
  pluginDependenciesSchema,
  pluginEntrypointsSchema,
} from '@proj-airi/plugin-protocol/types'
export type { AnnounceV1, ManifestV1, PluginEntrypoints, PluginRuntime } from '@proj-airi/plugin-protocol/types'

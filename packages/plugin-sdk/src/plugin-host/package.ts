import type { PluginRuntime } from '@proj-airi/plugin-protocol/types'

/**
 * One package candidate as its source found it. `manifest` is still raw data:
 * validation and runtime entrypoint selection happen in the host, not here.
 *
 * `module` is executable material, not an import side effect. The source says
 * where a runtime's declared entry lives; the host's module loader decides how
 * to import it (§5.1). Bundled packages name a namespace producer instead of a
 * URL because their chunks are already part of the app build.
 */
export interface PluginPackage {
  /** Stable manifest/package locator used for record identity and probes. */
  path: string | null
  /** Raw manifest data — the source never validates or interprets it. */
  manifest: unknown
  /** Executable entry material, or null when this package has no bytes. */
  module?: PluginPackageModule | null
}

export type PluginPackageModule
  = | {
    kind: 'url'
    /** Which manifest entrypoint key applies (web / electron / node). */
    runtime: PluginRuntime
    /** Resolve the declared, package-relative entrypoint to an importable URL. */
    resolveEntry: (entrypoint: string) => string
  }
  | {
    kind: 'namespace'
    /** A build-time module producer; `fresh` is advisory and cannot bust ESM's cache. */
    load: (options?: { fresh?: boolean }) => Promise<unknown>
  }

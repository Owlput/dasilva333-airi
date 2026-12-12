import type { PluginRuntime } from '@proj-airi/plugin-protocol/types'

import type { DiscoveredRaw, PluginSource } from '../../core'
import type { PolicyState, PolicyStore } from '../../policy'
import type { RegistryRecord } from '../../registry'

import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { PLUGIN_MANIFEST_FILENAME } from '@proj-airi/plugin-protocol/types'

/**
 * §5.3 / §8.1 — native-side sources and stores. This is the RUNTIME layer
 * (§5.5): the only files allowed to touch `node:` APIs. A source discovers
 * records — manifests and byte handles, NO execution (§5.1). Entry import is
 * a lazy handle: bytes load only when the host, gated by policy, invokes it.
 */

async function nodeFs() {
  return await import('node:fs/promises')
}

/**
 * Filesystem source: a directory of plugin folders, each carrying
 * `airi_plugin_manifest.json` (§4.3, §8.1). The scan is re-requestable and
 * on-demand only (§5.3): startup is one demand; rescan picks up new folders
 * without a restart. Continuous directory watching is an implementation
 * choice, not a guarantee (§5.3).
 */
export function createDirectorySource({ id, dir, category, runtime = 'node' }: {
  id: string
  dir: string
  category: 'bundled' | 'user'
  runtime?: PluginRuntime
}): PluginSource {
  return {
    id,
    category,

    async discover(): Promise<DiscoveredRaw[]> {
      const fs = await nodeFs()
      const records: DiscoveredRaw[] = []
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      }
      catch {
        return records // missing directory: nothing discovered (host creates on demand)
      }

      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) {
          continue
        }
        const pluginDir = join(dir, entry.name)
        const manifestPath = join(pluginDir, PLUGIN_MANIFEST_FILENAME)
        try {
          const stats = await fs.stat(manifestPath)
          if (!stats.isFile()) {
            continue
          }
        }
        catch {
          continue // no manifest at the canonical name: not a plugin folder (§8.1)
        }
        const raw = await readManifest(fs, manifestPath)
        if (raw.parseFailed) {
          // Unreadable JSON is still a record to LIST, never silently drop
          // (§4.2); identity falls back to the path (§4.5).
          records.push({ path: manifestPath, manifest: null })
          continue
        }
        records.push({
          path: manifestPath,
          manifest: raw.value,
          byteHandle: createByteHandle(manifestPath, raw.value, runtime),
        })
      }
      return records
    },

    /** §7.2 — probe for disappearance detection (called by the host, not by discovery). */
    async probe(record: RegistryRecord): Promise<boolean> {
      if (!record.path) {
        return true
      }
      const fs = await nodeFs()
      try {
        await fs.stat(record.path)
        return true
      }
      catch {
        return false
      }
    },
  }
}

async function readManifest(fs: typeof import('node:fs/promises'), path: string): Promise<{ value: unknown, parseFailed: boolean }> {
  try {
    return { value: JSON.parse(await fs.readFile(path, 'utf-8')), parseFailed: false }
  }
  catch {
    return { value: null, parseFailed: true }
  }
}

/**
 * §5.1 byte handle: the source decides import mechanics (§5.2/§8.3 — only the
 * source knows them). `fresh` busts the ESM module cache so the entry
 * re-executes (§8.3 reimport): the module map keys on the FULL URL, so a
 * distinct fragment makes the same file a new module — empirically verified
 * on Windows (the trial's proving ground).
 */
export function createByteHandle(manifestPath: string, manifest: unknown, runtime: PluginRuntime) {
  let reloads = 0
  return async ({ fresh = false }: { fresh?: boolean } = {}): Promise<unknown> => {
    const entry = resolveEntrypointPath(manifest, runtime)
    if (!entry) {
      throw new Error(`no entrypoint declared for runtime "${runtime}" in ${manifestPath}`)
    }
    // §4.1 — paths resolve relative to the manifest location; absolute entry
    // points are preserved.
    const target = isAbsolute(entry) ? entry : resolve(join(manifestPath, '..'), entry)
    let href = pathToFileURL(target).href
    if (fresh) {
      reloads += 1
      href += `#reload-${reloads}`
    }
    return await import(href)
  }
}

/** §4.1 entrypoint selection: per-runtime map, `default` fallback. */
export function resolveEntrypointPath(manifest: unknown, runtime: PluginRuntime): string | null {
  const entrypoints = (manifest as { entrypoints?: Record<string, unknown> } | null)?.entrypoints
  if (typeof entrypoints !== 'object' || entrypoints === null) {
    return null
  }
  for (const key of [runtime, 'default'] as const) {
    const candidate = entrypoints[key]
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate
    }
  }
  return null
}

/** §7.1 — persisted-enablement store (alongside application configs). */
export function createFilePolicyStore(path: string): PolicyStore {
  return {
    async load() {
      const fs = await nodeFs()
      try {
        return JSON.parse(await fs.readFile(path, 'utf-8')) as Partial<PolicyState>
      }
      catch {
        return null
      }
    },
    async save(data) {
      const fs = await nodeFs()
      await fs.mkdir(dirname(path), { recursive: true })
      const tmp = `${path}.tmp`
      await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
      await fs.rename(tmp, path)
    },
  }
}

/** §8.1 — ensure the per-user plugin directory exists (OS app-data in the app). */
export async function ensurePluginDir(dir: string): Promise<string> {
  const fs = await nodeFs()
  await fs.mkdir(dir, { recursive: true })
  return dir
}

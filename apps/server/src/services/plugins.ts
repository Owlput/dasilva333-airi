import type { Buffer } from 'node:buffer'

import type { ManifestV1 } from '@proj-airi/plugin-protocol/types'

import { readdir, readFile, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'

import { manifestV1Schema, PLUGIN_MANIFEST_FILENAME } from '@proj-airi/plugin-protocol/types'
import { safeParse } from 'valibot'

/**
 * The static plugin tree host (handover plan §3, the "Served" artifact row;
 * P5): user-installed plugin folders served as plain URLs for the web lane —
 * stage-web mounts the same renderer platform half as Electron, behind a
 * hosting-provided source instead of `airi-plugin://` (§5.5 rule 5: the
 * transport differs, the artifact contract does not).
 *
 * The host is transport, not policy: the listing carries the canonical §4.1
 * manifest, grammar-validated once here so a broken folder can never poison
 * the tree, and every artifact rule is the proven allowlist shape — URL-safe
 * names, per-segment single-decode, JS artifacts only, containment after
 * realpath (E2E-2b's negatives, expressed for http instead of the scheme).
 */

/**
 * Folder names and artifact path segments: a leading word character keeps
 * `.` and `..` unreachable by construction, the class excludes separators,
 * NULs, drive letters, and any residual percent (double-encoding), so a
 * decoded segment can never re-open a traversal.
 */
const SAFE_NAME = /^\w[\w.-]{0,127}$/

/** §5.2: the artifact model is prebuilt ESM JavaScript, nothing else ships. */
const JS_ARTIFACT = /\.(?:mjs|js)$/i

export interface ServedPlugin {
  /**
   * Host addressing: the tree folder name. §4.5 — a served record is addressed
   * by its source path; `manifest.id` remains the platform's identity key,
   * never a URL segment (ids are opaque and may hold `:`).
   */
  slug: string
  /** Grammar-validated manifest (§4.1), relayed as-is for the discovery source. */
  manifest: ManifestV1
}

export interface PluginService {
  list: () => Promise<ServedPlugin[]>
  artifact: (slug: string, rawRel: string) => Promise<Buffer | null>
}

export function createPluginService(rootDir?: string): PluginService {
  async function list(): Promise<ServedPlugin[]> {
    if (!rootDir) {
      return []
    }

    let dirents
    try {
      dirents = await readdir(rootDir, { withFileTypes: true })
    }
    catch {
      return []
    }

    const plugins: ServedPlugin[] = []
    for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!dirent.isDirectory() || !SAFE_NAME.test(dirent.name)) {
        continue
      }

      try {
        const parsed = safeParse(manifestV1Schema, JSON.parse(await readFile(join(rootDir, dirent.name, PLUGIN_MANIFEST_FILENAME), 'utf8')) as unknown)
        if (parsed.success) {
          plugins.push({ slug: dirent.name, manifest: parsed.output })
        }
      }
      catch {
        // No manifest file or unparseable JSON: the folder is not a plugin
        // record and stays out of the listing (§4.2 — discovery lists records,
        // not folders).
      }
    }
    return plugins
  }

  async function artifact(slug: string, rawRel: string): Promise<Buffer | null> {
    if (!rootDir || !rawRel || !SAFE_NAME.test(slug)) {
      return null
    }

    const segments = rawRel.split('/')
    if (!JS_ARTIFACT.test(segments[segments.length - 1] ?? '')) {
      return null
    }

    for (let i = 0; i < segments.length; i++) {
      let decoded: string
      try {
        decoded = decodeURIComponent(segments[i] ?? '')
      }
      catch {
        return null
      }
      if (!SAFE_NAME.test(decoded)) {
        return null
      }
      segments[i] = decoded
    }

    const pluginRoot = join(rootDir, slug)
    try {
      const [realAbs, realRoot] = await Promise.all([
        realpath(join(pluginRoot, ...segments)),
        realpath(pluginRoot),
      ])
      // A link leaving the plugin's own folder is refused (§5.5: resolve, then
      // contain). realpath canonicalizes Windows path casing and 8.3 forms on
      // BOTH sides, so a plain prefix compare is sound on every platform.
      if (!realAbs.startsWith(realRoot + sep)) {
        return null
      }
      return await readFile(realAbs)
    }
    catch {
      // Unknown folder, missing file, or a folder named like a JS artifact:
      // every refusal is the same 404 — the route never leaks which.
      return null
    }
  }

  return { list, artifact }
}

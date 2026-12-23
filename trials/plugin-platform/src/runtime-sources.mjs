// §5.3 / §8.1 — platform-side sources. This is the RUNTIME layer (§5.5): the
// only files allowed to touch `node:` APIs. A source discovers records —
// manifests and byte handles, NO execution (§5.1). Entry import is a lazy
// handle: bytes load only when the host, gated by policy, invokes it.

import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { resolveEntrypointPath } from './protocol'

/**
 * Filesystem source: a directory of plugin folders (or symlinked manifest
 * files, matching the shipped user-plugin layout). The scan is re-requestable
 * and on-demand only (§5.3): startup is one demand; rescan picks up new
 * folders without a restart. Continuous watching is an implementation choice,
 * not a guarantee.
 */
export function createFsSource({ id = 'fs', dir, category = 'user', runtime = 'node' }) {
  return {
    id,
    category,
    dir,

    async discover() {
      const records = []
      let entries = []
      try {
        entries = await readdir(dir, { withFileTypes: true })
      }
      catch {
        return records // missing directory: nothing discovered (host creates on demand)
      }

      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) {
          continue
        }
        const pluginDir = join(dir, entry.name)
        let children = []
        try {
          children = await readdir(pluginDir, { withFileTypes: true })
        }
        catch {
          continue
        }
        for (const child of children) {
          if (!child.isFile() && !child.isSymbolicLink()) {
            continue
          }
          if (!child.name.endsWith('.json')) {
            continue
          }
          const manifestPath = join(pluginDir, child.name)
          const raw = await readManifest(manifestPath)
          if (raw.parseFailed) {
            // Unreadable JSON is still a record to LIST, never silently drop.
            records.push({
              path: manifestPath,
              manifest: { name: entry.name },
              recordId: `fs:${manifestPath}`,
              unparseable: true,
            })
            continue
          }
          records.push({
            path: manifestPath,
            manifest: raw.value,
            recordId: `fs:${manifestPath}`,
            byteHandle: createByteHandle(manifestPath, raw.value, runtime),
          })
        }
      }
      return records
    },

    /** §7.2 — probe for disappearance detection (called by the host, not by discovery). */
    async probe(record) {
      if (!record.path) {
        return true
      }
      try {
        await stat(record.path)
        return true
      }
      catch {
        return false
      }
    },
  }
}

/**
 * Bundled source (§4.3): every bundled plugin package commits a manifest in
 * the SAME grammar, so one discovery seam serves both worlds. Here the
 * manifests live next to the app in a scanned folder; in production they would
 * ship in the bundle. Hand-written, schema-validated at discovery like any
 * other record.
 */
export function createBundledSource({ id = 'bundled', dir, runtime = 'node' }) {
  const fsSource = createFsSource({
    id,
    dir,
    category: 'bundled',
    runtime,
  })
  return fsSource
}

function async_readManifest(path) {
  return readFile(path, 'utf-8')
}

async function readManifest(path) {
  try {
    return {
      value: JSON.parse(await async_readManifest(path)),
      parseFailed: false,
    }
  }
  catch {
    return { value: null, parseFailed: true }
  }
}

function createByteHandle(manifestPath, manifest, runtime) {
  let reloads = 0
  return async ({ fresh = false } = {}) => {
    const entry = resolveEntrypointPath(manifest ?? {}, runtime)
    if (!entry) {
      throw new Error(`no entrypoint declared for runtime "${runtime}" in ${manifestPath}`)
    }
    // §4.1 — paths resolve relative to the manifest location; absolute entry
    // points are preserved (upstream fix #1323 behavior).
    const target = isAbsolute(entry)
      ? entry
      : resolve(join(manifestPath, '..'), entry)
    let href = pathToFileURL(target).href
    if (fresh) {
      // §8.3 — reload with true byte refresh: the ESM module map keys on the
      // FULL URL, so a distinct fragment makes the same file a new module.
      // A fragment (not a query) keeps file-name-based loaders intact.
      reloads += 1
      href += `#reload-${reloads}`
    }
    return await import(href)
  }
}

/** Persisted-enablement store (§7.1: alongside application configs). */
export function createFilePolicyStore(path) {
  return {
    async load() {
      try {
        return JSON.parse(await readFile(path, 'utf-8'))
      }
      catch {
        return null
      }
    },
    async save(data) {
      const { mkdir, writeFile, rename } = await import('node:fs/promises')
      const { dirname: dirnameOf } = await import('node:path')
      await mkdir(dirnameOf(path), { recursive: true })
      const tmp = `${path}.tmp`
      await writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
      await rename(tmp, path)
    },
  }
}

/** §8.1 — ensure the per-user plugin directory exists (OS app-data in the app). */
export async function ensurePluginDir(dir) {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(dir, { recursive: true })
  return dir
}

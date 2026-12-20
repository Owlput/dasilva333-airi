import type { Plugin } from 'vite'

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export type MultimodalRuntimeTarget = 'browser' | 'electron-renderer' | 'electron-main'

interface MultimodalRuntimeManifest {
  airiMultimodalRuntime?: Partial<Record<MultimodalRuntimeTarget, string[]>>
}

const VIRTUAL_MODULE_ID = 'virtual:airi-multimodal-runtime'
const RESOLVED_VIRTUAL_MODULE_ID = `\0${VIRTUAL_MODULE_ID}`

function workspaceRoot(start: string): string {
  let current = resolve(start)
  while (true) {
    if (existsSync(join(current, 'pnpm-workspace.yaml')))
      return current
    const parent = dirname(current)
    if (parent === current)
      throw new Error(`Could not find pnpm-workspace.yaml above ${start}.`)
    current = parent
  }
}

/**
 * Discovers capture implementations from their package manifests. Application
 * entrypoints import the virtual module for side effects only; the generated
 * imports register the implementations with the SDK without an app dependency
 * on any implementation package.
 */
export function multimodalCaptureRuntimePlugin(options: { target: MultimodalRuntimeTarget }): Plugin {
  let entries: string[] = []

  return {
    name: 'airi-multimodal-capture-runtime',
    enforce: 'pre',
    configResolved(config) {
      const packagesDirectory = join(workspaceRoot(config.root), 'packages', 'multimodal')
      entries = readdirSync(packagesDirectory, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .flatMap((entry) => {
          const manifestPath = join(packagesDirectory, entry.name, 'package.json')
          if (!existsSync(manifestPath))
            return []
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as MultimodalRuntimeManifest
          return (manifest.airiMultimodalRuntime?.[options.target] ?? [])
            .map(path => resolve(dirname(manifestPath), path))
        })
    },
    resolveId(id) {
      if (id === VIRTUAL_MODULE_ID)
        return RESOLVED_VIRTUAL_MODULE_ID
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_MODULE_ID)
        return
      if (entries.length === 0)
        throw new Error(`No multimodal capture implementations were discovered for target ${options.target}.`)
      for (const entry of entries)
        this.addWatchFile(entry)
      return entries
        .map(entry => `import ${JSON.stringify(entry.replaceAll('\\', '/'))}`)
        .join('\n')
    },
  }
}

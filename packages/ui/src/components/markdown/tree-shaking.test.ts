import type { Plugin } from 'vite'

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import vue from '@vitejs/plugin-vue'

import { build } from 'vite'
import { describe, expect, it } from 'vitest'

interface CapturedChunk {
  fileName: string
  isEntry: boolean
  moduleIds: string[]
}

interface TreeShakeBuild {
  chunks: CapturedChunk[]
  css: string
  moduleIds: string[]
}

const packageRoot = resolve(import.meta.dirname, '../../..')
const virtualEntryId = resolve(packageRoot, '__tree_shake_entry__.ts')
const rootIndexId = normalizeModuleId(resolve(packageRoot, 'src/index.ts'))
const fallbackThemeMarker = '--chromatic-chroma-multiplier'
const markdownRuntimePackages = [
  'dompurify',
  'shiki',
  '@shikijs/rehype',
  'unified',
  'rehype-katex',
  'rehype-stringify',
  'remark-breaks',
  'remark-math',
  'remark-parse',
  'remark-rehype',
  'katex',
]

function normalizeModuleId(id: string) {
  return id.replaceAll('\\', '/')
}

function isMarkdownRuntimeModule(id: string) {
  const moduleId = normalizeModuleId(id)
  if (moduleId.includes('/components/markdown/'))
    return true

  return markdownRuntimePackages.some(pkg => moduleId.includes(`/node_modules/${pkg}/`))
}

async function buildConsumer(entrySource: string): Promise<TreeShakeBuild> {
  const outDir = mkdtempSync(join(tmpdir(), 'airi-ui-tree-shake-'))
  const chunks: CapturedChunk[] = []

  const virtualEntryPlugin: Plugin = {
    name: 'markdown-tree-shaking-entry',
    resolveId(id) {
      if (id === virtualEntryId)
        return virtualEntryId
    },
    load(id) {
      if (id === virtualEntryId)
        return entrySource
    },
    generateBundle(_, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk')
          continue

        chunks.push({
          fileName: output.fileName,
          isEntry: output.isEntry,
          moduleIds: output.moduleIds.map(normalizeModuleId),
        })
      }
    },
  }

  try {
    await build({
      root: packageRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [vue(), virtualEntryPlugin],
      build: {
        write: true,
        outDir,
        emptyOutDir: true,
        minify: false,
        reportCompressedSize: false,
        rollupOptions: {
          input: virtualEntryId,
          output: {
            format: 'es',
            entryFileNames: 'entry.js',
            chunkFileNames: '[name].js',
          },
        },
      },
    })

    const files = readdirSync(outDir, { recursive: true, encoding: 'utf8' })
    const css = files
      .filter(file => file.endsWith('.css'))
      .map(file => readFileSync(join(outDir, file), 'utf8'))
      .join('\n')

    return {
      chunks,
      css,
      moduleIds: chunks.flatMap(chunk => chunk.moduleIds),
    }
  }
  finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

describe('markdown tree shaking', () => {
  it('keeps Markdown runtime and unused component styles out of a root UI import', async () => {
    const probe = await buildConsumer([
      'import { Button } from "@proj-airi/ui"',
      'console.log(Button)',
    ].join('\n'))

    expect(probe.moduleIds.some(isMarkdownRuntimeModule)).toBe(false)
    expect(probe.moduleIds.filter(id => id.includes('?vue&type=style'))).toEqual([])
    expect(probe.css).toContain(fallbackThemeMarker)
    expect(probe.css).not.toContain('markdown-content')
  })

  it('keeps the Markdown subpath isolated and includes its runtime when used', async () => {
    const probe = await buildConsumer([
      'import { MarkdownRenderer } from "@proj-airi/ui/components/markdown"',
      'console.log(MarkdownRenderer)',
    ].join('\n'))

    expect(probe.moduleIds.some(id => id.includes('/components/markdown/markdown-renderer.vue'))).toBe(true)
    expect(probe.moduleIds.some(id => id.includes('/components/markdown/markdown-processor.ts'))).toBe(true)
    expect(probe.moduleIds.some(id => id.includes('/node_modules/dompurify/'))).toBe(true)
    expect(probe.moduleIds.some(id => id.includes('/node_modules/shiki/') || id.includes('/node_modules/@shikijs/'))).toBe(true)
    expect(probe.moduleIds).not.toContain(rootIndexId)
    expect(probe.moduleIds.some(id => id.includes('/components/form/') || id.includes('/components/misc/'))).toBe(false)

    const styleModules = probe.moduleIds.filter(id => id.includes('?vue&type=style'))
    expect(styleModules.length).toBeGreaterThan(0)
    expect(styleModules.every(id => id.includes('/components/markdown/'))).toBe(true)
    expect(probe.css).toContain('markdown-content')
    expect(probe.css).toContain('--markdown-accent')
  })

  it('retains the stylesheet of a used root component while dropping unrelated styles', async () => {
    const probe = await buildConsumer([
      'import { Progress } from "@proj-airi/ui"',
      'console.log(Progress)',
    ].join('\n'))

    expect(probe.moduleIds.some(id => id.includes('/components/misc/progress.vue?vue&type=style'))).toBe(true)
    expect(probe.css).toContain('progress-shine-animation')
    expect(probe.css).toContain(fallbackThemeMarker)
    expect(probe.css).not.toContain('markdown-content')
  })

  it('erases type-only Markdown imports from the runtime bundle', async () => {
    const probe = await buildConsumer([
      'import type { MarkdownRendererProps } from "@proj-airi/ui/components/markdown"',
      'const props: Partial<MarkdownRendererProps> = { content: "Hello" }',
      'console.log(props)',
    ].join('\n'))

    expect(probe.moduleIds.some(isMarkdownRuntimeModule)).toBe(false)
    expect(probe.css).toBe('')
  })

  it('drops an unused MarkdownRenderer import and its styles', async () => {
    const probe = await buildConsumer([
      'import { MarkdownRenderer } from "@proj-airi/ui/components/markdown"',
      'console.log("MarkdownRenderer is intentionally unused")',
    ].join('\n'))

    expect(probe.moduleIds.some(isMarkdownRuntimeModule)).toBe(false)
    expect(probe.css).toBe('')
  })

  it('keeps Markdown out of the entry chunk when it is loaded dynamically', async () => {
    const probe = await buildConsumer([
      'console.log("main")',
      'void import("@proj-airi/ui/components/markdown").then(({ MarkdownRenderer }) => console.log(MarkdownRenderer))',
    ].join('\n'))

    const entryChunk = probe.chunks.find(chunk => chunk.isEntry)
    expect(entryChunk).toBeDefined()
    expect(entryChunk!.moduleIds.some(isMarkdownRuntimeModule)).toBe(false)
    expect(probe.chunks.length).toBeGreaterThan(1)
    expect(probe.chunks.some(chunk => chunk.moduleIds.some(id => id.includes('/components/markdown/markdown-renderer.vue')))).toBe(true)
    expect(probe.css).toContain('markdown-content')
  })
})

import type { RehypeShikiOptions } from '@shikijs/rehype'
import type { Root as HastRoot } from 'hast'
import type { BundledLanguage } from 'shiki'

import rehypeShiki from '@shikijs/rehype'
import rehypeKatex from 'rehype-katex'
import RehypeStringify from 'rehype-stringify'
import remarkBreaks from 'remark-breaks'
import remarkMath from 'remark-math'
import RemarkParse from 'remark-parse'
import RemarkRehype from 'remark-rehype'

import { unified } from 'unified'

export interface MarkdownTraceEvent {
  name: string
  ts: number
  duration: number
  meta?: Record<string, unknown>
}

export type MarkdownTraceHandler = (event: MarkdownTraceEvent) => void

export interface MarkdownProcessorOptions {
  /**
   * Optional performance observer. Pass a stable function so the shared
   * processor cache can be reused across component instances.
   */
  onTrace?: MarkdownTraceHandler
}

export interface MarkdownProcessor {
  process: (markdown: string) => Promise<string>
  processSync: (markdown: string) => string
}

// The plugins already own their tree and file types; derive them instead of
// depending on `mdast` or `vfile` directly, which are not declared dependencies.
type VFile = Parameters<ReturnType<typeof rehypeKatex>>[1]

const langRegex = /```(.{2,})\s/g

function extractLangs(markdown: string): BundledLanguage[] {
  const matches = markdown.matchAll(langRegex)
  const langs = new Set<BundledLanguage>()
  langs.add('python')
  for (const match of matches) {
    if (match[1])
      langs.add(match[1] as BundledLanguage)
  }
  return [...langs]
}

function traceSync<T>(
  onTrace: MarkdownTraceHandler | undefined,
  name: string,
  fn: () => T,
  meta?: Record<string, unknown>,
): T {
  if (!onTrace)
    return fn()

  const ts = performance.now()
  try {
    return fn()
  }
  finally {
    onTrace({
      name,
      ts,
      duration: performance.now() - ts,
      meta,
    })
  }
}

async function traceAsync<T>(
  onTrace: MarkdownTraceHandler | undefined,
  name: string,
  fn: () => Promise<T>,
  meta?: Record<string, unknown>,
): Promise<T> {
  if (!onTrace)
    return fn()

  const ts = performance.now()
  try {
    return await fn()
  }
  finally {
    onTrace({
      name,
      ts,
      duration: performance.now() - ts,
      meta,
    })
  }
}

function measuredKatex(onTrace?: MarkdownTraceHandler) {
  return (options: Parameters<typeof rehypeKatex>[0]) => {
    const transform = rehypeKatex(options)
    if (!onTrace)
      return transform

    return (tree: HastRoot, file: VFile) => {
      const ts = performance.now()
      const length = typeof file?.value === 'string'
        ? file.value.length
        : undefined

      try {
        return transform(tree, file)
      }
      finally {
        onTrace({
          name: 'process.katex',
          ts,
          duration: performance.now() - ts,
          meta: { length },
        })
      }
    }
  }
}

function createRichProcessor(langs: BundledLanguage[], onTrace?: MarkdownTraceHandler) {
  const options: RehypeShikiOptions = {
    themes: {
      light: 'github-light',
      dark: 'github-dark',
    },
    langs,
    defaultLanguage: langs[0] || 'python',
  }

  return unified()
    .use(RemarkParse)
    .use(remarkMath)
    .use(remarkBreaks)
    .use(RemarkRehype)
    .use(measuredKatex(onTrace), { output: 'mathml' })
    .use(rehypeShiki, options)
    .use(RehypeStringify)
}

function createFallbackProcessor(onTrace?: MarkdownTraceHandler) {
  return unified()
    .use(RemarkParse)
    .use(remarkMath)
    .use(remarkBreaks)
    .use(RemarkRehype)
    .use(measuredKatex(onTrace), { output: 'mathml' })
    .use(RehypeStringify)
}

export function createMarkdownProcessor(options: MarkdownProcessorOptions = {}): MarkdownProcessor {
  const onTrace = options.onTrace
  const fallbackProcessor = createFallbackProcessor(onTrace)
  const processorCache = new Map<string, ReturnType<typeof createRichProcessor>>()

  function getProcessor(langs: BundledLanguage[]): ReturnType<typeof createRichProcessor> {
    // The cache key should be consistent, so we sort the languages.
    const cacheKey = [...langs].sort().join(',')

    if (!processorCache.has(cacheKey)) {
      processorCache.set(cacheKey, createRichProcessor(langs, onTrace))
    }

    return processorCache.get(cacheKey)!
  }

  return {
    process: async (markdown: string): Promise<string> => {
      const hasCodeFence = /`{3,}/.test(markdown)
      const meta = { length: markdown.length, hasCodeFence }

      return traceAsync(onTrace, 'process', async () => {
        try {
          // A quick check for code fences. If none, use the fast fallback.
          if (!hasCodeFence) {
            return traceSync(onTrace, 'process.pipeline.basic', () => {
              return fallbackProcessor.processSync(markdown).toString()
            }, meta)
          }

          const langs = extractLangs(markdown)

          // Always ensure 'python' is loaded as it's our default.
          const langSet = new Set(langs)
          langSet.add('python')
          const languagesToLoad = Array.from(langSet)

          const processor = await getProcessor(languagesToLoad)
          const result = await traceAsync(onTrace, 'process.pipeline.rich', () => processor.process(markdown), meta)
          return result.toString()
        }
        catch (error) {
          console.warn(
            'Failed to process markdown with syntax highlighting, falling back to basic processing:',
            error,
          )
          return traceSync(onTrace, 'process.pipeline.fallback', () => {
            return fallbackProcessor.processSync(markdown).toString()
          }, { ...meta, fallback: true })
        }
      }, meta)
    },

    // Synchronous fallback for environments where the rich pipeline is unavailable.
    processSync: (markdown: string): string => {
      return traceSync(onTrace, 'process.pipeline.sync', () => {
        return fallbackProcessor.processSync(markdown).toString()
      }, { length: markdown.length })
    },
  }
}

const sharedProcessors = new WeakMap<MarkdownTraceHandler, MarkdownProcessor>()
let defaultProcessor: MarkdownProcessor | undefined

export function getMarkdownProcessor(onTrace?: MarkdownTraceHandler): MarkdownProcessor {
  if (!onTrace)
    return defaultProcessor ??= createMarkdownProcessor()

  let processor = sharedProcessors.get(onTrace)
  if (!processor) {
    processor = createMarkdownProcessor({ onTrace })
    sharedProcessors.set(onTrace, processor)
  }

  return processor
}

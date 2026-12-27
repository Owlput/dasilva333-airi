<script setup lang="ts">
import type { MarkdownTraceHandler } from './markdown-processor'

import DOMPurify from 'dompurify'

import { computed, nextTick, ref, watch } from 'vue'

import { getMarkdownProcessor } from './markdown-processor'

export interface MarkdownRendererProps {
  content: string
  /**
   * Transforms the compiled HTML before sanitization. The result is sanitized
   * again, so callers can use this for trusted decorations without bypassing
   * DOMPurify. Keep the callback reference stable when it does not change.
   */
  transformHtml?: (html: string) => string
  /**
   * Optional performance observer for processor phases. Pass a stable function
   * so the shared processor cache is reused across component instances.
   */
  trace?: MarkdownTraceHandler
}

export interface MarkdownLinkClickPayload {
  href: string
  event: MouseEvent
}

const props = defineProps<MarkdownRendererProps>()

const emit = defineEmits<{
  (e: 'linkClick', payload: MarkdownLinkClickPayload): void
  (e: 'rendered', element: HTMLElement): void
}>()

const SANITIZE_CONFIG = {
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
}

const processedContent = ref('')
const containerRef = ref<HTMLElement | null>(null)
const processor = computed(() => getMarkdownProcessor(props.trace))

let renderSequence = 0

async function processContent() {
  const sequence = ++renderSequence
  const content = props.content

  if (!content) {
    processedContent.value = ''
    await nextTick()
    if (sequence === renderSequence && containerRef.value)
      emit('rendered', containerRef.value)
    return
  }

  let rawCompiled: string

  try {
    rawCompiled = await processor.value.process(content)
  }
  catch (error) {
    if (sequence !== renderSequence)
      return

    console.warn('Failed to process markdown with syntax highlighting, using fallback:', error)
    try {
      rawCompiled = processor.value.processSync(content)
    }
    catch (fallbackError) {
      console.error('Failed to render markdown:', fallbackError)
      if (sequence === renderSequence)
        processedContent.value = ''
      return
    }
  }

  // An older async compile can finish after newer streaming content arrived.
  if (sequence !== renderSequence)
    return

  let renderedHtml: string
  try {
    const transformedHtml = props.transformHtml ? props.transformHtml(rawCompiled) : rawCompiled
    renderedHtml = DOMPurify.sanitize(transformedHtml, SANITIZE_CONFIG)
  }
  catch (error) {
    console.error('Failed to render markdown:', error)
    renderedHtml = ''
  }

  processedContent.value = renderedHtml
  await nextTick()

  if (sequence === renderSequence && containerRef.value)
    emit('rendered', containerRef.value)
}

function handleLinkClick(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof Element))
    return

  const anchor = target.closest('a')
  if (!anchor)
    return

  const href = anchor.getAttribute('href')
  if (href)
    emit('linkClick', { href, event })
}

watch(
  () => [props.content, props.transformHtml, processor.value] as const,
  () => {
    void processContent()
  },
  { immediate: true },
)
</script>

<template>
  <div
    ref="containerRef"
    class="markdown-content"
    @click="handleLinkClick"
    v-html="processedContent"
  />
</template>

<style scoped>
.markdown-content {
  --markdown-accent: oklch(72% var(--chromatic-chroma-500, 0.18) calc(var(--chromatic-hue, 220.44) + 0));
  --markdown-accent-secondary: oklch(70% var(--chromatic-chroma-300, 0.135) calc(var(--chromatic-hue, 220.44) + 48));
}

@container style(--airi-color-scheme: dark) {
  .markdown-content {
    --markdown-accent: oklch(78% var(--chromatic-chroma-400, 0.153) calc(var(--chromatic-hue, 220.44) + 0));
    --markdown-accent-secondary: oklch(82% var(--chromatic-chroma-400, 0.153) calc(var(--chromatic-hue, 220.44) + 48));
  }
}

.markdown-content :deep(h1) {
  font-size: 2.5rem;
  font-weight: 900;
  margin-bottom: 1.5rem;
  background: linear-gradient(
    to right,
    var(--markdown-accent),
    var(--markdown-accent-secondary),
    oklch(55% 0.02 var(--chromatic-hue, 220.44))
  );
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  letter-spacing: -0.025em;
}

@container style(--airi-color-scheme: dark) {
  .markdown-content :deep(h1) {
    background: linear-gradient(
      to right,
      var(--markdown-accent),
      var(--markdown-accent-secondary),
      white
    );
    -webkit-background-clip: text;
  }
}

.markdown-content :deep(h2) {
  font-size: 1.75rem;
  font-weight: 800;
  margin-top: 2rem;
  margin-bottom: 1rem;
  border-bottom: 1px solid rgba(0, 0, 0, 0.05);
  padding-bottom: 0.5rem;
  color: rgba(0, 0, 0, 0.85);
}

@container style(--airi-color-scheme: dark) {
  .markdown-content :deep(h2) {
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    color: rgba(255, 255, 255, 0.9);
  }
}

.markdown-content :deep(h3) {
  font-size: 1.25rem;
  font-weight: 700;
  margin-top: 1.5rem;
  margin-bottom: 0.75rem;
  color: rgba(0, 0, 0, 0.8);
}

@container style(--airi-color-scheme: dark) {
  .markdown-content :deep(h3) {
    color: rgba(255, 255, 255, 0.85);
  }
}

.markdown-content :deep(p) {
  margin-bottom: 1.25rem;
  line-height: 1.75;
  color: inherit;
}

.markdown-content :deep(ul), .markdown-content :deep(ol) {
  margin-bottom: 1.25rem;
  padding-left: 1.5rem;
  color: inherit;
}

.markdown-content :deep(li) {
  margin-bottom: 0.5rem;
}

.markdown-content :deep(blockquote) {
  margin: 1.5rem 0;
  padding: 1rem 1.5rem;
  border-left: 4px solid var(--markdown-accent);
  background: color-mix(in oklab, var(--markdown-accent) 7%, transparent);
  border-radius: 4px 12px 12px 4px;
}

.markdown-content :deep(blockquote p) {
  margin-bottom: 0;
  color: rgba(0, 0, 0, 0.7);
  font-style: italic;
}

@container style(--airi-color-scheme: dark) {
  .markdown-content :deep(blockquote p) {
    color: rgba(255, 255, 255, 0.8);
  }
}

.markdown-content :deep(pre), .markdown-content :deep(.shiki) {
  background-color: var(--shiki-light-bg, rgba(0, 0, 0, 0.05)) !important;
  color: var(--shiki-light, inherit) !important;
  border: 1px solid rgba(0, 0, 0, 0.05);
  border-radius: 12px;
  padding: 1.25rem;
  margin: 1.5rem 0;
  box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.05);
  max-width: 100%;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

@container style(--airi-color-scheme: dark) {
  .markdown-content :deep(pre), .markdown-content :deep(.shiki) {
    background-color: var(--shiki-dark-bg, rgba(0, 0, 0, 0.3)) !important;
    color: var(--shiki-dark, inherit) !important;
    border: 1px solid rgba(255, 255, 255, 0.05);
    box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.2);
  }
}

@container style(--airi-color-scheme: dark) {
  .markdown-content :deep(pre span),
  .markdown-content :deep(.shiki span) {
    color: var(--shiki-dark) !important;
    background-color: var(--shiki-dark-bg) !important;
  }
}

.markdown-content :deep(img) {
  max-width: 100%;
  height: auto;
  border-radius: 12px;
}

@media (min-width: 768px) and (min-height: 500px) {
  .markdown-content :deep(img) {
    max-height: 50vh;
  }
}
</style>

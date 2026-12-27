<script setup lang="ts">
import { ref } from 'vue'

import MarkdownRenderer from './markdown-renderer.vue'

const markdownContent = ref([
  '# Generic Markdown',
  'A reusable renderer for headings, lists, links, math, and highlighted code.',
  '- First item',
  '- Second item with `inline code`',
  '> Blockquoted text stays readable in light and dark themes.',
  '```ts',
  'const answer = 42',
  'console.log(answer)',
  '```',
  'Inline math: $E = mc^2$.',
].join('\n\n'))
</script>

<template>
  <Story
    title="MarkdownRenderer"
    group="widgets"
    :layout="{ type: 'grid', width: '100%' }"
  >
    <Variant
      id="markdown-renderer"
      title="MarkdownRenderer"
    >
      <div class="h-auto w-full p-4">
        <MarkdownRenderer :content="markdownContent" />
      </div>
    </Variant>
  </Story>
</template>

<script setup lang="ts">
import type { MarkdownLinkClickPayload } from '@proj-airi/ui/components/markdown'

import { healMozibake } from '@proj-airi/stage-shared'
import { MarkdownRenderer as UiMarkdownRenderer } from '@proj-airi/ui/components/markdown'
import { computed, ref, watch, watchPostEffect } from 'vue'

import ConfirmationDialog from '../misc/confirmation-dialog.vue'

import { useBackgroundStore } from '../../stores/background'
import { postProcessActorColors } from './actor-colors'
import { traceMarkdown } from './markdown-trace'
import { useSpokenHighlight } from './use-spoken-highlight'

interface Props {
  content: string
  class?: string
  activeText?: string
  activeColor?: string
  actorId?: string
  startsActor?: boolean
}

defineOptions({
  inheritAttrs: false,
})

const props = defineProps<Props>()

const backgroundStore = useBackgroundStore()
const preparedContent = ref('')
const containerRef = ref<HTMLElement | null>(null)
const pendingExternalHref = ref<string | null>(null)
const showExternalConfirm = ref(false)

// FAILSAFE: Level 2 literal mappings directly in the adapter to bypass a
// potentially stale shared-package cache.
const commonScrambles: Record<string, string> = {
  'Ê·': 'ʷ',
  'â—´': '◴',
  'â—•': '•',
  'á´¥': 'ᴥ',
  'â‰§': '≧',
  'ï¿£': '￣',
  'ãƒ˜': 'ヘ',
  'â¬½': '⬽',
  'Â¬': '¬',
  'â–½': '▽',
  'Ê•': 'ʕ',
  'Ê"': 'ʔ',
  'â‰¦': '≦',
}

function prepareContent(content: string) {
  let healed = healMozibake(content)

  for (const [key, val] of Object.entries(commonScrambles)) {
    healed = healed.replaceAll(key, val)
  }

  // Resolve inline image markdown URLs by title from the background store.
  // This handles spawnMode=inline images whose ComfyUI src is ephemeral but
  // whose blob is durably stored in IndexedDB under a matching title.
  // We operate on the raw markdown string before compilation to avoid DOM parsing.
  if (healed.includes('![')) {
    healed = healed.replace(/!\[([^\]]+)\]\(([^)]+)\)/g, (_match, alt, src) => {
      if (!src.startsWith('http://') && !src.startsWith('https://') && !src.includes('ComfyUI'))
        return _match // leave non-remote/non-ComfyUI URLs untouched

      const cleanAlt = alt.trim().toLowerCase()
      const matchedBg = Array.from(backgroundStore.entries.values()).find(
        bg => bg.title.trim().toLowerCase() === cleanAlt,
      )
      if (matchedBg) {
        const objectUrl = backgroundStore.getBackgroundUrl(matchedBg.id)
        if (objectUrl) {
          console.info('[MarkdownRenderer] resolved inline image by title:', alt, '->', objectUrl)
          return `![${alt}](${objectUrl})`
        }
      }
      return _match
    })
  }

  return healed
}

const transformHtml = computed(() => {
  const actorOptions = {
    actorId: props.actorId,
    startsActor: props.startsActor,
  }

  return (html: string) => postProcessActorColors(html, actorOptions)
})

const { scheduleHighlight, resetMatchIndex } = useSpokenHighlight({
  container: containerRef,
  activeText: () => props.activeText,
  activeColor: () => props.activeColor,
})

function handleLinkClick(payload: MarkdownLinkClickPayload) {
  if (payload.href.startsWith('http') || payload.href.startsWith('mailto:')) {
    payload.event.preventDefault()
    pendingExternalHref.value = payload.href
    showExternalConfirm.value = true
  }
}

function handleRendered(element: HTMLElement) {
  containerRef.value = element
  scheduleHighlight()
}

function handleExternalConfirm(open: boolean) {
  showExternalConfirm.value = open
  if (!open)
    pendingExternalHref.value = null
}

function openExternalResource() {
  if (pendingExternalHref.value)
    window.open(pendingExternalHref.value, '_blank')
  showExternalConfirm.value = false
  pendingExternalHref.value = null
}

watch(() => props.content, (content) => {
  preparedContent.value = prepareContent(content)
}, { immediate: true })

// Re-resolve when the background store finishes loading so inline images
// written by title work even if the store was not ready on the first pass.
watch(() => backgroundStore.loading, (isLoading) => {
  if (!isLoading && props.content.includes('!['))
    preparedContent.value = prepareContent(props.content)
}, { immediate: true })

watch(() => [props.content, props.actorId, props.startsActor], () => {
  resetMatchIndex()
})

// Track only activeText/activeColor here. Content updates arrive through the
// generic renderer's rendered event, after its async compile has patched the DOM.
watchPostEffect(() => {
  void props.activeText
  void props.activeColor
  scheduleHighlight()
})
</script>

<template>
  <UiMarkdownRenderer
    v-bind="$attrs"
    :class="props.class"
    :content="preparedContent"
    :transform-html="transformHtml"
    :trace="traceMarkdown"
    @link-click="handleLinkClick"
    @rendered="handleRendered"
  />
  <ConfirmationDialog
    :model-value="showExternalConfirm"
    title="Open external resource?"
    :description="pendingExternalHref ? `This will take you to: ${pendingExternalHref}` : ''"
    confirm-label="Open"
    @update:model-value="handleExternalConfirm"
    @confirm="openExternalResource"
  />
</template>

<style scoped>
.markdown-content :deep(.actor-chip) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 2px 6px;
  border-radius: 4px;
  margin-right: 8px;
  vertical-align: middle;
  line-height: 1;
  user-select: text;
}

.markdown-content :deep(.active-spoken-line) {
  color: var(--active-color, #38bdf8) !important;
  font-weight: 700;
  text-shadow: 0 0 8px var(--active-color, rgba(56, 189, 248, 0.4));
  transition: all 0.25s ease-out;
}

::highlight(spoken-highlight) {
  color: var(--active-highlight-color, #38bdf8) !important;
  font-weight: 700;
  text-shadow: 0 0 8px var(--active-highlight-color, rgba(56, 189, 248, 0.4));
}
</style>

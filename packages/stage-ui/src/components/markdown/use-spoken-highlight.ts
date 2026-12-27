import type { Ref } from 'vue'

import { onBeforeUnmount } from 'vue'

export interface SpokenHighlightOptions {
  container: Ref<HTMLElement | null>
  activeText: () => string | undefined
  activeColor: () => string | undefined
}

export function useSpokenHighlight(options: SpokenHighlightOptions) {
  const { container, activeText, activeColor } = options

  let lastMatchIndex = 0
  let lastScrollTime = 0
  let isHighlighting = false
  let pendingHighlightFrame: ReturnType<typeof requestAnimationFrame> | null = null

  function applyHighlight(el: HTMLElement, text: string, color?: string) {
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) {
      // Fallback if the CSS Highlights API is not supported in the runtime env
      return
    }

    const highlightsRegistry = CSS.highlights

    if (!text || !text.trim()) {
      lastMatchIndex = 0
      if (highlightsRegistry) {
        highlightsRegistry.delete('spoken-highlight')
      }
      if (container.value) {
        container.value.style.removeProperty('--active-highlight-color')
      }
      return
    }

    // Guard: Skip highlighting if the search text contains no alphanumeric characters
    // (e.g. only quotes, asterisks, punctuation) to avoid matching wrong positions.
    const hasAlphanumeric = /[a-z0-9]/i.test(text)
    if (!hasAlphanumeric) {
      return
    }

    const searchText = text.trim().replace(/\s+/g, ' ').toLowerCase()
    if (!searchText)
      return

    let accumulatedText = ''
    const offsets: { node: Text, start: number, end: number }[] = []

    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const nodeText = node.nodeValue || ''
        const start = accumulatedText.length
        accumulatedText += nodeText
        const end = accumulatedText.length
        offsets.push({ node: node as Text, start, end })
      }
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const tagName = (node as Element).tagName.toLowerCase()
        if (tagName !== 'script' && tagName !== 'style') {
          for (let child = node.firstChild; child; child = child.nextSibling) {
            walk(child)
          }
        }
      }
    }

    walk(el)

    const normalizedAccumulated = accumulatedText.toLowerCase()

    // 1. Primary forward search: Look ahead starting at lastMatchIndex
    let matchIndex = normalizedAccumulated.indexOf(searchText, lastMatchIndex > 0
      ? lastMatchIndex + 1
      : 0)
    let matchedLength = searchText.length

    // 2. Sliding window backup: If primary forward match fails, allow search with minor backtrack buffer (e.g. 15 chars)
    // to absorb skipped quotes, double spaces, or token formatting differences.
    if (matchIndex === -1 && lastMatchIndex > 0) {
      const backtrackStart = Math.max(0, lastMatchIndex - 15)
      matchIndex = normalizedAccumulated.indexOf(searchText, backtrackStart)
    }

    // 3. Absolute fallback: Search from the beginning of the text
    if (matchIndex === -1) {
      matchIndex = normalizedAccumulated.indexOf(searchText)
    }

    // 4. Clean-string fuzzy fallback (ignoring punctuation/whitespace entirely)
    if (matchIndex === -1) {
      const cleanStr = (value: string) => value.replace(/[^a-z0-9]/gi, '').toLowerCase()
      const cleanSearch = cleanStr(searchText)
      if (cleanSearch) {
        let cleanAccumulated = ''
        const cleanToOrigMap: number[] = []
        for (let i = 0; i < accumulatedText.length; i++) {
          const char = accumulatedText[i]
          if (/[a-z0-9]/i.test(char)) {
            cleanAccumulated += char.toLowerCase()
            cleanToOrigMap.push(i)
          }
        }

        const cleanMatchIndex = cleanAccumulated.indexOf(cleanSearch)
        if (cleanMatchIndex !== -1) {
          matchIndex = cleanToOrigMap[cleanMatchIndex]
          const cleanMatchEndIndex = cleanMatchIndex + cleanSearch.length - 1
          const matchEndIndex = cleanToOrigMap[cleanMatchEndIndex] + 1
          matchedLength = matchEndIndex - matchIndex
        }
      }
    }

    // If this instance does NOT contain the spoken text (e.g. Another actor slice is speaking),
    // silently yield without modifying the global highlight registry so the other slice's highlight remains intact.
    if (matchIndex === -1)
      return

    // Only update lastMatchIndex if the new match moves forward or keeps the same location,
    // preventing temporary fallback matches from permanently rewinding the sliding search state.
    if (matchIndex >= lastMatchIndex) {
      lastMatchIndex = matchIndex
    }
    const matchEndIndex = matchIndex + matchedLength

    let startNode: Text | null = null
    let startOffset = 0
    let endNode: Text | null = null
    let endOffset = 0

    for (const offset of offsets) {
      if (matchIndex >= offset.start && matchIndex < offset.end) {
        startNode = offset.node
        startOffset = matchIndex - offset.start
      }
      if (matchEndIndex > offset.start && matchEndIndex <= offset.end) {
        endNode = offset.node
        endOffset = matchEndIndex - offset.start
      }
    }

    if (!startNode || !endNode)
      return

    try {
      const range = document.createRange()
      range.setStart(startNode, startOffset)
      range.setEnd(endNode, endOffset)

      const highlight = new Highlight(range)
      if (highlightsRegistry) {
        highlightsRegistry.set('spoken-highlight', highlight)
      }

      if (color && container.value) {
        container.value.style.setProperty('--active-highlight-color', color)
      }
      else if (container.value) {
        container.value.style.removeProperty('--active-highlight-color')
      }

      scrollRangeIntoView(range)
    }
    catch (error) {
      console.error('[MarkdownRenderer] Highlight registration failed:', error)
    }
  }

  function findScrollContainer(el: HTMLElement): HTMLElement | null {
    let parent = el.parentElement
    while (parent) {
      const style = window.getComputedStyle(parent)
      const overflowY = style.overflowY
      const isScrollable = overflowY === 'auto' || overflowY === 'scroll' || parent.scrollHeight > parent.clientHeight + 10
      if (isScrollable && parent.clientHeight > 0) {
        return parent
      }
      parent = parent.parentElement
    }
    return null
  }

  function scrollRangeIntoView(range: Range) {
    if (!container.value)
      return

    const scrollContainer = findScrollContainer(container.value)
    if (!scrollContainer)
      return

    const rangeRect = range.getBoundingClientRect()
    if (rangeRect.width === 0 || rangeRect.height === 0)
      return

    const containerRect = scrollContainer.getBoundingClientRect()

    // Safety margins: trigger scroll if range is within 24px of the viewport edges
    const isAbove = rangeRect.top < containerRect.top + 24
    const isBelow = rangeRect.bottom > containerRect.bottom - 24

    const maxScroll = scrollContainer.scrollHeight - scrollContainer.clientHeight

    if (isBelow) {
      // Already resting at the bottom of the container, do not attempt to scroll further
      if (scrollContainer.scrollTop >= maxScroll - 10)
        return

      const now = Date.now()
      if (now - lastScrollTime > 1000) { // Throttle updates
        lastScrollTime = now

        // Nudge scroll down just enough to reveal the range plus safety padding
        const targetScroll = Math.min(maxScroll, scrollContainer.scrollTop + (rangeRect.bottom - containerRect.bottom) + 40)
        if (targetScroll > scrollContainer.scrollTop + 5) {
          scrollContainer.scrollTo({
            top: targetScroll,
            behavior: 'smooth',
          })
        }
      }
    }
    else if (isAbove) {
      // Already resting at the top of the container
      if (scrollContainer.scrollTop <= 10)
        return

      const now = Date.now()
      if (now - lastScrollTime > 1000) { // Throttle updates
        lastScrollTime = now

        // Nudge scroll up just enough to reveal the range plus safety padding
        const targetScroll = Math.max(0, scrollContainer.scrollTop + (rangeRect.top - containerRect.top) - 40)
        if (targetScroll < scrollContainer.scrollTop - 5) {
          scrollContainer.scrollTo({
            top: targetScroll,
            behavior: 'smooth',
          })
        }
      }
    }
  }

  function scheduleHighlight() {
    // If a frame is already queued, drop this call — the queued one will handle it
    if (pendingHighlightFrame !== null)
      return

    pendingHighlightFrame = requestAnimationFrame(() => {
      pendingHighlightFrame = null
      // If a previous invocation is still executing, drop this one
      if (isHighlighting)
        return
      isHighlighting = true
      try {
        if (container.value) {
          applyHighlight(container.value, activeText() || '', activeColor())
        }
      }
      finally {
        isHighlighting = false
      }
    })
  }

  function resetMatchIndex() {
    lastMatchIndex = 0
  }

  onBeforeUnmount(() => {
    if (pendingHighlightFrame !== null) {
      cancelAnimationFrame(pendingHighlightFrame)
      pendingHighlightFrame = null
    }
  })

  return {
    scheduleHighlight,
    resetMatchIndex,
  }
}

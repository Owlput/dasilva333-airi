import type { App, Component } from 'vue'

import type { MarkdownTraceEvent } from './markdown-processor'
import type { MarkdownLinkClickPayload } from './markdown-renderer.vue'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, h, nextTick, ref } from 'vue'

import MarkdownRenderer from './markdown-renderer.vue'

let app: App | undefined
let root: HTMLDivElement | undefined

function mountRenderer(renderProps: () => Record<string, any>) {
  root = document.createElement('div')
  root.id = 'markdown-renderer-browser-test'
  document.body.append(root)

  app = createApp({
    setup() {
      return () => h(MarkdownRenderer as Component, renderProps())
    },
  })
  app.mount(root)

  return root
}

afterEach(() => {
  app?.unmount()
  app = undefined
  root?.remove()
  root = undefined
  Reflect.deleteProperty(window, '__markdownXss')
})

describe('markdown renderer', () => {
  it('renders markdown, highlighted code fences, and math', async () => {
    mountRenderer(() => ({
      content: [
        '# Hello',
        '- First item',
        '```ts',
        'const answer = 42',
        '```',
        'Inline math: $x^2$.',
        '> A quote',
      ].join('\n\n'),
    }))

    await vi.waitFor(
      () => {
        expect(root?.querySelector('h1')?.textContent).toBe('Hello')
        expect(root?.querySelector('li')?.textContent).toBe('First item')
        expect(root?.querySelector('pre.shiki')?.textContent).toContain('const answer = 42')
        expect(root?.querySelector('math')).toBeTruthy()
        expect(root?.querySelector('blockquote')?.textContent).toContain('A quote')
      },
      { timeout: 5_000 },
    )
  })

  it('sanitizes transformed html, forwards classes, and announces the rendered root', async () => {
    const renderedRoots: HTMLElement[] = []

    mountRenderer(() => ({
      content: 'TOKEN',
      class: 'extra-markdown-class',
      transformHtml: (html: string) => html.replace(
        'TOKEN',
        [
          '<span class="actor-chip">Actor</span>',
          '<script>window.__markdownXss = "yes"</script>',
          '<img src="javascript:window.__markdownXss = \'yes\'">',
        ].join(''),
      ),
      onRendered: (element: HTMLElement) => renderedRoots.push(element),
    }))

    await vi.waitFor(() => {
      expect(root?.querySelector('.actor-chip')?.textContent).toBe('Actor')
      expect(renderedRoots.length).toBeGreaterThan(0)
    })

    const container = root?.querySelector<HTMLElement>('.markdown-content')
    expect(container?.classList.contains('extra-markdown-class')).toBe(true)
    expect(root?.querySelector('script')).toBeNull()
    expect(root?.querySelector('img')?.getAttribute('src')).toBeNull()
    expect(Reflect.get(window, '__markdownXss')).toBeUndefined()
    expect(renderedRoots.at(-1)).toBe(container)
  })

  it('emits link clicks with the original event and leaves navigation policy to the host', async () => {
    const clicks: MarkdownLinkClickPayload[] = []

    mountRenderer(() => ({
      content: '[Open site](https://example.com/page)',
      onLinkClick: (payload: MarkdownLinkClickPayload) => {
        clicks.push(payload)
        payload.event.preventDefault()
      },
    }))

    await vi.waitFor(() => expect(root?.querySelector('a')).toBeTruthy())

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    const notCanceled = root!.querySelector('a')!.dispatchEvent(click)

    expect(notCanceled).toBe(false)
    expect(clicks).toHaveLength(1)
    expect(clicks[0]?.href).toBe('https://example.com/page')
    expect(clicks[0]?.event).toBe(click)
    expect(click.defaultPrevented).toBe(true)
  })

  it('re-renders when a reactive html transform changes', async () => {
    const actor = ref('one')
    const transformHtml = computed(() => {
      const currentActor = actor.value
      return (html: string) => html.replace('TOKEN', `<span class="actor-${currentActor}">Actor</span>`)
    })

    mountRenderer(() => ({
      content: 'TOKEN',
      transformHtml: transformHtml.value,
    }))

    await vi.waitFor(() => expect(root?.querySelector('.actor-one')).toBeTruthy())

    actor.value = 'two'

    await vi.waitFor(() => expect(root?.querySelector('.actor-two')).toBeTruthy())
    expect(root?.querySelector('.actor-one')).toBeNull()
  })

  it('keeps the newest content when an older async render finishes later', async () => {
    const content = ref([
      '```ts',
      ...Array.from({ length: 100 }, (_, index) => `const value${index} = ${index}`),
      '```',
    ].join('\n'))

    mountRenderer(() => ({ content: content.value }))

    await nextTick()
    content.value = '**latest**'

    await vi.waitFor(() => expect(root?.querySelector('strong')?.textContent).toBe('latest'))
    await new Promise(resolve => setTimeout(resolve, 250))

    expect(root?.textContent).toContain('latest')
    expect(root?.textContent).not.toContain('value0')
  })

  it('reports optional processor trace events', async () => {
    const events: MarkdownTraceEvent[] = []
    mountRenderer(() => ({
      content: '# Trace me\n\nInline math: $x^2$.',
      trace: (event: MarkdownTraceEvent) => events.push(event),
    }))

    await vi.waitFor(() => {
      expect(events.some(event => event.name === 'process')).toBe(true)
      expect(events.some(event => event.name === 'process.pipeline.basic')).toBe(true)
      expect(events.some(event => event.name === 'process.katex')).toBe(true)
    })
  })
})

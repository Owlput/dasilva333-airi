/**
 * Real-browser proof for the shared chat mic toggle.
 *
 * A real Chromium click drives a reactive parent, and the button's accessible state, icon and
 * computed surface are asserted before, during and after listening.
 */

import type { App } from 'vue'

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createApp, h, nextTick, ref } from 'vue'

import { InputMic } from '../../../index'

import '@unocss/reset/tailwind.css'

interface MountMicOptions {
  toggleOnClick?: boolean
  variant?: 'soft' | 'outlined'
  size?: 'sm' | 'md'
  startLabel?: string
  stopLabel?: string
}

let app: App | undefined
let root: HTMLDivElement | undefined

function mountMic(options: MountMicOptions = {}) {
  const listening = ref(false)
  const clicks = ref<MouseEvent[]>([])

  root = document.createElement('div')
  root.id = 'input-mic-browser-test'
  root.className = 'p-8'
  document.body.append(root)

  app = createApp({
    setup() {
      return () => h(InputMic, {
        listening: listening.value,
        variant: options.variant,
        size: options.size,
        startLabel: options.startLabel,
        stopLabel: options.stopLabel,
        onClick: (event: MouseEvent) => {
          clicks.value.push(event)
          if (options.toggleOnClick ?? true)
            listening.value = !listening.value
        },
      })
    },
  })

  app.mount(root)
  return { listening, clicks }
}

function button() {
  const element = root?.querySelector<HTMLButtonElement>('button')
  expect(element, 'the mic toggle rendered a button').toBeTruthy()
  return element!
}

async function nextRender() {
  await nextTick()
}

beforeAll(async () => {
  document.documentElement.style.colorScheme = 'light'

  // Static imports have been transformed by now. Fetch the current utility sheet through a
  // cache-busting URL so the fresh Uno context includes this component's classes, then adopt it.
  await import('virtual:uno.css')
  const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
  expect(sheetResponse.ok, 'the dev server re-serves the compiled utility sheet').toBe(true)
  const sheetCss = await sheetResponse.text()
  expect(sheetCss, 'the sheet includes the shared mic surface').toContain('.bg-rose-500')
  expect(sheetCss, 'the sheet includes the shared mic icon').toContain('i-solar\\:microphone-linear')

  const sheet = new CSSStyleSheet()
  sheet.replaceSync(sheetCss)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
})

afterEach(() => {
  app?.unmount()
  app = undefined
  root?.remove()
  root = undefined
})

describe('input mic', () => {
  it('switches the accessible, visual and icon states on real Playwright clicks', async () => {
    const { listening, clicks } = mountMic()
    const control = button()
    const icon = control.firstElementChild as HTMLElement

    expect(control.type).toBe('button')
    expect(control.getAttribute('aria-label')).toBe('Voice Input')
    expect(control.getAttribute('title')).toBe('Voice Input')
    expect(control.getAttribute('aria-pressed')).toBe('false')
    expect(icon.className).toContain('i-solar:microphone-linear')
    expect(getComputedStyle(icon).maskImage).not.toBe('none')
    const idleSurface = getComputedStyle(control).backgroundColor
    expect(idleSurface).not.toBe('rgba(0, 0, 0, 0)')

    await page.getByRole('button', { name: 'Voice Input' }).click()
    await nextRender()

    expect(listening.value).toBe(true)
    expect(clicks.value).toHaveLength(1)
    expect(control.getAttribute('aria-label')).toBe('Stop Listening')
    expect(control.getAttribute('title')).toBe('Stop Listening')
    expect(control.getAttribute('aria-pressed')).toBe('true')
    expect(icon.className).toContain('i-solar:microphone-3-bold')
    await vi.waitFor(() => {
      expect(getComputedStyle(control).backgroundColor).toBe('rgb(244, 63, 94)')
    })

    await page.screenshot({ path: 'artifacts/input-mic-listening.png' })

    await page.getByRole('button', { name: 'Stop Listening' }).click()
    await nextRender()

    expect(listening.value).toBe(false)
    expect(clicks.value).toHaveLength(2)
    expect(control.getAttribute('aria-label')).toBe('Voice Input')
    expect(control.getAttribute('aria-pressed')).toBe('false')
    expect(icon.className).toContain('i-solar:microphone-linear')
    await vi.waitFor(() => {
      expect(getComputedStyle(control).backgroundColor).not.toBe('rgb(244, 63, 94)')
    })
  })

  it('renders the outlined/md variant with custom labels and active styling', async () => {
    const { listening, clicks } = mountMic({
      variant: 'outlined',
      size: 'md',
      startLabel: 'Start dictation',
      stopLabel: 'Stop dictation',
    })
    const control = button()

    expect(getComputedStyle(control).borderRadius).toBe('12px')
    expect(getComputedStyle(control).width).toBe('36px')
    expect(control.getAttribute('aria-label')).toBe('Start dictation')

    await page.getByRole('button', { name: 'Start dictation' }).click()
    await nextRender()

    expect(clicks.value).toHaveLength(1)
    expect(listening.value).toBe(true)
    expect(control.getAttribute('aria-label')).toBe('Stop dictation')
    expect(control.getAttribute('aria-pressed')).toBe('true')
    expect(getComputedStyle(control).borderRadius).toBe('12px')
    expect(getComputedStyle(control).borderTopWidth).toBe('2px')
    await vi.waitFor(() => {
      expect(getComputedStyle(control).backgroundColor).toBe('rgb(244, 63, 94)')
    })
  })

  it('keeps the listening state caller-owned', async () => {
    const { listening, clicks } = mountMic({ toggleOnClick: false })
    const control = button()

    await page.getByRole('button', { name: 'Voice Input' }).click()
    await nextRender()

    expect(clicks.value).toHaveLength(1)
    expect(listening.value).toBe(false)
    expect(control.getAttribute('aria-label')).toBe('Voice Input')
    expect(control.getAttribute('aria-pressed')).toBe('false')
  })
})

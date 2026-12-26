/**
 * The driver-owned picker is a custom element in stage-web. Its host must carry the
 * flex constraint so the picker's own overflow area is bounded by the dialog slot.
 */
import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'

import DriverPickerHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPickerHost.vue'

import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { createRuntimeDriverPluginSource } from '../../../apps/stage-web/src/libs/model-drivers/runtime-driver-plugins'
import { ensureRecords } from '../../../apps/stage-web/src/libs/plugin-bundled-records'

import '@unocss/reset/tailwind.css'

let platform: ReturnType<typeof createPlatform>
let host: Awaited<ReturnType<typeof createInProcessHost>>
let adapter: ModelDriverAdapter
let driverId: string

beforeAll(async () => {
  platform = createPlatform({ store: null })
  const drivers = createDriversSdkHook({ info: () => {}, warn: () => {} })
  await platform.registerSdkHook('model-drivers', drivers.hook)

  const source = createRuntimeDriverPluginSource()
  platform.addSource(source)
  await platform.start()

  host = await createInProcessHost()
  drivers.bind(host.service.registry)

  driverId = source.entries().find(entry => entry.slug === 'vrm')!.address
  const failed = await ensureRecords(platform, [driverId])
  expect(failed).toEqual([])
  adapter = (await host.openWindow('mobile-picker-scroll')).adapter
})

afterAll(async () => {
  adapter?.dispose()
  await host?.close()
})

describe('the mobile model picker', () => {
  it('keeps the driver-owned scroll area inside the host flex slot', async () => {
    const previousViewport = { width: window.innerWidth, height: window.innerHeight }
    const previousSheets = [...document.adoptedStyleSheets]
    await page.viewport(390, 844)
    await import('virtual:uno.css')
    const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
    expect(sheetResponse.ok).toBe(true)
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(await sheetResponse.text())
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]

    const root = document.createElement('div')
    root.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;display:flex;flex-direction:column;width:390px;height:760px;padding:16px;box-sizing:border-box;overflow:hidden;background:#0f172a'
    document.body.append(root)

    const app = createApp({
      render: () => h('div', {
        style: 'display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden',
      }, [
        h(DriverPickerHost, { adapter, driverId }),
      ]),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: 'en',
      missingWarn: false,
      fallbackWarn: false,
      messages: { en: {} },
    }))
    app.mount(root)

    try {
      await vi.waitFor(() => {
        const picker = root.querySelector<HTMLElement>('airi-vrm-runtime-picker')
        expect(picker?.shadowRoot?.textContent).toContain('VRM models')
      }, { timeout: 15_000 })

      const picker = root.querySelector<HTMLElement>('airi-vrm-runtime-picker')!
      const scroller = [...picker.shadowRoot!.querySelectorAll<HTMLElement>('div')]
        .find(element => getComputedStyle(element).overflowY === 'auto' && element.scrollHeight > element.clientHeight)

      expect(scroller, 'the picker owns a bounded scroll area').toBeTruthy()
      expect(scroller!.scrollHeight).toBeGreaterThan(scroller!.clientHeight)

      scroller!.scrollTop = 200
      expect(scroller!.scrollTop).toBe(200)

      await page.screenshot({ element: root, path: 'artifacts/mobile-picker-scroll.png' })
    }
    finally {
      app.unmount()
      root.remove()
      document.adoptedStyleSheets = previousSheets
      await page.viewport(previousViewport.width, previousViewport.height)
    }
  })
})

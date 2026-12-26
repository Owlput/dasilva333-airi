/**
 * Runtime custom-element lanes for the real Live2D, Spine and MMD drivers.
 *
 * Each bundle is discovered through a bundled plugin source (no static loader table) and
 * must carry its own Vue, i18n, mount and panels. The host only knows the driver contract.
 */
import DriverPanelHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPanelHost.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import { bundledManifest, createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { ModelDriverPanelHostSurface, RendererMountReadinessState as Readiness, RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commands, page } from 'vitest/browser'
import { createApp, h, ref } from 'vue'
import { createI18n } from 'vue-i18n'

import live2dLocales from '../../model-driver-live2d/src/locales'
import mmdLocales from '../../model-driver-mmd/src/locales'
import spineLocales from '../../model-driver-spine/src/locales'
import runtimeLive2DDriverUrl from './artifacts/live2d/runtime-live2d-driver.mjs?url'
import runtimeMMDDriverUrl from './artifacts/mmd/runtime-mmd-driver.mjs?url'
import runtimeSpineDriverUrl from './artifacts/spine/runtime-spine-driver.mjs?url'

import { LIVE2D_DRIVER_ID } from '../../model-driver-live2d/src/manifest'
import { MMD_DRIVER_ID } from '../../model-driver-mmd/src/manifest'
import { SPINE_DRIVER_ID } from '../../model-driver-spine/src/manifest'
import { fileFrom } from './support/driver-fixtures'

import '@unocss/reset/tailwind.css'

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary)
}

const runtimeDrivers = [
  {
    key: 'live2d',
    driverId: LIVE2D_DRIVER_ID,
    entrySpecifier: './runtime-live2d-driver.mjs',
    moduleUrl: runtimeLive2DDriverUrl,
    locales: live2dLocales,
    tagPrefix: 'airi-live2d-runtime',
    fixturePath: '/live2d/hiyori_free_zh.zip',
    fixtureName: 'hiyori_free_zh.zip',
    needsCubismCore: true,
  },
  {
    key: 'spine',
    driverId: SPINE_DRIVER_ID,
    entrySpecifier: './runtime-spine-driver.mjs',
    moduleUrl: runtimeSpineDriverUrl,
    locales: spineLocales,
    tagPrefix: 'airi-spine-runtime',
    fixturePath: '/spine/spineboy-4.2.zip',
    fixtureName: 'spineboy-4.2.zip',
    needsCubismCore: false,
  },
  {
    key: 'mmd',
    driverId: MMD_DRIVER_ID,
    entrySpecifier: './runtime-mmd-driver.mjs',
    moduleUrl: runtimeMMDDriverUrl,
    locales: mmdLocales,
    tagPrefix: 'airi-mmd-runtime',
    fixturePath: '/mmd/gene-light.zip',
    fixtureName: 'gene-light.zip',
    needsCubismCore: false,
  },
] as const

function visibleShadowText(root: ShadowRoot | null | undefined): string {
  if (!root)
    return ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.tagName !== 'STYLE')
      text += node.textContent ?? ''
  }
  return text.replace(/\s+/g, ' ').trim()
}

function setHostColorScheme(isDark: boolean): void {
  document.documentElement.style.setProperty('--airi-color-scheme', isDark ? 'dark' : 'light')
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light'
}

async function loadCubismCore(baseUrl: string): Promise<void> {
  if (Reflect.get(globalThis, 'Live2DCubismCore') !== undefined)
    return
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = `${baseUrl}/live2d/live2dcubismcore.min.js`
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('the Cubism core fixture failed to load'))
    document.head.append(script)
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

for (const driver of runtimeDrivers) {
  describe(`runtime-loaded real ${driver.key.toUpperCase()} driver in Chromium`, () => {
    it('mounts and renders with its own custom-element UI', async () => {
      const fixtures = await commands.getFixtures()
      if (driver.needsCubismCore)
        await loadCubismCore(fixtures.baseUrl)

      const moduleUrl = new URL(driver.moduleUrl, window.location.href).href
      const source = createBundledSource(`runtime-${driver.key}-driver-bundled`, [{
        manifest: bundledManifest({
          id: driver.driverId,
          name: driver.key,
          sdkKeys: ['model-drivers'],
          entrypoints: { node: driver.entrySpecifier.slice(2), web: driver.entrySpecifier.slice(2) },
        }),
        load: async () => await import(/* @vite-ignore */ moduleUrl),
      }])
      const platform = createPlatform({ store: null })
      const drivers = createDriversSdkHook({ info: () => {}, warn: () => {} })
      await platform.registerSdkHook('model-drivers', drivers.hook)
      platform.addSource(source)
      await platform.start()

      const host = await createInProcessHost()
      drivers.bind(host.service.registry)

      let unoLink: HTMLLinkElement | undefined
      let unoUrl: string | undefined
      let app: ReturnType<typeof createApp> | undefined
      let workspace: HTMLDivElement | undefined
      const previousHostVariable = document.documentElement.style.getPropertyValue('--airi-color-scheme')
      const previousHostCssColorScheme = document.documentElement.style.colorScheme
      try {
        await platform.enable(driver.driverId)
        await platform.ensureLoaded(driver.driverId)
        expect(host.service.registry.isKnown(driver.driverId)).toBe(true)
        expect(host.service.registry.isEnabled(driver.driverId)).toBe(true)
        expect(drivers.contributions()).toContainEqual(expect.objectContaining({ driverId: driver.driverId }))

        const stageWindow = await host.openWindow(`runtime-${driver.key}-window`)
        const entry = await stageWindow.adapter.ensureEntry(driver.driverId)
        expect(entry.ok, entry.ok ? '' : `${entry.error.code}: ${entry.error.message}`).toBe(true)
        await vi.waitFor(async () => {
          const rows = await host.service.registry.refreshRows(driver.driverId)
          expect(rows.ok).toBe(true)
        }, { timeout: 30_000 })

        const importEntry = await stageWindow.adapter.importEntry(driver.driverId)
        expect(importEntry.ok).toBe(true)
        if (!importEntry.ok || !importEntry.value)
          throw new Error(`the runtime ${driver.key} bundle ships an import entry`)

        const response = await fetch(`${fixtures.baseUrl}${driver.fixturePath}`)
        expect(response.ok).toBe(true)
        const file = fileFrom(driver.fixtureName, new Uint8Array(await response.arrayBuffer()), 'application/zip')
        const probed = await importEntry.value.probe({ files: [file] })
        expect(probed.ok).toBe(true)
        if (!probed.ok)
          throw new Error(probed.error.message)
        const modelId = stageWindow.adapter.mintModelId()
        const profileId = stageWindow.adapter.mintProfileId()
        const committed = await probed.value.confirmImport({
          selections: [{ partIndex: 0, modelId, profileId }],
          input: { files: [file] },
        })
        expect(committed.ok).toBe(true)
        if (committed.ok)
          expect(committed.value.entries[0]?.result.ok, JSON.stringify(committed.value.entries[0]?.result)).toBe(true)
        await vi.waitFor(
          () => expect(host.service.registry.getRows(driver.driverId).map(row => row.modelId)).toContain(modelId),
          { timeout: 30_000 },
        )

        // Host-frame CSS must not be the source of the runtime element's styling.
        await import('virtual:uno.css')
        const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
        expect(sheetResponse.ok).toBe(true)
        unoLink = document.createElement('link')
        unoLink.rel = 'stylesheet'
        unoLink.dataset.runtimeDriverHostCss = 'true'
        unoUrl = URL.createObjectURL(new Blob([await sheetResponse.text()], { type: 'text/css' }))
        unoLink.href = unoUrl
        document.head.append(unoLink)

        const states: Readiness[] = []
        const mountErrors: unknown[] = []
        const readiness = ref<Readiness>(Readiness.UNMOUNTED)
        const loadedModel = { modelId, profileId }
        workspace = document.createElement('div')
        workspace.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;box-sizing:border-box;width:1240px;height:820px;padding:24px;background:#0f172a;display:flex;gap:20px;align-items:flex-start'
        setHostColorScheme(true)
        document.body.append(workspace)
        await page.viewport(1400, 900)

        app = createApp({
          setup() {
            return () => h('div', { style: 'display:flex;gap:20px;align-items:flex-start;width:100%;height:100%' }, [
              h('div', {
                'data-artifact': `runtime-${driver.key}-mount`,
                'style': 'width:600px;height:760px;flex:none;border-radius:12px;overflow:hidden;background:#111827',
              }, [
                h(MountHost, {
                  adapter: stageWindow.adapter,
                  driverId: driver.driverId,
                  surface: RendererMountSurfaceKind.ACTING,
                  purpose: RendererMountPurpose.ACTING,
                  model: loadedModel,
                  onStateChange: (state: Readiness) => {
                    states.push(state)
                    readiness.value = state
                  },
                  onError: (failure: { message?: string }) => {
                    mountErrors.push(failure?.message ?? String(failure))
                  },
                }),
              ]),
              h('div', {
                'data-artifact': `runtime-${driver.key}-panel`,
                'style': 'width:560px;height:760px;box-sizing:border-box;overflow:auto;border-radius:12px;background:#0f172a;padding:14px',
              }, [
                h(DriverPanelHost, {
                  adapter: stageWindow.adapter,
                  driverId: driver.driverId,
                  modelId,
                  profileId,
                  surface: RendererMountSurfaceKind.ACTING,
                  hostSurface: ModelDriverPanelHostSurface.SETTINGS,
                  readiness: readiness.value,
                }),
              ]),
            ])
          },
        })
        app.use(createI18n({
          legacy: false,
          locale: 'en',
          fallbackLocale: 'en',
          messages: {
            en: {
              ...driver.locales.en,
              'settings.pages.models.model-drivers.panel.no-panel': 'No panel is installed for this driver',
              'settings.pages.models.model-drivers.panel.no-services': 'The model host services are unavailable',
              'settings.pages.models.model-drivers.panel.prompt-fault': 'The prompt could not be reconciled',
            },
          },
        }))
        app.mount(workspace)

        await vi.waitFor(
          () => expect(`${states.join(',')} :: ${mountErrors.join('; ')}`).toContain('model-loaded'),
          { timeout: 30_000 },
        )
        expect(states).not.toContain(Readiness.MOUNT_ERROR)
        expect(states).not.toContain(Readiness.MODEL_ERROR)

        const mountElement = workspace.querySelector(`${driver.tagPrefix}-mount`) as HTMLElement | null
        expect(mountElement, 'MountHost rendered the runtime custom element').toBeTruthy()
        await vi.waitFor(() => {
          const panel = workspace!.querySelector(`${driver.tagPrefix}-panel-appearance`) as HTMLElement | null
          expect(visibleShadowText(panel?.shadowRoot)).toContain('Appearance')
          expect(visibleShadowText(panel?.shadowRoot)).toContain('Scale')
        }, { timeout: 30_000 })

        const panel = workspace.querySelector(`${driver.tagPrefix}-panel-appearance`) as HTMLElement
        expect(panel.shadowRoot, 'the runtime panel owns a shadow root').toBeTruthy()
        await vi.waitFor(() => {
          const canvas = mountElement!.shadowRoot?.querySelector('canvas') as HTMLCanvasElement | null
          expect(canvas).toBeTruthy()
          expect(canvas!.width).toBeGreaterThan(0)
          expect(canvas!.height).toBeGreaterThan(0)
        }, { timeout: 30_000 })

        const picker = await stageWindow.adapter.pickerComponent(driver.driverId)
        expect(picker.ok, picker.ok ? '' : `${picker.error.code}: ${picker.error.message}`).toBe(true)
        if (!picker.ok)
          throw new Error(picker.error.message)
        const pickerComponent = picker.value
        expect(typeof pickerComponent).toBe('string')
        if (typeof pickerComponent === 'string') {
          expect(pickerComponent).toBe(`${driver.tagPrefix}-picker`)
          expect(customElements.get(pickerComponent)).toBeTruthy()
        }

        expect(document.documentElement.classList.contains('dark')).toBe(false)
        expect(panel.classList.contains('dark')).toBe(false)
        expect(mountElement!.classList.contains('dark')).toBe(false)
        const bundleText = await (await fetch(moduleUrl)).text()
        expect(bundleText.includes(':host(.dark)')).toBe(false)
        expect(/classList\.(?:add|remove|toggle)\(\s*['"]dark['"]/.test(bundleText)).toBe(false)
        expect(/@container\s+style\(--airi-color-scheme:\s*dark\)/.test(bundleText)).toBe(true)

        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        const panelFrame = workspace.querySelector(`[data-artifact="runtime-${driver.key}-panel"]`) as HTMLElement
        const mountFrame = workspace.querySelector(`[data-artifact="runtime-${driver.key}-mount"]`) as HTMLElement
        const panelText = visibleShadowText(panel.shadowRoot)
        const canvas = mountElement!.shadowRoot!.querySelector('canvas') as HTMLCanvasElement
        await page.screenshot({ element: workspace, path: `artifacts/runtime-${driver.key}-driver-mounted.png` })
        await page.screenshot({ element: mountFrame, path: `artifacts/runtime-${driver.key}-mount.png` })
        await page.screenshot({ element: panelFrame, path: `artifacts/runtime-${driver.key}-panel.png` })

        const navButtons = [...panelFrame.querySelectorAll<HTMLButtonElement>('button')]
        const activeNavButton = navButtons.find(button => button.textContent?.trim() === 'Appearance')
        expect(activeNavButton, 'the DriverPanelHost navigation has the Appearance entry').toBeTruthy()
        await page.screenshot({
          element: activeNavButton!.parentElement as HTMLElement,
          path: `artifacts/runtime-${driver.key}-navigation.png`,
        })

        const evidence = JSON.stringify({
          runtimeOnly: true,
          driverId: driver.driverId,
          runtimeBundleUrl: moduleUrl,
          fixture: { file: driver.fixtureName, path: driver.fixturePath },
          modelId,
          profileId,
          states,
          mountErrors,
          canvas: { width: canvas.width, height: canvas.height },
          styling: {
            shadowRoot: true,
            source: 'bundle: reset + UnoCSS + SFC CSS',
            hostColorScheme: document.documentElement.style.getPropertyValue('--airi-color-scheme').trim(),
            bundleHasShadowHostDarkMirror: bundleText.includes(':host(.dark)'),
            bundleHasDarkClassLifecycle: /classList\.(?:add|remove|toggle)\(\s*['"]dark['"]/.test(bundleText),
            bundleHasColorSchemeStyleQuery: /@container\s+style\(--airi-color-scheme:\s*dark\)/.test(bundleText),
          },
          panelText,
          navigation: {
            labels: navButtons.map(button => button.textContent?.trim() ?? ''),
          },
          pluginSource: 'createServedSource on the plugin SDK runtime; no createBundledSource or static loader table',
        }, null, 2)
        await commands.saveArtifact({
          name: `runtime-${driver.key}-driver-mounted.json`,
          base64: utf8Base64(evidence),
        })
      }
      finally {
        app?.unmount()
        workspace?.remove()
        if (previousHostVariable)
          document.documentElement.style.setProperty('--airi-color-scheme', previousHostVariable)
        else
          document.documentElement.style.removeProperty('--airi-color-scheme')
        document.documentElement.style.colorScheme = previousHostCssColorScheme
        unoLink?.remove()
        if (unoUrl)
          URL.revokeObjectURL(unoUrl)
        await host.close()
      }
    })
  })
}

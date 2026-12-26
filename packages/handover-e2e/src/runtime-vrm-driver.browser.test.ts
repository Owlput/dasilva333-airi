/**
 * Runtime-only real VRM driver lane.
 *
 * Build the runtime bundle first: pnpm -F @proj-airi/handover-e2e build:runtime-vrm
 * The bundle is generated under src/artifacts (ignored) and served as a runtime plugin record.
 */
import type { PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

import DriverPanelHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPanelHost.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import { bundledManifest, createPlatform, RegistryState } from '@proj-airi/plugin-sdk/plugin-host'
import { createServedSource } from '@proj-airi/plugin-sdk/plugin-host/web'
import { ModelDriverEntryKind, ModelDriverPanelHostSurface, RendererMountReadinessState as Readiness, RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commands, page } from 'vitest/browser'
import { createApp, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'

import vrmLocales from '../../model-driver-vrm/src/locales'
import runtimeVrmDriverUrl from './artifacts/vrm/runtime-vrm-driver.mjs?url'

import { VRM_DRIVER_ID } from '../../model-driver-vrm/src/manifest'
import { fileFrom } from './support/driver-fixtures'

import '@unocss/reset/tailwind.css'

const ENTRY_SPECIFIER = './runtime-vrm-driver.mjs'
const runtimeVrmDriverModuleUrl = new URL(runtimeVrmDriverUrl, window.location.href).href

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary)
}

// Host contract: the runtime UI inherits both properties, so the harness only sets them on
// the host and never mirrors a `.dark` class into the shadow tree.
function setHostColorScheme(isDark: boolean): void {
  document.documentElement.style.setProperty('--airi-color-scheme', isDark ? 'dark' : 'light')
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light'
}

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

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('runtime-loaded real VRM driver in Chromium', () => {
  it('imports a real VRM model and renders it with the real Appearance panel', async () => {
    const source: PluginSource = createServedSource({
      id: 'runtime-vrm-driver-served',
      category: 'user',
      async list() {
        return [{
          path: runtimeVrmDriverModuleUrl,
          manifest: bundledManifest({
            id: VRM_DRIVER_ID,
            name: 'vrm',
            sdkKeys: ['model-drivers'],
            entrypoints: { node: 'runtime-vrm-driver.mjs', web: 'runtime-vrm-driver.mjs' },
          }),
        }]
      },
      async importEntry(_manifest, { path }) {
        return await import(/* @vite-ignore */ path)
      },
    })
    const platform = createPlatform({ store: null })
    const drivers = createDriversSdkHook({
      info: () => {},
      warn: () => {},
    }, {
      resolveEntrypointSpecifier: ({ specifier }) => specifier === ENTRY_SPECIFIER
        ? runtimeVrmDriverModuleUrl
        : undefined,
    })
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
      expect(platform.view().find(record => record.address === VRM_DRIVER_ID)?.state).toBe(RegistryState.Disabled)
      await platform.enable(VRM_DRIVER_ID)
      await platform.ensureLoaded(VRM_DRIVER_ID)

      expect(host.service.registry.isKnown(VRM_DRIVER_ID)).toBe(true)
      expect(host.service.registry.isEnabled(VRM_DRIVER_ID)).toBe(true)
      expect(drivers.contributions()).toContainEqual(expect.objectContaining({ driverId: VRM_DRIVER_ID }))

      const stageWindow = await host.openWindow('runtime-vrm-window')
      const entry = await stageWindow.adapter.ensureEntry(VRM_DRIVER_ID)
      expect(entry.ok, entry.ok ? '' : `${entry.error.code}: ${entry.error.message}`).toBe(true)

      const panelsEntry = await stageWindow.adapter.loadEntryModule({ driverId: VRM_DRIVER_ID, kind: ModelDriverEntryKind.PANELS })
      expect(panelsEntry.ok).toBe(true)
      if (panelsEntry.ok) {
        const preview = await (panelsEntry.value as { preview?: () => Promise<{ default?: unknown }> }).preview?.()
        expect(typeof preview?.default).toBe('string')
      }

      const importEntry = await stageWindow.adapter.importEntry(VRM_DRIVER_ID)
      expect(importEntry.ok).toBe(true)
      if (!importEntry.ok || !importEntry.value)
        throw new Error('the runtime VRM bundle ships an import entry')

      const fixtures = await commands.getFixtures()
      const response = await fetch(`${fixtures.baseUrl}/vrm/AvatarSample_B.vrm`)
      expect(response.ok).toBe(true)
      const file = fileFrom('AvatarSample_B.vrm', new Uint8Array(await response.arrayBuffer()), 'application/octet-stream')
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

      const refreshed = await host.service.registry.refreshRows(VRM_DRIVER_ID)
      expect(refreshed.ok).toBe(true)
      if (refreshed.ok)
        expect(refreshed.value.some(row => row.modelId === modelId)).toBe(true)
      await vi.waitFor(
        () => expect(host.service.registry.getRows(VRM_DRIVER_ID).map(row => row.modelId)).toContain(modelId),
        { timeout: 30_000 },
      )

      // The host frame still uses the host stylesheet. Its rules cannot cross into the
      // runtime driver's shadow roots; those receive only the CSS baked into the bundle.
      await import('virtual:uno.css')
      const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
      expect(sheetResponse.ok).toBe(true)
      unoLink = document.createElement('link')
      unoLink.rel = 'stylesheet'
      unoLink.dataset.runtimeVrmHostCss = 'true'
      unoUrl = URL.createObjectURL(new Blob([await sheetResponse.text()], { type: 'text/css' }))
      unoLink.href = unoUrl
      document.head.append(unoLink)

      const states: Readiness[] = []
      const mountErrors: unknown[] = []
      const readiness = ref<Readiness>(Readiness.UNMOUNTED)
      // MountHost watches props.model by identity. A fresh object on each readiness render would be
      // read as a model switch and would send LOAD again, forever.
      const loadedModel = { modelId, profileId }
      // Resolve the theme explicitly through the host contract. The harness owns the host's
      // `--airi-color-scheme` and frame `color-scheme`; no document class takes part.
      const hostIsDark = true
      const panelColumnBackground = hostIsDark ? '#0f172a' : '#fff'
      workspace = document.createElement('div')
      workspace.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;box-sizing:border-box;width:1240px;height:820px;padding:24px;background:#0f172a;display:flex;gap:20px;align-items:flex-start'
      setHostColorScheme(hostIsDark)
      document.body.append(workspace)
      await page.viewport(1400, 900)

      app = createApp({
        setup() {
          return () => h('div', { style: 'display:flex;gap:20px;align-items:flex-start;width:100%;height:100%' }, [
            h('div', {
              'data-artifact': 'runtime-vrm-mount',
              'style': 'width:600px;height:760px;flex:none;border-radius:12px;overflow:hidden;background:#111827',
            }, [
              h(MountHost, {
                adapter: stageWindow.adapter,
                driverId: VRM_DRIVER_ID,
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
              'data-artifact': 'runtime-vrm-panel',
              'style': `width:560px;height:760px;box-sizing:border-box;overflow:auto;border-radius:12px;background:${panelColumnBackground};padding:14px`,
            }, [
              h(DriverPanelHost, {
                adapter: stageWindow.adapter,
                driverId: VRM_DRIVER_ID,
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
            ...vrmLocales.en,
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
      expect(states).toEqual([
        Readiness.MOUNTING,
        Readiness.READY_FOR_MODEL,
        Readiness.LOADING_MODEL,
        Readiness.MODEL_LOADED,
      ])
      expect(states).not.toContain(Readiness.MOUNT_ERROR)
      expect(states).not.toContain(Readiness.MODEL_ERROR)

      const mountElement = workspace.querySelector('airi-vrm-runtime-mount') as HTMLElement
      await vi.waitFor(() => {
        const panel = workspace!.querySelector('airi-vrm-runtime-panel-appearance') as HTMLElement | null
        expect(visibleShadowText(panel?.shadowRoot)).toContain('Appearance')
        expect(visibleShadowText(panel?.shadowRoot)).toContain('Framing')
      }, { timeout: 30_000 })
      const appearancePanel = workspace.querySelector('airi-vrm-runtime-panel-appearance') as HTMLElement
      const panelRoot = appearancePanel.shadowRoot
      expect(panelRoot, 'the runtime panel owns a shadow root').toBeTruthy()
      const panelSurface = panelRoot!.querySelector('section[class~="bg-white/85"]') as HTMLElement | null
      expect(panelSurface, 'the real SettingsPanel surface is present').toBeTruthy()
      const scaleLabel = [...panelRoot!.querySelectorAll('label')].find(label => label.textContent?.trim().startsWith('Scale'))
      expect(scaleLabel, 'the real Scale field label is present').toBeTruthy()
      expect(
        getComputedStyle(panelSurface!).backgroundColor,
        'the shadow surface uses the host color-scheme background',
      ).toBe('rgba(23, 23, 23, 0.65)')
      expect(
        getComputedStyle(scaleLabel!).color,
        'the field label inherits the host color-scheme foreground',
      ).toBe('rgb(255, 255, 255)')
      const darkPanelSurfaceBackground = getComputedStyle(panelSurface!).backgroundColor
      const darkScaleLabelColor = getComputedStyle(scaleLabel!).color

      // The host adds no `.dark` class, and the bundle carries no shadow-host mirroring or
      // class observer: its dark utilities target the inherited custom property instead.
      expect(document.documentElement.classList.contains('dark'), 'the host contract adds no .dark class').toBe(false)
      expect(appearancePanel.classList.contains('dark'), 'the shadow host mirrors no .dark class').toBe(false)
      expect(mountElement.classList.contains('dark'), 'the mount host mirrors no .dark class').toBe(false)
      const bundleText = await (await fetch(runtimeVrmDriverModuleUrl)).text()
      const bundleHasShadowHostDarkMirror = bundleText.includes(':host(.dark)')
      const bundleHasDarkClassLifecycle = /classList\.(?:add|remove|toggle)\(\s*['"]dark['"]/.test(bundleText)
      const bundleHasColorSchemeStyleQuery = /@container\s+style\(--airi-color-scheme:\s*dark\)/.test(bundleText)
      expect(bundleHasShadowHostDarkMirror, 'the runtime bundle remaps no dark variant to :host(.dark)').toBe(false)
      expect(bundleHasDarkClassLifecycle, 'the runtime bundle never adds, removes, or toggles a .dark class').toBe(false)
      expect(bundleHasColorSchemeStyleQuery, 'dark utilities compile to the inherited color-scheme style query').toBe(true)

      // Switching only the host variable must repaint the real SettingsPanel; the shadow tree
      // has no per-element class bridge of its own.
      setHostColorScheme(false)
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      expect(
        getComputedStyle(panelSurface!).backgroundColor,
        'the Appearance panel surface follows the inherited variable to light',
      ).toBe('rgba(255, 255, 255, 0.85)')
      const lightPanelSurfaceBackground = getComputedStyle(panelSurface!).backgroundColor
      const lightScaleLabelColor = getComputedStyle(scaleLabel!).color
      expect(lightScaleLabelColor, 'the field label foreground follows the inherited variable to light').toBe('rgb(0, 0, 0)')
      expect(document.documentElement.classList.contains('dark'), 'switching the variable adds no .dark class').toBe(false)
      expect(appearancePanel.classList.contains('dark'), 'the shadow host stays classless across the theme switch').toBe(false)
      setHostColorScheme(hostIsDark)
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      expect(
        getComputedStyle(panelSurface!).backgroundColor,
        'the Appearance panel surface follows the inherited variable back to dark',
      ).toBe(darkPanelSurfaceBackground)
      expect(getComputedStyle(scaleLabel!).color, 'the field label foreground returns to dark').toBe(darkScaleLabelColor)

      const utilityRow = panelRoot!.querySelector('.flex.items-center.gap-2') as HTMLElement | null
      expect(utilityRow, 'the runtime panel renders a real utility-class element').toBeTruthy()
      expect(getComputedStyle(utilityRow!).display, 'the bundle CSS applies inside the shadow root').toBe('flex')
      expect(getComputedStyle(utilityRow!).boxSizing, 'the bundle carries the app reset inside the shadow root').toBe('border-box')
      const turnSlider = [...panelRoot!.querySelectorAll<HTMLInputElement>('input[type="range"]')]
        .find(input => input.closest('label')?.textContent?.includes('Turn'))
      expect(turnSlider, 'the real Appearance panel renders its Turn slider').toBeTruthy()
      turnSlider!.value = String(180 * 10_000)
      turnSlider!.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.waitFor(() => expect(visibleShadowText(panelRoot)).toContain('180°'), { timeout: 5_000 })
      const panelButtons = [...panelRoot!.querySelectorAll<HTMLButtonElement>('button')]
      const saveButton = panelButtons.find(button => button.textContent?.includes('Save profile'))
      const resetButton = panelButtons.find(button => button.textContent?.trim() === 'Reset')
      if (!saveButton || !resetButton)
        throw new Error(`real Appearance action buttons not found: ${panelButtons.map(button => button.textContent?.trim()).join(' | ')}`)
      const saveButtonStyle = getComputedStyle(saveButton)
      const resetButtonStyle = getComputedStyle(resetButton)
      for (const [label, button, style] of [['Save profile', saveButton, saveButtonStyle], ['Reset', resetButton, resetButtonStyle]] as const) {
        expect(button.classList.contains('inline-flex'), `${label} button has the Button layout utility`).toBe(true)
        expect(style.display, `${label} button is flex-level`).toMatch(/^(?:inline-)?flex$/)
        expect(style.backgroundColor, `${label} button has its variant background`).not.toBe('rgba(0, 0, 0, 0)')
        expect(style.paddingLeft, `${label} button has sm horizontal padding`).toBe('12px')
        expect(style.paddingTop, `${label} button has sm vertical padding`).toBe('6px')
        expect(style.borderTopWidth, `${label} button has the Button border`).toBe('2px')
        expect(style.borderRadius, `${label} button has the Button radius`).toBe('8px')
      }
      const panelFrame = workspace.querySelector('[data-artifact="runtime-vrm-panel"]') as HTMLElement
      const navButtons = [...panelFrame.querySelectorAll<HTMLButtonElement>('button')]
      const navLabels = navButtons.map(button => button.textContent?.trim() ?? '')
      expect(navLabels).toEqual(expect.arrayContaining(['Appearance', 'Motion', 'Rendering', 'Prompt', 'Capabilities', 'Studio']))
      const activeNavButton = navButtons.find(button => button.textContent?.trim() === 'Appearance')!
      const inactiveNavButton = navButtons.find(button => button.textContent?.trim() === 'Motion')!
      for (const [label, button] of [['active', activeNavButton], ['inactive', inactiveNavButton]] as const) {
        const style = getComputedStyle(button)
        expect(button.classList.contains('inline-flex'), `${label} nav button has the Button layout utility`).toBe(true)
        expect(style.display, `${label} nav button is flex-level`).toMatch(/^(?:inline-)?flex$/)
        expect(style.paddingLeft, `${label} nav button has sm horizontal padding`).toBe('12px')
        expect(style.paddingTop, `${label} nav button has sm vertical padding`).toBe('6px')
        expect(style.borderRadius, `${label} nav button has the Button radius`).toBe('8px')
      }
      expect(getComputedStyle(activeNavButton).backgroundColor, 'active nav button has the primary background').not.toBe('rgba(0, 0, 0, 0)')
      expect(getComputedStyle(inactiveNavButton).borderTopWidth, 'reset removes the ghost nav button native border').toBe('0px')
      expect(getComputedStyle(activeNavButton).borderTopWidth, 'primary nav button keeps its Button border').toBe('2px')

      const off = document.createElement('canvas')
      let paintedPixels = 0
      let opaquePixels = 0
      await vi.waitFor(() => {
        const canvas = mountElement.shadowRoot?.querySelector('canvas') as HTMLCanvasElement | null
        expect(canvas).toBeTruthy()
        expect(canvas!.width).toBeGreaterThan(0)
        off.width = canvas!.width
        off.height = canvas!.height
        const context = off.getContext('2d')!
        context.drawImage(canvas!, 0, 0)
        const { data } = context.getImageData(0, 0, off.width, off.height)
        paintedPixels = 0
        opaquePixels = 0
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] > 8) {
            opaquePixels += 1
            if (data[i] <= 245 || data[i + 1] <= 245 || data[i + 2] <= 245)
              paintedPixels += 1
          }
        }
        expect(
          paintedPixels,
          `canvas ${off.width}x${off.height}; opaquePixels=${opaquePixels}; paintedPixels=${paintedPixels}`,
        ).toBeGreaterThan((data.length / 4) * 0.001)
      }, { timeout: 30_000 })
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

      const picker = await stageWindow.adapter.pickerComponent(VRM_DRIVER_ID)
      expect(picker.ok, picker.ok ? '' : `${picker.error.code}: ${picker.error.message}`).toBe(true)
      if (picker.ok) {
        const pickerComponent = picker.value
        expect(typeof pickerComponent).toBe('string')
        if (typeof pickerComponent === 'string') {
          expect(pickerComponent).toBe('airi-vrm-runtime-picker')
          expect(customElements.get(pickerComponent)).toBeTruthy()
        }
      }

      const panel = workspace.querySelector('airi-vrm-runtime-panel-appearance') as HTMLElement
      const panelText = visibleShadowText(panel.shadowRoot)
      const canvas = mountElement.shadowRoot!.querySelector('canvas') as HTMLCanvasElement
      await page.screenshot({ element: workspace, path: 'artifacts/runtime-vrm-driver-mounted.png' })
      await page.screenshot({
        element: workspace.querySelector('[data-artifact="runtime-vrm-mount"]') as HTMLElement,
        path: 'artifacts/runtime-vrm-mount.png',
      })
      await page.screenshot({
        element: workspace.querySelector('[data-artifact="runtime-vrm-panel"]') as HTMLElement,
        path: 'artifacts/runtime-vrm-panel.png',
      })
      await page.screenshot({
        element: activeNavButton.parentElement as HTMLElement,
        path: 'artifacts/runtime-vrm-navigation.png',
      })
      const panelScroller = workspace.querySelector('[data-artifact="runtime-vrm-panel"]') as HTMLElement
      panelScroller.scrollTop = panelScroller.scrollHeight
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      await page.screenshot({ element: panelScroller, path: 'artifacts/runtime-vrm-panel-actions.png' })
      const evidence = JSON.stringify({
        runtimeOnly: true,
        hostColorScheme: {
          htmlClass: document.documentElement.className,
          bodyClass: document.body.className,
          prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
          resolvedVariable: document.documentElement.style.getPropertyValue('--airi-color-scheme').trim(),
          rootColorScheme: getComputedStyle(document.documentElement).colorScheme,
          shadowHostDarkClass: appearancePanel.classList.contains('dark'),
          bundleHasShadowHostDarkMirror,
          bundleHasDarkClassLifecycle,
          bundleHasColorSchemeStyleQuery,
          shadowThemeSource: 'inherited --airi-color-scheme / color-scheme; no per-element JS theme bridge',
        },
        panelSurfaceBackground: {
          dark: darkPanelSurfaceBackground,
          light: lightPanelSurfaceBackground,
        },
        fieldLabelColor: {
          dark: darkScaleLabelColor,
          light: lightScaleLabelColor,
        },
        pluginSource: 'createServedSource on the plugin SDK runtime; no createBundledSource or static loader table',
        driverId: VRM_DRIVER_ID,
        runtimeBundleUrl: runtimeVrmDriverModuleUrl,
        modelId,
        profileId,
        states,
        canvas: { width: canvas.width, height: canvas.height, opaquePixels, paintedPixels },
        styling: { shadowRoot: true, source: 'bundle: reset + UnoCSS + SFC CSS', utilityDisplay: 'flex', resetBoxSizing: 'border-box' },
        buttonStyles: {
          saveProfile: { display: saveButtonStyle.display, backgroundColor: saveButtonStyle.backgroundColor },
          reset: { display: resetButtonStyle.display, backgroundColor: resetButtonStyle.backgroundColor },
        },
        navigationStyles: {
          labels: navLabels,
          activeBackground: getComputedStyle(activeNavButton).backgroundColor,
          inactiveBackground: getComputedStyle(inactiveNavButton).backgroundColor,
          inactiveBorderWidth: getComputedStyle(inactiveNavButton).borderTopWidth,
          borderRadius: getComputedStyle(activeNavButton).borderRadius,
        },
        panelInteraction: 'set the real Appearance panel Turn slider to 180 via its range input',
        panelText,
      }, null, 2)
      await commands.saveArtifact({
        name: 'runtime-vrm-driver-mounted.json',
        base64: utf8Base64(evidence),
      })

      const unregisterMount = vi.spyOn(stageWindow.adapter, 'unregisterMount')
      const removeCanvas = vi.spyOn(canvas, 'remove')
      app.unmount()
      app = undefined
      await nextTick()

      expect(unregisterMount, 'unmounting the stage host unregisters the driver mount').toHaveBeenCalledOnce()
      expect(removeCanvas, 'unmounting the stage host disposes the renderer canvas').toHaveBeenCalledOnce()
      expect(workspace.querySelector('airi-vrm-runtime-mount'), 'the driver mount is removed from the DOM').toBeNull()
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

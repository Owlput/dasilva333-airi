import type { PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

import DriverPanelHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPanelHost.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import { bundledManifest, createPlatform, RegistryState } from '@proj-airi/plugin-sdk/plugin-host'
import { createServedSource } from '@proj-airi/plugin-sdk/plugin-host/web'
import { ModelDriverPanelHostSurface, RendererMountReadinessState as Readiness, RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost, STUB_MANIFEST } from '@proj-airi/stage-renderer-sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commands, page } from 'vitest/browser'
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'

const DRIVER_ID = 'ai.moeru.airi.runtime-driver-browser-fixture'
const PLUGIN_ADDRESS = DRIVER_ID

const blobs: string[] = []
const globalProbe = globalThis as typeof globalThis & { __runtimeBrowserDriverStarts?: number }

function moduleBlob(source: string): string {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  blobs.push(url)
  return url
}

function artifactElementModule(input: {
  tag: string
  title: string
  description: string
  reportsReadiness?: boolean
  servicesPendingText?: string
}): string {
  return [
    `const tag = ${JSON.stringify(input.tag)}`,
    `const title = ${JSON.stringify(input.title)}`,
    `const description = ${JSON.stringify(input.description)}`,
    `const pendingServicesText = ${JSON.stringify(input.servicesPendingText ?? 'HostServices pending')}`,
    'class RuntimeArtifactElement extends HTMLElement {',
    '  set services(value) { this.hostServices = value; this.render() }',
    '  set mountId(value) { this.currentMountId = value; this.render() }',
    '  set modelId(value) { this.currentModelId = value; this.render() }',
    '  connectedCallback() {',
    '    if (!this.shadowRoot) this.attachShadow({ mode: "open" })',
    '    this.render()',
    ...(input.reportsReadiness
      ? [
          '    setTimeout(() => {',
          '      this.dispatchEvent(new CustomEvent("state-change", { detail: ["mounting"] }))',
          '      setTimeout(() => this.dispatchEvent(new CustomEvent("state-change", { detail: ["ready-for-model"] })), 50)',
          '    }, 0)',
        ]
      : []),
    '  }',
    '  render() {',
    '    if (!this.shadowRoot) return',
    // eslint-disable-next-line no-template-curly-in-string -- source text for the generated custom element.
    '    this.shadowRoot.innerHTML = `<style>:host{display:block;height:100%;font-family:system-ui,sans-serif}.card{height:100%;box-sizing:border-box;padding:28px;border-radius:18px;background:linear-gradient(145deg,#101828,#312e81);color:#e0e7ff;border:1px solid #818cf8}.eyebrow{font-size:12px;letter-spacing:2px;color:#a5b4fc}.title{font-size:28px;margin:12px 0}.copy{color:#c7d2fe;line-height:1.5}.meta{margin-top:24px;display:grid;gap:8px;font-size:13px}.pill{display:inline-block;background:#4338ca;padding:4px 10px;border-radius:999px}</style><div class="card"><div class="eyebrow">PLUGIN RUNTIME / CUSTOM ELEMENT</div><div class="title">${title}</div><div class="copy">${description}</div><div class="meta"><span class="pill">status: mounted</span><span>mount: ${this.currentMountId ?? "pending"}</span><span>model: ${this.currentModelId ?? "pending"}</span><span>${this.hostServices ? "HostServices received explicitly" : pendingServicesText}</span></div></div>`',
    '  }',
    '}',
    'customElements.define(tag, RuntimeArtifactElement)',
    'export default tag',
  ].join('\n')
}

afterEach(() => {
  for (const url of blobs.splice(0))
    URL.revokeObjectURL(url)
  delete globalProbe.__runtimeBrowserDriverStarts
})

describe('runtime model-driver plugin loading in Chromium', () => {
  it('mounts runtime-only custom elements through real host frames and writes artifacts', async () => {
    const providerUrl = moduleBlob([
      'export const startProviderEntry = () => {',
      '  globalThis.__runtimeBrowserDriverStarts = (globalThis.__runtimeBrowserDriverStarts ?? 0) + 1',
      '  return { onMessage() {} }',
      '}',
    ].join('\n'))
    const mountTag = `airi-runtime-driver-mount-${Date.now().toString(36)}`
    const panelTag = `airi-runtime-driver-panel-${Date.now().toString(36)}`
    const mountUrl = moduleBlob(artifactElementModule({
      tag: mountTag,
      title: 'Runtime mount',
      description: 'This card was loaded from a runtime plugin module and mounted by the real MountHost.',
      reportsReadiness: true,
      servicesPendingText: 'HostServices: via provider session (not a mount prop)',
    }))
    const panelUrl = moduleBlob(artifactElementModule({
      tag: panelTag,
      title: 'Runtime panel',
      description: 'This panel came from the same runtime plugin and is rendered by DriverPanelHost.',
    }))
    const panelsUrl = moduleBlob([
      'export const declarations = () => [{',
      '  id: "runtime-artifact-panel",',
      '  label: "Runtime panel",',
      `  component: async () => await import(${JSON.stringify(panelUrl)}),`,
      '}]',
    ].join('\n'))
    const driverManifest = {
      ...STUB_MANIFEST,
      id: DRIVER_ID,
      name: 'Runtime browser driver fixture',
      entry: { manager: `${DRIVER_ID}/manager` },
    }
    const driverEntryUrl = moduleBlob([
      `const manifest = ${JSON.stringify(driverManifest)}`,
      'export { manifest }',
      'export const createManager = async () => ({',
      '  deliver: async () => ({ ok: false, error: { code: "internal", message: "fixture does not deliver" } }),',
      '  listModels: async () => ({ ok: true, value: [] }),',
      '  resolveEntrypoint: async request => request.kind === "provider" ? { ok: true, value: { specifier: "./provider.mjs" } } : request.kind === "mount" ? { ok: true, value: { specifier: "./mount.mjs" } } : request.kind === "panels" ? { ok: true, value: { specifier: "./panels.mjs" } } : { ok: true, value: null },',
      '  onModelsChanged: () => () => {},',
      '})',
    ].join('\n'))
    const source: PluginSource = createServedSource({
      id: 'runtime-driver-browser-served',
      category: 'user',
      async list() {
        return [{
          path: driverEntryUrl,
          manifest: bundledManifest({
            id: DRIVER_ID,
            name: 'runtime-driver-browser-fixture',
            sdkKeys: ['model-drivers'],
            entrypoints: { web: 'entry.mjs', node: 'entry.mjs' },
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
      resolveEntrypointSpecifier: ({ specifier }) => specifier === './provider.mjs'
        ? providerUrl
        : specifier === './mount.mjs'
          ? mountUrl
          : specifier === './panels.mjs' ? panelsUrl : undefined,
    })
    await platform.registerSdkHook('model-drivers', drivers.hook)
    platform.addSource(source)

    await platform.start()
    const host = await createInProcessHost()
    drivers.bind(host.service.registry)

    try {
      expect(platform.view().find(record => record.address === PLUGIN_ADDRESS)?.state).toBe(RegistryState.Disabled)
      await platform.enable(PLUGIN_ADDRESS)
      await platform.ensureLoaded(PLUGIN_ADDRESS)

      expect(host.service.registry.isKnown(DRIVER_ID)).toBe(true)
      await host.openWindow('runtime-browser-window')
      const opened = await host.service.registry.requestRenderer({ driverId: DRIVER_ID })

      expect(opened).toMatchObject({ ok: true })
      expect(globalProbe.__runtimeBrowserDriverStarts).toBe(1)

      const stageWindow = host.window('runtime-browser-window')!
      const mounted = await stageWindow.adapter.mountComponent({
        driverId: DRIVER_ID,
        surface: RendererMountSurfaceKind.ACTING,
        purpose: RendererMountPurpose.ACTING,
      })
      expect(mounted).toMatchObject({ ok: true, value: mountTag })

      const states: Readiness[] = []
      const mountErrors: unknown[] = []
      const i18n = createI18n({
        legacy: false,
        locale: 'en',
        fallbackLocale: 'en',
        messages: { en: {} },
      })
      const workspace = document.createElement('div')
      workspace.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;box-sizing:border-box;width:1040px;height:560px;padding:28px;background:#f8fafc;display:flex;gap:20px;align-items:flex-start'
      document.body.append(workspace)
      let app: ReturnType<typeof createApp> | undefined
      try {
        await page.viewport(1200, 700)
        app = createApp({
          setup() {
            return () => h('div', { style: 'display:flex;gap:20px;align-items:flex-start;width:100%' }, [
              h('div', {
                'data-artifact': 'runtime-driver-mount',
                'style': 'width:460px;height:500px',
              }, [
                h(MountHost, {
                  adapter: stageWindow.adapter,
                  driverId: DRIVER_ID,
                  surface: RendererMountSurfaceKind.ACTING,
                  purpose: RendererMountPurpose.ACTING,
                  onStateChange: (state: Readiness) => states.push(state),
                  onError: (failure: { message?: string }) => {
                    mountErrors.push(failure?.message ?? String(failure))
                  },
                }),
              ]),
              h('div', {
                'data-artifact': 'runtime-driver-panel',
                'style': 'width:500px;height:500px;overflow:auto',
              }, [
                h(DriverPanelHost, {
                  adapter: stageWindow.adapter,
                  driverId: DRIVER_ID,
                  modelId: 'runtime-artifact-model',
                  surface: RendererMountSurfaceKind.ACTING,
                  hostSurface: ModelDriverPanelHostSurface.SETTINGS,
                  readiness: Readiness.READY_FOR_MODEL,
                }),
              ]),
            ])
          },
        })
        app.use(i18n)
        app.mount(workspace)

        await vi.waitFor(
          () => expect(`${states.join(',')} :: ${mountErrors.join('; ')}`).toContain('ready-for-model'),
          { timeout: 15_000 },
        )
        expect(states).toContain(Readiness.READY_FOR_MODEL)
        expect(mountErrors).toEqual([])
        await vi.waitFor(() => {
          const element = workspace.querySelector(mountTag) as HTMLElement | null
          expect(element?.shadowRoot?.textContent).toContain('Runtime mount')
          expect(element?.shadowRoot?.textContent).toContain('via provider session')
        }, { timeout: 15_000 })
        await vi.waitFor(() => {
          const element = workspace.querySelector(panelTag) as HTMLElement | null
          expect(element?.shadowRoot?.textContent).toContain('Runtime panel')
          expect(element?.shadowRoot?.textContent).toContain('HostServices received explicitly')
        }, { timeout: 15_000 })
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

        const mountElement = workspace.querySelector(mountTag) as HTMLElement
        const panelElement = workspace.querySelector(panelTag) as HTMLElement
        const mountText = mountElement.shadowRoot?.querySelector('.card')?.textContent?.replace(/\s+/g, ' ').trim()
        const panelText = panelElement.shadowRoot?.querySelector('.card')?.textContent?.replace(/\s+/g, ' ').trim()
        await page.screenshot({ element: workspace, path: 'artifacts/runtime-driver-mounted.png' })
        await page.screenshot({
          element: workspace.querySelector('[data-artifact="runtime-driver-mount"]') as HTMLElement,
          path: 'artifacts/runtime-driver-mount.png',
        })
        await page.screenshot({
          element: workspace.querySelector('[data-artifact="runtime-driver-panel"]') as HTMLElement,
          path: 'artifacts/runtime-driver-panel.png',
        })
        const evidence = {
          runtimeOnly: true,
          pluginSource: 'createServedSource on the plugin SDK runtime; no createBundledSource or static loader table',
          driverId: DRIVER_ID,
          pluginRecordPath: driverEntryUrl,
          mountModuleUrl: mountUrl,
          mountTag,
          panelsEntryUrl: panelsUrl,
          panelModuleUrl: panelUrl,
          panelTag,
          states,
          mountText,
          panelText,
        }
        await commands.saveArtifact({
          name: 'runtime-driver-mounted.json',
          base64: btoa(JSON.stringify(evidence, null, 2)),
        })
      }
      finally {
        app?.unmount()
        workspace.remove()
      }
    }
    finally {
      await host.close()
    }
  })
})

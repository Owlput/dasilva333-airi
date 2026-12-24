import vueRuntimeUrl from 'vue/dist/vue.runtime.esm-browser.prod.js?url'

import { describe, expect, it } from 'vitest'

import * as hostVue from 'vue'

describe('runtime model-driver UI in Chromium', () => {
  it('mounts a custom element with its own Vue runtime and receives explicit props and events', async () => {
    const pluginVue = await import(/* @vite-ignore */ vueRuntimeUrl) as typeof hostVue
    expect(pluginVue.ref).not.toBe(hostVue.ref)

    const tag = `airi-runtime-ui-probe-${Date.now().toString(36)}`
    const count = pluginVue.ref(0)
    let receivedServices: unknown
    let hostEvent: unknown
    const definition = pluginVue.defineComponent({
      props: {
        services: { type: Object, required: true },
      },
      emits: ['state-change'],
      setup(props, { emit }) {
        receivedServices = props.services
        return () => pluginVue.h('button', {
          type: 'button',
          onClick: () => {
            count.value += 1
            emit('state-change', { count: count.value })
          },
        }, `count:${count.value}`)
      },
    })
    customElements.define(tag, pluginVue.defineCustomElement(definition))

    const services = { marker: 'host-owned' }
    const app = hostVue.createApp({
      setup() {
        return () => hostVue.h(tag, {
          services,
          onStateChange: (event: unknown) => {
            hostEvent = event
          },
        })
      },
    })
    const container = document.createElement('div')
    document.body.append(container)

    try {
      app.mount(container)
      await hostVue.nextTick()
      await new Promise(resolve => setTimeout(resolve, 0))
      await pluginVue.nextTick()
      const element = container.querySelector(tag) as HTMLElement
      expect(element.shadowRoot?.textContent).toBe('count:0')
      expect(receivedServices).toBe(services)

      element.shadowRoot!.querySelector('button')!.click()
      await pluginVue.nextTick()

      expect(element.shadowRoot?.textContent).toBe('count:1')
      expect(hostEvent).toBeInstanceOf(CustomEvent)
      expect((hostEvent as CustomEvent).detail).toEqual([{ count: 1 }])
    }
    finally {
      app.unmount()
      container.remove()
    }
  })
})

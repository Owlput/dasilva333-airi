import type { App } from 'vue'

import type { RgbColor } from '../../libs/image-rgb'

import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'

import { ColorPaletteExtractor } from '../../index'

let app: App | undefined
let root: HTMLDivElement | undefined

afterEach(() => {
  app?.unmount()
  app = undefined
  root?.remove()
  root = undefined
})

describe('color palette extractor', () => {
  it('runs the driver callback, emits RGB triples, and shows them without a theme dependency', async () => {
    const emitted = ref<RgbColor[]>([])
    const expected: RgbColor[] = [[12, 34, 56], [200, 20, 10]]
    root = document.createElement('div')
    document.body.append(root)

    app = createApp({
      setup() {
        return () => h(ColorPaletteExtractor, {
          label: 'Extract model colors',
          extract: async () => expected,
          onExtracted: (colors: RgbColor[]) => {
            emitted.value = colors
          },
        })
      },
    })
    app.mount(root)

    root.querySelector('button')?.click()
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()

    expect(emitted.value).toEqual(expected)
    expect(root.textContent).toContain('rgb(12, 34, 56)')
    expect(root.textContent).toContain('rgb(200, 20, 10)')
    expect(root.textContent).not.toContain('#0C2238')
  })
})

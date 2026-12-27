/**
 * Real-browser proof for the shared Steppers wizard container.
 *
 * The component is mounted through the public UI barrel under a reactive parent, like a host
 * would use it. Real Playwright clicks drive the model, the rendered step and the finish event.
 */

import type { App, VNodeChild } from 'vue'

import { MotionPlugin } from '@vueuse/motion'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createApp, h, nextTick, ref } from 'vue'

import { Steppers } from '../../index'

import '@unocss/reset/tailwind.css'

interface Step {
  id: number
  title: string
  description?: string
}

const steps: Step[] = [
  { id: 1, title: 'Configure Provider', description: 'First step description' },
  { id: 2, title: 'Select Model', description: 'Second step description' },
  { id: 3, title: 'Finish Setup', description: 'Third step description' },
]

let app: App | undefined
let root: HTMLDivElement | undefined

function mount(render: () => VNodeChild) {
  root = document.createElement('div')
  document.body.append(root)

  app = createApp({
    setup: () => render,
  })
  app.use(MotionPlugin)
  app.mount(root)
}

function mountSteppers(modelValue = 0) {
  const model = ref(modelValue)
  const finished = vi.fn()

  mount(() => h(Steppers, {
    steps,
    'modelValue': model.value,
    'onUpdate:modelValue': (value: number) => {
      model.value = value
    },
    'onFinish': finished,
  }))

  return { finished, model }
}

function button(name: string) {
  const element = [...root!.querySelectorAll('button')]
    .find(candidate => candidate.textContent?.trim() === name)
  expect(element, `the stepper rendered a "${name}" button`).toBeTruthy()
  return element!
}

beforeAll(async () => {
  document.documentElement.style.colorScheme = 'light'

  // The default progress dots are sized only by UnoCSS utilities; adopt the dev server's
  // compiled sheet so Chromium can hit-test them like it does in the host app.
  await import('virtual:uno.css')
  const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
  expect(sheetResponse.ok, 'the dev server re-serves the compiled utility sheet').toBe(true)
  const sheetCss = await sheetResponse.text()
  expect(sheetCss, 'the sheet includes the default progress dot surface').toContain('.size-2')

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

describe('steppers', () => {
  it('renders only the active step and navigates through the caller-owned model', async () => {
    const { finished, model } = mountSteppers()

    expect(root!.textContent).toContain('Step 1 of 3')
    expect(root!.textContent).toContain('Configure Provider')
    expect(root!.textContent).toContain('First step description')
    expect(root!.textContent).not.toContain('Select Model')
    expect(button('Back').disabled).toBe(true)
    expect(button('Next').textContent?.trim()).toBe('Next')

    await page.getByRole('button', { name: 'Next' }).click()
    await nextTick()

    expect(model.value).toBe(1)
    expect(root!.textContent).toContain('Step 2 of 3')
    expect(root!.textContent).toContain('Select Model')
    expect(root!.textContent).toContain('Second step description')
    expect(root!.textContent).not.toContain('Configure Provider')
    expect(button('Back').disabled).toBe(false)
    expect(finished).not.toHaveBeenCalled()

    await page.getByRole('button', { name: 'Back' }).click()
    await nextTick()

    expect(model.value).toBe(0)
    expect(root!.textContent).toContain('Step 1 of 3')
    expect(root!.textContent).toContain('Configure Provider')
    expect(button('Back').disabled).toBe(true)
    expect(finished).not.toHaveBeenCalled()
  })

  it('jumps through dots without finishing, then emits finish from the last Finish button', async () => {
    const { finished, model } = mountSteppers()

    await page.getByTitle('Step 3: Finish Setup').click()
    await nextTick()

    expect(model.value).toBe(2)
    expect(root!.textContent).toContain('Finish Setup')
    expect(root!.textContent).toContain('Step 3 of 3')
    expect(finished).not.toHaveBeenCalled()
    expect(button('Finish').textContent?.trim()).toBe('Finish')

    await page.getByRole('button', { name: 'Finish' }).click()
    await nextTick()

    expect(finished).toHaveBeenCalledTimes(1)
    expect(model.value).toBe(2)
    expect(root!.textContent).toContain('Finish Setup')
  })

  it('renders scoped slots and lets custom controls drive navigation', async () => {
    const model = ref(1)
    const finished = vi.fn()

    mount(() => h(Steppers, {
      steps,
      'modelValue': model.value,
      'onUpdate:modelValue': (value: number) => {
        model.value = value
      },
      'onFinish': finished,
    }, {
      'header': () => h('p', { 'data-testid': 'stepper-header' }, 'Custom header'),
      'step': ({ step, index, isActive }: { step: Step, index: number, isActive: boolean }) =>
        h('p', { 'data-testid': 'stepper-step' }, `${index}:${step.title}:${isActive}`),
      'step-dot': ({ index, goToStep }: { index: number, goToStep: () => void }) =>
        h('button', { type: 'button', onClick: goToStep }, `Jump ${index + 1}`),
      'back-button': ({ back, isDisabled }: { back: () => void, isDisabled: boolean }) =>
        h('button', { type: 'button', disabled: isDisabled, onClick: back }, 'Previous'),
      'next-button': ({ next, isLast }: { next: () => void, isLast: boolean }) =>
        h('button', { type: 'button', onClick: next }, isLast ? 'Complete' : 'Continue'),
    }))

    expect(root!.querySelector('[data-testid="stepper-header"]')?.textContent).toBe('Custom header')
    expect(root!.textContent).not.toContain('Step 2 of 3')
    expect(root!.querySelector('[data-testid="stepper-step"]')?.textContent).toBe('1:Select Model:true')

    await page.getByRole('button', { name: 'Jump 1' }).click()
    await nextTick()

    expect(model.value).toBe(0)
    expect(root!.querySelector('[data-testid="stepper-step"]')?.textContent).toBe('0:Configure Provider:true')
    expect(button('Previous').disabled).toBe(true)

    await page.getByRole('button', { name: 'Continue' }).click()
    await nextTick()

    expect(model.value).toBe(1)
    expect(root!.querySelector('[data-testid="stepper-step"]')?.textContent).toBe('1:Select Model:true')

    await page.getByRole('button', { name: 'Jump 3' }).click()
    await nextTick()

    expect(model.value).toBe(2)
    expect(root!.textContent).not.toContain('Continue')
    expect(root!.textContent).toContain('Complete')

    await page.getByRole('button', { name: 'Complete' }).click()
    await nextTick()

    expect(finished).toHaveBeenCalledTimes(1)
  })

  it('renders primitive steps with the default content fallback and internal model', async () => {
    const finished = vi.fn()

    mount(() => h(Steppers, {
      steps: ['Alpha', 'Beta'],
      onFinish: finished,
    }))

    expect(root!.textContent).toContain('Step 1 of 2')
    expect(root!.textContent).toContain('Alpha')
    expect(root!.textContent).not.toContain('Beta')

    await page.getByRole('button', { name: 'Next' }).click()
    await nextTick()

    expect(root!.textContent).toContain('Step 2 of 2')
    expect(root!.textContent).toContain('Beta')
    expect(root!.textContent).not.toContain('Alpha')
    expect(button('Finish').textContent?.trim()).toBe('Finish')

    await page.getByRole('button', { name: 'Finish' }).click()
    await nextTick()

    expect(finished).toHaveBeenCalledTimes(1)
    expect(root!.textContent).toContain('Step 2 of 2')
  })
})

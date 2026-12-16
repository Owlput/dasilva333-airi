/**
 * The driver's locale records against the components that read them (P3-D23).
 *
 * The records live in this package, next to the picker and panels that use them, so the package is also where the two
 * can drift apart — a renamed key compiles (the key is a string literal), renders as the key itself, and no type
 * checker notices. Since the driver now owns both halves, this suite is the cheap end-to-end check that it owns them
 * consistently:
 *
 *   - every `t('…')` a component calls exists in every shipped language;
 *   - every key a component calls is the driver's own (`model-drivers.*`), because a driver cannot know the host's
 *     message tree and must not depend on one;
 *   - the shipped languages agree with each other, so a translation cannot silently fall back key by key;
 *   - every tree is self-namespaced, which is what lets a host merge the bundle blind.
 *
 * It reads `.vue` sources as text rather than mounting them: mounting would need Vue, a DOM and the host's i18n
 * instance, none of which the driver's Node suites have (or should need). The floors in the first test are vacuity
 * guards — if the extraction stops finding keys, every other assertion here would pass against nothing.
 */
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import locales from './index'

/** The components whose keys these records are for. */
const COMPONENTS = [
  '../picker/Live2DPicker.vue',
  '../panels/Live2DAppearancePanel.vue',
  '../panels/Live2DCapabilitiesPanel.vue',
  '../panels/Live2DHackPanel.vue',
  '../panels/Live2DMotionPanel.vue',
  '../panels/Live2DParametersPanel.vue',
  '../panels/Live2DPromptPanel.vue',
  '../panels/Live2DRenderPanel.vue',
  '../panels/Live2DStudioPanel.vue',
]

/** The roots a merged tree may have; anything else would land outside the driver's namespace in the host. */
const ROOTS = ['model-drivers']

function keysUsedBy(component: string): string[] {
  const source = readFileSync(new URL(component, import.meta.url), 'utf8')
  return [
    ...source.matchAll(/\bt\('([^']+)'/g),
  ].map(match => match[1])
}

function resolve(tree: unknown, key: string): unknown {
  let node = tree
  for (const segment of key.split('.')) {
    if (node === undefined || node === null || typeof node !== 'object')
      return undefined
    node = (node as Record<string, unknown>)[segment]
  }
  return node
}

/** Every leaf path of a message tree, for comparing two languages. */
function leafKeys(tree: unknown, prefix = ''): string[] {
  if (typeof tree === 'string')
    return [prefix]
  if (!tree || typeof tree !== 'object')
    return []
  return Object.entries(tree as Record<string, unknown>)
    .flatMap(([key, value]) => leafKeys(value, prefix
      ? `${prefix}.${key}`
      : key))
}

describe('locale records of the Live2D driver', () => {
  it('covers every key its own components call, for every shipped language', () => {
    const used = COMPONENTS.flatMap(keysUsedBy)
    expect(used.length).toBeGreaterThan(50)
    // Every component contributes keys; an extraction that stopped matching one would be a silent hole.
    for (const component of COMPONENTS)
      expect(keysUsedBy(component).length, component).toBeGreaterThan(0)

    const missing: string[] = []
    for (const messages of Object.values(locales)) {
      for (const key of used) {
        if (typeof resolve(messages, key) !== 'string')
          missing.push(key)
      }
    }
    expect(missing).toEqual([])
  })

  it('is addressed only through the driver namespace, never through a host tree', () => {
    const foreign = COMPONENTS
      .flatMap(keysUsedBy)
      .filter(key => !key.startsWith('model-drivers.'))
    expect(foreign).toEqual([])
  })

  it('keeps the shipped languages in parity, so one cannot fall back key by key', () => {
    const [reference, ...others] = Object.values(locales).map(messages => leafKeys(messages).sort())
    expect(reference.length).toBeGreaterThan(50)
    for (const language of others)
      expect(language).toEqual(reference)
  })

  it('ships self-namespaced trees, so a host can merge the bundle blind', () => {
    expect(Object.keys(locales).length).toBeGreaterThan(0)
    for (const messages of Object.values(locales))
      expect(Object.keys(messages as Record<string, unknown>)).toEqual(ROOTS)
  })
})

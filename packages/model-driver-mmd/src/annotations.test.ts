/**
 * The token vocabulary rules (`annotations.ts`), MMD flavour.
 *
 * The parts worth pinning: the side-map storage shape (names must survive both the runtime catalogue rewrite
 * and the independent VMD records), the rule that a slot alias may not claim a raw morph name or a projectable
 * emotion name (the renderer answers those first, so the alias would be dead on arrival), and the motion
 * union across the two catalogue views. All DOM-free.
 */
import type { StoredMMD } from './storage'

import { describe, expect, it } from 'vitest'

import {
  findAnnotationConflict,
  modelNote,
  motionNames,
  normalizeAnnotationText,
  normalizeTokenName,
  publishedMotionName,
  publishedSlotName,
  resolveMotionName,
  resolveSlotKey,
  slotNote,
} from './annotations'

const RECORD: StoredMMD = {
  modelId: 'model_1',
  name: 'Miku',
  importedAt: 1000,
  byteSize: 4096,
  format: 'zip',
  textureCount: 3,
  profiles: [
    { profileId: 'profile_1', name: 'Default' },
  ],
  morphs: [
    { name: '笑い', slot: 'smile' },
    { name: 'カスタム' },
  ],
  resolvedSlots: ['smile', 'vowelA'],
  gazeBones: [],
  motions: [
    { key: 'motion.a', label: 'idle.vmd' },
  ],
  slotNotes: {
    smile: { label: 'A grin', callName: 'grin' },
  },
  motionNotes: {
    'idle.vmd': { callName: 'breathing' },
  },
}

const CUSTOM = [
  {
    motionId: 'wave',
    name: 'wave.vmd',
    byteSize: 1,
    createdAt: 1,
  },
]

describe('normalization', () => {
  it('strips every character that would end or escape a marker', () => {
    expect(normalizeTokenName('say "hi" |> now')).toBe('say hi now')
    expect(normalizeTokenName('a\\b<c>d|e')).toBe('a b c d e')
  })

  it('collapses runs, trims, and caps at the marker budgets', () => {
    expect(normalizeTokenName('  lots \n of \t space  ')).toBe('lots of space')
    expect(normalizeTokenName('x'.repeat(120))).toHaveLength(40)
    expect(normalizeAnnotationText('A  two-\nline note.')).toBe('A two- line note.')
    expect(normalizeAnnotationText('x'.repeat(400))).toHaveLength(240)
  })
})

describe('published names and notes', () => {
  it('prefers the alias and falls back to the raw name', () => {
    expect(publishedSlotName(RECORD, 'smile')).toBe('grin')
    expect(publishedSlotName(RECORD, 'vowelA')).toBe('vowelA')
    expect(publishedMotionName(RECORD, 'idle.vmd')).toBe('breathing')
    expect(publishedMotionName(RECORD, 'wave.vmd')).toBe('wave.vmd')
    expect(slotNote(RECORD, 'smile')?.label).toBe('A grin')
  })

  it('prefers the prompt-facing note and falls back to the human note', () => {
    expect(modelNote(undefined)).toBeUndefined()
    expect(modelNote({ description: 'for you' })).toBe('for you')
    expect(modelNote({ description: 'for you', promptNote: 'for the model' })).toBe('for the model')
  })
})

describe('cue resolution', () => {
  it('answers slots, emotion names and raw morph names first, aliases second', () => {
    expect(resolveSlotKey(RECORD, 'smile')).toBe('smile')
    expect(resolveSlotKey(RECORD, 'grin')).toBe('smile')
    expect(resolveSlotKey(RECORD, 'happy')).toBe('happy')
    expect(resolveSlotKey(RECORD, 'カスタム')).toBe('カスタム')
    expect(resolveSlotKey(RECORD, 'nope')).toBe('nope')
  })

  it('answers a registered VMD by name and maps aliases back to it', () => {
    expect(resolveMotionName(RECORD, motionNames(RECORD, CUSTOM), 'wave.vmd')).toBe('wave.vmd')
    expect(resolveMotionName(RECORD, motionNames(RECORD, CUSTOM), 'breathing')).toBe('idle.vmd')
    expect(resolveMotionName(RECORD, motionNames(RECORD, CUSTOM), 'ghost')).toBe('ghost')
  })

  it('unions both motion views, custom first, without duplicating', () => {
    expect(motionNames(RECORD, CUSTOM)).toEqual(['wave.vmd', 'idle.vmd'])
    expect(motionNames({
      ...RECORD,
      motions: [
        { key: 'motion.w', label: 'wave.vmd' },
      ],
    }, CUSTOM)).toEqual(['wave.vmd'])
  })
})

describe('alias conflicts', () => {
  it('keeps the whole expression namespace reserved for slots', () => {
    // Another slot's name, a projectable emotion name, a raw morph spelling, another slot's alias.
    expect(findAnnotationConflict('slot', 'smile', 'vowelA', RECORD, CUSTOM)).toBe('vowelA')
    expect(findAnnotationConflict('slot', 'smile', 'happy', RECORD, CUSTOM)).toBe('happy')
    expect(findAnnotationConflict('slot', 'smile', '笑い', RECORD, CUSTOM)).toBe('笑い')
    expect(findAnnotationConflict('slot', 'vowelA', 'grin', RECORD, CUSTOM)).toBe('smile')
    // Its own alias, a fresh name, and its own raw slot are no conflict.
    expect(findAnnotationConflict('slot', 'smile', 'grin', RECORD, CUSTOM)).toBeUndefined()
    expect(findAnnotationConflict('slot', 'smile', 'beaming', RECORD, CUSTOM)).toBeUndefined()
  })

  it('keeps the motion namespace clear of names and aliases', () => {
    expect(findAnnotationConflict('motion', 'idle.vmd', 'wave.vmd', RECORD, CUSTOM)).toBe('wave.vmd')
    expect(findAnnotationConflict('motion', 'idle.vmd', 'breathing', RECORD, CUSTOM)).toBeUndefined()
    expect(findAnnotationConflict('motion', 'wave.vmd', 'breathing', RECORD, CUSTOM)).toBe('idle.vmd')
    expect(findAnnotationConflict('motion', 'idle.vmd', 'twirl.vmd', RECORD, CUSTOM)).toBeUndefined()
  })
})

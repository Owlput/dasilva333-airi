/**
 * The token vocabulary rules (`annotations.ts`).
 *
 * The parts worth pinning are the ones a wrong answer makes silently ambiguous: which spelling wins when a name
 * matches both a clip key and an alias, what characters may reach a marker, and — the VRM-specific one — that a
 * cue resolves to the stable `clip#N` handle so a label rename cannot break a live prompt. All DOM-free.
 */
import type { StoredVRM, StoredVRMA } from './storage'

import { describe, expect, it } from 'vitest'

import {
  animationTokenName,
  expressionTokenName,
  findAnnotationConflict,
  modelNote,
  normalizeAnnotationText,
  normalizeTokenName,
  resolveExpressionKey,
  resolveMotionKey,
  vrmaDisplayName,
  vrmaTokenName,
} from './annotations'

const RECORD: StoredVRM = {
  modelId: 'model_1',
  name: 'Alicia',
  importedAt: 1000,
  byteSize: 100,
  profiles: [
    { profileId: 'p1', name: 'Default' },
  ],
  expressions: [
    { key: 'happy', label: 'Happy', callName: 'beaming' },
    { key: 'angry', label: 'angry' },
  ],
  animations: [
    {
      key: 'clip#0',
      label: 'Idle',
      source: 'clip',
      clipIndex: 0,
      callName: 'breath',
    },
    {
      key: 'clip#1',
      label: 'Wave',
      source: 'clip',
      clipIndex: 1,
    },
  ],
  meshes: [],
}

const CUSTOM: StoredVRMA[] = [
  {
    vrmaId: 'nod-1',
    name: 'NodSlow',
    byteSize: 10,
    createdAt: 1,
    callName: 'nod',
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

describe('published names', () => {
  it('prefers the alias and falls back to the stable name per kind', () => {
    expect(expressionTokenName(RECORD.expressions[0] as never)).toBe('beaming')
    expect(expressionTokenName(RECORD.expressions[1] as never)).toBe('angry')
    expect(animationTokenName(RECORD.animations[0] as never)).toBe('breath')
    expect(animationTokenName(RECORD.animations[1] as never)).toBe('Wave')
    expect(vrmaTokenName(CUSTOM[0] as never)).toBe('nod')
    expect(vrmaDisplayName(CUSTOM[0] as never)).toBe('NodSlow (custom)')
    expect(vrmaDisplayName({ ...CUSTOM[0], label: 'A polite nod' })).toBe('A polite nod')
  })
})

describe('cue resolution', () => {
  it('answers an expression key first, then an alias, and passes unknown names through', () => {
    expect(resolveExpressionKey(RECORD, 'happy')).toBe('happy')
    expect(resolveExpressionKey(RECORD, 'beaming')).toBe('happy')
    expect(resolveExpressionKey(RECORD, 'nope')).toBe('nope')
  })

  it('resolves every motion spelling to the stablest handle', () => {
    // The key answers itself; a label and an alias both reduce to `clip#N`, which no rename can move.
    expect(resolveMotionKey(RECORD, CUSTOM, 'clip#0')).toBe('clip#0')
    expect(resolveMotionKey(RECORD, CUSTOM, 'Idle')).toBe('clip#0')
    expect(resolveMotionKey(RECORD, CUSTOM, 'breath')).toBe('clip#0')
    expect(resolveMotionKey(RECORD, CUSTOM, 'Wave')).toBe('clip#1')
    // VRMAs are registered by name, so their stable handle is the name itself.
    expect(resolveMotionKey(RECORD, CUSTOM, 'NodSlow')).toBe('NodSlow')
    expect(resolveMotionKey(RECORD, CUSTOM, 'nod')).toBe('NodSlow')
    expect(resolveMotionKey(RECORD, CUSTOM, 'nope')).toBe('nope')
  })

  it('can never be shadowed: keys beat labels beat aliases', () => {
    const shadowed: StoredVRM = {
      ...RECORD,
      animations: [
        {
          key: 'clip#0',
          label: 'Wave',
          source: 'clip',
          clipIndex: 0,
        },
        {
          key: 'clip#1',
          label: 'Idle',
          source: 'clip',
          clipIndex: 1,
          callName: 'Wave',
        },
      ],
    }
    // `Wave` names clip#0's label and clip#1's alias; the label — the file's own truth — wins.
    expect(resolveMotionKey(shadowed, [], 'Wave')).toBe('clip#0')
    expect(resolveMotionKey(shadowed, [], 'clip#1')).toBe('clip#1')
  })
})

describe('alias conflicts', () => {
  it('refuses a name another item answers to, within the kind\'s namespace', () => {
    // Expressions share the emotion namespace...
    expect(findAnnotationConflict('expression', 'happy', 'angry', RECORD, CUSTOM)).toBe('angry')
    expect(findAnnotationConflict('expression', 'happy', 'beaming', RECORD, CUSTOM)).toBeUndefined()
    // ...and clips share it with VRMAs, checking keys, labels, names and aliases alike.
    expect(findAnnotationConflict('animation', 'clip#1', 'breath', RECORD, CUSTOM)).toBe('clip#0')
    expect(findAnnotationConflict('animation', 'clip#1', 'NodSlow', RECORD, CUSTOM)).toBe('nod-1')
    expect(findAnnotationConflict('vrma', 'nod-1', 'Idle', RECORD, CUSTOM)).toBe('clip#0')
    expect(findAnnotationConflict('vrma', 'nod-1', 'free', RECORD, CUSTOM)).toBeUndefined()
  })
})

describe('prompt notes', () => {
  it('prefers the prompt-facing note and falls back to the human note', () => {
    expect(modelNote({})).toBeUndefined()
    expect(modelNote({ description: 'for you' })).toBe('for you')
    expect(modelNote({ description: 'for you', promptNote: 'for the model' })).toBe('for the model')
  })
})

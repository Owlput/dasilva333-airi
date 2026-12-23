/**
 * The animation vocabulary: fuzzy resolution, idle upgrading, and the cycle picker — the rules the cue
 * layer runs on, in Node, with no skeleton.
 */
import { describe, expect, it } from 'vitest'

import {
  EMOTION_ANIMATIONS,
  EMOTION_KEYS,
  parseSpineIdleCycleNames,
  pickIdleAnimation,
  pickIdleCycleNext,
  resolveAnimation,
} from './animations'

const anims = [
  'idle',
  'walk',
  'Jumping',
  'celebrate',
  'talk',
]

describe('resolveAnimation', () => {
  it('the four stages, in order', () => {
    expect(resolveAnimation(anims, 'walk')).toBe('walk')
    expect(resolveAnimation(anims, 'jumping')).toBe('Jumping')
    expect(resolveAnimation(anims, 'jump')).toBe('Jumping')
    expect(resolveAnimation(anims, 'celebrate loudly')).toBe('celebrate')
    expect(resolveAnimation(anims, 'fly')).toBeUndefined()
    expect(resolveAnimation([], 'idle')).toBeUndefined()
  })
})

describe('pickIdleAnimation', () => {
  it('keeps an idle-shaped explicit hit', () => {
    expect(pickIdleAnimation(anims, 'idle')).toBe('idle')
    expect(pickIdleAnimation(['standing'], 'standing')).toBe('standing')
  })

  it('upgrades a generic idle request even when something matched', () => {
    // `stand` resolves (substring), yet the *best idle* rule still wins for a bare 'idle' request.
    expect(pickIdleAnimation(['stand', 'idle_loop'], 'idle')).toBe('idle_loop')
  })

  it('refuses to make a non-idle the permanent loop', () => {
    expect(pickIdleAnimation(['wave', 'idle'], 'wave')).toBe('idle')
  })

  it('falls back to the first animation when nothing is idle-shaped', () => {
    expect(pickIdleAnimation(['walk', 'talk'], 'dance')).toBe('walk')
  })

  it('an empty request empties the track (undefined), and an empty set cannot idle', () => {
    expect(pickIdleAnimation(anims, '')).toBeUndefined()
    expect(pickIdleAnimation([], 'idle')).toBeUndefined()
  })
})

describe('idle cycle', () => {
  it('reads spine:-prefixed entries only', () => {
    expect(parseSpineIdleCycleNames([
      'spine:wave',
      'live2d:tap',
      'spine:',
      'spine:think',
    ])).toEqual(['wave', 'think'])
  })

  it('random-next excluding current, single entry repeats, empty answers undefined', () => {
    expect(pickIdleCycleNext(['a'], 'a')).toBe('a')
    expect(pickIdleCycleNext([], 'a')).toBeUndefined()
    expect(pickIdleCycleNext(['a', 'b', 'c'], 'b', () => 0.99)).toBe('c')
    // When only the current remains (all names identical), the cycle itself is the pool.
    expect(pickIdleCycleNext(['a', 'a'], 'a', () => 0)).toBe('a')
    expect(pickIdleCycleNext(['a', 'b', 'c'], 'zzz', () => 0)).toBe('a')
  })
})

describe('emotion table', () => {
  it('nine keys, celebrate for happy, idle for neutral', () => {
    expect(EMOTION_KEYS).toHaveLength(9)
    expect(EMOTION_ANIMATIONS.happy).toBe('celebrate')
    expect(EMOTION_ANIMATIONS.neutral).toBe('idle')
    expect(EMOTION_ANIMATIONS.surprised).toBe('surprise')
  })
})

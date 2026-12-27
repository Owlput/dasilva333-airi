import { describe, expect, it } from 'vitest'

import { normalizeChatSessionsIndex } from './session-index'

// ROOT CAUSE:
//
// getIndex returns whatever truthy value was persisted under
// local:chat/index/<userId>. A legacy or partial record (`{ userId: 'local' }`)
// has no `characters` map; loadIndexForUser assigned it verbatim, and
// reconstructIndexFromIndexedDB then read `index.value.characters[charId]`.
// That threw before orphaned sessions could be recovered.
//
// BEFORE: index.value = stored ?? { userId, characters: {} }
// FIXED BY: normalizeChatSessionsIndex coerces the stored value into the
// current shape and recreates missing maps without discarding valid entries.
describe('chat session index normalization', () => {
  it('repairs a truthy legacy index that has no characters map', () => {
    expect(normalizeChatSessionsIndex({ userId: 'local' }, 'local')).toEqual({
      userId: 'local',
      characters: {},
    })
  })

  it('keeps valid character and session entries while repairing malformed child maps', () => {
    const meta = {
      sessionId: 'session-1',
      userId: 'local',
      characterId: 'character-1',
      title: 'Kept timeline',
      createdAt: 1,
      updatedAt: 2,
    }
    const normalized = normalizeChatSessionsIndex({
      userId: 'stale-user',
      characters: {
        'character-1': {
          activeSessionId: 'session-1',
          sessions: { 'session-1': meta },
        },
        'character-2': {
          activeSessionId: 'session-2',
          sessions: null,
        },
        'character-3': null,
      },
    }, 'local')

    expect(normalized).toEqual({
      userId: 'local',
      characters: {
        'character-1': {
          activeSessionId: 'session-1',
          sessions: { 'session-1': meta },
        },
        'character-2': {
          activeSessionId: 'session-2',
          sessions: {},
        },
      },
    })
  })

  it('falls back to an empty index for non-object stored values', () => {
    expect(normalizeChatSessionsIndex(null, 'local')).toEqual({ userId: 'local', characters: {} })
    expect(normalizeChatSessionsIndex('legacy string', 'local')).toEqual({ userId: 'local', characters: {} })
  })
})

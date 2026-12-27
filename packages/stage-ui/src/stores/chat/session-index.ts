import type {
  ChatCharacterSessionsIndex,
  ChatSessionMeta,
  ChatSessionsIndex,
} from '../../types/chat-session'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isChatSessionMeta(value: unknown): value is ChatSessionMeta {
  return isRecord(value)
    && typeof value.sessionId === 'string'
    && typeof value.userId === 'string'
    && typeof value.characterId === 'string'
    && typeof value.createdAt === 'number'
    && typeof value.updatedAt === 'number'
}

/**
 * IndexedDB can still contain a truthy legacy/partial index. Rebuild the
 * current shape before callers index into `characters` or `sessions`, keeping
 * any valid child entries so orphan recovery can still repair the rest.
 */
export function normalizeChatSessionsIndex(stored: unknown, userId: string): ChatSessionsIndex {
  const characters: Record<string, ChatCharacterSessionsIndex> = {}
  if (isRecord(stored) && isRecord(stored.characters)) {
    for (const [characterId, rawCharacter] of Object.entries(stored.characters)) {
      if (!isRecord(rawCharacter))
        continue

      const sessions: Record<string, ChatSessionMeta> = {}
      if (isRecord(rawCharacter.sessions)) {
        for (const [sessionId, meta] of Object.entries(rawCharacter.sessions)) {
          if (isChatSessionMeta(meta))
            sessions[sessionId] = meta
        }
      }

      characters[characterId] = {
        activeSessionId: typeof rawCharacter.activeSessionId === 'string' ? rawCharacter.activeSessionId : '',
        sessions,
      }
    }
  }

  return { userId, characters }
}

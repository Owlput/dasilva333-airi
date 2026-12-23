export interface VoiceProfileBridge {
  value: string
  originalKey: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getProfileTimestamp(profile: Record<string, unknown>): number {
  if (typeof profile.updatedAt === 'number' && profile.updatedAt)
    return profile.updatedAt
  if (typeof profile.createdAt === 'number' && profile.createdAt)
    return profile.createdAt
  return 0
}

// Merges two voice-profiles arrays stored in localStorage bridge objects.
export function mergeVoiceProfiles<TLocal, TRemote>(
  localVal: TLocal,
  remoteVal: TRemote,
): TLocal | TRemote | VoiceProfileBridge {
  if (!localVal)
    return remoteVal
  if (!remoteVal)
    return localVal

  try {
    const localBridge: Record<string, unknown> | undefined = isRecord(localVal) ? localVal : undefined
    const remoteBridge: Record<string, unknown> | undefined = isRecord(remoteVal) ? remoteVal : undefined
    const localRaw = typeof localVal === 'string'
      ? localVal
      : (typeof localBridge?.value === 'string' && localBridge.value ? localBridge.value : '[]')
    const remoteRaw = typeof remoteVal === 'string'
      ? remoteVal
      : (typeof remoteBridge?.value === 'string' && remoteBridge.value ? remoteBridge.value : '[]')

    let localArr: unknown[] = []
    let remoteArr: unknown[] = []

    try {
      localArr = typeof localRaw === 'string'
        ? JSON.parse(localRaw)
        : localRaw
    }
    catch (e) {
      console.error('[SyncEngine] Failed to parse local voice-profiles:', e)
    }

    try {
      remoteArr = typeof remoteRaw === 'string'
        ? JSON.parse(remoteRaw)
        : remoteRaw
    }
    catch (e) {
      console.error('[SyncEngine] Failed to parse remote voice-profiles:', e)
    }

    if (!Array.isArray(localArr))
      localArr = []
    if (!Array.isArray(remoteArr))
      remoteArr = []

    const mergedMap = new Map<string, Record<string, unknown>>()

    for (const item of localArr) {
      if (isRecord(item) && typeof item.id === 'string' && item.id) {
        mergedMap.set(item.id, item)
      }
    }

    for (const item of remoteArr) {
      if (isRecord(item) && typeof item.id === 'string' && item.id) {
        const existing = mergedMap.get(item.id)
        if (existing) {
          const existingTime = getProfileTimestamp(existing)
          const remoteTime = getProfileTimestamp(item)
          if (remoteTime > existingTime) {
            mergedMap.set(item.id, item)
          }
        }
        else {
          mergedMap.set(item.id, item)
        }
      }
    }

    const mergedList = Array.from(mergedMap.values())
    const mergedValueStr = JSON.stringify(mergedList)
    const localOriginalKey = typeof localBridge?.originalKey === 'string' ? localBridge.originalKey : undefined
    const remoteOriginalKey = typeof remoteBridge?.originalKey === 'string' ? remoteBridge.originalKey : undefined

    return {
      value: mergedValueStr,
      originalKey: localOriginalKey || remoteOriginalKey || 'settings/speech/voice-profiles',
    }
  }
  catch (e) {
    console.error('[SyncEngine] Failed to merge voice profiles:', e)
    return localVal || remoteVal
  }
}

/**
 * Extracts allowed session IDs for characters selected in selective sync.
 * Prevents having to download remote chat and director session files just to inspect metadata.
 *
 * @param chatIndices Array of ChatSessionsIndex objects
 * @param selectiveCheckedIds Array of checked tree node IDs (e.g. ['chat-sylvia', 'metadata'])
 */
export function extractAllowedSessionIds(
  chatIndices: unknown[],
  selectiveCheckedIds: string[],
): Set<string> {
  const allowed = new Set<string>()
  const checkedSet = new Set(selectiveCheckedIds)
  const allChatsAllowed = checkedSet.has('chats')

  for (const rawIndex of chatIndices) {
    let index: unknown = rawIndex
    if (!index)
      continue
    if (typeof index === 'string') {
      try {
        index = JSON.parse(index)
      }
      catch {
        continue
      }
    }
    if (!index || typeof index !== 'object')
      continue

    const characters = 'characters' in index ? index.characters : undefined
    if (!characters || typeof characters !== 'object')
      continue

    for (const [charId, charData] of Object.entries(characters)) {
      if (allChatsAllowed || checkedSet.has(`chat-${charId}`)) {
        if (!charData || typeof charData !== 'object')
          continue
        if ('sessions' in charData && charData.sessions && typeof charData.sessions === 'object') {
          for (const sessionId of Object.keys(charData.sessions)) {
            if (sessionId)
              allowed.add(sessionId)
          }
        }
        if ('activeSessionId' in charData && typeof charData.activeSessionId === 'string' && charData.activeSessionId) {
          allowed.add(charData.activeSessionId)
        }
      }
    }
  }

  return allowed
}

/**
 * Determines whether a mergeable key (e.g. airi-cards, memory, voice-profiles) can safely
 * skip remote download during reconciliation.
 *
 * Skips if:
 * 1. Outbox has no pending local mutations for this key.
 * 2. ETag matches remote ETag, OR local timestamp is at least as new as remote mtime.
 */
export function shouldSkipMergeableKey(
  localTime: number | undefined,
  remoteMtime: number,
  hasPendingOutbox: boolean,
  storedEtag?: string | null,
  remoteEtag?: string | null,
): boolean {
  if (hasPendingOutbox)
    return false
  if (storedEtag && remoteEtag && storedEtag === remoteEtag)
    return true
  if (localTime !== undefined && localTime >= remoteMtime)
    return true
  return false
}

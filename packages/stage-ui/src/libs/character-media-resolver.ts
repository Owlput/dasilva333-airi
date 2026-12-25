import { useBackgroundStore } from '../stores/background'

/** The newest selfie recorded for this card, if any. */
export function getLatestSelfie(cardId: string): string | null {
  try {
    const backgroundStore = useBackgroundStore()
    const entries = backgroundStore.getCharacterJournalEntries(cardId)
    const selfies = entries.filter(e => e.type === 'selfie')
    if (selfies.length === 0)
      return null
    const sorted = [...selfies].sort((a, b) => b.createdAt - a.createdAt)
    return backgroundStore.getBackgroundUrl(sorted[0].id)
  }
  catch {
    return null
  }
}

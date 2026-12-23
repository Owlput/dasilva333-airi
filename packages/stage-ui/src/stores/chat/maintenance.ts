import { acceptHMRUpdate, defineStore } from 'pinia'

import { useChatOrchestratorStore } from '../chat'
import { useAutonomousArtistryStore } from '../modules/artistry-autonomous'
import { useChatContextStore } from './context-store'
import { useChatSessionStore } from './session-store'
import { useChatStreamStore } from './stream-store'

export const useChatMaintenanceStore = defineStore('chat-maintenance', () => {
  const chatSession = useChatSessionStore()
  const chatStream = useChatStreamStore()
  const chatContext = useChatContextStore()
  const chatOrchestrator = useChatOrchestratorStore()
  const autonomousArtistry = useAutonomousArtistryStore()

  function cleanupMessages(sessionId = chatSession.activeSessionId) {
    chatSession.cleanupMessages(sessionId)
    chatContext.resetContexts()
    chatOrchestrator.cancelPendingSends(sessionId)
    chatStream.resetStream()
    void autonomousArtistry.archiveSessionNotes(sessionId)
  }

  return {
    cleanupMessages,
  }
})

// Pinia HMR boundary. No dispose ledger is needed: this module owns no timers,
// channels, or workers (the only chat timeout is input-bridge's self-clearing ack),
// so there is no prune interval to drain. Pure delegation transfers cleanly.
// Hidden in production where import.meta.hot is undefined.
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useChatMaintenanceStore, import.meta.hot))
}

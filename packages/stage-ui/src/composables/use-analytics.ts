import { useSharedAnalyticsStore } from '../stores/analytics'

// NOTICE: posthog-js (~160 KB gzip) loads on the first tracked event instead of at
// module scope. Nothing initializes it during boot — an eager import pinned the whole
// SDK to the entry chunk through the composables barrel for calls that only happen
// after the user interacts with provider cards or sends a message.
async function capture(event: string, properties?: Record<string, unknown>) {
  const { default: posthog } = await import('posthog-js')
  posthog.capture(event, properties)
}

export function useAnalytics() {
  const analyticsStore = useSharedAnalyticsStore()

  function trackProviderClick(providerId: string, module: string) {
    void capture('provider_card_clicked', {
      provider_id: providerId,
      module,
    })
  }

  function trackFirstMessage() {
    // Only track the first message once
    if (analyticsStore.firstMessageTracked)
      return

    analyticsStore.markFirstMessageTracked()

    // Calculate time from app start to message sent
    const timeToFirstMessageMs = analyticsStore.appStartTime
      ? Date.now() - analyticsStore.appStartTime
      : null

    void capture('first_message_sent', {
      time_to_first_message_ms: timeToFirstMessageMs,
    })
  }

  return {
    trackProviderClick,
    trackFirstMessage,
  }
}

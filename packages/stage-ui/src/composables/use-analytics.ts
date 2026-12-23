import { useSharedAnalyticsStore } from '../stores/analytics'

// NOTICE: posthog-js (~160 KB gzip) loads on the first tracked event, not at module
// scope. Eagerly importing it pinned the SDK to the entry chunk via the composables
// barrel for calls that only happen after user interaction.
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

import type { MaybeRefOrGetter } from 'vue'

import { useGetNativeAppModal } from '@proj-airi/stage-ui/composables/use-native-app-modal'
import { useOnboardingStore } from '@proj-airi/stage-ui/stores/onboarding'
import { onScopeDispose, toValue } from 'vue'

/** Settle time after boot before a web visitor is nudged toward the desktop build. */
const GET_APP_POPUP_DELAY_MS = 4000

/**
 * Opens the "get the native app" dialog once, a few seconds after the shell settles.
 *
 * The nudge is for first-run web visitors who skipped setup: it stays shut for a remote
 * presenter (it renders someone else's stage and must not prompt on their behalf), for
 * anyone who dismissed it before (persisted in `settings/dismissed-get-native-apps`), and
 * while onboarding is showing or still pending. The gates are re-checked when the timer
 * fires because all of them can change during the wait — dismissing is the common one.
 */
export function useGetAppPopup(isRemoteClient: MaybeRefOrGetter<boolean>) {
  const { hasDismissed, open } = useGetNativeAppModal()
  const onboardingStore = useOnboardingStore()

  let timer: ReturnType<typeof setTimeout> | undefined

  function clearTimer() {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  // The shell outlives this normally; a detached timer must not open a dialog in a torn-down
  // app (HMR, tests).
  onScopeDispose(clearTimer)

  function triggerDelayedGetAppPopup() {
    clearTimer()

    if (toValue(isRemoteClient))
      return
    if (hasDismissed.value || onboardingStore.showingSetup || onboardingStore.needsOnboarding)
      return

    timer = setTimeout(() => {
      timer = undefined
      if (toValue(isRemoteClient) || hasDismissed.value || onboardingStore.showingSetup)
        return
      open()
    }, GET_APP_POPUP_DELAY_MS)
  }

  return {
    triggerDelayedGetAppPopup,
  }
}

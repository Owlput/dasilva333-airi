import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { startMultimodalRuntimeHost } from '@proj-airi/multimodal-sdk/plugin-host'
import { StageEnvironment } from '@proj-airi/stage-shared'
import {
  beatSyncBeatSignaledInvokeEventa,
  beatSyncGetInputByteFrequencyDataInvokeEventa,
  beatSyncGetStateInvokeEventa,
  beatSyncStateChangedInvokeEventa,
  beatSyncToggleInvokeEventa,
  beatSyncUpdateParametersInvokeEventa,
  createBeatSyncDetector,
  createContext,
} from '@proj-airi/stage-shared/beat-sync'

import { TAMAGOTCHI_MULTIMODAL_RUNTIME_RECORDS } from './libs/multimodal-plugin-records'
import { startRendererPlatformHost } from './libs/platform-host'

void startRendererPlatformHost().catch((error) => {
  console.warn('[platform] beat-sync renderer instance unavailable', error)
})

// Runtime getters are synchronous; load the plugin-SDK-discovered providers before boot.
// eslint-disable-next-line antfu/no-top-level-await
await startMultimodalRuntimeHost({ entries: TAMAGOTCHI_MULTIMODAL_RUNTIME_RECORDS })

const context = createContext()

const changeState = defineInvoke(context, beatSyncStateChangedInvokeEventa)
const signalBeat = defineInvoke(context, beatSyncBeatSignaledInvokeEventa)

const detector = createBeatSyncDetector({
  env: StageEnvironment.Tamagotchi,
})

detector.on('stateChange', state => changeState(state))
detector.on('beat', (e) => {
  // eslint-disable-next-line no-console
  console.debug('[beat]', e) // This could be noisy.
  signalBeat(e)
})

defineInvokeHandler(context, beatSyncToggleInvokeEventa, async (enabled) => {
  // eslint-disable-next-line no-console
  console.log('[toggle]', enabled)
  if (enabled) {
    detector.startScreenCapture()
  }
  else {
    detector.stop()
  }
})
defineInvokeHandler(context, beatSyncGetStateInvokeEventa, async () => detector.state)
defineInvokeHandler(context, beatSyncUpdateParametersInvokeEventa, async (params) => {
  // eslint-disable-next-line no-console
  console.log('[update-params]', params)
  detector.updateParameters(params)
})
defineInvokeHandler(context, beatSyncGetInputByteFrequencyDataInvokeEventa, async () => {
  // eslint-disable-next-line no-console
  console.debug('[get-input-byte-frequency-data]') // This could be noisy.
  return detector.getInputByteFrequencyData()
})

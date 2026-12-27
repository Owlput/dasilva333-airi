import { startWebPlatformHost } from '../../../../apps/stage-web/src/libs/platform-host'

declare global {
  interface Window {
    __platformOnly?: {
      instanceId: string
      stop: () => Promise<unknown>
    }
  }
}

void startWebPlatformHost().then((instance) => {
  window.__platformOnly = {
    instanceId: instance.instanceId,
    stop: () => instance.stop(),
  }
})

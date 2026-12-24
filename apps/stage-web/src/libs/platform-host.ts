import type { PlatformInstance } from '@proj-airi/platform'

import { createInferenceSdkDefinition } from '@proj-airi/inference-sdk/inference-api'
import { createPlatformInstance } from '@proj-airi/platform'

/**
 * The web app is one runtime scope, so its single platform instance is also its explicit
 * master. Tabs do not share JavaScript memory and therefore do not share this instance.
 */
let starting: Promise<PlatformInstance> | undefined

export function startWebPlatformHost(): Promise<PlatformInstance> {
  starting ??= (async () => {
    const instance = createPlatformInstance({
      platformId: 'ai.moeru.airi',
      instanceId: 'web-main',
      role: 'master',
      sdks: [createInferenceSdkDefinition()],
    })

    await instance.start()
    return instance
  })()
  return starting
}

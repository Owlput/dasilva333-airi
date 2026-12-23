import type { PlatformInstance } from '@proj-airi/platform'

import { createPlatformInstance } from '@proj-airi/platform'

/**
 * The web app is one runtime scope, so its single platform instance is also its explicit
 * master. Tabs do not share JavaScript memory and therefore do not share this instance.
 */
export async function startWebPlatformHost(): Promise<PlatformInstance> {
  const instance = createPlatformInstance({
    platformId: 'ai.moeru.airi',
    instanceId: 'web-main',
    role: 'master',
  })

  await instance.start()
  return instance
}

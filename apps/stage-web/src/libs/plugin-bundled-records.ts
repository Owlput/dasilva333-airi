/** Sequential, failure-isolating loads over the platform's discovered records. */
import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

export async function ensureRecords(platform: Pick<PluginPlatform, 'ensureLoaded'>, addresses: string[]): Promise<string[]> {
  const failed: string[] = []
  for (const address of addresses) {
    try {
      // null = skipped (disabled/invalid/faulted without cache); a throw = a
      // load that actually failed. Both answer as "did not land"; one bad
      // record must not abort the rest of the pull.
      if (await platform.ensureLoaded(address) === null) {
        failed.push(address)
      }
    }
    catch {
      failed.push(address)
    }
  }
  return failed
}

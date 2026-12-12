/** One log for the page, shared by the bootstrap and the mounted host. */
import type { HarnessLog } from './harness'

export const log: HarnessLog = {
  errors: [],
  consoleErrors: [],
  warnings: [],
}

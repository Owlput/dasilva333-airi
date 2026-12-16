/**
 * Fixture staging, OUTSIDE the test lifecycle: `pnpm -F @proj-airi/handover-e2e assets`.
 *
 * The suite boots fast and deterministically because globalSetup only reads local bytes;
 * whatever the workspace copies cannot answer (see ASSETS in the fixture server) is fetched
 * here, once, into gitignored `.fixtures/`. Downloads get the network's clock, tests get the
 * suite's. Re-running is cheap: everything already staged is reused, never refetched.
 */

import { ensureLive2DFixtures } from '../src/support/fixture-server'

await ensureLive2DFixtures()

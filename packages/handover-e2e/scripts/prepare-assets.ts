/**
 * Fixture staging, OUTSIDE the test lifecycle: `pnpm -F @proj-airi/handover-e2e assets`.
 *
 * The suite boots fast and deterministically because globalSetup only reads staged bytes. Staging
 * is download-only (see ASSETS in the fixture server): every asset has exactly one source, its
 * authoritative URL — the build no longer ships model binaries into the workspace, so a workspace
 * path would read leftovers. Downloads get the network's clock, tests get the
 * suite's. Re-running is cheap: everything already in `.fixtures/` is reused, never refetched.
 */

import { ensureLive2DFixtures } from '../src/support/fixture-server'

await ensureLive2DFixtures()

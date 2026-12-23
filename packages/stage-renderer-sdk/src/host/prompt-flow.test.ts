/**
 * The prompt round trip through the real host, adapter and stub driver: seed, conflict, arbitration, no target window.
 */
import type { ModelPromptPublication } from '../contract'

import { describe, expect, it } from 'vitest'

import { RendererMountPurpose, RendererMountSurfaceKind } from '../contract'
import { createHostPromptService, PromptReconciliation } from './core/prompt-service'
import { createInProcessHost, STUB_DEMO_MODEL } from './testing/in-process'
import { STUB_DRIVER_ID } from './testing/stub-driver'

const BINDING = {
  modelDriverId: STUB_DRIVER_ID,
  modelId: STUB_DEMO_MODEL.modelId,
  profileId: STUB_DEMO_MODEL.profileId,
}

function snapshot(overrides: Partial<Omit<ModelPromptPublication, 'modelDriverId'>> = {}) {
  return {
    modelId: BINDING.modelId,
    profileId: BINDING.profileId,
    text: 'Card-authored guidance.',
    tokens: ['happy', 'wave'],
    version: 12,
    publishedAt: 99,
    ...overrides,
  }
}

/** Open a window, activate the driver, and return the host half a surface would use. */
async function setup() {
  const host = await createInProcessHost()
  const window = await host.openWindow('acting')

  // Registering the mount is also how the host learns this window runs the driver's code.
  const registered = await window.adapter.registerMount({
    driverId: STUB_DRIVER_ID,
    surface: RendererMountSurfaceKind.ACTING,
    purpose: RendererMountPurpose.ACTING,
  })
  expect(registered.ok).toBe(true)

  await window.adapter.ensureEntry(STUB_DRIVER_ID)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(window.activated()).toBe(true)

  const prompts = createHostPromptService({
    store: window.prompts,
    resolution: {
      deliver: (driverId, publication) => {
        void window.adapter.deliverPromptResolution(driverId, publication)
      },
    },
  })

  return { host, window, prompts }
}

/** A binding the stub never published for on activation, so the store starts empty for it. */
const UNPUBLISHED = { ...BINDING, profileId: 'profile_seeded' }

describe('prompt round trip through the host', () => {
  it('seeds a card-only snapshot into the store and tells the driver about it', async () => {
    const { host, window, prompts } = await setup()

    const result = await prompts.reconcile({
      binding: UNPUBLISHED,
      snapshot: snapshot({ profileId: UNPUBLISHED.profileId }),
    })
    expect(result.outcome).toBe(PromptReconciliation.SEEDED)

    // This window's store holds the pair.
    const stored = await window.prompts.get(UNPUBLISHED.modelDriverId, UNPUBLISHED.modelId, UNPUBLISHED.profileId)
    expect(stored?.version).toBe(12)
    expect(stored?.tokens).toEqual(['happy', 'wave'])

    // And the driver recorded it, so its next publication continues from version 12.
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(window.session()!.state.resolutions.at(-1)?.version).toBe(12)

    await host.close()
  })

  it('arbitrates a conflict, writes max + 1, and hands the resolved pair to the driver', async () => {
    const { host, window, prompts } = await setup()

    // The driver published version 1 on activation; a card at 5 with other text conflicts.
    const published = await window.prompts.get(BINDING.modelDriverId, BINDING.modelId, BINDING.profileId)
    expect(published?.version).toBe(1)

    const card = snapshot({
      version: 5,
      text: 'Card wins.',
      tokens: ['wave'],
    })
    const reconciled = await prompts.reconcile({ binding: BINDING, snapshot: card })
    expect(reconciled.outcome).toBe(PromptReconciliation.CONFLICT)
    expect(reconciled.raise).toBe(true)
    // Nothing is injected while the disagreement stands.
    expect(await prompts.injectable({ binding: BINDING, snapshot: card })).toBeUndefined()

    const arbitrated = await prompts.arbitrate({ binding: BINDING, winner: 'card', card })
    expect(arbitrated.ok).toBe(true)
    if (!arbitrated.ok)
      return

    expect(arbitrated.value.publication.version).toBe(6)

    await new Promise(resolve => setTimeout(resolve, 0))

    // The driver's history records the decision.
    const recorded = window.session()!.state.resolutions.at(-1)
    expect(recorded?.version).toBe(6)
    expect(recorded?.text).toBe('Card wins.')

    // After arbitration, assembly injects the resolved pair.
    const injected = await prompts.injectable({ binding: BINDING, snapshot: card })
    expect(injected?.text).toBe('Card wins.')

    const after = await prompts.reconcile({ binding: BINDING, snapshot: arbitrated.value.publication })
    expect(after.outcome).toBe(PromptReconciliation.STORE)

    await host.close()
  })

  it('reports that a resolved prompt reached no window when the driver runs nowhere', async () => {
    const host = await createInProcessHost()
    const opened = await host.openWindow('idle')
    // No entry: this window never asked to run the driver, so no channel exists to address a delivery to.
    const result = await opened.adapter.deliverPromptResolution(STUB_DRIVER_ID, {
      modelDriverId: STUB_DRIVER_ID,
      ...snapshot(),
    })

    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.error.code).toBe('driver-unavailable')

    await host.close()
  })
})

import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'

import type { CardAvatarCarrier } from './binding'

import { DriverStatus, UnavailableModelReason } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'
import { ref, shallowRef } from 'vue'

import { useCardAvatarState } from './avatar-state'

const DRIVER = 'ai.moeru.airi.test.stub'

/** A window's adapter, answering only the question the classification asks before mounting. */
function fakeAdapter(options: {
  status?: DriverStatus
  /** How many times the driver's list was read, which the boot path must never do (P3-D34). */
  pulls?: { count: number }
}): Pick<ModelDriverAdapter, 'hostState'> & { pullRows: () => Promise<unknown> } {
  return {
    hostState: async () => ({
      drivers: [
        {
          driverId: DRIVER,
          name: 'Stub',
          status: options.status ?? DriverStatus.ENABLED,
          hasManager: true,
        },
      ],
      rows: {},
      rowsUpdatedAt: {},
      rejections: [],
      legacyRetention: {},
      backgroundWindowStarted: false,
    }),
    pullRows: async () => {
      if (options.pulls)
        options.pulls.count += 1
      return { ok: true, value: [] }
    },
  }
}

function boundCard(modelId = 'model_a', profileId = 'profile_a'): CardAvatarCarrier {
  return {
    extensions: {
      airi: {
        avatar: { driverId: DRIVER, modelId, profileId },
      },
    },
  }
}

/** One macrotask, which is enough for the composable's host round trip to settle. */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe('the state a stage should render', () => {
  it('renders a bound card as soon as the driver is enabled, without reading its list', async () => {
    const pulls = { count: 0 }
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({ pulls }),
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value?.state).toBe('bound')
    expect(state.state.value?.renders).toBe(true)
    expect(state.state.value?.binding?.modelId).toBe('model_a')
    // The mount's own `LOAD` is the authority on rows 5 and 7, so nothing asks for the list before a mount exists.
    expect(pulls.count).toBe(0)
  })

  it('turns the driver\'s refusal into row 5, not into a runtime error', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({}),
      legacyRendererAvailable: () => true,
    })

    await settle()
    state.reportRefusal(UnavailableModelReason.MODEL_MISSING)
    expect(state.state.value?.state).toBe('model-missing')
    expect(state.state.value?.renders).toBe(false)
    // A model the driver no longer holds is normal, not an error (row 5).
    expect(state.state.value?.error).toBe(false)
  })

  it('turns the driver\'s profile refusal into the one inconsistent binding', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({}),
      legacyRendererAvailable: () => true,
    })

    await settle()
    state.reportRefusal(UnavailableModelReason.PROFILE_MISSING)
    expect(state.state.value?.state).toBe('profile-missing')
    expect(state.state.value?.error).toBe(true)
  })

  it('forgets a refusal when the binding is refreshed', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({}),
      legacyRendererAvailable: () => true,
    })

    await settle()
    state.reportRefusal(UnavailableModelReason.MODEL_MISSING)
    expect(state.state.value?.renders).toBe(false)

    // Refresh is the retry action: the model may have been imported since the mount refused it.
    await state.refresh()
    expect(state.state.value?.state).toBe('bound')
    expect(state.state.value?.renders).toBe(true)
  })

  it('answers driver-missing in a window with no adapter, rather than mounting nothing', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => undefined,
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value?.state).toBe('driver-missing')
    expect(state.state.value?.renders).toBe(false)
  })

  it('withholds the verdict while a host is bootstrapping, then resolves after the adapter arrives', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const adapter = shallowRef<Pick<ModelDriverAdapter, 'hostState'>>()
    const settled = ref(false)
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => adapter.value,
      adapterPending: () => !settled.value,
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value).toBeUndefined()

    adapter.value = fakeAdapter({})
    settled.value = true
    await settle()
    expect(state.state.value?.state).toBe('bound')
    expect(state.state.value?.renders).toBe(true)
  })

  it('falls back to driver-missing once the host settles without an adapter', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const settled = ref(false)
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => undefined,
      adapterPending: () => !settled.value,
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value).toBeUndefined()

    settled.value = true
    await settle()
    expect(state.state.value?.state).toBe('driver-missing')
  })

  it('answers driver-missing for a disabled driver', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({ status: DriverStatus.DISABLED }),
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value?.state).toBe('driver-missing')
  })

  it('reports a partial avatar as invalid before consulting any record', async () => {
    const card = ref<CardAvatarCarrier>({
      extensions: {
        airi: {
          avatar: { driverId: DRIVER },
        },
      },
    })
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({}),
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value?.state).toBe('invalid')
    expect(state.state.value?.error).toBe(true)
    expect(state.state.value?.renders).toBe(false)
  })

  it('answers driver-missing when the host itself cannot be asked', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const adapter: Pick<ModelDriverAdapter, 'hostState'> = {
      hostState: async () => {
        throw new Error('the IPC hop never answered')
      },
    }

    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => adapter,
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value?.state).toBe('driver-missing')
    expect(state.state.value?.renders).toBe(false)
  })

  it('never renders the previous binding\'s verdict while the new one is being resolved', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({}),
      legacyRendererAvailable: () => true,
    })

    await settle()
    expect(state.state.value?.state).toBe('bound')

    // The card now names another model. Until its facts arrive, the state must be withheld rather than repeat "bound".
    card.value = boundCard('model_b', 'profile_b')
    expect(state.state.value).toBeUndefined()

    await settle()
    expect(state.state.value?.state).toBe('bound')
    expect(state.state.value?.binding?.modelId).toBe('model_b')
  })

  it('does not carry a refusal across a card switch', async () => {
    const card = ref<CardAvatarCarrier>(boundCard())
    const state = useCardAvatarState({
      card: () => card.value,
      adapter: () => fakeAdapter({}),
      legacyRendererAvailable: () => true,
    })

    await settle()
    state.reportRefusal(UnavailableModelReason.MODEL_MISSING)
    expect(state.state.value?.renders).toBe(false)

    card.value = boundCard('model_b', 'profile_b')
    await settle()
    // A refusal is about the binding that produced it; the next character starts from its own answer.
    expect(state.state.value?.state).toBe('bound')
  })
})

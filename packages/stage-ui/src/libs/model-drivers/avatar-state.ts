/**
 * One character's §5.6 state, resolved for a view that has to decide what to render.
 *
 * `resolveAvatarState` is pure and takes **facts the caller gathered**; this composable is the caller for a live
 * card. Only one fact has to be gathered before the mount is attempted: **the driver's status**, from the host's own
 * list (`hostState`), because a card cannot know whether the driver it names is installed or was disabled.
 *
 * Whether the driver still holds the model and the profile is **not** gathered here (P3-D34). The list is AIRI's
 * inventory — pickers, settings summaries, migration — and a binding is not a claim about driver storage: the mount's
 * own `LOAD` answers it, and a refusal (`ASSET_MISSING`, `PROFILE_MISSING`) is what turns row 4 into row 5 or 7.
 * Reading the list first made the stage refuse to mount anything in a window that had just reloaded, because the
 * pull had to answer before a mount could exist to answer it: the list was a precondition for the code that decides
 * whether the list is right.
 *
 * A window with no adapter answers `'absent'` rather than "bound, but nothing to mount": it cannot host driver code
 * at all, which is §5.6 row 6, and it keeps the stage from flashing an empty mount while a bootstrap is in flight.
 *
 * Results are keyed by the binding's three ids. Until the facts for the *current* binding arrive, `state` is
 * `undefined`, so a card switch never renders the previous character's verdict for a frame.
 */
import type { DriverStatus, ModelDriverAdapter, UnavailableModelReason } from '@proj-airi/stage-renderer-sdk'
import type { AvatarStateResult } from '@proj-airi/stage-renderer-sdk/host'
import type { ComputedRef } from 'vue'

import type { CardAvatarCarrier, CardBindingRead } from './binding'

import { driverStatusOf } from '@proj-airi/stage-renderer-sdk/host'
import { computed, ref, shallowRef, watch } from 'vue'

import { readCardBinding, resolveCardAvatarState } from './binding'

/** The facts `resolveAvatarState` needs that a card cannot answer for itself. */
interface CardAvatarFacts {
  driver: DriverStatus | 'absent'
}

const NO_FACTS: CardAvatarFacts = { driver: 'absent' }

export interface CardAvatarStateInput {
  /** The character's card; `undefined` while the library is still loading. */
  card: () => CardAvatarCarrier | undefined
  /** This window's adapter, when it has one. Only the host's driver list is read before a mount exists. */
  adapter: () => Pick<ModelDriverAdapter, 'hostState'> | undefined
  /**
   * Whether this window's host is injected but its adapter bootstrap has not settled yet.
   * A missing adapter is only a final "driver absent" fact after this returns false.
   */
  adapterPending?: () => boolean
  /** Whether this build still renders the card's frozen legacy model (row 2 vs row 3). */
  legacyRendererAvailable: () => boolean
}

export interface CardAvatarState {
  /** What the card says, without judging it. */
  read: ComputedRef<CardBindingRead | undefined>
  /** The §5.6 verdict, or `undefined` until the current binding has been resolved. */
  state: ComputedRef<AvatarStateResult | undefined>
  /**
   * Report what this window's mount answered for the current binding.
   *
   * The mount is the only authority on rows 5 and 7, so a surface that renders one calls this with the reason its
   * failure names, and the verdict replaces the mount with `UnavailableModelView`. Reporting a reason the current
   * binding did not ask for is ignored.
   */
  reportRefusal: (reason: UnavailableModelReason) => void
  /** Re-ask the host, and forget a refusal. Call after an import or a rebind, when the answer may have changed. */
  refresh: () => Promise<void>
}

export function useCardAvatarState(input: CardAvatarStateInput): CardAvatarState {
  const read = computed<CardBindingRead | undefined>(() => {
    const card = input.card()
    return card
      ? readCardBinding(card)
      : undefined
  })

  /** Identity of the binding the facts describe; `''` for "no new-path binding". */
  const key = computed(() => {
    const binding = read.value?.binding
    if (!binding)
      return read.value?.invalid ? 'invalid' : ''
    return `${binding.driverId}\u0000${binding.modelId}\u0000${binding.profileId}`
  })

  const facts = shallowRef<CardAvatarFacts>(NO_FACTS)
  const resolvedKey = ref<string>()

  /**
   * The last refusal a mount reported, with the binding it was about.
   *
   * Keyed rather than plain state: a card switch must not carry the previous character's refusal over, and a late
   * `refresh` must not erase one that arrived while it was awaiting the host.
   */
  const refusal = shallowRef<{ key: string, reason: UnavailableModelReason }>()

  // One counter for the whole composable: a pull that started for the previous card must not write its facts over the
  // current one's, which is the same race a `load` has with a card switch.
  let generation = 0

  async function refresh(): Promise<void> {
    const token = ++generation
    const wanted = key.value
    const binding = read.value?.binding
    const adapter = input.adapter()

    // An injected host whose bootstrap has not settled has not answered whether the driver exists yet. Withhold
    // the verdict instead of recording the missing adapter as the final `absent` fact.
    if (!adapter && input.adapterPending?.()) {
      if (token === generation)
        resolvedKey.value = undefined
      return
    }

    let next: CardAvatarFacts = NO_FACTS
    try {
      if (adapter && binding) {
        const host = await adapter.hostState()
        next = {
          driver: driverStatusOf(host.drivers, binding.driverId),
        }
      }
    }
    catch {
      // The host itself is unreachable from this window (an IPC hop that never answered, a closed channel). The
      // binding is still valid and the card is still readable, but this window cannot host the driver either, so the
      // answer is row 6 rather than a broken binding.
      next = NO_FACTS
    }

    if (token !== generation)
      return
    facts.value = next
    resolvedKey.value = wanted
    // An explicit refresh is also the retry action: whatever the mount refused before, ask it again.
    refusal.value = undefined
  }

  function reportRefusal(reason: UnavailableModelReason): void {
    const wanted = key.value
    if (!wanted || resolvedKey.value !== wanted)
      return
    refusal.value = { key: wanted, reason }
  }

  // A different binding is a different question: drop the refusal before the facts for it arrive.
  watch(key, () => {
    refusal.value = undefined
    resolvedKey.value = undefined
  })

  watch([
    key,
    input.adapter,
    () => input.adapterPending?.() ?? false,
  ], () => void refresh(), { immediate: true })

  const state = computed<AvatarStateResult | undefined>(() => {
    const current = read.value
    if (!current)
      return undefined
    // The card names a different binding than the one these facts were gathered for: say nothing yet rather than
    // render the previous character's answer.
    if (resolvedKey.value !== key.value)
      return undefined

    const card = input.card()
    if (!card)
      return undefined

    const reported = refusal.value?.key === key.value
      ? refusal.value.reason
      : undefined

    return resolveCardAvatarState(card, {
      legacyRendererAvailable: input.legacyRendererAvailable(),
      driver: facts.value.driver,
      ...(reported
        ? { reportedFailure: reported }
        : {}),
    })
  })

  return { read, state, reportRefusal, refresh }
}

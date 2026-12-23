/**
 * The prompt service: publication, reconciliation and arbitration over the prompt store.
 * The store says what AIRI holds; this compares it with the card at activation, decides what
 * may be injected, and lets the user arbitrate. AIRI keeps no archive, so a losing copy is
 * delivered to the driver rather than stored here.
 */
import type {
  ContractResult,
  ModelDriverId,
  ModelPromptPublication,
  ModelPromptSnapshot,
} from '../../contract'

import { PromptPublicationState, validatePromptPublication } from '../../validate'

/** Which three ids a prompt belongs to: the triple a binding carries, minus the prompt. */
export interface PromptBinding {
  modelDriverId: ModelDriverId
  modelId: string
  profileId: string
}

/** What reconciliation found, one case per row of the activation table. */
export enum PromptReconciliation {
  /** Nothing anywhere: a fault for a prompt-capable driver that has been activated. */
  NONE = 'none',
  /** The card was the only copy: it was written into the store and handed back to the driver. */
  SEEDED = 'seeded',
  /** The store's copy is the one to inject: the card is absent, behind, or in agreement. */
  STORE = 'store',
  /** The card holds a copy of a different binding; it is never injected. */
  FOREIGN = 'foreign',
  /** The card is newer, or both claim the same version with different content; the user decides. */
  CONFLICT = 'conflict',
}

/** Both copies of a conflict, as the arbitration surface shows them. */
export interface PromptConflict {
  /** The copy AIRI holds, when there is one. */
  device?: ModelPromptPublication
  /** The copy the card carries. */
  card: ModelPromptSnapshot
}

/** The outcome of reconciliation: the injectable pair, or the conflict. */
export interface PromptReconciliationResult {
  outcome: PromptReconciliation
  /** The pair assembly may inject; absent when nothing is injected, a conflict included. */
  publication?: ModelPromptPublication
  /** Present only for `CONFLICT`. */
  conflict?: PromptConflict
  /** Whether the arbitration surface should be raised; `false` for a pair already raised. */
  raise?: boolean
}

/** Which copy the user chose. */
export type PromptArbitrationWinner = 'device' | 'card'

/** A conflict the user resolved, and the card it came from. */
export interface PromptArbitrationRequest {
  binding: PromptBinding
  /** Which copy the user chose. */
  winner: PromptArbitrationWinner
  /** The card's snapshot, which the caller rewrites with the resolved pair. */
  card: ModelPromptSnapshot
}

/** The pair now held by the store, plus the losing copy for the driver. */
export interface PromptArbitrationResult {
  /** The pair now held by the store, and to be written to the card. */
  publication: ModelPromptPublication
  /** The losing copy, handed to the driver so its own history records the decision. */
  loser?: { source: PromptArbitrationWinner, publication: ModelPromptPublication }
}

/** Hand one pair back to the driver that owns it; how it travels is the embedder's. */
export interface PromptResolutionDelivery {
  deliver: (driverId: ModelDriverId, publication: ModelPromptPublication) => void | Promise<void>
}

/** The store and, when there is one, the resolution delivery. */
export interface HostPromptServiceOptions {
  /** The current-publication store, over the window's primitives. */
  store: PromptStoreLike
  /** Where a seeded or arbitrated pair is handed back to the driver; absent = nowhere to deliver it. */
  resolution?: PromptResolutionDelivery
}

/** The subset of the prompt store this service reads and writes. */
export interface PromptStoreLike {
  publish: (publication: ModelPromptPublication) => Promise<ContractResult<{ state: PromptPublicationState, current?: ModelPromptPublication }>>
  get: (driverId: string, modelId: string, profileId: string) => Promise<ModelPromptPublication | undefined>
}

/** Publication, reconciliation and arbitration for one binding. */
export interface HostPromptService {
  /** Store one publication; staleness is the store's rule, not a failure. */
  publish: (publication: ModelPromptPublication) => Promise<ContractResult<PromptPublicationState>>
  /** Be told when the driver's publication was accepted by the store (a stale one does not notify). */
  onPublication: (handler: (publication: ModelPromptPublication) => void) => () => void
  /** Reconcile the card's snapshot against the store at activation. */
  reconcile: (input: { binding: PromptBinding, snapshot?: ModelPromptSnapshot }) => Promise<PromptReconciliationResult>
  /** What assembly may inject for one binding, or `undefined`: the store's copy, never the card's. */
  injectable: (input: { binding: PromptBinding, snapshot?: ModelPromptSnapshot }) => Promise<ModelPromptPublication | undefined>
  /** Resolve an arbitrated conflict at `max(all versions seen) + 1` and hand it to the driver. */
  arbitrate: (request: PromptArbitrationRequest) => Promise<ContractResult<PromptArbitrationResult>>
  /** The publication state of one binding, for the driver panel's fault surface. */
  stateFor: (binding: PromptBinding & { promptCapable: boolean }) => Promise<PromptPublicationState>
}

/** Create the prompt service over its store and resolution port. */
export function createHostPromptService(options: HostPromptServiceOptions): HostPromptService {
  const { store, resolution } = options

  /** Distinct version pairs already raised; in memory, so "raised once" is per session. */
  const raisedConflicts = new Set<string>()
  const publicationHandlers = new Set<(publication: ModelPromptPublication) => void>()

  const deliver = async (publication: ModelPromptPublication): Promise<void> => {
    if (!resolution)
      return
    try {
      await resolution.deliver(publication.modelDriverId, publication)
    }
    catch {
      // Delivery is the driver's bookkeeping; the store and card are already written.
    }
  }

  const service: HostPromptService = {
    async publish(publication) {
      const stored = await store.publish(publication)
      if (!stored.ok)
        return stored
      if (stored.value.state === PromptPublicationState.PUBLISHED) {
        const accepted = stored.value.current ?? publication
        for (const handler of publicationHandlers) {
          try {
            handler(accepted)
          }
          catch {}
        }
      }
      return { ok: true, value: stored.value.state }
    },

    onPublication(handler) {
      publicationHandlers.add(handler)
      return () => publicationHandlers.delete(handler)
    },

    async reconcile({ binding, snapshot }) {
      const device = await store.get(binding.modelDriverId, binding.modelId, binding.profileId)
      const pair = classifyPromptPair({ binding, device, snapshot })

      switch (pair.kind) {
        // No card copy: inject the store, and an absent store is `NONE`.
        case 'none':
          return { outcome: PromptReconciliation.NONE }
        case 'store':
          return { outcome: PromptReconciliation.STORE, publication: pair.device }
        // The snapshot belongs to another binding; never seeded over the right copy.
        case 'foreign':
          return { outcome: PromptReconciliation.FOREIGN }
        // The card is the only copy: seed text and tokens together and hand the pair back.
        case 'card-only': {
          const stored = await store.publish(pair.publication)
          if (!stored.ok)
            return { outcome: PromptReconciliation.NONE }
          const publication = stored.value.current ?? pair.publication
          await deliver(publication)
          return { outcome: PromptReconciliation.SEEDED, publication }
        }
        // A card newer than the store, or different content at the same version, is a conflict; raised once per pair.
        case 'conflict': {
          const key = `${binding.modelDriverId}\u0000${binding.modelId}\u0000${binding.profileId}\u0000${pair.device.version}\u0000${pair.card.version}`
          const raise = !raisedConflicts.has(key)
          raisedConflicts.add(key)
          return {
            outcome: PromptReconciliation.CONFLICT,
            conflict: { device: pair.device, card: pair.card },
            raise,
          }
        }
      }
    },

    async injectable({ binding, snapshot }) {
      const device = await store.get(binding.modelDriverId, binding.modelId, binding.profileId)
      const pair = classifyPromptPair({ binding, device, snapshot })
      // Only a store copy is injected: a card-only pair waits for activation, a conflict injects nothing.
      return pair.kind === 'store'
        ? pair.device
        : undefined
    },

    async arbitrate({ binding, winner, card }) {
      const device = await store.get(binding.modelDriverId, binding.modelId, binding.profileId)

      // One version above every copy the user was shown, so a cached pair cannot supersede the decision.
      const version = Math.max(device?.version ?? 0, card.version) + 1
      const winningContent = winner === 'card'
        ? { text: card.text, tokens: card.tokens }
        : device
          ? { text: device.text, tokens: device.tokens }
          : { text: card.text, tokens: card.tokens }

      const publication: ModelPromptPublication = {
        modelDriverId: binding.modelDriverId,
        modelId: binding.modelId,
        profileId: binding.profileId,
        text: winningContent.text,
        tokens: [...winningContent.tokens],
        version,
        publishedAt: Date.now(),
      }

      const validated = validatePromptPublication(publication)
      if (!validated.ok)
        return validated

      const stored = await store.publish(publication)
      if (!stored.ok)
        return stored

      await deliver(publication)

      // The losing copy is reported, not archived: AIRI keeps no history.
      const loser = winner === 'card'
        ? (device
            ? { source: 'device' as const, publication: device }
            : undefined)
        : {
            source: 'card' as const,
            publication: toPublication(binding, card),
          }

      return {
        ok: true,
        value: {
          publication,
          ...(loser
            ? { loser }
            : {}),
        },
      }
    },

    stateFor({ modelDriverId, modelId, profileId, promptCapable }) {
      return store.get(modelDriverId, modelId, profileId).then(current => current
        ? PromptPublicationState.PUBLISHED
        : (promptCapable ? PromptPublicationState.MISSING : PromptPublicationState.NONE))
    },
  }

  return service
}

function sameContent(left: Pick<ModelPromptSnapshot, 'text' | 'tokens'>, right: Pick<ModelPromptSnapshot, 'text' | 'tokens'>): boolean {
  if (left.text !== right.text)
    return false
  if (left.tokens.length !== right.tokens.length)
    return false
  return left.tokens.every((token, index) => token === right.tokens[index])
}

/** The reconciliation cases, without acting on them. */
export type PromptPair
  = | { kind: 'none' }
    | { kind: 'store', device: ModelPromptPublication }
    | { kind: 'foreign' }
    | { kind: 'card-only', publication: ModelPromptPublication }
    | { kind: 'conflict', device: ModelPromptPublication, card: ModelPromptSnapshot }

/** Which case of the activation table a `(binding, snapshot, store)` triple is. */
export function classifyPromptPair(input: {
  binding: PromptBinding
  device?: ModelPromptPublication
  snapshot?: ModelPromptSnapshot
}): PromptPair {
  const { binding, device, snapshot } = input

  if (!snapshot) {
    return device
      ? { kind: 'store', device }
      : { kind: 'none' }
  }

  if (snapshot.modelId !== binding.modelId || snapshot.profileId !== binding.profileId)
    return { kind: 'foreign' }

  if (!device) {
    return {
      kind: 'card-only',
      publication: {
        modelDriverId: binding.modelDriverId,
        modelId: binding.modelId,
        profileId: binding.profileId,
        text: snapshot.text,
        tokens: [...snapshot.tokens],
        version: snapshot.version,
        publishedAt: snapshot.publishedAt,
      },
    }
  }

  // An identical pair at any version is an agreement, not a disagreement.
  if (sameContent(device, snapshot))
    return { kind: 'store', device }

  // The store is strictly newer: the card is merely behind.
  if (device.version > snapshot.version)
    return { kind: 'store', device }

  // A card at or above the store's version with different content: the user decides.
  return { kind: 'conflict', device, card: snapshot }
}

function toPublication(binding: PromptBinding, snapshot: ModelPromptSnapshot): ModelPromptPublication {
  return {
    modelDriverId: binding.modelDriverId,
    modelId: binding.modelId,
    profileId: binding.profileId,
    text: snapshot.text,
    tokens: [...snapshot.tokens],
    version: snapshot.version,
    publishedAt: snapshot.publishedAt,
  }
}

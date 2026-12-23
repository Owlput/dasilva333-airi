/**
 * The prompt store: one atomic `(text, tokens, version)` pair per `(driver, model, profile)`, the current
 * publication only — the driver owns the history. Strictly newer wins by version, and `('', [])` is a value.
 */
import type {
  ContractResult,
  ModelPromptPublication,
} from '../../contract'
import type { PromptPublicationState } from '../../validate'
import type { WindowStorage } from '../storage'

import {
  evaluatePromptPublicationState,
  isPromptPublicationNewer,
  PromptPublicationState as PromptState,
  validatePromptPublication,
} from '../../validate'
import { HOST_STORAGE_KEYS } from './keys'

/** What one publication did, and the copy the store now holds. */
export interface PromptPublishOutcome {
  /** `PUBLISHED` when the publication was stored, `STALE` when it was discarded. */
  state: PromptPublicationState
  /** Whatever the store holds now, which for a stale publication is the copy that beat it. */
  current?: ModelPromptPublication
}

/** The current prompt copy, keyed by driver, model and profile. */
export interface PromptStore {
  /** Publish one pair. A malformed publication is an error; a stale one is not. */
  publish: (publication: ModelPromptPublication) => Promise<ContractResult<PromptPublishOutcome>>
  /** The publication held for one `(driver, model, profile)`, if any. */
  get: (driverId: string, modelId: string, profileId: string) => Promise<ModelPromptPublication | undefined>
  /** Every publication the store holds. */
  list: () => Promise<ModelPromptPublication[]>
  /** The state of one prompt for one binding; a prompt-capable driver with nothing published is `MISSING`. */
  stateFor: (input: {
    driverId: string
    modelId: string
    profileId: string
    promptCapable: boolean
  }) => Promise<PromptPublicationState>
  /** Drop one current publication; used by a model removal, not by staleness. */
  remove: (driverId: string, modelId: string, profileId: string) => Promise<void>
}

/** Create the prompt store over one port. */
export function createPromptStore(port: WindowStorage): PromptStore {
  const store: PromptStore = {
    async publish(publication) {
      const validated = validatePromptPublication(publication)
      if (!validated.ok)
        return validated
      const incoming = validated.value

      const current = await store.get(incoming.modelDriverId, incoming.modelId, incoming.profileId)
      if (current && !isPromptPublicationNewer(incoming, current)) {
        return {
          ok: true,
          value: { state: PromptState.STALE, current },
        }
      }

      await port.set(
        HOST_STORAGE_KEYS.prompt(incoming.modelDriverId, incoming.modelId, incoming.profileId),
        incoming,
      )
      return {
        ok: true,
        value: { state: PromptState.PUBLISHED, current: incoming },
      }
    },

    get(driverId, modelId, profileId) {
      return port.get<ModelPromptPublication>(HOST_STORAGE_KEYS.prompt(driverId, modelId, profileId))
    },

    async list() {
      const keys = await port.keys(HOST_STORAGE_KEYS.prompts)
      const values = await Promise.all(keys.map(key => port.get<ModelPromptPublication>(key)))
      return values.filter((value): value is ModelPromptPublication => value !== undefined)
    },

    async stateFor(input) {
      const current = await store.get(input.driverId, input.modelId, input.profileId)
      return evaluatePromptPublicationState({ promptCapable: input.promptCapable, current })
    },

    remove(driverId, modelId, profileId) {
      return port.remove(HOST_STORAGE_KEYS.prompt(driverId, modelId, profileId))
    },
  }

  return store
}

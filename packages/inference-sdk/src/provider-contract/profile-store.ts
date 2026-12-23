/**
 * One provider's profiles, kept in the storage its host scoped to that provider.
 *
 * A primitive, not a policy: a provider that declares settings and wants somewhere
 * to put them builds one of these over its own `ProviderStorage` (`./storage`) and
 * exposes the four members on itself. Nothing here knows which provider it belongs
 * to, mints an id, or reads a value it did not write — the caller supplies the
 * storage, the declaration and the id, and this file only decides the key layout.
 *
 * Why a helper exists at all: the four members are ten lines each, and the thing
 * that must not drift between fourteen providers is the rule that a stored profile
 * is one the schema accepted. That rule is `readConfigValues` plus the declaration's
 * own `validate`, run once here, before the write.
 *
 * NOTICE: the record under a key is `{ displayName?, values }` and not the values
 * themselves, because a profile needs a name the schema does not have to describe.
 * A provider may read keys directly with `storage.keys()`; nothing else does.
 */

import type { ProviderLifecycle } from './lifecycle'
import type { ProviderProfileDescriptor, ProviderProfileId, ProviderProfileValues } from './profile'
import type { ProviderSettingsDeclaration } from './settings'
import type { ProviderStorage } from './storage'

import { toContractFailure } from './lifecycle'
import { readConfigValues } from './settings'

/** What one stored profile is, as this file writes it. */
interface StoredProfile {
  displayName?: string
  values: ProviderProfileValues
}

/** The four members a provider adds to itself, or none of them when it has no settings. */
export interface ProviderProfileLifecycle {
  listProfiles: NonNullable<ProviderLifecycle['listProfiles']>
  readProfile: NonNullable<ProviderLifecycle['readProfile']>
  removeProfile: NonNullable<ProviderLifecycle['removeProfile']>
  saveProfile: NonNullable<ProviderLifecycle['saveProfile']>
}

/** One key prefix, so a provider's profile keys stay tellable from its other state. */
const KEY_PREFIX = 'profile.'

function keyFor(id: ProviderProfileId): string {
  return `${KEY_PREFIX}${id}`
}

/**
 * Build the profile members over one provider's own storage.
 *
 * `declaration` is the provider's; `storage` is the namespace its host gave it. The
 * returned functions answer `ContractResult` rather than throwing because that is
 * what the lifecycle members promise and because the caller is a settings form.
 */
export function createProfileStore(
  storage: ProviderStorage,
  declaration: ProviderSettingsDeclaration,
): ProviderProfileLifecycle {
  async function read(id: ProviderProfileId): Promise<StoredProfile | undefined> {
    return await storage.get<StoredProfile>(keyFor(id))
  }

  return {
    async listProfiles() {
      try {
        const keys = await storage.keys()
        const profiles: ProviderProfileDescriptor[] = []
        for (const key of keys) {
          if (!key.startsWith(KEY_PREFIX))
            continue
          const stored = await storage.get<StoredProfile>(key)
          if (!stored)
            continue
          profiles.push({
            id: key.slice(KEY_PREFIX.length),
            ...(stored.displayName
              ? { displayName: stored.displayName }
              : {}),
          })
        }
        return { ok: true, value: profiles }
      }
      catch (error) {
        return {
          ok: false,
          error: toContractFailure(error, 'inference'),
        }
      }
    },

    async readProfile(id) {
      try {
        const stored = await read(id)
        if (!stored) {
          return {
            ok: false,
            error: { behavior: 'stop', code: 'PROFILE_UNKNOWN', message: `No profile "${id}".` },
          }
        }
        // A secret is never handed back: the declaration says which fields are, and the
        // form writes them blind rather than echoing what it was given.
        const secrets = new Set(declaration.fields.filter(field => field.secret).map(field => field.id))
        const visible: Record<string, unknown> = {}
        for (const [field, value] of Object.entries(stored.values)) {
          if (!secrets.has(field))
            visible[field] = value
        }
        return { ok: true, value: visible }
      }
      catch (error) {
        return {
          ok: false,
          error: toContractFailure(error, 'inference'),
        }
      }
    },

    async saveProfile(id, values, options) {
      try {
        // A form cannot echo a secret it was never given, so an empty box means
        // "unchanged": the stored value is put back before the schema sees it. A new
        // profile has nothing to put back and fails `REQUIRED` as it should.
        const existing = await read(id)
        const previous = existing?.values ?? {}
        const candidate: Record<string, unknown> = { ...values }
        for (const field of declaration.fields) {
          if (field.secret && (candidate[field.id] === undefined || candidate[field.id] === ''))
            candidate[field.id] = previous[field.id]
        }

        const { values: normalized, issues } = readConfigValues(declaration, candidate)
        const rejected = [
          ...issues,
          ...await (declaration.validate?.(normalized) ?? []),
        ]
        if (rejected.length > 0) {
          return {
            ok: false,
            error: {
              behavior: 'stop',
              code: 'PROFILE_INVALID',
              message: 'The profile was not stored.',
              details: { issues: rejected },
            },
          }
        }

        const displayName = options?.displayName ?? existing?.displayName
        await storage.set<StoredProfile>(keyFor(id), {
          ...(displayName
            ? { displayName }
            : {}),
          values: normalized,
        })

        return {
          ok: true,
          value: {
            id,
            ...(displayName
              ? { displayName }
              : {}),
          },
        }
      }
      catch (error) {
        return {
          ok: false,
          error: toContractFailure(error, 'inference'),
        }
      }
    },

    async removeProfile(id) {
      try {
        await storage.remove(keyFor(id))
        return { ok: true, value: undefined }
      }
      catch (error) {
        return {
          ok: false,
          error: toContractFailure(error, 'inference'),
        }
      }
    },
  }
}

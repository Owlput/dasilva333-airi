/**
 * What AIRI does about provider profiles: it points at a provider, and remembers
 * which one you chose.
 *
 * The profiles themselves belong to the provider — it validates them against its own
 * declaration and keeps them in the storage scoped to it (`./provider-storage`). This
 * file adds the two things a provider cannot own:
 *
 * - **Delegation**, so a settings page can ask "your profiles" without knowing which
 *   provider implements the members and which does not.
 * - **The active binding**, which is the caller's choice, not provider state: the same
 *   split the model drivers use, where the host holds a `HostModelProfileRecord` beside
 *   the renderer's own content. A provider that remembered "current" would let two
 *   windows disagree.
 *
 * A profile id is opaque here; it is minted by `mintProfileId` and handed to a provider,
 * which never has to accept an id it did not receive.
 */

import type {
  ProviderProfileDescriptor,
  ProviderProfileId,
  ProviderProfileValues,
} from '@proj-airi/inference-sdk/provider-contract'

import {
  DEFAULT_PROVIDER_PROFILE_ID,
  getProviderSettings,
  resolveProvider,
} from '@proj-airi/inference-sdk/provider-contract'

import { ensureEnginesLoaded } from './engines'

/** The active-profile binding per provider; app state, so it has its own key. */
const ACTIVE_KEY = 'settings/inference/active-profile/v1'

/** One reason a profile operation did not happen. */
export interface ProfileIssue {
  field?: string
  code: string
  message: string
}

/** What a write answers: the descriptor the provider returned, or what refused it. */
export type ProfileWrite
  = | { ok: true, profile: ProviderProfileDescriptor }
    | { ok: false, issues: ProfileIssue[], code: string, message: string }

/** What a read answers: the pre-fillable values, or what refused it. */
export type ProfileRead
  = | { ok: true, values: ProviderProfileValues }
    | { ok: false, issues: ProfileIssue[], code: string, message: string }

/** Mint a profile id. The provider treats it as an opaque key. */
export function mintProfileId(): ProviderProfileId {
  const token = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2)
  return `profile_${token}`
}

function readActive(): Record<string, ProviderProfileId> {
  if (typeof localStorage === 'undefined')
    return {}

  try {
    const raw = localStorage.getItem(ACTIVE_KEY)
    if (!raw)
      return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return {}
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, ProviderProfileId] =>
        typeof entry[1] === 'string'),
    )
  }
  catch {
    return {}
  }
}

function writeActive(binding: Record<string, ProviderProfileId>): void {
  if (typeof localStorage !== 'undefined')
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(binding))
}

/**
 * Which profile a call to this provider runs against.
 *
 * The stored binding, or the fixed default when there is none — a provider with
 * nothing to configure answers the default without a record existing.
 */
export function activeProfileId(providerId: string): ProviderProfileId {
  return readActive()[providerId] ?? DEFAULT_PROVIDER_PROFILE_ID
}

/** Remember which profile this provider should use. */
export function setActiveProfile(providerId: string, id: ProviderProfileId): void {
  writeActive({
    ...readActive(),
    [providerId]: id,
  })
}

/** The provider behind an id, or a failure naming why the question cannot be answered. */
async function providerFor(providerId: string) {
  try {
    // Profiles describe an engine this app pulls, so the pull happens here when the
    // question is asked rather than at boot.
    await ensureEnginesLoaded()
    return { ok: true as const, provider: await resolveProvider(providerId) }
  }
  catch (error) {
    return {
      ok: false as const,
      issues: [
        { code: 'PROVIDER_UNKNOWN', message: (error as Error).message },
      ],
      code: 'PROVIDER_UNKNOWN',
      message: (error as Error).message,
    }
  }
}

/** The declaration a form is drawn from, without resolving the provider. */
export function profileDeclaration(providerId: string) {
  return getProviderSettings(providerId)
}

/**
 * The profiles this provider reports, in its own order.
 *
 * A provider with no configuration answers an empty list and does not need to
 * implement anything: its single default profile is implied, not stored.
 */
export async function listProfiles(providerId: string): Promise<ProviderProfileDescriptor[]> {
  const resolved = await providerFor(providerId)
  if (!resolved.ok)
    return []

  const result = await resolved.provider.listProfiles?.()
  return result?.ok
    ? result.value
    : []
}

/** Whether a provider that declares a form can actually store one. */
export async function canStoreProfiles(providerId: string): Promise<boolean> {
  const resolved = await providerFor(providerId)
  return resolved.ok && typeof resolved.provider.saveProfile === 'function'
}

/** The values a form may pre-fill, with secrets omitted by the provider. */
export async function readProfile(providerId: string, id: ProviderProfileId): Promise<ProfileRead> {
  const resolved = await providerFor(providerId)
  if (!resolved.ok)
    return resolved

  const result = await resolved.provider.readProfile?.(id)
  if (!result) {
    return {
      ok: false,
      issues: [
        { code: 'PROVIDER_CANNOT_READ', message: `"${providerId}" does not report profile values.` },
      ],
      code: 'PROVIDER_CANNOT_READ',
      message: `"${providerId}" does not report profile values.`,
    }
  }
  if (!result.ok)
    return failureOf(result.error.code, result.error.message, result.error.details)

  return { ok: true, values: result.value }
}

/** Store values as a profile; the provider validates them before it writes. */
export async function saveProfile(
  providerId: string,
  id: ProviderProfileId,
  values: ProviderProfileValues,
  displayName?: string,
): Promise<ProfileWrite> {
  const resolved = await providerFor(providerId)
  if (!resolved.ok)
    return resolved

  const result = await resolved.provider.saveProfile?.(
    id,
    values,
    // `''` is a real answer — it clears the name — so only an absent argument is absent.
    displayName === undefined
      ? undefined
      : { displayName },
  )
  if (!result) {
    return {
      ok: false,
      issues: [
        { code: 'PROVIDER_CANNOT_STORE', message: `"${providerId}" cannot store profiles.` },
      ],
      code: 'PROVIDER_CANNOT_STORE',
      message: `"${providerId}" cannot store profiles.`,
    }
  }
  if (!result.ok)
    return failureOf(result.error.code, result.error.message, result.error.details)

  return { ok: true, profile: result.value }
}

/** Drop one profile, and the binding if it pointed at that one. */
export async function removeProfile(providerId: string, id: ProviderProfileId): Promise<ProfileWrite> {
  const resolved = await providerFor(providerId)
  if (!resolved.ok)
    return resolved

  const result = await resolved.provider.removeProfile?.(id)
  if (!result) {
    return {
      ok: false,
      issues: [
        { code: 'PROVIDER_CANNOT_STORE', message: `"${providerId}" cannot remove profiles.` },
      ],
      code: 'PROVIDER_CANNOT_STORE',
      message: `"${providerId}" cannot remove profiles.`,
    }
  }
  if (!result.ok)
    return failureOf(result.error.code, result.error.message, result.error.details)

  if (activeProfileId(providerId) === id) {
    const binding = readActive()
    delete binding[providerId]
    writeActive(binding)
  }

  return {
    ok: true,
    profile: { id },
  }
}

/** Turn a provider's refusal into the form's vocabulary, keeping its field-level issues. */
function failureOf(
  code: string,
  message: string,
  details: Readonly<Record<string, unknown>> | undefined,
): { ok: false, issues: ProfileIssue[], code: string, message: string } {
  const raw = details?.issues
  const issues = Array.isArray(raw)
    ? raw.map((issue) => {
        const one = issue as { field?: string, code?: string, message?: string }
        return {
          ...(one.field
            ? { field: one.field }
            : {}),
          code: one.code ?? code,
          message: one.message ?? message,
        }
      })
    : []

  return { ok: false, issues, code, message }
}

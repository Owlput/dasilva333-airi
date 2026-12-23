/**
 * The character↔model binding: its shape and the eight availability states.
 * `avatar` absent ≡ `{}`, and legacy detection keys on the absence of `avatar.modelId`, never on
 * the object. The module reads no card, store or record; the embedder supplies the facts.
 */
import type { CharacterModelBinding, DriverStatus, ModelPromptSnapshot } from '../../contract'

import { classifyBindingAvailability, DriverStatus as DriverState, UnavailableModelReason } from '../../contract'

/** One binding as a card carries it: three ids that are required together, plus an optional prompt snapshot. */
export interface AvatarBinding {
  driverId: string
  modelId: string
  profileId: string
  /** A complete portable snapshot of the driver's current publication, text and tokens. */
  prompt?: ModelPromptSnapshot
}

/** What `extensions.airi.avatar` may have been parsed into. `absent` covers `undefined`, `null` and `{}`. */
export type ParsedAvatar
  = | { kind: 'absent' }
    | { kind: 'bound', binding: AvatarBinding }
    | { kind: 'invalid', reason: string }

/** Whether this card is on the new path: `avatar.modelId`, not "the object is there". */
export function hasNewPathBinding(avatar: unknown): boolean {
  return parseAvatar(avatar).kind === 'bound'
}

/** Read `extensions.airi.avatar` without validating the ids against a record. */
export function parseAvatar(avatar: unknown): ParsedAvatar {
  if (avatar === undefined || avatar === null)
    return { kind: 'absent' }

  if (typeof avatar !== 'object' || Array.isArray(avatar))
    return { kind: 'invalid', reason: '`extensions.airi.avatar` must be an object' }

  const record = avatar as Record<string, unknown>
  const keys = ['driverId', 'modelId', 'profileId'] as const
  const present = keys.filter(key => record[key] !== undefined)
  const ids = Object.keys(record).filter(key => key !== 'prompt' && !(keys as readonly string[]).includes(key))

  // NOTICE: a schema can materialize `avatar: {}` on save, so `{}` reads as absent, not invalid.
  if (present.length === 0) {
    if (ids.length === 0 && record.prompt === undefined)
      return { kind: 'absent' }
    return { kind: 'invalid', reason: 'An avatar binding needs `driverId`, `modelId` and `profileId` together' }
  }

  for (const key of keys) {
    const value = record[key]
    if (typeof value !== 'string' || value.length === 0) {
      return {
        kind: 'invalid',
        reason: present.length < keys.length
          ? `An avatar binding is incomplete: \`${key}\` is missing; all three ids are required together`
          : `\`${key}\` must be a non-empty string`,
      }
    }
  }

  return {
    kind: 'bound',
    binding: {
      driverId: record.driverId as string,
      modelId: record.modelId as string,
      profileId: record.profileId as string,
      ...(record.prompt !== undefined
        ? { prompt: record.prompt as ModelPromptSnapshot }
        : {}),
    },
  }
}

/** The eight availability states, in the table's order. */
export enum AvatarState {
  /** No model was ever chosen; renders nothing. */
  UNBOUND = 'unbound',
  /** Still on the legacy path; renders the legacy model. */
  LEGACY = 'legacy',
  /** The legacy renderer is gone: the model is unavailable, the character is fine. */
  LEGACY_UNAVAILABLE = 'legacy-unavailable',
  /** Bound and available. */
  BOUND = 'bound',
  /** The model record is absent; not an error. */
  MODEL_MISSING = 'model-missing',
  /** The driver is disabled or absent; not an error. */
  DRIVER_MISSING = 'driver-missing',
  /** The profile is absent: the one internally inconsistent binding, and an error. */
  PROFILE_MISSING = 'profile-missing',
  /** Some but not all of the three ids; rejected at load or import. */
  INVALID = 'invalid',
}

/** What the character's view should offer, per state. */
export enum AvatarAction {
  CHOOSE_MODEL = 'choose-model',
  MIGRATE = 'migrate',
  MIGRATE_NOW = 'migrate-now',
  MODEL_CONTROLS = 'model-controls',
  IMPORT_MODEL = 'import-model',
  ENABLE_DRIVER = 'enable-driver',
  CHOOSE_PROFILE = 'choose-profile',
  REBIND = 'rebind',
}

/** The facts the embedder assembles for one character. */
export interface AvatarStateInput {
  /** `extensions.airi.avatar`, raw: absent, `{}` and a partial object are all legal inputs. */
  avatar?: unknown
  /** The frozen `extensions.airi.modules.displayModelId`, if any. */
  legacyDisplayModelId?: string
  /** Whether this build still has the legacy renderer for that format. */
  legacyRendererAvailable: boolean
  /** The driver status, or `'absent'` when no manifest is registered for the binding's driver. */
  driver: DriverStatus | 'absent'
  /** AIRI holds a `HostNamedModelRecord` for `avatar.modelId`; unset means the mount is the authority. */
  modelRecordPresent?: boolean
  /** AIRI holds a `HostModelProfileRecord` for `avatar.profileId`; unset means the mount is the authority. */
  profileRecordPresent?: boolean
  /** The reason the driver reported for this binding, when a mount in this window refused or failed it. */
  reportedFailure?: UnavailableModelReason
}

/** The state, what it renders, and what the view should offer. */
export interface AvatarStateResult {
  state: AvatarState
  /** Whether this state renders a model. */
  renders: boolean
  /** Whether the view should present this as an error rather than a normal state. */
  error: boolean
  action: AvatarAction
  /** The parsed binding, when there is one; absent for rows 1–3. */
  binding?: AvatarBinding
  /** Why the model is unavailable, for rows 5–7; never adds a state of its own. */
  reason?: UnavailableModelReason
}

/** Classify one character: an invalid binding and a missing profile are errors, a missing model is not. */
export function resolveAvatarState(input: AvatarStateInput): AvatarStateResult {
  const parsed = parseAvatar(input.avatar)

  if (parsed.kind === 'invalid') {
    return {
      state: AvatarState.INVALID,
      renders: false,
      error: true,
      action: AvatarAction.REBIND,
    }
  }

  if (parsed.kind === 'absent') {
    if (!input.legacyDisplayModelId) {
      return {
        state: AvatarState.UNBOUND,
        renders: false,
        error: false,
        action: AvatarAction.CHOOSE_MODEL,
      }
    }

    return input.legacyRendererAvailable
      ? {
          state: AvatarState.LEGACY,
          renders: true,
          error: false,
          action: AvatarAction.MIGRATE,
        }
      : {
          state: AvatarState.LEGACY_UNAVAILABLE,
          renders: false,
          error: false,
          action: AvatarAction.MIGRATE_NOW,
        }
  }

  const availability = classifyBindingAvailability({
    driver: input.driver,
    ...(input.modelRecordPresent !== undefined
      ? { modelRecordPresent: input.modelRecordPresent }
      : {}),
    ...(input.profileRecordPresent !== undefined
      ? { profileRecordPresent: input.profileRecordPresent }
      : {}),
    ...(input.reportedFailure !== undefined
      ? { reportedFailure: input.reportedFailure }
      : {}),
  })

  if (availability.available) {
    return {
      state: AvatarState.BOUND,
      renders: true,
      error: false,
      action: AvatarAction.MODEL_CONTROLS,
      binding: parsed.binding,
    }
  }

  switch (availability.reason) {
    case UnavailableModelReason.DRIVER_UNKNOWN:
    case UnavailableModelReason.DRIVER_DISABLED:
    case UnavailableModelReason.DRIVER_ERROR:
      return {
        state: AvatarState.DRIVER_MISSING,
        renders: false,
        error: false,
        action: AvatarAction.ENABLE_DRIVER,
        binding: parsed.binding,
        reason: availability.reason,
      }
    case UnavailableModelReason.RUNTIME_ERROR:
      // A failed mount is a runtime problem, not a missing referent, so the action stays model controls.
      return {
        state: AvatarState.BOUND,
        renders: false,
        error: false,
        action: AvatarAction.MODEL_CONTROLS,
        binding: parsed.binding,
        reason: availability.reason,
      }
    case UnavailableModelReason.PROFILE_MISSING:
      return {
        state: AvatarState.PROFILE_MISSING,
        renders: false,
        error: true,
        action: AvatarAction.CHOOSE_PROFILE,
        binding: parsed.binding,
        reason: availability.reason,
      }
    case UnavailableModelReason.MODEL_MISSING:
    default:
      return {
        state: AvatarState.MODEL_MISSING,
        renders: false,
        error: false,
        action: AvatarAction.IMPORT_MODEL,
        binding: parsed.binding,
        reason: UnavailableModelReason.MODEL_MISSING,
      }
  }
}

/** The avatar object a card write produces for a chosen model. */
export function writeAvatarBinding(binding: AvatarBinding): AvatarBinding {
  return {
    driverId: binding.driverId,
    modelId: binding.modelId,
    profileId: binding.profileId,
    ...(binding.prompt
      ? { prompt: binding.prompt }
      : {}),
  }
}

/** The avatar object a revert writes: `{}`, not `undefined`, so the field stays present. */
export function clearAvatarBinding(): Record<string, never> {
  return {}
}

/** Project a binding into the record AIRI stores when it binds a character, stamping the host clock. */
export function toCharacterModelBinding(binding: AvatarBinding, at: number): CharacterModelBinding {
  return {
    modelDriverId: binding.driverId,
    modelId: binding.modelId,
    profileId: binding.profileId,
    boundAt: at,
  }
}

/** The driver status for a binding; a driver no manifest registered is `'absent'`. */
export function driverStatusOf(
  drivers: ReadonlyArray<{ driverId: string, status: DriverStatus }>,
  driverId: string,
): DriverStatus | 'absent' {
  const found = drivers.find(driver => driver.driverId === driverId)
  if (!found)
    return 'absent'
  return found.status === DriverState.NOT_INSTALLED
    ? 'absent'
    : found.status
}

/**
 * The live mount registry: descriptors only, for the life of the app session. Mount ids are issued here,
 * monotonically and never reused; every mutation stamps `updatedAt` from the injected clock.
 */
import type {
  CharacterId,
  ModelDriverId,
  ModelDriverMountRegistry,
  ModelId,
  ModelProfileId,
  MountId,
  RendererMountDescriptor,
  RendererMountPurpose,
  RendererMountQuery,
  RendererMountSurfaceKind,
} from '../../contract'

import { ContractFailureCode, RendererMountReadinessState } from '../../contract'
import { assertReadinessTransition } from '../../validate'

/** What a caller supplies to issue a mount. */
export interface MountRegistrationInput {
  driverId: ModelDriverId
  surface: RendererMountSurfaceKind
  purpose: RendererMountPurpose
  windowId: string
  modelId?: ModelId
  profileId?: ModelProfileId
  characterId?: CharacterId
}

/** Registry behaviour: the clock and the readiness policy. */
export interface MountRegistryOptions {
  now?: () => number
  /** Refuse an undeclared readiness transition instead of dropping it. Default `true`. */
  strictReadinessTransitions?: boolean
}

/** The live registry: the contract's read side plus `issue` and `unregisterWindow`. */
export interface LiveMountRegistry extends ModelDriverMountRegistry {
  /** Issue a mount id and record the descriptor. Unconditional: the caller checks enablement and shutdown. */
  issue: (input: MountRegistrationInput) => Promise<RendererMountDescriptor>
  /** Every mount of one window, dropped together when the window goes away. */
  unregisterWindow: (windowId: string) => Promise<MountId[]>
  /** The windows that currently own at least one mount. */
  listWindows: () => string[]
  /** Synchronous copy for a caller inside an event handler; never mutate the result. */
  snapshot: () => RendererMountDescriptor[]
}

/** Create the registry for one host. */
export function createMountRegistry(options: MountRegistryOptions = {}): LiveMountRegistry {
  const now = options.now ?? Date.now
  const strict = options.strictReadinessTransitions ?? true
  const mounts = new Map<MountId, RendererMountDescriptor>()
  const handlers = new Set<(mounts: RendererMountDescriptor[]) => void>()
  let counter = 0

  const snapshot = (): RendererMountDescriptor[] =>
    [
      ...mounts.values(),
    ].sort((left, right) => left.mountId.localeCompare(right.mountId))

  const emit = () => {
    const current = snapshot()
    for (const handler of [...handlers]) {
      try {
        handler(current)
      }
      catch {
        // An observer that throws must not stop the others.
      }
    }
  }

  const matches = (mount: RendererMountDescriptor, query: RendererMountQuery): boolean => {
    if (query.surface !== undefined && mount.surface !== query.surface)
      return false
    if (query.purpose !== undefined && mount.purpose !== query.purpose)
      return false
    if (query.windowId !== undefined && mount.windowId !== query.windowId)
      return false
    if (query.modelId !== undefined && mount.modelId !== query.modelId)
      return false
    if (query.modelDriverId !== undefined && mount.modelDriverId !== query.modelDriverId)
      return false
    if (query.characterId !== undefined && mount.characterId !== query.characterId)
      return false
    return true
  }

  return {
    async issue(input) {
      counter += 1
      const descriptor: RendererMountDescriptor = {
        mountId: `mount_${counter}`,
        modelDriverId: input.driverId,
        surface: input.surface,
        purpose: input.purpose,
        windowId: input.windowId,
        readiness: RendererMountReadinessState.UNMOUNTED,
        updatedAt: now(),
        ...(input.modelId
          ? { modelId: input.modelId }
          : {}),
        ...(input.profileId
          ? { profileId: input.profileId }
          : {}),
        ...(input.characterId
          ? { characterId: input.characterId }
          : {}),
      }
      mounts.set(descriptor.mountId, descriptor)
      emit()
      return descriptor
    },

    async update(mountId, patch) {
      const current = mounts.get(mountId)
      if (!current) {
        return {
          ok: false,
          error: {
            code: ContractFailureCode.INTERNAL,
            message: `No live mount \`${mountId}\`; a mount id is issued by the registry and dropped when its window goes away`,
          },
        }
      }

      if (patch.readiness !== undefined && patch.readiness !== current.readiness) {
        const allowed = assertReadinessTransition(current.readiness, patch.readiness)
        if (!allowed.ok) {
          if (strict)
            return { ok: false, error: allowed.error }
          // Not strict: drop the illegal patch and return the current descriptor.
          return { ok: true, value: current }
        }
      }

      const next: RendererMountDescriptor = {
        ...current,
        ...patch,
        mountId: current.mountId,
        windowId: current.windowId,
        updatedAt: now(),
      }
      mounts.set(mountId, next)
      emit()
      return { ok: true, value: next }
    },

    async unregister(mountId) {
      if (mounts.delete(mountId))
        emit()
      return { ok: true, value: undefined }
    },

    async list() {
      return snapshot()
    },

    async findBy(query) {
      return snapshot().filter(mount => matches(mount, query))
    },

    onChanged(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },

    async unregisterWindow(windowId) {
      const removed = snapshot().filter(mount => mount.windowId === windowId).map(mount => mount.mountId)
      for (const mountId of removed)
        mounts.delete(mountId)
      if (removed.length > 0)
        emit()
      return removed
    },

    listWindows() {
      return [
        ...new Set(snapshot().map(mount => mount.windowId)),
      ]
    },

    snapshot,
  }
}

/** Whether a mount can accept a cue right now: the two ready states, and nothing else. */
export function mountAcceptsCues(mount: RendererMountDescriptor): boolean {
  return mount.readiness === RendererMountReadinessState.READY_FOR_MODEL
    || mount.readiness === RendererMountReadinessState.MODEL_LOADED
}

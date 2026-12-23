/**
 * The motion policy: what this driver plays when nothing is being cued.
 *
 * A Live2D model is never still. The library starts a random motion from its `Idle` group whenever the queue empties
 * (`MotionManager.update`), so a mount that only forwards cues still moves. That default is right for a model whose
 * author wrote a good idle set and wrong for every other case: some models ship one looping idle that a user wants
 * stopped, some ship a dozen gestures they want in the rotation, and a model with no `Idle` group holds a pose forever.
 * This record is the user's answer, and it is **per model** because the motions are the model's.
 *
 * ```text
 * settings.model.{modelId}.motion   Live2DMotionPolicy — idle mode, rotation pool, order, motion audio. One per model.
 * ```
 *
 * Four knobs, each of which the renderer actually honours — a control that changes nothing is worse than a missing one:
 *
 *   - `idle` — `rotate` lets the driver pick from the pool whenever the queue empties (the library's behaviour, with
 *     our pool); `hold` refuses to start anything on its own and leaves the model at the pose the last motion ended on.
 *   - `idleKeys` — the rotation, as the driver's own `group#index` keys. Empty means "the model's own `Idle` group",
 *     which is the library's fallback and the common case.
 *   - `order` — `random` (the library's choice, minus an immediate repeat) or `sequential` (the list order, wrapping).
 *   - `sound` — whether a motion's own `Sound` plays. Combined with the window, because the same model is drawn in a
 *     settings preview and on the stage, and a preview that echoes the stage is the legacy renderer's double-audio bug.
 *
 * Like every other driver setting (P3-D28) this has two ports: `preview*` publishes the live value through
 * `services.sharedValue` so every window's mount follows a click, `commit*` writes the durable record. The controls are
 * all discrete, so the panel uses `writeModelMotionPolicy`, which is the pair in one call.
 */
import type { HostServices, ModelId, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import { HostWindowKind } from '@proj-airi/stage-renderer-sdk'

import { modelSettingsPrefix } from './settings'

/** What the driver does when the motion queue empties. */
export type Live2DMotionIdle = 'rotate' | 'hold'

/** How the next idle motion is chosen from the pool. */
export type Live2DMotionOrder = 'random' | 'sequential'

/** The policy for one model. Every member is required once normalized; storage may hold any shape. */
export interface Live2DMotionPolicy {
  idle: Live2DMotionIdle
  /** Motion keys (`group#index`). Empty means the model's own `Idle` group. */
  idleKeys: string[]
  order: Live2DMotionOrder
  /** Play the `Sound` a motion file declares. */
  sound: boolean
}

export const DEFAULT_MOTION_POLICY: Live2DMotionPolicy = {
  idle: 'rotate',
  idleKeys: [],
  order: 'random',
  sound: true,
}

/** One motion key split into the two things the library addresses. */
export interface ParsedMotionKey {
  group: string
  index: number
}

const MOTION_KEY = /^(.*)#(\d+)$/

/**
 * Split `group#index`, or answer `undefined`.
 *
 * Deliberately strict: the catalogue writes every key through `keyOfMotion`, so a stored key that does not match it is
 * a hand-edited record, and a lenient parse would silently play `#0` of whatever it guessed. A policy that names
 * nothing is dropped at normalization time, which is visible in the panel immediately.
 */
export function parseMotionKey(key: string): ParsedMotionKey | undefined {
  const match = MOTION_KEY.exec(key)
  if (!match)
    return undefined
  const [, group, index] = match
  if (!group)
    return undefined
  return {
    group,
    index: Number.parseInt(index, 10),
  }
}

/** The driver's key for one motion, in the same form the catalogue and the prompt use. */
export function keyOfMotion(group: string, index: number): string {
  return `${group}#${index}`
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? value as Record<string, unknown>
    : {}
}

/**
 * The pool, with duplicates and malformed keys removed.
 *
 * Order is preserved: `sequential` plays this list, so a rewrite that sorted it would reorder a user's rotation.
 */
function normalizeKeys(value: unknown): string[] {
  if (!Array.isArray(value))
    return []
  const keys: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || !parseMotionKey(entry) || keys.includes(entry))
      continue
    keys.push(entry)
  }
  return keys
}

/** Read a stored record into the shape the renderer acts on. Unknown members become defaults rather than a crash. */
export function normalizeMotionPolicy(value: unknown): Live2DMotionPolicy {
  const raw = asRecord(value)
  return {
    idle: raw.idle === 'hold'
      ? 'hold'
      : 'rotate',
    idleKeys: normalizeKeys(raw.idleKeys),
    order: raw.order === 'sequential'
      ? 'sequential'
      : 'random',
    sound: typeof raw.sound === 'boolean'
      ? raw.sound
      : DEFAULT_MOTION_POLICY.sound,
  }
}

/** `settings.model.{modelId}.motion` — the same string addresses both ports, exactly as the parameter record does. */
export const modelMotionKey = (modelId: ModelId) => `${modelSettingsPrefix(modelId)}motion`

/** The policy a mount should act on right now: the live value, else the record, else the defaults. */
export async function readModelMotionPolicy(store: Pick<HostServices, 'storage' | 'sharedValue'>, modelId: ModelId): Promise<Live2DMotionPolicy> {
  const key = modelMotionKey(modelId)
  const live = store.sharedValue.get<unknown>(key)
  if (live !== undefined)
    return normalizeMotionPolicy(live)
  return normalizeMotionPolicy(await store.storage.get<unknown>(key))
}

/** Publish a policy to every window now, without touching the backend. */
export function previewModelMotionPolicy(
  store: Pick<HostServices, 'storage' | 'sharedValue'>,
  modelId: ModelId,
  policy: Live2DMotionPolicy,
): Live2DMotionPolicy {
  const next = normalizeMotionPolicy(policy)
  store.sharedValue.set(modelMotionKey(modelId), next)
  return next
}

/** Write whichever policy is live into the record. A no-op when nothing was previewed. */
export async function commitModelMotionPolicy(store: Pick<HostServices, 'storage' | 'sharedValue'>, modelId: ModelId): Promise<void> {
  const key = modelMotionKey(modelId)
  const live = store.sharedValue.get<unknown>(key)
  if (live === undefined)
    return
  await store.storage.set(key, normalizeMotionPolicy(live))
}

/** Publish and persist in one step, for a control that picks rather than drags. */
export async function writeModelMotionPolicy(
  store: Pick<HostServices, 'storage' | 'sharedValue'>,
  modelId: ModelId,
  policy: Live2DMotionPolicy,
): Promise<Live2DMotionPolicy> {
  const next = previewModelMotionPolicy(store, modelId, policy)
  await commitModelMotionPolicy(store, modelId)
  return next
}

/** Follow one model's live policy. Removal is not delivered: "no window is editing" leaves the seeded copy in place. */
export function watchModelMotionPolicy(
  store: Pick<HostServices, 'storage' | 'sharedValue'>,
  modelId: ModelId,
  handler: (value: Live2DMotionPolicy) => void,
): Unsubscribe {
  return store.sharedValue.watch<unknown>(modelMotionKey(modelId), (value) => {
    if (value !== undefined)
      handler(normalizeMotionPolicy(value))
  })
}

/** One choice from the pool, and the cursor to continue from. */
export interface IdleMotionPick {
  key: string
  cursor: number
}

/**
 * The next motion the driver should start when the queue empties, or `undefined` for a pool with nothing in it.
 *
 * Pure, so the two orders are testable without a renderer: `sequential` walks the list and wraps, `random` avoids
 * repeating the motion that just finished (the library's own random pick can and does repeat, which reads as a stutter).
 */
export function pickIdleMotion(
  pool: readonly string[],
  order: Live2DMotionOrder,
  state: { previous?: string, cursor: number, random: () => number },
): IdleMotionPick | undefined {
  if (pool.length === 0)
    return undefined

  if (order === 'sequential') {
    const cursor = state.cursor % pool.length
    return { key: pool[cursor], cursor: state.cursor + 1 }
  }

  const candidates = pool.length > 1 && state.previous !== undefined
    ? pool.filter(key => key !== state.previous)
    : pool
  // `random()` is the caller's clock; clamping keeps a broken one (returning 1) from indexing past the end.
  const index = Math.min(candidates.length - 1, Math.max(0, Math.floor(state.random() * candidates.length)))
  return { key: candidates[index], cursor: state.cursor }
}

/**
 * Whether motion audio belongs in this window.
 *
 * One model is drawn in more than one window at once — a settings preview beside the stage — and the library plays a
 * motion's `Sound` from whichever mount started it. The legacy renderer muted every window that was not the stage for
 * exactly this reason; the same rule here, stated once, so the policy's `sound` means "this driver may play it" and the
 * window decides whether it should. An unknown kind is audible: silence would hide a real regression in a dev route.
 */
export function isMotionAudioAudible(windowKind: HostWindowKind | undefined): boolean {
  return windowKind !== HostWindowKind.SETTINGS && windowKind !== HostWindowKind.PREVIEW
}

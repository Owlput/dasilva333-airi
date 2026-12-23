/**
 * The stub driver's window half, as a real provider entry.
 *
 * The manager half is in main and this half is in the window; they share no state, only the manager
 * channel. It is stateless: the session goes to `onSession`, because two windows can host one driver.
 */
import type {
  HostServices,
  ModelDriverId,
  RendererMountPurpose,
  RendererMountSurfaceKind,
} from '../../contract'
import type { DriverProviderEntry } from '../loaders'
import type { StubDriverState, StubModel, StubMount } from './stub-driver'

import { createStubDriverState, createStubMount, createStubRendererHalf } from './stub-driver'

/** What one window's stub entry contains, for a surface that wants to drive it (a dev route, a test). */
export interface StubWindowSession {
  driverId: ModelDriverId
  state: StubDriverState
  /** This window's mounts. The window half filters them by the envelope's target. */
  mounts: StubMount[]
  /** The services the runtime was activated with, once activation has run. */
  services: () => HostServices | undefined
  /** Whether the runtime finished activating successfully. */
  activated: () => boolean
  /** Create a mount in this window. The caller attaches the registry-issued id once it has one. */
  openMount: (input: { surface: RendererMountSurfaceKind, purpose: RendererMountPurpose }) => StubMount
}

/** What the provider entry is started with. */
export interface StubProviderEntryOptions {
  driverId: ModelDriverId
  services: HostServices
  send: (message: unknown) => void
  /** Models this window's half starts with, so a row pull has something to enumerate. */
  models?: StubModel[]
  /** The session this entry created, delivered once it exists. */
  onSession?: (session: StubWindowSession) => void
  /** Publish an empty prompt instead of a text, to prove `('', [])` is a value. */
  publishEmpty?: boolean
}

/** The session a window's entry registered, by driver; only the fixture's Vue components read it. */
const windowSessions = new Map<ModelDriverId, StubWindowSession>()

/** Register a window's session; the returned function removes it again. */
export function registerStubWindowSession(session: StubWindowSession): () => void {
  windowSessions.set(session.driverId, session)
  return () => {
    if (windowSessions.get(session.driverId) === session)
      windowSessions.delete(session.driverId)
  }
}

/** The session this window's entry created, for a component that has to reach it. */
export function stubWindowSession(driverId: ModelDriverId): StubWindowSession | undefined {
  return windowSessions.get(driverId)
}

/** Start this window's runtime half and answer the manager over `send`. */
export function startStubProviderEntry(options: StubProviderEntryOptions): DriverProviderEntry {
  const state = createStubDriverState()
  for (const model of options.models ?? [])
    state.models.set(model.modelId, model)

  const mounts: StubMount[] = []
  const half = createStubRendererHalf({
    state,
    mounts,
    driverId: options.driverId,
    ...(options.publishEmpty !== undefined
      ? { publishEmpty: options.publishEmpty }
      : {}),
  })

  let services: HostServices | undefined
  let activated = false

  const session: StubWindowSession = {
    driverId: options.driverId,
    state,
    mounts,
    services: () => services,
    activated: () => activated,
    openMount: ({ surface, purpose }) => {
      const mount = createStubMount({ surface, purpose, driverId: options.driverId }, state)
      mounts.push(mount)
      return mount
    },
  }

  services = options.services
  options.onSession?.(session)

  // A prompt-capable driver publishes on activation, through the adapter's prompt sink.
  void half.runtime.activate(options.services).then((report) => {
    activated = report.ok
    if (!report.ok)
      options.services.log.error(options.driverId, `Stub activation failed: ${report.error.message}`)
  })

  return {
    onMessage: message => half.handleMessage(message, options.send),
  }
}

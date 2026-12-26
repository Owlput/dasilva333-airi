import type { SpeechAnalysisFrame } from '@proj-airi/multimodal-sdk'
/**
 * Services the host injects into a model driver at activation; the driver MUST NOT reach around them.
 * The container is pull-shaped, except `prompt`, the one member the host hands a resolution back through.
 */
import type { SdkLookup } from '@proj-airi/platform'

import type { CueChannel } from './cues'
import type { ModelId, ModelProfileId } from './model'
import type {
  ContractResult,
  MaybePromise,
  ModelDriverContractVersion,
  ModelDriverId,
  RendererMountPoint,
  Unsubscribe,
} from './shared'

export type { SdkLookup }

/** Driver-scoped logging, tagged with a caller-supplied scope. */
export interface HostLogger {
  debug: (scope: string, ...args: unknown[]) => void
  info: (scope: string, ...args: unknown[]) => void
  warn: (scope: string, ...args: unknown[]) => void
  error: (scope: string, ...args: unknown[]) => void
}

/** Driver-scoped storage: the host prefixes keys; `set` is a durable commit, not a live value. */
export interface HostStorageInterface {
  /** Read a stored value; `undefined` when the key is absent. */
  get: <T>(key: string) => MaybePromise<T | undefined>
  /** Write a stored value; it resolves once the backend has it. */
  set: <T>(key: string, value: T) => MaybePromise<void>
  /** Read one raw byte value; `undefined` covers an absent key and an older base64 string. */
  getBytes: (key: string) => MaybePromise<Uint8Array | undefined>
  /** Write one byte value as raw bytes: no serialization, no base64, no size inflation. */
  setBytes: (key: string, bytes: Uint8Array) => MaybePromise<void>
  /** Remove one stored value. */
  remove: (key: string) => MaybePromise<void>
  /** Every key in this driver's namespace. */
  keys: () => MaybePromise<string[]>
  /** Observe this window's writes to one key; cross-window values are `sharedValue`. */
  watch: <T>(key: string, handler: (value: T | undefined) => void) => Unsubscribe
}

/** Driver-scoped live values: in memory, every window, never persisted; only a newer version applies. */
export interface HostSharedValueInterface {
  /** What this window holds right now; `undefined` is not a claim about the stored record. */
  get: <T>(key: string) => T | undefined
  /** Publish a value to this window and every other window running this driver, not persisted. */
  set: <T>(key: string, value: T) => void
  /** Publish a removal under the same version rules; a later write still wins. */
  remove: (key: string) => void
  /** Fires for this window's own writes and for accepted writes from another window. */
  watch: <T>(key: string, handler: (value: T | undefined) => void) => Unsubscribe
  /** Ask every window holding this key to broadcast its entry, minting no version. */
  sync: (key: string) => void
}

/** Which kind of pointer event this is. */
export enum RendererPointerPhase {
  ENTER = 'enter',
  MOVE = 'move',
  LEAVE = 'leave',
  DOWN = 'down',
  UP = 'up',
  CANCEL = 'cancel',
  WHEEL = 'wheel',
}

/** What produced a pointer event. */
export enum RendererPointerType {
  MOUSE = 'mouse',
  TOUCH = 'touch',
  PEN = 'pen',
  UNKNOWN = 'unknown',
}

/** Which measurement a position is; a renderer must steer by one of the two. */
export enum RendererPointerSource {
  /** Measured on the mount's own element, from a pointer event the browser delivered. */
  ELEMENT = 'element',
  /** Taken from the platform's cursor, converted against the mount's box; it answers outside the element. */
  PLATFORM = 'platform',
}

/** How the deltas of a `RendererPointerPhase.WHEEL` event are measured. */
export enum RendererWheelMode {
  PIXEL = 'pixel',
  LINE = 'line',
  PAGE = 'page',
}

/** One pointer event in the mount's box-relative CSS pixels, converted host-side exactly once. */
export interface RendererPointerEvent {
  phase: RendererPointerPhase
  /** Which measurement this position is; follow `PLATFORM` once seen, or the drawing moves twice. */
  source: RendererPointerSource
  /** Pointer identity, stable for one down/move/up sequence and distinct per touch point. */
  pointerId: number
  /** What produced the event; `RendererPointerType.UNKNOWN` when the platform does not say. */
  pointerType: RendererPointerType
  /** Where, inside this mount's drawing box. */
  point: RendererMountPoint
  /** Bitmask of buttons held, as `PointerEvent.buttons` reports it; `0` for hover, wheel and touch. */
  buttons: number
  /** Which button changed, for `'down'` and `'up'` only; absent otherwise. */
  button?: number
  /** Wheel motion, for `phase: RendererPointerPhase.WHEEL` only. */
  wheel?: {
    deltaX: number
    deltaY: number
    deltaZ: number
    mode: RendererWheelMode
  }
  /** Modifier state; a trackpad pinch arrives as `wheel` with `ctrl`. */
  modifiers: { alt: boolean, ctrl: boolean, meta: boolean, shift: boolean }
  /** Host clock, so a gesture can be timed without reaching for a clock of the renderer's own. */
  at: number
}

/** Pointer input per mount; the only route for events outside the renderer's window. */
export interface RendererPointerService {
  /** Receive this mount's events; unknown ids are ignored, and events continue during a gesture. */
  subscribe: (mountId: string, handler: (event: RendererPointerEvent) => void) => Unsubscribe
}

/** The host's current theme. */
export interface HostThemeService {
  /** Accent hue in degrees, owned by the host; every other renderer setting lives in `storage`. */
  accentHue: number
  /** Same ownership as `accentHue`: the host's current light/dark choice. */
  isDark: boolean
  /** Notified when the user changes theme; renderers MUST re-tint. */
  onChange: (handler: () => void) => Unsubscribe
}

/** Severity of a transient message shown to the user. */
export enum HostToastLevel {
  INFO = 'info',
  SUCCESS = 'success',
  WARNING = 'warning',
  ERROR = 'error',
}

/** User-facing prompts. */
export interface HostUiService {
  /** Transient message for the user. */
  toast: (level: HostToastLevel, message: string) => void
  /** Confirm something destructive or answer a driver-only question; the answer is the driver's. */
  confirm?: (request: { title: string, body?: string, confirmLabel?: string }) => MaybePromise<boolean>
}

/** The plugin's own translation bundle. */
export interface HostI18nService {
  /** Resolve a key from the plugin's own bundle; `params` are interpolated. */
  t: (key: string, params?: Record<string, unknown>) => string
  /** The active locale tag. */
  locale: string
}

/** Which window or pane hosts this renderer instance. */
export enum HostWindowKind {
  MAIN = 'main',
  STAGE = 'stage',
  /** The standalone acting window. */
  ACTING = 'acting',
  SETTINGS = 'settings',
  PREVIEW = 'preview',
  UNKNOWN = 'unknown',
}

/** Ambient facts about the renderer's window; none may change while an instance is alive. */
export interface HostRuntimeInfo {
  /** Which window or pane hosts this instance, wider than `RendererMountSurfaceKind`. */
  windowKind: HostWindowKind
  /** Debug switches surfaced by the host (e.g. caption tracing). */
  debug: Record<string, boolean>
}

/** Platform bridge over declared channels; a channel outside the allowlist fails. */
export interface HostBridge {
  send: (channel: string, payload?: unknown) => void
  invoke: <T>(channel: string, payload?: unknown) => Promise<T>
}

/** Diagnostics sink for a renderer's own trace events. */
export interface HostDiagnosticsSink {
  trace: (label: string, payload: Record<string, unknown>) => void
  enabled: boolean
}

/** A model's prompt and ACT token list under one `version`; an empty publication is valid. */
export interface ModelPromptPublication {
  /** The driver that published it. */
  modelDriverId: ModelDriverId
  /** Which model this describes. */
  modelId: ModelId
  /** Which profile this describes: a prompt is per model **and** profile, never per model alone. */
  profileId: ModelProfileId
  /** The prompt text; AIRI neither parses it nor composes anything into it. */
  text: string
  /** The ACT token list the text was written against, in the form AIRI's marker parser resolves verbatim. */
  tokens: string[]
  /** Monotonic per `(driver, model, profile)`; only a user-arbitrated prompt writes `max + 1`. */
  version: number
  /** Driver clock, milliseconds, when this was produced. */
  publishedAt: number
}

/** A portable prompt snapshot on a character card; its ids name the binding it belongs to. */
export type ModelPromptSnapshot = Pick<
  ModelPromptPublication,
  'modelId' | 'profileId' | 'text' | 'tokens' | 'version' | 'publishedAt'
>

/** The prompt channel; a prompt-capable driver MUST publish once per model and profile. */
export interface HostPromptService {
  /** Publish a prompt pair; keep the last per `(driver, model, profile)`, discarding an older one. */
  publish: (publication: ModelPromptPublication) => void
  /** Receive the host-resolved publication so the driver's history records it; register after activation. */
  onResolution: (handler: (publication: ModelPromptPublication) => MaybePromise<ContractResult<void>>) => Unsubscribe
  /**
   * Receive a prompt conflict AIRI found for this driver: the card's copy as the same publication payload
   * `publish` carries. `undefined` means the conflict no longer stands. A handler registered while a conflict
   * stands receives it at registration, so a panel opened later still sees it. The driver resolves by publishing
   * the copy it chose at a version above both.
   */
  promptConflict?: (handler: (publication: ModelPromptPublication | undefined) => MaybePromise<void>) => Unsubscribe
}

/** Read-only speech observation: latest-wins, no replay, never a cue. */
export interface HostSpeechService {
  subscribe: (handler: (frame: SpeechAnalysisFrame) => void) => Unsubscribe
}

/** The service container handed to a driver at activation; a missing optional service is a reduction. */
export interface HostServices {
  modelDriverId: ModelDriverId
  /** The revision the manifest was validated against; equal to `ModelDriverManifest.contractVersion`. */
  contract: ModelDriverContractVersion
  log: HostLogger
  storage: HostStorageInterface
  /** The live value channel, in memory in every window and never persisted. */
  sharedValue: HostSharedValueInterface
  /** The prompt channel for the model and profile this driver serves. */
  prompt: HostPromptService
  /** Platform-owned lookup for opaque SDK API handles. */
  sdkLookup?: SdkLookup
  /** Cue bus shared by the host, all windows, and this renderer. */
  cues: CueChannel
  /** Pointer input, delivered per mount; a second conversion creates a second coordinate space. */
  pointer: RendererPointerService
  /** This window's read-only speech-frame observation stream, when the host has a window bus. */
  speech?: HostSpeechService
  theme: HostThemeService
  ui: HostUiService
  i18n: HostI18nService
  runtime: HostRuntimeInfo
  bridge?: HostBridge
  diagnostics?: HostDiagnosticsSink
}

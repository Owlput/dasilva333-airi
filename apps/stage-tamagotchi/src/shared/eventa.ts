import type { Locale } from '@intlify/core'
import type { PlatformWireReply, PlatformWireRequest } from '@proj-airi/platform'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

export const electronStartDraggingWindow = defineInvokeEventa('eventa:invoke:electron:start-dragging-window')

export const electronOpenMainDevtools = defineInvokeEventa('eventa:invoke:electron:windows:main:devtools:open')
export const electronOpenSettings = defineInvokeEventa<void, { route?: string } | undefined>('eventa:invoke:electron:windows:settings:open')
export const electronSettingsNavigate = defineEventa<{ route: string }>('eventa:event:electron:windows:settings:navigate')
export const electronOpenChat = defineInvokeEventa<void, boolean | undefined>('eventa:invoke:electron:windows:chat:open')
export const electronOpenSettingsDevtools = defineInvokeEventa('eventa:invoke:electron:windows:settings:devtools:open')
export const electronOpenDevtoolsWindow = defineInvokeEventa<void, { route?: string }>('eventa:invoke:electron:windows:devtools:open')

// RFC 0011 platform transport. Main is the receiving boundary: it derives the caller's
// instance from the sending webContents, never from a renderer-supplied instance id.
export interface ElectronPlatformRegistration {
  instanceId: string
  masterInstanceId: string
  transport: 'eventa' | 'websocket'
  /** Present only when the desktop app runs against the shared WebSocket room. */
  serverUrl?: string
}
export const electronPlatformRegister = defineInvokeEventa<ElectronPlatformRegistration>('eventa:invoke:electron:platform:register')
export const electronPlatformWireRequest = defineInvokeEventa<PlatformWireReply, { targetInstanceId: string, request: PlatformWireRequest }>('eventa:invoke:electron:platform:wire-request')
export const electronPlatformListPeers = defineInvokeEventa<string[]>('eventa:invoke:electron:platform:list-peers')
export const electronPlatformIncoming = defineInvokeEventa<PlatformWireReply, { fromInstanceId: string, request: PlatformWireRequest }>('eventa:invoke:electron:platform:incoming')

export interface ElectronServerChannelTlsConfig {
  [key: string]: unknown
}

export interface ElectronServerChannelConfig {
  websocketTlsConfig: ElectronServerChannelTlsConfig | null
  authToken: string
  hostname: string
}
export const electronGetServerChannelConfig = defineInvokeEventa<ElectronServerChannelConfig>('eventa:invoke:electron:server-channel:get-config')
export const electronApplyServerChannelConfig = defineInvokeEventa<ElectronServerChannelConfig, Partial<ElectronServerChannelConfig>>('eventa:invoke:electron:server-channel:apply-config')

// Plugin platform IPC (docs/design-plugin-architecture.md §8.3). Records are
// addressed by identity (`id`, or source path when absent — §4.5), never by
// display name: names may repeat and collide.
export const electronPluginList = defineInvokeEventa<PluginRegistrySnapshot>('eventa:invoke:electron:plugins:list')
export const electronPluginSetEnabled = defineInvokeEventa<PluginRegistrySnapshot, { address: string, enabled: boolean }>('eventa:invoke:electron:plugins:set-enabled')
export const electronPluginLoadEnabled = defineInvokeEventa<PluginRegistrySnapshot>('eventa:invoke:electron:plugins:load-enabled')
export const electronPluginLoad = defineInvokeEventa<PluginRegistrySnapshot, { address: string }>('eventa:invoke:electron:plugins:load')
export const electronPluginReload = defineInvokeEventa<PluginRegistrySnapshot, { address: string, reimport?: boolean }>('eventa:invoke:electron:plugins:reload')
export const electronPluginInspect = defineInvokeEventa<PluginHostDebugSnapshot>('eventa:invoke:electron:plugins:inspect')

// Plugin relay (handover plan §6.2 D1/D2): main is canonical — it discovers
// disk records and owns enablement. The renderer mirrors that list so provider
// plugins hand off to inference. `enabled` follows platform policy. `importUrl`
// is the `airi-plugin://` address; null means grammar-valid but byte-less.
export interface PluginRelayEntry {
  recordKey: string
  address: string
  manifest: Record<string, unknown>
  enabled: boolean
  serveToken: string
  importUrl: string | null
  /** Plugin-owned translation trees carried with the same handoff. */
  locales?: Record<string, unknown>
}
export const electronPluginRelayList = defineInvokeEventa<PluginRelayEntry[]>('eventa:invoke:electron:plugin-relay:list')
export const electronPluginRelayChangedEvent = defineEventa('eventa:event:electron:plugin-relay:changed')

export const captionFollowStagePositionChanged = defineEventa<boolean>('eventa:event:electron:windows:caption-overlay:follow-stage-position-changed')
export const captionGetFollowStagePosition = defineInvokeEventa<boolean>('eventa:invoke:electron:windows:caption-overlay:get-follow-stage-position')
export const captionFollowStageVisibilityChanged = defineEventa<boolean>('eventa:event:electron:windows:caption-overlay:follow-stage-visibility-changed')
export const captionGetFollowStageVisibility = defineInvokeEventa<boolean>('eventa:invoke:electron:windows:caption-overlay:get-follow-stage-visibility')
export const electronCaptionToggleVisibility = defineInvokeEventa<void, boolean>('eventa:invoke:electron:windows:caption:toggle-visibility')
export const electronCaptionSyncDocking = defineInvokeEventa<void, 'top' | 'bottom' | undefined>('eventa:invoke:electron:windows:caption:sync-docking')
export const electronCaptionSetFollowStagePosition = defineInvokeEventa<void, boolean>('eventa:invoke:electron:windows:caption:set-follow-stage-position')
export const electronCaptionSetFollowStageVisibility = defineInvokeEventa<void, boolean>('eventa:invoke:electron:windows:caption:set-follow-stage-visibility')
export const electronSetIgnoreMouseEvents = defineInvokeEventa<void, boolean>('eventa:invoke:electron:window:set-ignore-mouse-events')
export const electronStageToggleVisibility = defineInvokeEventa<void, boolean>('eventa:invoke:electron:windows:stage:toggle-visibility')
export const electronStageSetAlwaysOnTop = defineInvokeEventa<void, boolean>('eventa:invoke:electron:windows:stage:set-always-on-top')
export const electronGetStageDisabled = defineInvokeEventa<boolean>('eventa:invoke:electron:windows:stage:get-disabled')

export type StartupMilestoneId = 'core-services' | 'sync-engine' | 'character-card' | 'stage-actor'
export type StartupMilestoneStatus = 'queued' | 'loading' | 'ready' | 'skipped' | 'failed'

export interface StartupMilestonePayload {
  id: StartupMilestoneId
  status: StartupMilestoneStatus
  error?: string
}

export interface StartupResourceState {
  id: StartupMilestoneId
  status: StartupMilestoneStatus
  error?: string
}

export interface StartupSnapshot {
  resources: StartupResourceState[]
  progress: number
  ready: boolean
  failed?: StartupResourceState
}

// Renderer (Control Strip or Actor Stage) reports a milestone update to Main.
export const electronSplashReportMilestone = defineInvokeEventa<void, StartupMilestonePayload>('eventa:invoke:electron:splash:report-milestone')
// Splash window queries Main for the current aggregated startup snapshot.
export const electronSplashGetSnapshot = defineInvokeEventa<StartupSnapshot, void>('eventa:invoke:electron:splash:get-snapshot')
// Main broadcasts the aggregated startup snapshot to the Splash window.
export const electronSplashStateChanged = defineEventa<StartupSnapshot>('eventa:event:electron:splash:state-changed')
// Splash notifies Main that its exit fade completed and it can be destroyed.
export const electronSplashDismiss = defineInvokeEventa<void>('eventa:invoke:electron:splash:dismiss')
// Control Strip asks Main to create the Actor Stage window (avatar companion).
export const electronStageEnsure = defineInvokeEventa<{ created: boolean }>('eventa:invoke:electron:stage:ensure')
// Control Strip asks Main to release the Actor Stage window (text-only companion).
export const electronStageRelease = defineInvokeEventa<void>('eventa:invoke:electron:stage:release')
export const electronCustomizerToggleVisibility = defineInvokeEventa<void, boolean | { enabled?: boolean, group?: string } | undefined>('eventa:invoke:electron:windows:customizer:toggle-visibility')
export const electronGetCustomizerWindowState = defineInvokeEventa<boolean>('eventa:invoke:electron:windows:customizer:get-state')
export const electronEnsureBeatSync = defineInvokeEventa<void, void>('eventa:invoke:electron:beat-sync:ensure')

export interface StageMateEnsureModelPayload {
  modelId: string
  modelName?: string
}

export interface StageMateEnsureModelResult {
  status: 'ready' | 'need_binary'
  path?: string
}

export interface StageMateSaveModelPayload {
  modelId: string
  modelName?: string
  data: Uint8Array | number[]
}

export interface StageMateSaveModelResult {
  success: boolean
  path: string
}

export interface StageMateSyncOutfitsEntry {
  name: string
  tag?: string
  meshes: string[]
}

export interface StageMateSyncOutfitsPayload {
  modelId: string
  outfits: StageMateSyncOutfitsEntry[]
  reload?: boolean
}

export interface StageMateSyncOutfitsResult {
  success: boolean
  path?: string
}

export const electronStageMateEnsureModel = defineInvokeEventa<StageMateEnsureModelResult, StageMateEnsureModelPayload>('eventa:invoke:electron:stage-mate:ensure-model')
export const electronStageMateSaveModel = defineInvokeEventa<StageMateSaveModelResult, StageMateSaveModelPayload>('eventa:invoke:electron:stage-mate:save-model')
export const electronStageMateSyncOutfits = defineInvokeEventa<StageMateSyncOutfitsResult, StageMateSyncOutfitsPayload>('eventa:invoke:electron:stage-mate:sync-outfits')
export const electronStageMateToggleVisibility = defineInvokeEventa<void, boolean>('eventa:invoke:electron:stage-mate:toggle-visibility')
export const electronStageMateSetViewportMode = defineInvokeEventa<void, string>('eventa:invoke:electron:stage-mate:set-viewport-mode')
export const electronStageMateGetState = defineInvokeEventa<{ enabled: boolean, running: boolean }>('eventa:invoke:electron:stage-mate:get-state')

export type RequestWindowActionDefault = 'confirm' | 'cancel' | 'close'
export interface RequestWindowPayload {
  id?: string
  route: string
  type?: string
  payload?: Record<string, unknown>
}
export interface RequestWindowPending {
  id: string
  type?: string
  payload?: Record<string, unknown>
}

// Reference window helpers are generic; callers can alias for clarity
export type NoticeAction = 'confirm' | 'cancel' | 'close'

export function createRequestWindowEventa(namespace: string) {
  const prefix = (name: string) => `eventa:${name}:electron:windows:${namespace}`
  return {
    openWindow: defineInvokeEventa<boolean, RequestWindowPayload>(prefix('invoke:open')),
    windowAction: defineInvokeEventa<void, { id: string, action: RequestWindowActionDefault }>(prefix('invoke:action')),
    pageMounted: defineInvokeEventa<RequestWindowPending | undefined, { id?: string }>(prefix('invoke:page-mounted')),
    pageUnmounted: defineInvokeEventa<void, { id?: string }>(prefix('invoke:page-unmounted')),
  }
}

// Notice window events built from generic factory
export const noticeWindowEventa = createRequestWindowEventa('notice')

// Widgets / Adhoc window events
export interface WidgetsAddPayload {
  id?: string
  componentName: string
  componentProps?: Record<string, unknown>
  // size presets or explicit spans; renderer decides mapping
  size?: 's' | 'm' | 'l' | { cols?: number, rows?: number }
  // optional window bounds for standalone widgets
  bounds?: { x?: number, y?: number, width?: number, height?: number }
  // auto-dismiss in ms; if omitted, persistent until closed by user
  ttlMs?: number
}

export interface WidgetSnapshot {
  id: string
  componentName: string
  componentProps: Record<string, unknown>
  size: 's' | 'm' | 'l' | { cols?: number, rows?: number }
  ttlMs: number
}

// Mirrors the plugin SDK's platform view (§5.6): one published model, the UI
// derives everything else. Duplicated shapes until stage-ui and this file can
// import the SDK types without coupling (§10 hand-off notes).
export interface PluginRecordSummary {
  recordKey: string
  /** §4.5 identity: manifest `id`, or the source path when absent. */
  address: string
  name: string
  category: 'bundled' | 'user' | 'bridge'
  state: string
  faultKind: string | null
  validation: { status: 'ok' | 'invalid', reasons: string[] }
  sdkStatuses: Record<string, string>
  path: string | null
  version: string | null
  sdkKeys: string[]
  /** First sight (§7.1): the address is not in the policy's `known` set. */
  isNew: boolean
  /** Boot opt-in state (§5.4). */
  boot: boolean
}

export interface PluginRegistrySnapshot {
  root: string
  plugins: PluginRecordSummary[]
}

export interface PluginHostSessionSummary {
  sessionId: string
  address: string
  name: string
  category: 'bundled' | 'user' | 'bridge'
  runtime: 'in-process' | 'out-of-process'
  phase: string
  sdkStatuses: Record<string, string>
}

export interface PluginHostTransitionSummary {
  address: string
  from: string
  to: string
  reason?: string
  faultKind: string | null
  at: number
}

export interface PluginHostPolicySummary {
  enabled: string[]
  disabled: string[]
  boot: string[]
  known: string[]
}

export interface PluginHostDebugSnapshot {
  registry: PluginRegistrySnapshot
  sessions: PluginHostSessionSummary[]
  transitions: PluginHostTransitionSummary[]
  policy: PluginHostPolicySummary
  refreshedAt: number
}

export interface ElectronMcpStdioServerConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  enabled?: boolean
}

export interface ElectronMcpStdioConfigFile {
  mcpServers: Record<string, ElectronMcpStdioServerConfig>
}

export interface ElectronMcpStdioApplyResult {
  path: string
  started: Array<{ name: string }>
  failed: Array<{ name: string, error: string }>
  skipped: Array<{ name: string, reason: string }>
}

export interface ElectronMcpStdioServerRuntimeStatus {
  name: string
  state: 'running' | 'stopped' | 'error'
  command: string
  args: string[]
  pid: number | null
  lastError?: string
}

export interface ElectronMcpStdioRuntimeStatus {
  path: string
  servers: ElectronMcpStdioServerRuntimeStatus[]
  updatedAt: number
}

export interface ElectronMcpToolDescriptor {
  serverName: string
  name: string
  toolName: string
  description?: string
  inputSchema: Record<string, unknown>
}

export interface ElectronMcpCallToolPayload {
  name: string
  arguments?: Record<string, unknown>
}

export interface ElectronMcpCallToolResult {
  content?: Array<Record<string, unknown>>
  structuredContent?: Record<string, unknown>
  toolResult?: unknown
  isError?: boolean
}

export const electronMcpOpenConfigFile = defineInvokeEventa<{ path: string }>('eventa:invoke:electron:mcp:open-config-file')
export const electronMcpApplyAndRestart = defineInvokeEventa<ElectronMcpStdioApplyResult>('eventa:invoke:electron:mcp:apply-and-restart')
export const electronMcpGetRuntimeStatus = defineInvokeEventa<ElectronMcpStdioRuntimeStatus>('eventa:invoke:electron:mcp:get-runtime-status')
export const electronMcpGetHomeDirectory = defineInvokeEventa<string>('eventa:invoke:electron:mcp:get-home-directory')
export const electronMcpListTools = defineInvokeEventa<ElectronMcpToolDescriptor[]>('eventa:invoke:electron:mcp:list-tools')
export const electronMcpCallTool = defineInvokeEventa<ElectronMcpCallToolResult, ElectronMcpCallToolPayload>('eventa:invoke:electron:mcp:call-tool')
export const electronMcpGetConfig = defineInvokeEventa<ElectronMcpStdioConfigFile>('eventa:invoke:electron:mcp:get-config')
export const electronMcpUpdateConfig = defineInvokeEventa<void, Partial<ElectronMcpStdioConfigFile>>('eventa:invoke:electron:mcp:update-config')
export const electronSelectDirectories = defineInvokeEventa<string[] | undefined, { defaultPath?: string, title?: string } | undefined>('eventa:invoke:electron:dialog:select-directories')

export const widgetsOpenWindow = defineInvokeEventa<void, { id?: string }>('eventa:invoke:electron:windows:widgets:open')
export const widgetsAdd = defineInvokeEventa<string | undefined, WidgetsAddPayload>('eventa:invoke:electron:windows:widgets:add')
export const widgetsRemove = defineInvokeEventa<void, { id: string }>('eventa:invoke:electron:windows:widgets:remove')
export const widgetsClear = defineInvokeEventa('eventa:invoke:electron:windows:widgets:clear')
export const widgetsUpdate = defineInvokeEventa<void, { id: string, componentProps?: Record<string, unknown> }>('eventa:invoke:electron:windows:widgets:update')
export const widgetsFetch = defineInvokeEventa<WidgetSnapshot | void, { id: string }>('eventa:invoke:electron:windows:widgets:fetch')
export const widgetsPrepareWindow = defineInvokeEventa<string | undefined, { id?: string }>('eventa:invoke:electron:windows:widgets:prepare')
export const widgetsHideWindow = defineInvokeEventa<void, { id?: string }>('eventa:invoke:electron:windows:widgets:hide')

export const electronWindowClose = defineInvokeEventa<void>('eventa:invoke:electron:window:close')
export const electronWindowHide = defineInvokeEventa<void>('eventa:invoke:electron:window:hide')
export const electronWindowSetAlwaysOnTop = defineInvokeEventa<void, boolean>('eventa:invoke:electron:window:set-always-on-top')
export const electronAppQuit = defineInvokeEventa<void>('eventa:invoke:electron:app:quit')

export type ElectronWindowLifecycleReason
  = | 'initial'
    | 'snapshot'
    | 'show'
    | 'hide'
    | 'minimize'
    | 'restore'
    | 'focus'
    | 'blur'
    | 'suspend'

export interface ElectronWindowLifecycleState {
  focused: boolean
  minimized: boolean
  reason: ElectronWindowLifecycleReason
  updatedAt: number
  visible: boolean
}

export const electronGetWindowLifecycleState = defineInvokeEventa<ElectronWindowLifecycleState>('eventa:invoke:electron:windows:lifecycle:get')
export const electronWindowLifecycleChanged = defineEventa<ElectronWindowLifecycleState>('eventa:event:electron:windows:lifecycle:changed')

// NOTICE (redesign v24): StageThree runtime-trace events are gone with the
// performance-visualizer cluster. No driver emits mount telemetry until the
// SDK's HostDiagnosticsSink is wired; re-add a perf surface through that sink.

export interface ElectronMainWindowConfig {
  title?: string
  tag?: string
  x?: number
  y?: number
  width?: number
  height?: number
  enabled?: boolean
  dock?: string
  locked?: boolean
  orientation?: 'vertical' | 'horizontal'
  collapsed?: boolean
  backgroundColor?: string
  snapshot?: {
    x: number
    y: number
    width: number
    height: number
  }
}
export const electronGetMainWindowConfig = defineInvokeEventa<ElectronMainWindowConfig | undefined>('eventa:invoke:electron:windows:main:get-config')
export const electronMainWindowConfigChanged = defineEventa<ElectronMainWindowConfig | undefined>('eventa:event:electron:windows:main:config-changed')

export const electronGetChatWindowState = defineInvokeEventa<boolean>('eventa:invoke:electron:windows:chat:get-state')
export const electronGetCaptionWindowState = defineInvokeEventa<boolean>('eventa:invoke:electron:windows:caption:get-state')

export interface ControlStripStatePayload {
  activePopover: string | null
  lastPlacement: string
  orientation: 'vertical' | 'horizontal'
  collapsed?: boolean
  backgroundColor?: string
  stripLength?: number
}
export const electronControlStripSyncState = defineInvokeEventa<void, ControlStripStatePayload>('eventa:invoke:electron:windows:control-strip:sync-state')
export interface ApplySizePresetPayload {
  target: 'actor' | 'chat'
  preset?: string
  monitorIndex?: number
  alignment?: 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right'
}
export const electronApplySizePreset = defineInvokeEventa<void, ApplySizePresetPayload>('eventa:invoke:electron:windows:apply-size-preset')
export const electronGetMonitorCount = defineInvokeEventa<number>('eventa:invoke:electron:windows:get-monitor-count')
export const electronResetWindowPositions = defineInvokeEventa<void>('eventa:invoke:electron:windows:reset-positions')

export interface ElectronShowToastPayload {
  message: string
  description?: string
  duration?: number
}
export const electronShowToast = defineInvokeEventa<void, ElectronShowToastPayload>('eventa:invoke:electron:show-toast')
export const electronShowToastEvent = defineEventa<ElectronShowToastPayload>('eventa:event:electron:show-toast')

// Report the renderer's canonical `document.title` (single source of truth) up to
// the main process so the native window chrome stays in sync as routes change.
export const electronWindowSetTitle = defineInvokeEventa<void, { title: string }>('eventa:invoke:electron:window:set-title')

// Internal event from main -> widgets renderer when a widget should render
export const widgetsRenderEvent = defineEventa<WidgetSnapshot>('eventa:event:electron:windows:widgets:render')
export const widgetsRemoveEvent = defineEventa<{ id: string }>('eventa:event:electron:windows:widgets:remove')
export const widgetsClearEvent = defineEventa('eventa:event:electron:windows:widgets:clear')
export const widgetsUpdateEvent = defineEventa<{ id: string, componentProps?: Record<string, unknown> }>('eventa:event:electron:windows:widgets:update')

// Onboarding window events
export const electronOnboardingClose = defineInvokeEventa('eventa:invoke:electron:windows:onboarding:close')
export const electronOnboardingCompleted = defineInvokeEventa('eventa:invoke:electron:windows:onboarding:completed')
export const electronOnboardingSkipped = defineInvokeEventa('eventa:invoke:electron:windows:onboarding:skipped')
export const electronOpenOnboarding = defineInvokeEventa('eventa:invoke:electron:windows:onboarding:open')

export const i18nSetLocale = defineInvokeEventa<void, Locale>('eventa:invoke:electron:i18n:set-locale')
export const i18nGetLocale = defineInvokeEventa<Locale>('eventa:invoke:electron:i18n:get-locale')

export const electronGetCorsBypassUrls = defineInvokeEventa<string[]>('eventa:invoke:electron:cors-bypass:get-urls')
export const electronSetCorsBypassUrls = defineInvokeEventa<void, string[]>('eventa:invoke:electron:cors-bypass:set-urls')

export const electronAppIconGet = defineInvokeEventa<boolean>('eventa:invoke:electron:app-icon:get')
export const electronAppIconSet = defineInvokeEventa<boolean, boolean>('eventa:invoke:electron:app-icon:set')

// The model-driver host's renderer↔main surface (§4.4). Contract shapes only, so re-exporting it costs the
// renderer nothing but types and channel constants.
export * from './model-drivers-eventa'

export { electron } from '@proj-airi/electron-eventa'

export * from '@proj-airi/electron-eventa/electron-updater'

export { artistryGenerateHeadless } from '@proj-airi/stage-shared'
export {
  cloudflareServiceDeployCorsProxy,
  cloudflareServiceFetchEdgeVault,
  cloudflareServiceSaveEdgeVault,
  discordServiceCloudflareOAuth,
  discordServiceDeployCloudRelay,
  discordServiceEventLog,
  discordServiceFetchCloudRelayMemories,
  discordServiceForceSync,
  discordServiceGetCloudflareSubdomain,
  discordServiceGetStatus,
  discordServiceInboundMessage,
  discordServiceInteraction,
  discordServiceLeave,
  discordServiceRegisterCommands,
  discordServiceReplyInteraction,
  discordServiceSendMessage,
  discordServiceSendTyping,
  discordServiceSetCloudflareSubdomain,
  discordServiceSimulateEvent,
  discordServiceStart,
  discordServiceStatusChanged,
  discordServiceStop,
  discordServiceSummon,
} from '@proj-airi/stage-shared'
export * from '@proj-airi/stage-shared/shortcuts'

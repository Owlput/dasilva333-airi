import type { IpcRenderer } from '@electron-toolkit/preload'
import type { createContext } from '@moeru/eventa/adapters/electron/renderer'
import type { BrowserWindow, DesktopCapturerSource, SourcesOptions, systemPreferences } from 'electron'
import type { MaybeRefOrGetter, Ref, ShallowRef } from 'vue'

import type { MediaHost } from './host'
import type { SourceConnection, SourceRequirement } from './source'
import type { SpeechAnalysisFrame } from './speech'
import type { ImageMediaAsset, RunOutcome } from './types'

export interface BrowserCaptureTrack {
  readonly kind: string
  stop: () => void
  addEventListener?: (type: 'ended', listener: () => void, options?: { once?: boolean }) => void
}

export interface BrowserCaptureStream {
  getTracks: () => readonly BrowserCaptureTrack[]
}

export interface BrowserCaptureDevice {
  readonly deviceId: string
  readonly kind: string
  readonly label: string
}

export interface BrowserCaptureDevices {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<BrowserCaptureStream>
  getDisplayMedia?: (constraints: DisplayMediaStreamOptions) => Promise<BrowserCaptureStream>
  enumerateDevices?: () => Promise<readonly BrowserCaptureDevice[]>
}

export interface MicrophoneSourceOptions {
  id?: string
  label?: string
  constraints?: boolean | MediaTrackConstraints
  mediaDevices?: BrowserCaptureDevices
}

export interface DisplaySourceOptions {
  id?: string
  label?: string
  constraints?: boolean | MediaTrackConstraints
  audio?: boolean | MediaTrackConstraints
  mediaDevices?: BrowserCaptureDevices
}

export interface CameraSourceOptions {
  id?: string
  label?: string
  constraints?: boolean | MediaTrackConstraints
  mediaDevices?: BrowserCaptureDevices
}

/** Browser media-device factories implemented outside the SDK. */
export interface BrowserCaptureRuntime {
  microphoneSource: (options?: MicrophoneSourceOptions) => SourceConnection
  cameraSource: (options?: CameraSourceOptions) => SourceConnection
  displaySource: (options?: DisplaySourceOptions) => SourceConnection
  listMicrophoneSources: (options?: Omit<MicrophoneSourceOptions, 'id' | 'label' | 'constraints'>) => Promise<readonly SourceConnection[]>
  listCameraSources: (options?: Omit<CameraSourceOptions, 'id' | 'label' | 'constraints'>) => Promise<readonly SourceConnection[]>
}

export interface AudioRecorderOptions {
  sampleRate?: number
  maxDurationMs?: number
}

export interface AudioDeviceController {
  /** Whether this controller is backed by a capture runtime and can supply audio input. */
  available: boolean
  audioInputs: Readonly<Ref<MediaDeviceInfo[]>>
  audioOutputs: Readonly<Ref<MediaDeviceInfo[]>>
  selectedAudioInput: Ref<string>
  selectedAudioInputLabel: Readonly<Ref<string>>
  selectedAudioOutput: Ref<string>
  selectedAudioOutputLabel: Readonly<Ref<string>>
  stream: ShallowRef<MediaStream | undefined>
  deviceConstraints: Readonly<Ref<MediaStreamConstraints>>
  askPermission: () => Promise<void>
  startStream: () => Promise<MediaStream | undefined>
  stopStream: () => void
}

export interface AudioRecorderController {
  startRecord: () => Promise<void>
  stopRecord: () => Promise<Blob | undefined>
  onStopRecord: (callback: (recording: Blob | undefined) => Promise<void>) => () => void
  dispose: () => Promise<void>
  recording: ShallowRef<Blob | undefined>
  isRecording: Ref<boolean>
}

/** Device-selection and recording hooks implemented outside the SDK. */
export interface AudioCaptureRuntime {
  useAudioDevice: (requestPermission?: boolean) => AudioDeviceController
  useAudioRecorder: (media: MaybeRefOrGetter<MediaStream | undefined>, options?: AudioRecorderOptions) => AudioRecorderController
}

/** Browser image decoding and registration implemented outside the SDK. */
export interface ImageFileSourceRuntime {
  probeImageFile: (file: Blob) => Promise<{ width: number, height: number }>
  addImageFileSource: (host: MediaHost, file: File) => Promise<ImageMediaAsset>
}

export interface SerializableDesktopCapturerSource {
  id: string
  name: string
  display_id: string
  appIcon?: Uint8Array
  thumbnail?: Uint8Array
}

export interface ScreenCaptureSetSourceRequest {
  options: SourcesOptions
  sourceId: string
  /**
   * Timeout in milliseconds to release the setSourceMutex.
   *
   * @default 5000
   */
  timeout?: number
}

export interface ElectronScreenSnapshotOptions {
  type?: 'screen' | 'window'
  sourceId?: string
  width?: number
  height?: number
  native?: boolean
  downscalePercent?: number
}

export interface ElectronScreenSnapshot {
  dataUrl: string
  timestamp: number
}

export type ElectronScreenCapturePermission = ReturnType<typeof systemPreferences.getMediaAccessStatus>

export interface ElectronScreenCaptureInitMainOptions {
  forceCoreAudioTap?: boolean
  mutexAcquireTimeout?: number
  loggerOptions?: {
    logLevel?: string
    format?: 'json' | 'plain'
  }
}

export interface ElectronScreenCaptureInitWindowOptions {
  loopbackWithMute?: boolean
  sourcesOptions?: SourcesOptions
  onAfterGetSources?: (sources: DesktopCapturerSource[]) => DesktopCapturerSource[]
  loggerOptions?: {
    logLevel?: string
    format?: 'json' | 'plain'
  }
}

export interface SourceOptionsWithRequest {
  sourcesOptions?: SourcesOptions
  request?: Omit<ScreenCaptureSetSourceRequest, 'options' | 'sourceId'>
}

export interface ElectronScreenCaptureSetup {
  getSources: (sourcesOptions?: SourcesOptions) => Promise<SerializableDesktopCapturerSource[]>
  setSource: (request: ScreenCaptureSetSourceRequest) => Promise<string>
  selectWithSource: <R>(
    selectFn: (sources: SerializableDesktopCapturerSource[]) => string | Promise<string>,
    useFn: () => R | Promise<R>,
    options?: SourceOptionsWithRequest,
  ) => Promise<R>
  resetSource: (handle: string) => Promise<void>
  checkMacOSPermission: () => Promise<ElectronScreenCapturePermission>
  requestMacOSPermission: () => Promise<void>
}

export type ElectronScreenCaptureContext = ReturnType<typeof createContext>['context']

export interface ElectronScreenCaptureHook {
  getSources: () => Promise<SerializableDesktopCapturerSource[]>
  setSource: (request: ScreenCaptureSetSourceRequest) => Promise<string>
  resetSource: (handle: string) => Promise<void>
  selectWithSource: <R>(
    selectFn: (sources: SerializableDesktopCapturerSource[]) => string,
    useFn: () => Promise<R>,
    request?: Omit<ScreenCaptureSetSourceRequest, 'options' | 'sourceId'>,
  ) => Promise<R>
  checkMacOSPermission: () => Promise<ElectronScreenCapturePermission>
  requestMacOSPermission: () => Promise<void>
}

/** Electron main-process screen capture implemented outside the SDK. */
export interface ElectronScreenCaptureMainRuntime {
  initScreenCaptureForMain: (options?: ElectronScreenCaptureInitMainOptions) => void
  initScreenCaptureForWindow: (window: BrowserWindow, options?: ElectronScreenCaptureInitWindowOptions) => void
  captureElectronScreenSnapshot: (options?: ElectronScreenSnapshotOptions) => Promise<ElectronScreenSnapshot | null>
  listElectronDesktopSources: (options: SourcesOptions) => Promise<DesktopCapturerSource[]>
  checkMacOSScreenCapturePermission: () => ElectronScreenCapturePermission
  requestMacOSScreenCapturePermission: () => void
}

/** Electron renderer screen-capture bridge implemented outside the SDK. */
export interface ElectronScreenCaptureRendererRuntime {
  setupElectronScreenCapture: (context: ElectronScreenCaptureContext) => ElectronScreenCaptureSetup
  useElectronScreenCapture: (
    ipcRenderer: IpcRenderer,
    sourcesOptions: MaybeRefOrGetter<SourcesOptions>,
  ) => ElectronScreenCaptureHook
}

export interface ChatImageAttachment {
  type: 'image'
  /** Raw base64, or a `data:image/...;base64,` URL. */
  data: string
  mimeType: string
  fileName?: string
}

export interface ScreenCaptureRequest {
  width?: number
  height?: number
  native?: boolean
  downscalePercent?: number
}

/** Structural subset of the result returned by the application's screen-capture service. */
export interface ScreenCaptureResult {
  dataUrl?: string | null
  error?: string | null
}

export interface ScreenCaptureSourceOptions {
  host: MediaHost
  id?: string
  label?: string
  fileName?: string
  request?: ScreenCaptureRequest
  capture: (request?: ScreenCaptureRequest) => Promise<ScreenCaptureResult | null | undefined>
}

export interface ApplicationMediaStreamOptions {
  id?: string
  label?: string
  mediaKind: 'audio' | 'video'
  /** Acquires an application-owned stream when a run opens the source. */
  acquire: (context: { signal: AbortSignal }) => MediaStream | Promise<MediaStream>
  /**
   * Releases what `acquire` opened. The default stops every track, which takes
   * ownership of the stream. Pass this when the application shares the stream
   * and must detach without stopping its tracks.
   */
  release?: (stream: MediaStream) => void | Promise<void>
}

export interface LiveMediaStreamCapture {
  readonly stream: MediaStream
  readonly runId: string
  readonly outcome: Promise<RunOutcome>
  stop: () => Promise<RunOutcome>
}

/** SDK-facing input helpers implemented outside the core SDK by an application wiring package. */
export interface MultimodalInputRuntime {
  addChatImageAttachmentSource: (host: MediaHost, attachment: ChatImageAttachment) => Promise<ImageMediaAsset>
  openLiveMediaStream: (
    source: SourceConnection,
    options?: { host?: MediaHost, requirement?: SourceRequirement },
  ) => Promise<LiveMediaStreamCapture>
  appMediaStreamSource: (options: ApplicationMediaStreamOptions) => SourceConnection
  screenCaptureSource: (options: ScreenCaptureSourceOptions) => SourceConnection
}

/** Analyzer-specific tuning; each implementation may ignore fields it does not use. */
export interface SpeechAnalysisOptions {
  cap?: number
  volumeScale?: number
  volumeExponent?: number
  mouthUpdateIntervalMs?: number
  mouthLerpWindowMs?: number
  frameIntervalMs?: number
}

/** One live analysis session: connect audio sources here and receive low-rate speech frames. */
export interface SpeechAnalysisSession {
  connectSource: (source: AudioNode) => void
  subscribe: (handler: (frame: SpeechAnalysisFrame) => void) => () => void
  close: () => Promise<void>
}

/** The multimodal speech-analysis contribution: converts live audio into the speech-frame vocabulary. */
export interface SpeechAnalysisRuntime {
  create: (options: { audioContext: AudioContext, options?: SpeechAnalysisOptions }) => Promise<SpeechAnalysisSession>
}

let browserCaptureRuntime: BrowserCaptureRuntime | undefined
let audioCaptureRuntime: AudioCaptureRuntime | undefined
let imageFileSourceRuntime: ImageFileSourceRuntime | undefined
let electronScreenCaptureMainRuntime: ElectronScreenCaptureMainRuntime | undefined
let electronScreenCaptureRendererRuntime: ElectronScreenCaptureRendererRuntime | undefined
let multimodalInputRuntime: MultimodalInputRuntime | undefined
let speechAnalysisRuntime: SpeechAnalysisRuntime | undefined

function installRuntime<T>(
  get: () => T | undefined,
  set: (runtime: T | undefined) => void,
  runtime: T,
): () => void {
  const previous = get()
  set(runtime)
  return () => {
    if (get() === runtime)
      set(previous)
  }
}

export function registerBrowserCaptureRuntime(runtime: BrowserCaptureRuntime): () => void {
  return installRuntime(() => browserCaptureRuntime, value => (browserCaptureRuntime = value), runtime)
}

export function getBrowserCaptureRuntime(): BrowserCaptureRuntime {
  if (!browserCaptureRuntime)
    throw new Error('Browser capture runtime is not registered. Load a multimodal capture provider through the plugin SDK runtime host.')
  return browserCaptureRuntime
}

export function registerAudioCaptureRuntime(runtime: AudioCaptureRuntime): () => void {
  return installRuntime(() => audioCaptureRuntime, value => (audioCaptureRuntime = value), runtime)
}

export function getAudioCaptureRuntime(): AudioCaptureRuntime {
  if (!audioCaptureRuntime)
    throw new Error('Audio capture runtime is not registered. Load a multimodal capture provider through the plugin SDK runtime host.')
  return audioCaptureRuntime
}

export function registerImageFileSourceRuntime(runtime: ImageFileSourceRuntime): () => void {
  return installRuntime(() => imageFileSourceRuntime, value => (imageFileSourceRuntime = value), runtime)
}

export function getImageFileSourceRuntime(): ImageFileSourceRuntime {
  if (!imageFileSourceRuntime)
    throw new Error('Image file source runtime is not registered. Load a multimodal capture provider through the plugin SDK runtime host.')
  return imageFileSourceRuntime
}

export function registerElectronScreenCaptureMainRuntime(runtime: ElectronScreenCaptureMainRuntime): () => void {
  return installRuntime(() => electronScreenCaptureMainRuntime, value => (electronScreenCaptureMainRuntime = value), runtime)
}

export function getElectronScreenCaptureMainRuntime(): ElectronScreenCaptureMainRuntime {
  if (!electronScreenCaptureMainRuntime)
    throw new Error('Electron screen-capture main runtime is not registered. Load a multimodal capture provider through the plugin SDK runtime host.')
  return electronScreenCaptureMainRuntime
}

export function registerElectronScreenCaptureRendererRuntime(runtime: ElectronScreenCaptureRendererRuntime): () => void {
  return installRuntime(() => electronScreenCaptureRendererRuntime, value => (electronScreenCaptureRendererRuntime = value), runtime)
}

export function getElectronScreenCaptureRendererRuntime(): ElectronScreenCaptureRendererRuntime {
  if (!electronScreenCaptureRendererRuntime)
    throw new Error('Electron screen-capture renderer runtime is not registered. Load a multimodal capture provider through the plugin SDK runtime host.')
  return electronScreenCaptureRendererRuntime
}

export function registerMultimodalInputRuntime(runtime: MultimodalInputRuntime): () => void {
  return installRuntime(() => multimodalInputRuntime, value => (multimodalInputRuntime = value), runtime)
}

export function getMultimodalInputRuntime(): MultimodalInputRuntime {
  if (!multimodalInputRuntime)
    throw new Error('Multimodal input runtime is not registered. Load a multimodal runtime provider through the plugin SDK runtime host.')
  return multimodalInputRuntime
}

export function registerSpeechAnalysisRuntime(runtime: SpeechAnalysisRuntime): () => void {
  return installRuntime(() => speechAnalysisRuntime, value => (speechAnalysisRuntime = value), runtime)
}

export function getSpeechAnalysisRuntime(): SpeechAnalysisRuntime {
  if (!speechAnalysisRuntime)
    throw new Error('Speech analysis runtime is not registered. Load a multimodal runtime provider through the plugin SDK runtime host.')
  return speechAnalysisRuntime
}

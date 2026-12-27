/**
 * Cross-window audio analysis ownership.
 *
 * A window that owns an audio source also owns analysis of that source. This module
 * carries only the control exchange: capture and analysis never move to another window,
 * and no audio sample crosses this protocol.
 */

import type { SpeechAnalysisFrame } from './speech'

import { errorMessageFrom } from '@moeru/std'

import { isSpeechAnalysisFrame } from './speech'

export const AUDIO_HOST_PROTOCOL_VERSION = 1
export const AUDIO_HOST_SDK_IDENTITY = 'multimodal.audio-host'

export type AudioHostSourceClass = 'playback'
export type AudioHostAnalysisKind = 'speech'

export interface AudioHostRequest {
  readonly sourceClass: AudioHostSourceClass
  readonly analysisKind: AudioHostAnalysisKind
}

export interface AudioHostDeclaration {
  readonly protocolVersion: number
  readonly sourceClasses: readonly AudioHostSourceClass[]
  readonly analysisKinds: readonly AudioHostAnalysisKind[]
}

export const PLAYBACK_SPEECH_AUDIO_HOST_DECLARATION: AudioHostDeclaration = {
  protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
  sourceClasses: ['playback'],
  analysisKinds: ['speech'],
}

export type AudioHostRefusalReason = 'unsupported' | 'unavailable' | 'declined' | 'failed'
export type AudioHostEndReason = 'expired' | 'unknown'
export type AudioHostClientEndReason = 'released' | AudioHostEndReason | 'lost'

export interface AudioHostOwnedSession {
  /** Stop the analyzer/capture created for this request. The caller will not renew it again. */
  close: () => void | Promise<void>
}

export interface AudioHostSessionContext {
  readonly sessionId: string
  readonly generation: number
  /**
   * Publish one derived frame for this session. The service keeps only the latest
   * frame; consumers pull it through their platform grant.
   */
  readonly publishFrame: (frame: SpeechAnalysisFrame) => void
}

export type AudioHostStartResult
  = | { readonly outcome: 'started', readonly session: AudioHostOwnedSession }
    | { readonly outcome: 'refused', readonly reason: AudioHostRefusalReason }

/**
 * The host window supplies this. It decides whether it can actually run analysis in
 * its own audio graph, opens the source locally and returns the session it owns.
 */
export interface AudioHostBackend {
  start: (request: AudioHostRequest, context: AudioHostSessionContext) => Promise<AudioHostStartResult>
}

export interface AudioHostServiceOptions {
  readonly backend: AudioHostBackend
  readonly declaration?: AudioHostDeclaration
  /** How long an accepted session survives without a renewal. */
  readonly leaseDurationMs?: number
}

export interface AudioHostService {
  readonly declaration: AudioHostDeclaration
  receive: (bytes: Uint8Array) => Promise<Uint8Array>
  dispose: () => Promise<void>
}

type AudioHostWireRequest
  = | {
    readonly kind: 'request'
    readonly protocolVersion: number
    readonly requestId: string
    readonly sourceClass: string
    readonly analysisKind: string
  }
  | {
    readonly kind: 'renew'
    readonly protocolVersion: number
    readonly sessionId: string
  }
  | {
    readonly kind: 'release'
    readonly protocolVersion: number
    readonly sessionId: string
  }
  | {
    readonly kind: 'frame'
    readonly protocolVersion: number
    readonly sessionId: string
    readonly afterSequence: number
  }

type AudioHostWireReply
  = | {
    readonly kind: 'accepted'
    readonly protocolVersion: number
    readonly requestId: string
    readonly sessionId: string
    readonly generation: number
    readonly leaseDurationMs: number
  }
  | {
    readonly kind: 'refused'
    readonly protocolVersion: number
    readonly requestId: string
    readonly reason: AudioHostRefusalReason
  }
  | {
    readonly kind: 'renewed'
    readonly protocolVersion: number
    readonly sessionId: string
    readonly leaseDurationMs: number
  }
  | {
    readonly kind: 'released'
    readonly protocolVersion: number
    readonly sessionId: string
  }
  | {
    readonly kind: 'ended'
    readonly protocolVersion: number
    readonly sessionId: string
    readonly reason: AudioHostEndReason
  }
  | {
    readonly kind: 'frame'
    readonly protocolVersion: number
    readonly sessionId: string
    readonly sequence: number
    readonly frame: SpeechAnalysisFrame
  }
  | {
    readonly kind: 'frame-timeout'
    readonly protocolVersion: number
    readonly sessionId: string
  }
  | {
    readonly kind: 'invalid'
    readonly protocolVersion: number
    readonly reason: string
  }

interface HostedSession {
  readonly sessionId: string
  readonly generation: number
  readonly session: AudioHostOwnedSession
  readonly frames: FrameMailbox
  timer: ReturnType<typeof setTimeout> | undefined
}

type FrameMailboxReply
  = | { readonly kind: 'frame', readonly sequence: number, readonly frame: SpeechAnalysisFrame }
    | { readonly kind: 'timeout' }
    | { readonly kind: 'ended', readonly reason: AudioHostEndReason }

interface FrameWaiter {
  resolve: (reply: FrameMailboxReply) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface FrameMailbox {
  publish: (frame: SpeechAnalysisFrame) => void
  next: (afterSequence: number) => Promise<FrameMailboxReply>
  close: (reason: AudioHostEndReason) => void
}

const DEFAULT_LEASE_DURATION_MS = 30_000
const FRAME_WAIT_TIMEOUT_MS = 1000

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isProtocolVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function encodeWire(value: AudioHostWireRequest | AudioHostWireReply): Uint8Array {
  return encoder.encode(JSON.stringify(value))
}

function decodeJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes))
  }
  catch {
    return undefined
  }
}

function decodeRequest(value: unknown): AudioHostWireRequest | undefined {
  if (!isRecord(value) || !isProtocolVersion(value.protocolVersion))
    return undefined

  if (value.kind === 'request') {
    if (!isNonEmptyString(value.requestId) || typeof value.sourceClass !== 'string' || typeof value.analysisKind !== 'string')
      return undefined
    return {
      kind: 'request',
      protocolVersion: value.protocolVersion,
      requestId: value.requestId,
      sourceClass: value.sourceClass,
      analysisKind: value.analysisKind,
    }
  }

  if (value.kind === 'renew' || value.kind === 'release') {
    if (!isNonEmptyString(value.sessionId))
      return undefined
    return {
      kind: value.kind,
      protocolVersion: value.protocolVersion,
      sessionId: value.sessionId,
    }
  }

  if (value.kind === 'frame') {
    if (!isNonEmptyString(value.sessionId) || !isSequence(value.afterSequence))
      return undefined
    return {
      kind: 'frame',
      protocolVersion: value.protocolVersion,
      sessionId: value.sessionId,
      afterSequence: value.afterSequence,
    }
  }

  return undefined
}

function decodeReply(value: unknown): AudioHostWireReply | undefined {
  if (!isRecord(value) || !isProtocolVersion(value.protocolVersion) || value.protocolVersion !== AUDIO_HOST_PROTOCOL_VERSION)
    return undefined

  if (value.kind === 'accepted') {
    if (!isNonEmptyString(value.requestId) || !isNonEmptyString(value.sessionId)
      || typeof value.generation !== 'number' || !Number.isInteger(value.generation) || value.generation < 1
      || !isDuration(value.leaseDurationMs)) {
      return undefined
    }
    return {
      kind: 'accepted',
      protocolVersion: value.protocolVersion,
      requestId: value.requestId,
      sessionId: value.sessionId,
      generation: value.generation,
      leaseDurationMs: value.leaseDurationMs,
    }
  }

  if (value.kind === 'refused') {
    if (!isNonEmptyString(value.requestId) || !isRefusalReason(value.reason))
      return undefined
    return {
      kind: 'refused',
      protocolVersion: value.protocolVersion,
      requestId: value.requestId,
      reason: value.reason,
    }
  }

  if (value.kind === 'renewed') {
    if (!isNonEmptyString(value.sessionId) || !isDuration(value.leaseDurationMs))
      return undefined
    return {
      kind: 'renewed',
      protocolVersion: value.protocolVersion,
      sessionId: value.sessionId,
      leaseDurationMs: value.leaseDurationMs,
    }
  }

  if (value.kind === 'released') {
    if (!isNonEmptyString(value.sessionId))
      return undefined
    return {
      kind: 'released',
      protocolVersion: value.protocolVersion,
      sessionId: value.sessionId,
    }
  }

  if (value.kind === 'ended') {
    if (!isNonEmptyString(value.sessionId) || (value.reason !== 'expired' && value.reason !== 'unknown'))
      return undefined
    return {
      kind: 'ended',
      protocolVersion: value.protocolVersion,
      sessionId: value.sessionId,
      reason: value.reason,
    }
  }

  if (value.kind === 'frame') {
    if (!isNonEmptyString(value.sessionId) || !isSequence(value.sequence) || !isSpeechAnalysisFrame(value.frame))
      return undefined
    return {
      kind: 'frame',
      protocolVersion: value.protocolVersion,
      sessionId: value.sessionId,
      sequence: value.sequence,
      frame: value.frame,
    }
  }

  if (value.kind === 'frame-timeout') {
    if (!isNonEmptyString(value.sessionId))
      return undefined
    return {
      kind: 'frame-timeout',
      protocolVersion: value.protocolVersion,
      sessionId: value.sessionId,
    }
  }

  if (value.kind === 'invalid') {
    if (typeof value.reason !== 'string')
      return undefined
    return {
      kind: 'invalid',
      protocolVersion: value.protocolVersion,
      reason: value.reason,
    }
  }

  return undefined
}

function isRefusalReason(value: unknown): value is AudioHostRefusalReason {
  return value === 'unsupported' || value === 'unavailable' || value === 'declined' || value === 'failed'
}

/** Validate an opaque platform declaration before issuing a request to its owner. */
export function audioHostDeclarationSupports(declaration: unknown, request: AudioHostRequest): boolean {
  if (!isRecord(declaration) || declaration.protocolVersion !== AUDIO_HOST_PROTOCOL_VERSION)
    return false
  const sourceClasses = declaration.sourceClasses
  const analysisKinds = declaration.analysisKinds
  if (!Array.isArray(sourceClasses) || !Array.isArray(analysisKinds))
    return false
  return sourceClasses.includes(request.sourceClass) && analysisKinds.includes(request.analysisKind)
}

function normalizeLeaseDuration(value: number | undefined): number {
  const duration = value ?? DEFAULT_LEASE_DURATION_MS
  if (!isDuration(duration))
    throw new RangeError('Audio host leaseDurationMs must be a positive finite number.')
  return duration
}

function closeOwnedSession(session: AudioHostOwnedSession): Promise<void> {
  try {
    return Promise.resolve(session.close()).catch(() => {})
  }
  catch {
    return Promise.resolve()
  }
}

/**
 * One latest-wins frame mailbox. A frame wait resolves either with the next
 * published frame or with an explicit timeout, so consumers poll through their
 * existing platform grant without an unbounded queue.
 */
function createFrameMailbox(): FrameMailbox {
  let sequence = 0
  let latest: { sequence: number, frame: SpeechAnalysisFrame } | undefined
  let closed = false
  let closedReason: AudioHostEndReason = 'unknown'
  const waiters = new Set<FrameWaiter>()

  function settle(waiter: FrameWaiter, reply: FrameMailboxReply): void {
    clearTimeout(waiter.timer)
    waiters.delete(waiter)
    waiter.resolve(reply)
  }

  return {
    publish(frame) {
      if (closed || !isSpeechAnalysisFrame(frame))
        return
      sequence += 1
      latest = { sequence, frame }
      for (const waiter of [...waiters])
        settle(waiter, { kind: 'frame', ...latest })
    },

    next(afterSequence) {
      if (latest && latest.sequence > afterSequence)
        return Promise.resolve({ kind: 'frame', ...latest })
      if (closed)
        return Promise.resolve({ kind: 'ended', reason: closedReason })
      return new Promise((resolve) => {
        const waiter: FrameWaiter = {
          resolve,
          timer: setTimeout(() => {
            settle(waiter, { kind: 'timeout' })
          }, FRAME_WAIT_TIMEOUT_MS),
        }
        waiters.add(waiter)
      })
    },

    close(reason) {
      if (closed)
        return
      closed = true
      closedReason = reason
      latest = undefined
      for (const waiter of [...waiters])
        settle(waiter, { kind: 'ended', reason })
    },
  }
}

/**
 * Host-side request/renew/release state. It is deliberately free of Electron and
 * WebAudio: the platform adapter passes bytes in, and the backend owns the local audio.
 */
export function createAudioHostService(options: AudioHostServiceOptions): AudioHostService {
  const declaration = options.declaration ?? PLAYBACK_SPEECH_AUDIO_HOST_DECLARATION
  const leaseDurationMs = normalizeLeaseDuration(options.leaseDurationMs)
  const sessions = new Map<string, HostedSession>()
  let generation = 0
  let disposed = false

  function armLease(record: HostedSession): void {
    if (record.timer !== undefined)
      clearTimeout(record.timer)
    record.timer = setTimeout(() => {
      if (sessions.get(record.sessionId) !== record)
        return
      sessions.delete(record.sessionId)
      record.frames.close('expired')
      void closeOwnedSession(record.session)
    }, leaseDurationMs)
  }

  async function closeSession(sessionId: string): Promise<void> {
    const record = sessions.get(sessionId)
    if (!record)
      return
    sessions.delete(sessionId)
    if (record.timer !== undefined)
      clearTimeout(record.timer)
    record.frames.close('unknown')
    await closeOwnedSession(record.session)
  }

  async function acceptRequest(message: Extract<AudioHostWireRequest, { kind: 'request' }>): Promise<Uint8Array> {
    if (disposed) {
      return encodeWire({
        kind: 'refused',
        protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
        requestId: message.requestId,
        reason: 'unavailable',
      })
    }

    if (!audioHostDeclarationSupports(declaration, {
      sourceClass: message.sourceClass as AudioHostSourceClass,
      analysisKind: message.analysisKind as AudioHostAnalysisKind,
    })) {
      return encodeWire({
        kind: 'refused',
        protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
        requestId: message.requestId,
        reason: 'unsupported',
      })
    }

    const sessionId = createId()
    const nextGeneration = ++generation
    const frames = createFrameMailbox()
    let started: AudioHostStartResult
    try {
      started = await options.backend.start(
        {
          sourceClass: message.sourceClass as AudioHostSourceClass,
          analysisKind: message.analysisKind as AudioHostAnalysisKind,
        },
        { sessionId, generation: nextGeneration, publishFrame: frames.publish },
      )
    }
    catch {
      started = { outcome: 'refused', reason: 'failed' }
    }

    if (started.outcome === 'refused') {
      frames.close('unknown')
      return encodeWire({
        kind: 'refused',
        protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
        requestId: message.requestId,
        reason: started.reason,
      })
    }

    if (disposed) {
      frames.close('unknown')
      await closeOwnedSession(started.session)
      return encodeWire({
        kind: 'refused',
        protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
        requestId: message.requestId,
        reason: 'unavailable',
      })
    }

    const record: HostedSession = {
      sessionId,
      generation: nextGeneration,
      session: started.session,
      frames,
      timer: undefined,
    }
    sessions.set(sessionId, record)
    armLease(record)

    return encodeWire({
      kind: 'accepted',
      protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      sessionId,
      generation: nextGeneration,
      leaseDurationMs,
    })
  }

  return {
    declaration,

    async receive(bytes: Uint8Array): Promise<Uint8Array> {
      const message = decodeRequest(decodeJson(bytes))
      if (!message) {
        return encodeWire({
          kind: 'invalid',
          protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
          reason: 'The audio-host request is malformed.',
        })
      }

      if (message.protocolVersion !== AUDIO_HOST_PROTOCOL_VERSION) {
        if (message.kind === 'request') {
          return encodeWire({
            kind: 'refused',
            protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
            requestId: message.requestId,
            reason: 'unsupported',
          })
        }
        return encodeWire({
          kind: 'invalid',
          protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
          reason: 'Unsupported audio-host protocol version.',
        })
      }

      if (message.kind === 'request')
        return acceptRequest(message)

      const record = sessions.get(message.sessionId)
      if (!record) {
        return encodeWire({
          kind: 'ended',
          protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
          sessionId: message.sessionId,
          reason: 'unknown',
        })
      }

      if (message.kind === 'renew') {
        armLease(record)
        return encodeWire({
          kind: 'renewed',
          protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
          sessionId: message.sessionId,
          leaseDurationMs,
        })
      }

      if (message.kind === 'frame') {
        const reply = await record.frames.next(message.afterSequence)
        if (reply.kind === 'frame') {
          return encodeWire({
            kind: 'frame',
            protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
            sessionId: message.sessionId,
            sequence: reply.sequence,
            frame: reply.frame,
          })
        }
        if (reply.kind === 'timeout') {
          return encodeWire({
            kind: 'frame-timeout',
            protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
            sessionId: message.sessionId,
          })
        }
        return encodeWire({
          kind: 'ended',
          protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
          sessionId: message.sessionId,
          reason: reply.reason,
        })
      }

      await closeSession(message.sessionId)
      return encodeWire({
        kind: 'released',
        protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
        sessionId: message.sessionId,
      })
    },

    async dispose(): Promise<void> {
      disposed = true
      const records = [...sessions.values()]
      sessions.clear()
      for (const record of records) {
        if (record.timer !== undefined)
          clearTimeout(record.timer)
        record.frames.close('unknown')
      }
      await Promise.all(records.map(record => closeOwnedSession(record.session)))
    },
  }
}

export interface AudioHostExchangeMessage {
  readonly outcome: 'message'
  readonly message: Uint8Array
}

export interface AudioHostExchangeFailure {
  readonly outcome: 'refused' | 'unavailable' | 'failed' | 'unknown'
  readonly reason: string
}

export type AudioHostExchangeResult = AudioHostExchangeMessage | AudioHostExchangeFailure
export type AudioHostExchange = (message: Uint8Array) => Promise<AudioHostExchangeResult>

export interface AudioHostClientOptions {
  readonly exchange: AudioHostExchange
  /** Override the default lease/3 renewal cadence. */
  readonly renewIntervalMs?: number
}

export type AudioHostRequestOutcome
  = | { readonly outcome: 'accepted', readonly session: AudioHostClientSession }
    | { readonly outcome: 'refused' | 'unavailable' | 'failed' | 'unknown', readonly reason: string }

export interface AudioHostClientSession {
  readonly sessionId: string
  readonly generation: number
  readonly leaseDurationMs: number
  /** Pull latest-wins derived frames through this session's platform grant. */
  subscribeFrames: (handler: (frame: SpeechAnalysisFrame) => void) => () => void
  subscribeEnd: (listener: (reason: AudioHostClientEndReason) => void) => () => void
  release: () => Promise<void>
}

export interface AudioHostClient {
  request: (request: AudioHostRequest) => Promise<AudioHostRequestOutcome>
  dispose: () => Promise<void>
}

type ExchangeReply
  = | { readonly ok: true, readonly reply: AudioHostWireReply }
    | { readonly ok: false, readonly outcome: 'refused' | 'unavailable' | 'failed' | 'unknown', readonly reason: string }

/**
 * Consumer-side control client. It never reads audio: derived frames are pulled
 * through the same platform grant that governs the session.
 */
export function createAudioHostClient(options: AudioHostClientOptions): AudioHostClient {
  if (options.renewIntervalMs !== undefined && !isDuration(options.renewIntervalMs))
    throw new RangeError('Audio-host renewIntervalMs must be a positive finite number.')

  let active: AudioHostClientSession | undefined
  let requesting = false

  async function exchange(message: AudioHostWireRequest): Promise<ExchangeReply> {
    let result: AudioHostExchangeResult
    try {
      result = await options.exchange(encodeWire(message))
    }
    catch (error) {
      return {
        ok: false,
        outcome: 'failed',
        reason: errorMessageFrom(error) ?? String(error),
      }
    }

    if (result.outcome !== 'message')
      return { ok: false, outcome: result.outcome, reason: result.reason }

    const reply = decodeReply(decodeJson(result.message))
    if (!reply) {
      return {
        ok: false,
        outcome: 'failed',
        reason: 'The audio host returned an invalid response.',
      }
    }
    return { ok: true, reply }
  }

  function createSession(
    sessionId: string,
    generation: number,
    leaseDurationMs: number,
  ): AudioHostClientSession {
    const listeners = new Set<(reason: AudioHostClientEndReason) => void>()
    let ended = false
    let endReason: AudioHostClientEndReason = 'unknown'
    let timer: ReturnType<typeof setTimeout> | undefined
    let renewing = false
    let releasing = false
    let polling = false
    let lastFrameSequence = 0
    const frameHandlers = new Set<(frame: SpeechAnalysisFrame) => void>()
    const intervalMs = options.renewIntervalMs ?? Math.max(1, Math.floor(leaseDurationMs / 3))

    function finish(reason: AudioHostClientEndReason): void {
      if (ended)
        return
      ended = true
      endReason = reason
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      active = undefined
      for (const listener of [...listeners]) {
        try {
          listener(reason)
        }
        catch {
          // One end observer must not prevent the other observers from being told.
        }
      }
      listeners.clear()
      frameHandlers.clear()
    }

    function schedule(): void {
      if (ended)
        return
      timer = setTimeout(() => {
        void renew()
      }, intervalMs)
    }

    async function renew(): Promise<void> {
      if (ended || renewing || releasing)
        return
      renewing = true
      const result = await exchange({
        kind: 'renew',
        protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
        sessionId,
      })
      renewing = false
      if (ended)
        return
      if (!result.ok) {
        finish('lost')
        return
      }
      if (result.reply.kind === 'renewed' && result.reply.sessionId === sessionId) {
        schedule()
        return
      }
      if (result.reply.kind === 'ended' && result.reply.sessionId === sessionId) {
        finish(result.reply.reason)
        return
      }
      finish('lost')
    }

    async function pollFrames(): Promise<void> {
      if (ended || polling)
        return
      polling = true
      try {
        while (frameHandlers.size > 0) {
          if (ended || releasing)
            return
          const result = await exchange({
            kind: 'frame',
            protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
            sessionId,
            afterSequence: lastFrameSequence,
          })
          if (ended || releasing)
            return
          if (!result.ok) {
            finish('lost')
            return
          }
          if (result.reply.kind === 'frame-timeout' && result.reply.sessionId === sessionId)
            continue
          if (result.reply.kind === 'ended' && result.reply.sessionId === sessionId) {
            finish(result.reply.reason)
            return
          }
          if (result.reply.kind !== 'frame' || result.reply.sessionId !== sessionId) {
            finish('lost')
            return
          }
          if (result.reply.sequence > lastFrameSequence) {
            lastFrameSequence = result.reply.sequence
            for (const handler of [...frameHandlers]) {
              try {
                handler(result.reply.frame)
              }
              catch {
                // One frame observer must not stop the others or the poll loop.
              }
            }
          }
        }
      }
      finally {
        polling = false
      }
    }

    schedule()
    return {
      sessionId,
      generation,
      leaseDurationMs,
      subscribeFrames(handler) {
        if (ended)
          return () => {}
        frameHandlers.add(handler)
        void pollFrames()
        return () => {
          frameHandlers.delete(handler)
        }
      },
      subscribeEnd(listener) {
        if (ended) {
          listener(endReason)
          return () => {}
        }
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      async release() {
        if (ended)
          return
        releasing = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        const result = await exchange({
          kind: 'release',
          protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
          sessionId,
        })
        if (!result.ok) {
          finish('lost')
          return
        }
        if ((result.reply.kind === 'released' || result.reply.kind === 'ended') && result.reply.sessionId === sessionId) {
          finish(result.reply.kind === 'released' ? 'released' : result.reply.reason)
          return
        }
        finish('lost')
      },
    }
  }

  return {
    async request(request): Promise<AudioHostRequestOutcome> {
      if (active || requesting) {
        return {
          outcome: 'failed',
          reason: active
            ? 'This audio-host client already has an active session.'
            : 'This audio-host client already has a request in flight.',
        }
      }

      requesting = true
      try {
        const requestId = createId()
        const result = await exchange({
          kind: 'request',
          protocolVersion: AUDIO_HOST_PROTOCOL_VERSION,
          requestId,
          sourceClass: request.sourceClass,
          analysisKind: request.analysisKind,
        })
        if (!result.ok)
          return { outcome: result.outcome, reason: result.reason }

        if (result.reply.kind === 'refused' && result.reply.requestId === requestId)
          return { outcome: 'refused', reason: result.reply.reason }

        if (result.reply.kind !== 'accepted' || result.reply.requestId !== requestId) {
          return {
            outcome: 'failed',
            reason: 'The audio host returned an unexpected response.',
          }
        }

        const session = createSession(
          result.reply.sessionId,
          result.reply.generation,
          result.reply.leaseDurationMs,
        )
        active = session
        return { outcome: 'accepted', session }
      }
      finally {
        requesting = false
      }
    },

    async dispose(): Promise<void> {
      await active?.release()
    },
  }
}

/**
 * Structural shape of an RFC 0011 SDK definition. Keeping it structural avoids a
 * platform dependency in the multimodal SDK.
 */
export interface AudioHostSdkDefinition {
  readonly identity: string
  readonly declaration: AudioHostDeclaration
  start: () => {
    receive: (bytes: Uint8Array) => Promise<Uint8Array>
    stop: () => Promise<void>
  }
}

/** Wrap the host service as an opaque platform SDK contribution. */
export function createAudioHostSdkDefinition(options: AudioHostServiceOptions): AudioHostSdkDefinition {
  const service = createAudioHostService(options)
  return {
    identity: AUDIO_HOST_SDK_IDENTITY,
    declaration: service.declaration,
    start: () => ({
      receive: bytes => service.receive(bytes),
      stop: () => service.dispose(),
    }),
  }
}

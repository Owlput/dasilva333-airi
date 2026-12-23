#!/usr/bin/env node
// A REAL out-of-process bridge: launched with `node .../bridge-peer.mjs`, so it
// runs in its own process (§3 isolation is inherent, not simulated). It speaks
// the platform frames (auth -> announce -> sdk) and owns its side of the
// SDK-defined handshake — here a mock home-automation daemon contributing
// `telemetry` sparks and optionally a `chat` echo.
//
// Token policy, transport mechanics, and the post-handshake vocabulary are
// SDK/plugin concerns (§9.1, §9.2) — the peer is deliberately written to touch
// nothing the platform core owns beyond the §9.2 handshake.

import process from 'node:process'

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { WebSocket } from 'ws'

import { createBackoffSchedule } from '../src/backoff'

const args = parseArgs(process.argv.slice(2))
const url = args.url
const logFile = args.log
const MANIFEST_KIND = 'manifest.plugin.airi.moeru.ai'

if (!url || !logFile) {
  console.error('bridge-peer: --url and --log are required')
  process.exit(2)
}

mkdirSync(dirname(logFile), { recursive: true })
const log = line => appendFileSync(logFile, `${line}\n`)

const sdkKeys = (args['sdk-keys'] ?? 'telemetry').split(',').map(k => k.trim()).filter(Boolean)
const sparkCount = Number(args.sparks ?? 3)
const sparkDelay = Number(args['spark-delay'] ?? 40)
// §9.3 client hygiene: with --reconnect the peer survives hub restarts using
// exponential backoff — and the CLIENT IS NOT RECREATED IN A LOOP: this very
// process (one pid, one pid line) is the client across all attempts.
const RECONNECT = Boolean(args.reconnect)
const MAX_RECONNECTS = Number(args['max-reconnects'] ?? 10)
const backoff = createBackoffSchedule({
  baseMs: Number(args['backoff-base'] ?? 250),
  factor: Number(args['backoff-factor'] ?? 2),
  maxMs: Number(args['backoff-max'] ?? 8000),
})
// The §4.5 / §9.2 announce grammar (no entrypoints: bridges have no bytes).
const announce = {
  apiVersion: args['api-version'] ?? 'v1',
  kind: args.kind ?? MANIFEST_KIND,
  name: args.name ?? 'home-automation',
  version: args.version ?? '1.2.3',
  sdkKeys: args.empty
    ? []
    : sdkKeys,
}

log(`PEER start pid=${process.pid} url=${url}`)

let socket = null
let phase = 'connecting'
let shuttingDown = false

function openConnection() {
  socket = new WebSocket(url)

  socket.on('open', () => {
    backoff.reset() // growth punishes CONSECUTIVE failures, not history
    phase = 'connecting'
    log(`PEER open ts=${Date.now()}`)
    socket.send(JSON.stringify({ t: 'auth', token: args.token ?? 'valid-token' }))
  })

  socket.on('message', (raw) => {
    const frame = JSON.parse(raw.toString('utf-8'))
    if (frame.t === 'auth:ok') {
      phase = 'authed'
      log('PEER auth:ok')
      socket.send(JSON.stringify({ t: 'announce', manifest: announce }))
      return
    }
    if (frame.t === 'auth:fail') {
      phase = 'auth-failed'
      log(`PEER auth:fail ${frame.reason}`)
      socket.close()
      return
    }
    if (frame.t === 'announce:ok') {
      phase = 'announced'
      log(`PEER announce:ok unfulfilled=${(frame.unfulfilled ?? []).join('|') || 'none'}`)
      beginContributions()
      return
    }
    if (frame.t === 'announce:fail') {
      phase = 'announce-failed'
      log(`PEER announce:fail status=${frame.status} reasons=${frame.reasons.join(';')}`)
      socket.close()
      return
    }
    if (frame.t === 'sdk') {
      log(`PEER sdk:${frame.key} ${JSON.stringify(frame.msg)}`)
      handleSdk(frame.key, frame.msg)
    }
  })

  socket.on('close', () => {
    log('PEER close')
    if (!RECONNECT || shuttingDown || backoff.failures >= MAX_RECONNECTS) {
      return
    }
    const delay = backoff.next()
    log(`PEER retry attempt=${backoff.failures} delay=${delay}`)
    // Deliberately NOT unref'd: while down, the retrying client is what
    // keeps this process alive (§9.3 — it waits, it does not respawn).
    setTimeout(openConnection, delay)
  })
  socket.on('error', (error) => {
    log(`PEER error ${error.message}`)
  })
}

openConnection()

function beginContributions() {
  if (sdkKeys.includes('telemetry')) {
    // SDK data-plane vocabulary: the peer replies to the SDK's own handshake.
    // (The cap reply happens in handleSdk once the SDK says hello.)
    emitSparks()
  }
}

function emitSparks() {
  let sent = 0
  const timer = setInterval(() => {
    if (phase !== 'announced') {
      return
    }
    if (sent >= sparkCount) {
      clearInterval(timer)
      return
    }
    sent += 1
    socket.send(JSON.stringify({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark', seq: sent },
    }))
    log(`PEER sent spark ${sent}`)
  }, sparkDelay)
  if (timer.unref) {
    timer.unref()
  }
  // With --idle-close the peer hangs up once sparks are done (used by the
  // disconnect-is-lifecycle scenario); otherwise it keeps the socket open.
  if (args['idle-close']) {
    const closer = setTimeout(() => socket.close(), sparkDelay * (sparkCount + 2))
    if (closer.unref) {
      closer.unref()
    }
  }
}

function handleSdk(key, msg) {
  if (key === 'telemetry' && msg?.t === 'hello') {
    socket.send(JSON.stringify({
      t: 'sdk',
      key: 'telemetry',
      msg: {
        t: 'cap',
        capabilities: ['spark', 'context'],
      },
    }))
    log('PEER replied telemetry cap')
  }
  if (key === 'chat') {
    // Chat-over-bridge echo (demonstrates a second SDK on the same session).
    log(`PEER chat echo ${JSON.stringify(msg)}`)
  }
}

function parseArgs(list) {
  const out = {}
  for (let i = 0; i < list.length; i += 1) {
    const token = list[i]
    if (!token.startsWith('--')) {
      continue
    }
    const key = token.slice(2)
    const next = list[i + 1]
    if (next === undefined || next.startsWith('--')) {
      out[key] = true
    }
    else {
      out[key] = next
      i += 1
    }
  }
  return out
}

process.on('SIGTERM', () => {
  log('PEER SIGTERM')
  shuttingDown = true
  socket.close()
  process.exit(0)
})

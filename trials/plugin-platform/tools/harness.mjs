// Shared scenario harness for the conformance suite and the demo runner.
// Every scenario gets its OWN copy of the fixtures under state/runs/<name>/:
// distinct file URLs defeat the ESM module cache between scenarios, and
// activity.log side-effect files never pollute checked-in fixtures.

import process from 'node:process'

import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createAuthSdk } from '../sdks/sdk-auth'
import { createChatSdk } from '../sdks/sdk-chat'
import { createTelemetrySdk } from '../sdks/sdk-telemetry'
import { createPlatform } from '../src/platform'
import { createBundledSource, createFilePolicyStore, createFsSource } from '../src/runtime-sources'
import { startWebSocketHub } from '../src/runtime-ws'

const trialRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

export async function createScenario(name, { policy = null, withHub = false, authTokens = ['valid-token'], initTimeoutMs = 400 } = {}) {
  const dir = join(trialRoot, 'state', 'runs', name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  const userDir = join(dir, 'user-plugins')
  const bundledDir = join(dir, 'bundled')
  cpSync(join(trialRoot, 'fixtures', 'user-plugins'), userDir, { recursive: true })
  cpSync(join(trialRoot, 'fixtures', 'bundled'), bundledDir, { recursive: true })
  if (policy) {
    writeFileSync(join(dir, 'policy.json'), JSON.stringify(policy, null, 2), 'utf-8')
  }

  const chat = createChatSdk()
  const telemetry = createTelemetrySdk()
  const auth = createAuthSdk({
    tokens: new Set(authTokens),
  })
  const platform = createPlatform({
    store: createFilePolicyStore(join(dir, 'policy.json')),
    authSdk: auth,
    initTimeoutMs,
  })
  platform.addSource(createFsSource({
    id: 'fs',
    dir: userDir,
    category: 'user',
    runtime: 'node',
  }))
  platform.addSource(createBundledSource({
    id: 'bundled',
    dir: bundledDir,
    category: 'bundled',
    runtime: 'node',
  }))
  await platform.registerSdkHook('chat', chat.hook)
  await platform.registerSdkHook('telemetry', telemetry.hook)

  let hub = null
  const connections = []
  if (withHub) {
    hub = startWebSocketHub({
      port: 0,
      onConnection: (conn) => {
        connections.push(conn)
        platform.attachPeer(conn)
      },
    })
    await hub.ready
  }

  const children = []

  function spawnPeer(flagArgs, label = 'peer', { url = hub?.url } = {}) {
    if (!url) {
      throw new Error('scenario has no hub and no explicit url')
    }
    const logFile = join(dir, 'peers', `${label}-${children.length}.log`)
    const child = spawn(process.execPath, [
      join(trialRoot, 'peers', 'bridge-peer.mjs'),
      '--url',
      url,
      '--log',
      logFile,
      ...flagArgs,
    ], { stdio: 'ignore' })
    children.push(child)
    child.label = label
    child.logFile = logFile
    return child
  }

  function peerLogLines(child) {
    return existsSync(child.logFile)
      ? readFileSync(child.logFile, 'utf-8').trim().split('\n').filter(Boolean)
      : []
  }

  function activity(folderName) {
    for (const base of [userDir, bundledDir]) {
      const file = join(base, folderName, 'activity.log')
      if (existsSync(file)) {
        return readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean)
      }
    }
    return []
  }

  function executedAny() {
    const hits = []
    for (const base of [userDir, bundledDir]) {
      for (const entry of readdirSync(base)) {
        if (existsSync(join(base, entry, 'activity.log'))) {
          hits.push(entry)
        }
      }
    }
    return hits
  }

  function policyRaw() {
    const file = join(dir, 'policy.json')
    return existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf-8'))
      : {
          enabled: [],
          disabled: [],
          boot: [],
          known: {},
        }
  }

  async function cleanup() {
    for (const child of children) {
      try {
        child.kill()
      }
      catch {
        /* already gone */
      }
    }
    if (hub) {
      await hub.close()
    }
  }

  function recordId(folderName) {
    return `fs:${join(userDir, folderName, 'manifest.json')}`
  }

  function entry(name) {
    return platform.view().find(item => item.name === name)
  }

  return {
    dir,
    userDir,
    bundledDir,
    platform,
    chat,
    telemetry,
    auth,
    hub,
    connections,
    spawnPeer,
    peerLogLines,
    activity,
    executedAny,
    policyRaw,
    cleanup,
    recordId,
    entry,
  }
}

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function until(predicate, { timeout = 6000, interval = 50, message = 'condition' } = {}) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeout) {
    if (predicate()) {
      return true
    }
    await wait(interval)
  }
  throw new Error(`until(${message}) timed out after ${timeout}ms`)
}

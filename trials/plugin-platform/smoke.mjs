import process from 'node:process'

import { spawn } from 'node:child_process'
// Smoke test: boot the trial platform end-to-end — bundled + user sources,
// policy persistence, a live in-process hand-off, and a REAL out-of-process
// peer over WebSocket. Run: node trials/plugin-platform/smoke.mjs
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createAuthSdk } from './sdks/sdk-auth'
import { createChatSdk } from './sdks/sdk-chat'
import { createTelemetrySdk } from './sdks/sdk-telemetry'
import { createPlatform } from './src/platform'
import { createBundledSource, createFilePolicyStore, createFsSource, ensurePluginDir } from './src/runtime-sources'
import { startWebSocketHub } from './src/runtime-ws'

async function main() {
  const root = dirname(fileURLToPath(import.meta.url))
  const state = join(root, 'state')
  rmSync(state, { recursive: true, force: true })

  const userDir = join(state, 'user-plugins')
  const bundledDir = join(state, 'bundled')
  cpSync(join(root, 'fixtures', 'user-plugins'), userDir, { recursive: true })
  cpSync(join(root, 'fixtures', 'bundled'), bundledDir, { recursive: true })
  ensurePluginDir(userDir)

  const chat = createChatSdk()
  const telemetry = createTelemetrySdk()
  const auth = createAuthSdk({
    tokens: new Set(['valid-token']),
  })

  const platform = createPlatform({
    store: createFilePolicyStore(join(state, 'policy.json')),
    authSdk: auth,
    initTimeoutMs: 400,
  })
  platform.addSource(createFsSource({
    id: 'fs',
    dir: userDir,
    category: 'user',
    runtime: 'node',
  }))
  platform.addSource(createBundledSource({ id: 'bundled', dir: bundledDir, runtime: 'node' }))
  await platform.registerSdkHook('chat', chat.hook)
  await platform.registerSdkHook('telemetry', telemetry.hook)

  const hub = startWebSocketHub({
    port: 0,
    onConnection: conn => platform.attachPeer(conn),
  })

  const boot = await platform.start()
  console.info('boot loadedAtBoot:', boot.loadedAtBoot)
  for (const entry of platform.view()) {
    console.info(' view:', entry.name, entry.category, entry.state, JSON.stringify(entry.sdkStatuses))
  }

  const greeterExecLog = join(userDir, 'greeter', 'activity.log')
  console.info('greeter executed at boot?', existsSync(greeterExecLog), '(must be false)')

  await platform.enable('greeter')
  await platform.load('greeter')
  console.info('chat send ->', chat.send('greeter', 'world'))

  await platform.setBootPreference('boot-oneshot')
  console.info('policy persisted:', JSON.parse(readFileSync(join(state, 'policy.json'), 'utf-8')).enabled)

  // Real out-of-process peer over WebSocket. A NEW bridge is disabled until the
  // user enables it (§7.1) — so first observe the live-but-unhanded session.
  const peerLog = join(state, 'peers', 'home.log')
  const child = spawn(process.execPath, [
    join(root, 'peers', 'bridge-peer.mjs'),
    '--url',
    hub.url,
    '--log',
    peerLog,
    '--name',
    'home-automation',
    '--sdk-keys',
    'telemetry',
    '--token',
    'valid-token',
    '--sparks',
    '400',
    '--spark-delay',
    '50',
  ], { stdio: 'ignore' })

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  await wait(1200)
  console.info('bridge before enable:', JSON.stringify(platform.view().find(e => e.name === 'home-automation')))

  await platform.enable('home-automation')
  await wait(800)
  console.info('telemetry sparks:', JSON.stringify(telemetry.sparks))
  console.info('bridge after enable:', JSON.stringify(platform.view().find(e => e.name === 'home-automation')))

  await platform.disable('home-automation')
  await wait(600)
  console.info('hub stats (peer kept sending, delivery blocked):', JSON.stringify(platform.bridgeStats('home-automation')))
  console.info('bridge after disable:', JSON.stringify(platform.view().find(e => e.name === 'home-automation')))

  child.kill()
  await wait(800)
  console.info('bridge after peer exit:', JSON.stringify(platform.view().find(e => e.name === 'home-automation')))
  await hub.close()
  console.info('transitions(home-automation):', JSON.stringify(platform.transitions('home-automation').map(t => `${t.from}->${t.to}`)))
  console.info('SMOKE_DONE')
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

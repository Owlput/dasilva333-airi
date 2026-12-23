// §8.3 — a developer-tools surface, mocked as a text console (this trial has
// no Vue app). It exposes exactly the four panels the contract names: the
// registry view (resolved paths + states), the session inspector, the
// capability matrix (SDK listings, §4.4 — all registry-derived), and the
// interactive controls, including the sanctioned Load override (§7.4).
//
// Run: node trials/plugin-platform/tools/devtools.mjs [--once]

import process from 'node:process'
import readline from 'node:readline'

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createAuthSdk } from '../sdks/sdk-auth'
import { createChatSdk } from '../sdks/sdk-chat'
import { createTelemetrySdk } from '../sdks/sdk-telemetry'
import { createPlatform } from '../src/platform'
import { createBundledSource, createFilePolicyStore, createFsSource } from '../src/runtime-sources'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const chat = createChatSdk()
const telemetry = createTelemetrySdk()
const auth = createAuthSdk({
  tokens: new Set(['valid-token']),
})
const platform = createPlatform({
  store: createFilePolicyStore(join(root, 'state', 'devtools-policy.json')),
  authSdk: auth,
  initTimeoutMs: 400,
})
platform.addSource(createFsSource({
  id: 'fs',
  dir: join(root, 'state', 'runs', 'devtools', 'user-plugins'),
  category: 'user',
  runtime: 'node',
}))
platform.addSource(createBundledSource({
  id: 'bundled',
  dir: join(root, 'state', 'runs', 'devtools', 'bundled'),
  runtime: 'node',
}))
async function render() {
  const lines = []
  lines.push('\n┌── registry (§5.6) ────────────────────────────────────────────────')
  for (const e of platform.view()) {
    const path = e.path ?? '(none)'
    lines.push(`│ ${pad(e.name, 17)}${pad(e.category, 9)}${pad(e.state, 13)}${pad(path, 30)}`)
    const sdk = Object.entries(e.sdkStatuses).map(([k, v]) => `${k}=${v}`).join(' ')
    if (sdk) {
      lines.push(`│     sdk: ${sdk}`)
    }
  }

  lines.push('├── sessions (§8.3 inspector) ──────────────────────────────────────')
  const sessions = platform.sessions()
  if (sessions.length === 0) {
    lines.push('│ (no live sessions)')
  }
  for (const s of sessions) {
    lines.push(`│ ${pad(s.sessionId, 40)}${pad(s.runtime, 14)}${pad(s.phase, 12)}mod=${s.moduleId}`)
  }

  lines.push('├── capability matrix (§4.4 SDK listings) ──────────────────────────')
  lines.push('│ chat:')
  for (const e of platform.view().filter(x => x.manifest?.sdkKeys?.includes('chat'))) {
    const [l] = chat.listing([e])
    lines.push(`│   ${pad(e.name, 17)}core=${pad(l.coreState, 13)}channelLive=${l.channelLive}`)
  }
  lines.push('│ telemetry:')
  for (const e of platform.view().filter(x => x.manifest?.sdkKeys?.includes('telemetry'))) {
    const [l] = telemetry.listing([e])
    lines.push(`│   ${pad(e.name, 17)}core=${pad(l.coreState, 13)}handshake=${pad(l.handshakePhase, 8)}sparks=${l.sparksReceived}`)
  }

  return lines.join('\n')
}

function pad(str, n) {
  const s = String(str)
  return s.length >= n
    ? s.slice(0, n)
    : s + ' '.repeat(n - s.length)
}

const help = `
┌── controls (§7.4 override / §7.2 live toggle / §8.3 reload) ───────
│ enable <name>      disable <name>
│ load <name>        ensure <name>      override <name>   (Load action)
│ reload <name> [reimport]              (hot re-hand-off / true byte refresh)
│ boot <name> on|off check-removal
│ chat <name> <text>
│ q                  quit
└───────────────────────────────────────────────────────────────────`

async function main() {
  const { cpSync, mkdirSync } = await import('node:fs')
  const userDir = join(root, 'state', 'runs', 'devtools', 'user-plugins')
  const bundledDir = join(root, 'state', 'runs', 'devtools', 'bundled')
  mkdirSync(userDir, { recursive: true })
  cpSync(join(root, 'fixtures', 'user-plugins'), userDir, { recursive: true })
  cpSync(join(root, 'fixtures', 'bundled'), bundledDir, { recursive: true })

  await platform.registerSdkHook('chat', chat.hook)
  await platform.registerSdkHook('telemetry', telemetry.hook)
  await platform.start()
  console.info(await render())

  if (process.argv.includes('--once')) {
    process.exit(0)
  }

  console.info(help)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  for await (const raw of rl) {
    const [cmd, ...rest] = raw.trim().split(/\s+/)
    try {
      switch (cmd) {
        case 'enable':
          await platform.enable(rest[0])
          break
        case 'disable':
          await platform.disable(rest[0])
          break
        case 'load':
          await platform.load(rest[0])
          break
        case 'ensure':
          await platform.ensureLoaded(rest[0])
          break
        case 'override':
          await platform.overrideLoad(rest[0])
          break
        case 'reload': {
          const result = await platform.reload(rest[0], { reimport: rest[1] === 'reimport' })
          console.info(`⟳ reload ${rest[0]} → ${result.mode}`)
          break
        }
        case 'boot':
          await platform[rest[1] === 'off'
            ? 'clearBootPreference'
            : 'setBootPreference'](rest[0])
          break
        case 'check-removal':
          console.info('removed:', await platform.checkSources())
          break
        case 'chat': {
          const text = rest.slice(1).join(' ')
          console.info('chat:', chat.send(rest[0], text))
          break
        }
        case 'q':
        case 'quit':
          rl.close()
          continue
        default:
          if (cmd) {
            console.info('unknown command')
          }
      }
    }
    catch (error) {
      console.info('✘', error.message)
    }
    console.info(await render())
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

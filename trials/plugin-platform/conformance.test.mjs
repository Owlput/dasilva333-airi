// §10.1 Conformance — Unit. One test per contract obligation, named by the
// section it pins. Run: node --test trials/plugin-platform/conformance.test.mjs
import assert from 'node:assert/strict'

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { after, describe, it } from 'vitest'

import { createAuthSdk } from './sdks/sdk-auth'
import { createChatSdk } from './sdks/sdk-chat'
import { createTelemetrySdk } from './sdks/sdk-telemetry'
import { createBackoffSchedule, nextBackoffDelay } from './src/backoff'
import { createPlatform } from './src/platform'
import { resolveEntrypointPath, validateAnnounce, validateManifest } from './src/protocol'
import { RegistryStates, SdkStatuses } from './src/registry'
import { createInMemoryPair, createMemoryPolicyStore, createWebManifestSource, runMockPeer } from './src/runtime-web'
import { startWebSocketHub } from './src/runtime-ws'
import { createScenario, until, wait } from './tools/harness'

const trialRoot = dirname(fileURLToPath(import.meta.url))
const CORE_FILES = [
  'protocol.mjs',
  'registry.mjs',
  'policy.mjs',
  'hooks.mjs',
  'host.mjs',
  'bridge.mjs',
  'platform.mjs',
  'runtime-web.mjs',
  'backoff.mjs',
]

describe('§4 protocol grammar', () => {
  it('accepts old manifests unchanged: description optional, entrypoints optional', () => {
    const result = validateManifest({
      apiVersion: 'v1',
      kind: 'manifest.plugin.airi.moeru.ai',
      name: 'old-style',
      version: '0.0.1',
      entrypoints: { default: 'entry.mjs' },
      sdkKeys: ['chat'],
    })
    assert.equal(result.ok, true, result.reasons?.join(';'))
  })

  it('rejects non-kebab names, non-semver versions, empty sdkKeys, unknown runtime keys', () => {
    const base = {
      apiVersion: 'v1',
      kind: 'manifest.plugin.airi.moeru.ai',
      name: 'ok-name',
      version: '1.0.0',
      sdkKeys: ['x'],
    }
    assert.equal(validateManifest({ ...base, name: 'Bad_Name' }).status, 'invalid')
    assert.equal(validateManifest({ ...base, version: '1.0' }).status, 'invalid')
    assert.equal(validateManifest({ ...base, sdkKeys: [] }).status, 'invalid')
    assert.equal(validateManifest({ ...base, sdkKeys: undefined }).status, 'invalid')
    assert.equal(validateManifest({
      ...base,
      entrypoints: { deno: 'x.ts' },
    }).status, 'invalid')
    assert.equal(validateManifest({ ...base, entrypoints: undefined }).ok, true) // entrypoints map shape only when present
  })

  it('unknown apiVersion is incompatible, still listed when identity is readable (§4.2)', () => {
    const result = validateManifest({
      apiVersion: 'v2',
      kind: 'manifest.plugin.airi.moeru.ai',
      name: 'future',
      version: '1.0.0',
      sdkKeys: ['chat'],
    })
    assert.equal(result.status, 'incompatible')
    assert.equal(result.listed, true)
  })

  it('announce carries the same identity grammar; entrypoints are ignored for bridges (§9.2)', () => {
    const ok = validateAnnounce({
      apiVersion: 'v1',
      kind: 'manifest.plugin.airi.moeru.ai',
      name: 'peer-one',
      version: '2.1.0',
      sdkKeys: ['telemetry'],
    })
    assert.equal(ok.ok, true)
    const bad = validateAnnounce({
      apiVersion: 'v9',
      kind: 'manifest.plugin.airi.moeru.ai',
      name: 'peer',
      version: '1.0.0',
      sdkKeys: ['telemetry'],
    })
    assert.equal(bad.status, 'incompatible')
    const withEntry = validateAnnounce({
      apiVersion: 'v1',
      kind: 'manifest.plugin.airi.moeru.ai',
      name: 'peer',
      version: '1.0.0',
      sdkKeys: ['t'],
      entrypoints: { web: 'x.js' },
    })
    assert.equal(withEntry.ok, true)
  })

  it('entrypoint resolution prefers the exact runtime then default (§4.1)', () => {
    const manifest = {
      entrypoints: { default: 'a.mjs', node: 'b.mjs' },
    }
    assert.equal(resolveEntrypointPath(manifest, 'node'), 'b.mjs')
    assert.equal(resolveEntrypointPath(manifest, 'web'), 'a.mjs')
    assert.equal(resolveEntrypointPath({ entrypoints: {} }, 'web'), null)
  })
})

describe('§5/§7 in-process core', () => {
  it('discovery does not execute plugin code (§5.2)', async () => {
    const s = await createScenario('discovery-no-exec')
    try {
      await s.platform.start()
      assert.deepEqual(s.executedAny(), [], 'discovery must read manifests only')
    }
    finally {
      await s.cleanup()
    }
  })

  it('policy sits ahead of the bytes: disabled never loads (§5.2, §7.1)', async () => {
    const s = await createScenario('policy-gate')
    try {
      await s.platform.start()
      await assert.rejects(() => s.platform.load('greeter'), /disabled/)
      assert.deepEqual(s.activity('greeter'), [])
      await s.platform.enable('greeter')
      await s.platform.load('greeter')
      assert.match(s.activity('greeter').join('\n'), /EXEC greeter/)
      assert.equal(s.chat.send('greeter', 'hi'), 'hello hi')
    }
    finally {
      await s.cleanup()
    }
  })

  it('zero module bytes at boot by default; boot opt-in excepted (§5.4, §10.3)', async () => {
    const s = await createScenario('boot-bytes', {
      policy: {
        enabled: ['boot-oneshot', 'greeter'],
        disabled: [],
        boot: ['boot-oneshot'],
        known: {},
      },
    })
    try {
      const boot = await s.platform.start()
      assert.deepEqual(boot.loadedAtBoot, ['boot-oneshot'])
      // greeter is enabled (permission) but never ran — no surface asked (§5.4).
      assert.deepEqual(s.activity('greeter'), [])
      assert.equal(s.entry('greeter').state, RegistryStates.Enabled)
      assert.match(s.activity('boot-oneshot').join('\n'), /EXEC boot-oneshot/)
    }
    finally {
      await s.cleanup()
    }
  })

  it('bundled ships enabled, user plugins disabled by default (§7.1)', async () => {
    const s = await createScenario('category-defaults')
    try {
      await s.platform.start()
      assert.equal(s.entry('kit-alpha').state, RegistryStates.Enabled)
      assert.equal(s.entry('greeter').state, RegistryStates.Disabled)
    }
    finally {
      await s.cleanup()
    }
  })

  it('hand-off reaches every declared, registered SDK with the RAW namespace (§5.2)', async () => {
    const s = await createScenario('handoff-routing')
    try {
      await s.platform.start()
      await s.platform.load('kit-alpha') // bundled: enabled by default, no enable needed
      const nsChat = s.chat.handoffs.get('kit-alpha')[0]
      const nsTelemetry = s.telemetry.handoffs.get('kit-alpha')[0]
      assert.equal(typeof nsChat.registerChat, 'function') // raw module namespace, not a re-shaped object
      assert.ok(nsChat === nsTelemetry, 'both SDKs receive the same module namespace')
      assert.equal(s.entry('kit-alpha').sdkStatuses.chat, SdkStatuses.HandedOff)
      assert.equal(s.entry('kit-alpha').sdkStatuses.telemetry, SdkStatuses.HandedOff)
    }
    finally {
      await s.cleanup()
    }
  })

  it('declared key with no registered hook: unfulfilled-SDK, partial hand-off proceeds (§4.2, §5.2)', async () => {
    const s = await createScenario('unfulfilled')
    try {
      await s.platform.start()
      await s.platform.enable('partial-keys')
      await s.platform.load('partial-keys')
      const view = s.entry('partial-keys')
      assert.equal(view.state, RegistryStates.Loaded)
      assert.equal(view.sdkStatuses.chat, SdkStatuses.HandedOff)
      assert.equal(view.sdkStatuses.unobtainium, SdkStatuses.Unfulfilled)
      assert.equal(s.chat.send('partial-keys', 'yo'), 'yo') // chat half operates on partial coverage
    }
    finally {
      await s.cleanup()
    }
  })

  it('incompatible-version listing: enablement AND override never load bytes (§4.2, §7.4)', async () => {
    const s = await createScenario('incompatible')
    try {
      await s.platform.start()
      const listed = s.entry('bad-version')
      assert.equal(listed.state, RegistryStates.Incompatible)
      await s.platform.enable('bad-version') // enablement cannot override
      await assert.rejects(() => s.platform.load('bad-version'), /incompatible/)
      await assert.rejects(() => s.platform.overrideLoad('bad-version'), /incompatible/)
      assert.deepEqual(s.activity('bad-version'), [])
      assert.equal(s.entry('bad-version').state, RegistryStates.Incompatible)
    }
    finally {
      await s.cleanup()
    }
  })

  it('invalid manifest (empty sdkKeys): listed, never dropped, never loaded (§4.2)', async () => {
    const s = await createScenario('invalid-keys')
    try {
      await s.platform.start()
      const listed = s.entry('empty-keys')
      assert.ok(listed, 'must still be LISTED')
      assert.equal(listed.validation.status, 'invalid')
      await assert.rejects(() => s.platform.load('empty-keys'))
      assert.deepEqual(s.activity('empty-keys'), [])
    }
    finally {
      await s.cleanup()
    }
  })

  it('duplicate SDK-hook key: wiring fault disables declaring plugins, persisted enablement untouched (§5.2, §7.5)', async () => {
    const s = await createScenario('wiring-fault')
    try {
      await s.platform.start()
      await s.platform.enable('greeter')
      await s.platform.load('greeter')
      assert.equal(s.entry('greeter').state, RegistryStates.Loaded)

      const collision = {
        key: 'chat',
        onHandoffInProcess: async () => {},
      }
      const result = await s.platform.registerSdkHook('chat', collision)
      assert.equal(result.collided, true)

      // Every plugin declaring `chat` is disabled, no partial hand-off.
      assert.equal(s.entry('greeter').state, RegistryStates.Faulted)
      assert.equal(s.entry('greeter').faultKind, 'wiring')
      assert.equal(s.entry('kit-alpha').state, RegistryStates.Faulted)
      await assert.rejects(() => s.platform.load('greeter'), /Wiring fault/)
      assert.throws(() => s.chat.send('greeter', 'x'), /no live hand-off/)

      // Persisted enablement is NEVER mutated by a wiring fault (§7.5).
      assert.ok(s.policyRaw().enabled.includes('greeter'))

      // Fixing the wiring clears the fault; no user re-enable required.
      s.platform.unregisterSdkHook('chat', collision)
      assert.equal(s.entry('greeter').state, RegistryStates.Enabled)
      await s.platform.load('greeter')
      assert.equal(s.entry('greeter').state, RegistryStates.Loaded)
    }
    finally {
      await s.cleanup()
    }
  })

  it('conflict: both listed, neither auto-loads, override never bypasses (§4.5, §7.4)', async () => {
    const s = await createScenario('conflict-basic')
    try {
      await s.platform.start()
      const conflicts = s.platform.view().filter(e => e.name === 'dup-plugin')
      assert.equal(conflicts.length, 2)
      assert.ok(conflicts.every(e => e.state === RegistryStates.Conflict))
      await assert.rejects(() => s.platform.load('dup-plugin'), /conflict/)
      await assert.rejects(() => s.platform.overrideLoad('dup-plugin'), /conflict/)
      assert.deepEqual(s.activity('dup-one'), [])
      assert.deepEqual(s.activity('dup-two'), [])
    }
    finally {
      await s.cleanup()
    }
  })

  it('conflict resolution via enablement: incumbent keeps running; the other wins after disable→enable (§4.5)', async () => {
    const s = await createScenario('conflict-incumbent')
    try {
      // dup-two starts hidden: only one record exists.
      rmSync(join(s.userDir, 'dup-two'), { recursive: true, force: true })
      await s.platform.start()
      await s.platform.enable('dup-plugin', {
        recordId: s.recordId('dup-one'),
      })
      await s.platform.load('dup-plugin')
      assert.equal(s.entry('dup-plugin').state, RegistryStates.Loaded)
      assert.equal(s.chat.send('dup-plugin', 'x'), 'A:x')

      // Conflicting newcomer appears + rescan: incumbent keeps running,
      // newcomer stays disabled and marked conflict.
      mkdirSync(join(s.userDir, 'dup-two'), { recursive: true })
      writeFileSync(join(s.userDir, 'dup-two', 'manifest.json'), JSON.stringify({
        apiVersion: 'v1',
        kind: 'manifest.plugin.airi.moeru.ai',
        name: 'dup-plugin',
        version: '2.0.0',
        entrypoints: { default: 'entry.mjs' },
        sdkKeys: ['chat'],
      }))
      writeFileSync(join(s.userDir, 'dup-two', 'entry.mjs'), `export function registerChat(){ return { send: t => \`B:\${t}\` } }\n`)
      await s.platform.discover()
      const records = s.platform.view().filter(e => e.name === 'dup-plugin')
      assert.equal(records.find(e => e.path.includes('dup-one')).state, RegistryStates.Loaded)
      assert.equal(records.find(e => e.path.includes('dup-two')).state, RegistryStates.Conflict)

      // Resolution is the enablement list: disable incumbent, enable the other.
      await s.platform.disable('dup-plugin')
      await s.platform.enable('dup-plugin', { recordId: records.find(e => e.path.includes('dup-two')).recordId })
      await s.platform.load('dup-plugin')
      assert.equal(s.chat.send('dup-plugin', 'x'), 'B:x')
    }
    finally {
      await s.cleanup()
    }
  })

  it('crash => faulted (runtime), enablement untouched, no crash-loop retry (§7.5)', async () => {
    const s = await createScenario('crash-fault')
    try {
      await s.platform.start()
      await s.platform.enable('boomer')
      await assert.rejects(() => s.platform.load('boomer'), /exploded/)
      const view = s.entry('boomer')
      assert.equal(view.state, RegistryStates.Faulted)
      assert.equal(view.faultKind, 'runtime')
      assert.ok(s.policyRaw().enabled.includes('boomer'), 'fault never mutates persisted enablement')
      // Faulted retries only on explicit ask (§5.6): a surface asking must not
      // trigger an automatic crash-loop load.
      assert.equal(await s.platform.ensureLoaded('boomer'), null)
    }
    finally {
      await s.cleanup()
    }
  })

  it('sDK hand-off timeout => per-SDK status only; plugin loads; host stays alive (§7.5 partial)', async () => {
    const s = await createScenario('handoff-timeout')
    try {
      await s.platform.start()
      await s.platform.enable('hanger')
      await s.platform.load('hanger') // import succeeds; chat handshake times out inside the SDK guard
      assert.equal(s.entry('hanger').state, RegistryStates.Loaded)
      assert.equal(s.entry('hanger').sdkStatuses.chat, SdkStatuses.Failed)
      // Successful platform behavior continues for other plugins.
      await s.platform.enable('greeter')
      await s.platform.load('greeter')
      assert.equal(s.chat.send('greeter', 'ok'), 'hello ok')
    }
    finally {
      await s.cleanup()
    }
  })

  it('live disable => SDK disposal; re-enable re-hands the SAME cached namespace, name identity (§7.2)', async () => {
    const s = await createScenario('live-toggle')
    try {
      await s.platform.start()
      await s.platform.enable('greeter')
      await s.platform.load('greeter')
      const firstNamespace = s.chat.handoffs.get('greeter')[0]
      await s.chat.send('greeter', 'one')

      await s.platform.disable('greeter')
      // After disable, no SDK call may reach the plugin (§7.2 one-way).
      assert.throws(() => s.chat.send('greeter', 'blocked'), /no live hand-off/)

      // Re-enable: same plugin identity (manifest name), no re-import.
      await s.platform.enable('greeter')
      const secondNamespace = s.chat.handoffs.get('greeter')[1]
      assert.equal(firstNamespace, secondNamespace, 're-enable must re-hand the SAME cached module namespace')
      assert.equal(s.activity('greeter').filter(line => line.startsWith('EXEC')).length, 1)
      assert.match(s.activity('greeter').join('\n'), /HANDSHAKE greeter attempt-2/)
      assert.equal(s.chat.send('greeter', 'two'), 'hello two')
    }
    finally {
      await s.cleanup()
    }
  })

  it('§6 law 4 — heavy chains run behind per-SDK activation, never at hand-off', async () => {
    const s = await createScenario('activation-law')
    try {
      await s.platform.start()
      // disabled → never: no hand-off, so the heavy column stays zero.
      assert.throws(() => s.chat.send('greeter', 'x'), /no live hand-off/)
      assert.deepEqual(s.chat.heavyStats('greeter'), { workers: 0, assetBytes: 0 })

      // Enabled + first ask: bytes and hand-off happen — but NOTHING heavy.
      await s.platform.enable('greeter')
      await s.platform.ensureLoaded('greeter')
      assert.equal(s.entry('greeter').state, RegistryStates.Loaded)
      assert.deepEqual(s.chat.heavyStats('greeter'), { workers: 0, assetBytes: 0 }, 'hand-off is not activation (§6 law 4)')

      // First real use activates; repeats do not re-spawn (first resolve).
      s.chat.send('greeter', 'ping')
      assert.deepEqual(s.chat.heavyStats('greeter'), { workers: 1, assetBytes: 4096 })
      s.chat.send('greeter', 'pong')
      assert.equal(s.chat.heavyStats('greeter').workers, 1)

      // Disable tears the chain down; re-enable re-hands but activation is
      // still the boundary — enablement enforcement at THIS seam is what
      // saves bandwidth (§6 law 4, §7.2).
      await s.platform.disable('greeter')
      assert.deepEqual(s.chat.heavyStats('greeter'), { workers: 0, assetBytes: 0 })
      await s.platform.enable('greeter')
      assert.deepEqual(s.chat.heavyStats('greeter'), { workers: 0, assetBytes: 0 })
      s.chat.send('greeter', 'again')
      assert.equal(s.chat.heavyStats('greeter').workers, 1)
    }
    finally {
      await s.cleanup()
    }
  })

  it('§8.3 reload: hot keeps namespace AND byte identity; reimport re-executes; SDKs see the reason', async () => {
    const s = await createScenario('devtools-reload')
    try {
      await s.platform.start()
      await s.platform.load('kit-alpha')
      const execCount = () => s.activity('kit-alpha').filter(line => line.startsWith('EXEC')).length
      assert.equal(execCount(), 1)
      const first = s.chat.handoffs.get('kit-alpha').at(-1)
      s.chat.send('kit-alpha', 'warm') // heavy chain up, pre-reload

      // Reload applies to LIVE sessions only (§8.3): the disabled greeter refuses.
      await assert.rejects(() => s.platform.reload('greeter'), /live session/)

      const policyBefore = JSON.stringify(s.policyRaw())

      // Hot refresh: the platform re-runs its half; the SDK decides semantics.
      const hot = await s.platform.reload('kit-alpha')
      assert.equal(hot.mode, 'hot')
      assert.equal(s.chat.handoffs.get('kit-alpha').at(-1), first, 'hot reload re-hands the SAME cached namespace')
      assert.equal(execCount(), 1, 'hot reload fetches no bytes')
      assert.ok(s.chat.activity.some(a => a.name === 'kit-alpha' && a.line === 'chat-sdk reload refresh'), 'SDKs get reason=reload')
      assert.ok(!s.chat.activity.some(a => a.name === 'kit-alpha' && a.line === 'chat-sdk disposed'), 'reload is not a disable')
      assert.deepEqual(s.chat.heavyStats('kit-alpha'), { workers: 1, assetBytes: 4096 }, 'SDK-side warm refresh survives')
      assert.equal(s.telemetry.phase.get('kit-alpha'), 'ready')
      assert.equal(s.telemetry.refreshMode.get('kit-alpha'), 'hot', 'refresh semantics are the plugin/SDK pair\'s, declared through SDK vocabulary')
      assert.equal(s.entry('kit-alpha').state, RegistryStates.Loaded)

      // True byte refresh: cache busted, the entry EXECUTES again (§8.3).
      const cold = await s.platform.reload('kit-alpha', { reimport: true })
      assert.equal(cold.mode, 'reimport')
      assert.equal(execCount(), 2, 'reimport reload re-executes the entry bytes')
      assert.notEqual(s.chat.handoffs.get('kit-alpha').at(-1), first, 'fresh module namespace after cache bust')
      assert.equal(s.entry('kit-alpha').state, RegistryStates.Loaded)

      // Reload is the platform re-running its half — never a policy mutation.
      assert.equal(JSON.stringify(s.policyRaw()), policyBefore)
    }
    finally {
      await s.cleanup()
    }
  })

  it('developer override loads a disabled plugin, both categories; never conflict (§7.4)', async () => {
    const s = await createScenario('override')
    try {
      await s.platform.start()
      await s.platform.overrideLoad('greeter')
      assert.equal(s.entry('greeter').state, RegistryStates.Loaded)
      assert.equal(s.policyRaw().enabled.includes('greeter'), false, 'override does not fake enablement')
      await assert.rejects(() => s.platform.overrideLoad('dup-plugin'), /conflict/)
    }
    finally {
      await s.cleanup()
    }
  })

  it('on-demand rescan picks up new folders without restart (§5.3, §8.1)', async () => {
    const s = await createScenario('rescan')
    try {
      await s.platform.start()
      assert.equal(s.entry('fresh-plugin'), undefined)

      mkdirSync(join(s.userDir, 'fresh-plugin'), { recursive: true })
      writeFileSync(join(s.userDir, 'fresh-plugin', 'manifest.json'), JSON.stringify({
        apiVersion: 'v1',
        kind: 'manifest.plugin.airi.moeru.ai',
        name: 'fresh-plugin',
        version: '1.0.0',
        entrypoints: { default: 'entry.mjs' },
        sdkKeys: ['chat'],
      }))
      writeFileSync(join(s.userDir, 'fresh-plugin', 'entry.mjs'), `export function registerChat(){ return { send: t => \`fresh:\${t}\` } }\n`)

      // A rescan demand discovers it; enablement + ask loads it. No restart.
      await s.platform.discover()
      assert.equal(s.entry('fresh-plugin').state, RegistryStates.Disabled, 'user category defaults disabled')
      await s.platform.enable('fresh-plugin')
      await s.platform.load('fresh-plugin')
      assert.equal(s.entry('fresh-plugin').state, RegistryStates.Loaded)
      assert.equal(s.chat.send('fresh-plugin', 'x'), 'fresh:x')
    }
    finally {
      await s.cleanup()
    }
  })

  it('terminal removal fault: entry discarded, SDKs notified; reappearance is fresh discovery with category defaults (§7.2, §7.5)', async () => {
    const s = await createScenario('removal')
    try {
      await s.platform.start()
      await s.platform.enable('vanishing')
      await s.platform.load('vanishing')
      assert.equal(s.entry('vanishing').state, RegistryStates.Loaded)

      rmSync(join(s.userDir, 'vanishing', 'manifest.json'))
      const removed = await s.platform.checkSources()
      assert.deepEqual(removed, ['vanishing'])
      const faulted = s.entry('vanishing')
      assert.equal(faulted.state, RegistryStates.Faulted)
      assert.equal(faulted.faultKind, 'terminal')
      assert.throws(() => s.chat.send('vanishing', 'x'), /no live hand-off/)
      assert.equal(s.policyRaw().enabled.includes('vanishing'), false, 'persisted entry is discarded (§7.2)')

      // Reappearance + rescan: fresh discovery, category defaults (user => disabled).
      writeFileSync(join(s.userDir, 'vanishing', 'manifest.json'), JSON.stringify({
        apiVersion: 'v1',
        kind: 'manifest.plugin.airi.moeru.ai',
        name: 'vanishing',
        version: '1.0.1',
        entrypoints: { default: 'entry.mjs' },
        sdkKeys: ['chat'],
      }))
      writeFileSync(join(s.userDir, 'vanishing', 'entry.mjs'), readFileSync(join(trialRoot, 'fixtures', 'user-plugins', 'vanishing', 'entry.mjs'), 'utf-8'))
      await s.platform.discover()
      const fresh = s.entry('vanishing')
      assert.equal(fresh.state, RegistryStates.Disabled, 'fresh discovery applies category defaults')
    }
    finally {
      await s.cleanup()
    }
  })

  it('registry transitions are observable by SDKs and apps, one published model (§5.6)', async () => {
    const s = await createScenario('observable')
    try {
      const events = []
      s.platform.subscribe(event => events.push(event))
      await s.platform.start()
      await s.platform.enable('greeter')
      await s.platform.load('greeter')
      await s.platform.disable('greeter')
      const greeterTransitions = events
        .filter(event => event.type === 'transition' && event.name === 'greeter')
        .map(event => `${event.from}->${event.to}`)
      assert.deepEqual(greeterTransitions, [
        'discovered->disabled',
        'disabled->enabled',
        'enabled->loaded',
        'loaded->disabled',
      ])
      assert.ok(events.every(event => 'recordId' in event && 'category' in event))
    }
    finally {
      await s.cleanup()
    }
  })
})

describe('§9 bridges over a real WebSocket endpoint', () => {
  it('auth gate: a bad token never establishes a session, never announces (§9.1, §9.2)', async () => {
    const s = await createScenario('bridge-auth', {
      withHub: true,
      authTokens: ['valid-token'],
    })
    try {
      await s.platform.start()
      const child = s.spawnPeer([
        '--token',
        'wrong-token',
        '--name',
        'ghost-bridge',
      ], 'auth-fail')
      await until(() => s.peerLogLines(child).some(line => line.includes('AUTH_FAIL') || line.includes('auth:fail')), { message: 'auth fail logged' })
      assert.equal(s.auth.attempts.length, 1)
      assert.equal(s.auth.attempts[0].accepted, false)
      assert.equal(s.platform.view().find(e => e.name === 'ghost-bridge'), undefined, 'no session, no record')
      assert.equal(s.auth.establishedCount, 0)
    }
    finally {
      await s.cleanup()
    }
  })

  it('new bridge defaults disabled: live session, no hand-off, nothing delivered (§7.1, §9.2 step 3)', async () => {
    const s = await createScenario('bridge-default', { withHub: true })
    try {
      await s.platform.start()
      s.spawnPeer([
        '--name',
        'home-automation',
        '--sdk-keys',
        'telemetry',
        '--sparks',
        '50',
        '--spark-delay',
        '50',
      ], 'home')
      await until(() => s.entry('home-automation')?.state === RegistryStates.Connected, { message: 'connected' })
      await wait(500)
      assert.equal(s.entry('home-automation').state, RegistryStates.Connected, 'connected but NOT handed off')
      assert.deepEqual(s.telemetry.sparksFor('home-automation'), [], 'hub delivers nothing from a disabled peer')
      const stats = s.platform.bridgeStats('home-automation')
      assert.ok(stats.blockedAfterDisable > 0, 'frames arrived at the hub and were gated')
    }
    finally {
      await s.cleanup()
    }
  })

  it('enablement of a connected peer hands off the LIVE session; delivery flows; disable blocks; re-enable re-hands the SAME session (§7.2, §9.2)', async () => {
    const s = await createScenario('bridge-toggle', { withHub: true })
    try {
      await s.platform.start()
      s.spawnPeer([
        '--name',
        'home-automation',
        '--sdk-keys',
        'telemetry',
        '--sparks',
        '500',
        '--spark-delay',
        '40',
      ], 'home')
      await until(() => s.entry('home-automation')?.state === RegistryStates.Connected, { message: 'connected' })

      await s.platform.enable('home-automation')
      assert.equal(s.entry('home-automation').state, RegistryStates.HandedOff)
      assert.deepEqual(s.entry('home-automation').sdkStatuses.telemetry, SdkStatuses.HandedOff)
      await until(() => s.telemetry.sparksFor('home-automation').length >= 3, { message: 'sparks flowing' })
      const firstSession = s.telemetry.handoffs.get('home-automation')[0]

      await s.platform.disable('home-automation')
      assert.equal(s.entry('home-automation').state, RegistryStates.Disabled)
      await wait(300) // peer keeps sending — provably invisible to the SDK
      const frozen = s.telemetry.sparksFor('home-automation').length
      await wait(400)
      assert.equal(s.telemetry.sparksFor('home-automation').length, frozen, 'no delivery from a disabled peer')
      const stats = s.platform.bridgeStats('home-automation')
      assert.ok(stats.blockedAfterDisable > 0)

      await s.platform.enable('home-automation')
      const secondSession = s.telemetry.handoffs.get('home-automation')[1]
      assert.equal(firstSession, secondSession, 're-enable re-hands the same live session (§7.2)')
      await until(() => s.telemetry.sparksFor('home-automation').length > frozen, { message: 'sparks resumed' })
    }
    finally {
      await s.cleanup()
    }
  })

  it('announce validation mirrors §4.2 statuses; taken names rejected at announce (§4.5, §9.2)', async () => {
    const s = await createScenario('bridge-announce', { withHub: true })
    try {
      await s.platform.start()
      await s.platform.enable('greeter')
      await s.platform.load('greeter')

      // Unknown apiVersion: rejected, listed as incompatible.
      const rogue = s.spawnPeer([
        '--name',
        'rogue-bridge',
        '--api-version',
        'v2',
        '--sdk-keys',
        'telemetry',
      ], 'rogue')
      await until(() => s.platform.view().some(e => e.name === 'rogue-bridge' && e.state === RegistryStates.Incompatible), { message: 'rogue listed incompatible' })
      assert.ok(s.peerLogLines(rogue).some(line => line.includes('announce:fail') || line.includes('ANNOUNCE_FAIL')))

      // Empty sdkKeys: invalid, listed.
      const hollow = s.spawnPeer([
        '--name',
        'hollow-bridge',
        '--empty',
        '--sdk-keys',
        'telemetry',
      ], 'hollow')
      await until(() => s.platform.view().some(e => e.name === 'hollow-bridge'), { message: 'hollow listed' })
      assert.equal(s.platform.view().find(e => e.name === 'hollow-bridge').validation.status, 'invalid')
      void hollow

      // Taken name: rejected at announce, listed as conflict; incumbent keeps running.
      const squatter = s.spawnPeer([
        '--name',
        'greeter',
        '--sdk-keys',
        'telemetry',
      ], 'squatter')
      await until(() => s.platform.view().some(e => e.category === 'bridge' && e.name === 'greeter' && e.state === RegistryStates.Conflict), { message: 'squatter conflict listed' })
      assert.equal(s.entry('greeter').state, RegistryStates.Loaded, 'loaded incumbent keeps running')
      void squatter
    }
    finally {
      await s.cleanup()
    }
  })

  it('declared-but-unregistered SDK keys on a bridge are recorded unfulfilled (§4.2, §5.2)', async () => {
    const s = await createScenario('bridge-unfulfilled', { withHub: true })
    try {
      await s.platform.start()
      await s.platform.enable('odd-bridge')
      const child = s.spawnPeer([
        '--name',
        'odd-bridge',
        '--sdk-keys',
        'telemetry,unobtainium',
        '--sparks',
        '20',
        '--spark-delay',
        '50',
      ], 'odd')
      await until(() => s.entry('odd-bridge')?.state === RegistryStates.HandedOff, { message: 'handed off (enabled => at connect)' })
      const view = s.entry('odd-bridge')
      assert.equal(view.sdkStatuses.telemetry, SdkStatuses.HandedOff)
      assert.equal(view.sdkStatuses.unobtainium, SdkStatuses.Unfulfilled)
      // The platform told the plugin what went unfulfilled (§4.2: it is the
      // plugin's choice to operate with partial coverage).
      await until(() => s.peerLogLines(child).some(line => line.includes('unfulfilled=unobtainium')), { message: 'unfulfilled reported to peer' })
    }
    finally {
      await s.cleanup()
    }
  })

  it('peer disconnect is normal lifecycle: no fault, enablement retained, reconnect re-hands (§7.2, §7.5)', async () => {
    const s = await createScenario('bridge-disconnect', { withHub: true })
    try {
      await s.platform.start()
      await s.platform.enable('home-automation')
      const first = s.spawnPeer([
        '--name',
        'home-automation',
        '--sdk-keys',
        'telemetry',
        '--sparks',
        '3',
        '--spark-delay',
        '40',
        '--idle-close',
      ], 'home')
      await until(() => [RegistryStates.HandedOff, RegistryStates.Disconnected].includes(s.entry('home-automation')?.state), { message: 'first session completed or closed' })
      await until(() => s.entry('home-automation')?.state === RegistryStates.Disconnected, { timeout: 8000, message: 'peer closed socket' })
      void first

      assert.notEqual(s.entry('home-automation').state, RegistryStates.Faulted, 'disconnect is not a fault')
      assert.ok(s.policyRaw().enabled.includes('home-automation'), 'enablement persists across disconnect')

      const second = s.spawnPeer([
        '--name',
        'home-automation',
        '--sdk-keys',
        'telemetry',
        '--sparks',
        '200',
        '--spark-delay',
        '40',
      ], 'home')
      await until(() => s.entry('home-automation')?.state === RegistryStates.HandedOff, { message: 'reconnected handed off' })
      const states = s.platform.transitions('home-automation').map(t => `${t.from}->${t.to}`)
      assert.ok(states.includes('disconnected->connected') && states.includes('connected->handed-off'), `unexpected trail: ${states.join(' ')}`)
      void second
    }
    finally {
      await s.cleanup()
    }
  })

  it('developer override hands off a disabled connected bridge for debugging (§7.4)', async () => {
    const s = await createScenario('bridge-override', { withHub: true })
    try {
      await s.platform.start()
      s.spawnPeer([
        '--name',
        'lab-bridge',
        '--sdk-keys',
        'telemetry',
        '--sparks',
        '200',
        '--spark-delay',
        '40',
      ], 'lab')
      await until(() => s.entry('lab-bridge')?.state === RegistryStates.Connected, { message: 'connected' })
      const handedOff = s.platform.overrideBridgeHandoff('lab-bridge')
      assert.ok(handedOff)
      await until(() => s.telemetry.sparksFor('lab-bridge').length > 0, { message: 'override delivery flows' })
      assert.equal(s.policyRaw().enabled.includes('lab-bridge'), false, 'override never writes enablement')
    }
    finally {
      await s.cleanup()
    }
  })

  it('§9.3 client hygiene — reconnect grows exponentially; the client is never recreated', async () => {
    // The schedule itself: growth, cap, and reset-on-success.
    assert.equal(nextBackoffDelay(1, { baseMs: 40 }), 40)
    assert.equal(nextBackoffDelay(3, { baseMs: 40 }), 160)
    assert.equal(nextBackoffDelay(12, { baseMs: 40, maxMs: 500 }), 500)
    const schedule = createBackoffSchedule({ baseMs: 40, maxMs: 1000 })
    assert.equal(schedule.next(), 40)
    assert.equal(schedule.next(), 80)
    schedule.reset()
    assert.equal(schedule.next(), 40)

    // A REAL peer across a hub outage: one process end-to-end (§9.3 —
    // clients wait with backoff; they are not recreated in a loop).
    const s = await createScenario('bridge-backoff')
    const conns = []
    let hub = startWebSocketHub({
      port: 0,
      onConnection: (conn) => {
        conns.push(conn)
        s.platform.attachPeer(conn)
      },
    })
    await hub.ready
    const port = hub.port
    let child = null
    try {
      await s.platform.start()
      child = s.spawnPeer(
        [
          '--name',
          'home-automation',
          '--sparks',
          '0',
          '--reconnect',
          '--backoff-base',
          '150',
          '--max-reconnects',
          '6',
        ],
        'backoff',
        { url: hub.url },
      )
      await until(() => s.entry('home-automation')?.state === RegistryStates.Connected, { message: 'first connect' })

      // Outage: drop the live socket, THEN stop listening — ws v8 defers
      // the underlying server close until every upgraded client is gone, so
      // close() with a live peer would hang. Base delay 150ms leaves the
      // server comfortably closed before the first retry dials a dead port.
      for (const conn of conns.splice(0)) {
        conn.close()
      }
      await hub.close()
      await until(() => s.peerLogLines(child).filter(line => line.includes('PEER retry')).length >= 3, { timeout: 8000, message: 'three growing retries' })
      const retries = s.peerLogLines(child)
        .filter(line => line.includes('PEER retry'))
        .slice(0, 3)
        .map(line => ({
          attempt: Number(/attempt=(\d+)/.exec(line)[1]),
          delay: Number(/delay=(\d+)/.exec(line)[1]),
        }))
      assert.deepEqual(retries.map(r => r.delay), [150, 300, 600], 'exponential backoff (§9.3)')
      assert.deepEqual(retries.map(r => r.attempt), [1, 2, 3])

      // Recovery on the SAME port: the counter resets, so the next outage
      // starts from the base delay again.
      hub = startWebSocketHub({
        port,
        onConnection: (conn) => {
          conns.push(conn)
          s.platform.attachPeer(conn)
        },
      })
      await hub.ready
      await until(() => s.entry('home-automation')?.state === RegistryStates.Connected, { timeout: 8000, message: 'reconnected after hub recovery' })
      for (const conn of conns.splice(0)) {
        conn.close()
      }
      await hub.close()
      await until(() => {
        const lines = s.peerLogLines(child).filter(line => line.includes('PEER retry'))
        return lines.length > 3 && /attempt=1 delay=150/.test(lines.at(-1))
      }, { timeout: 8000, message: 'post-recovery retry resets to base' })

      child.kill()
      const lines = s.peerLogLines(child)
      assert.equal(lines.filter(line => line.startsWith('PEER start pid=')).length, 1, 'ONE client process across outages (§9.3)')
      assert.ok(lines.filter(line => line.startsWith('PEER open ts=')).length >= 2, 'reconnected on the same identity')
    }
    finally {
      for (const conn of conns.splice(0)) {
        try {
          conn.close()
        }
        catch {
          /* already gone */
        }
      }
      await hub.close().catch(() => {})
      await s.cleanup()
    }
  })
})

describe('§5.5/§2.3 web runtime flavor & transport agnosticism', () => {
  it('same core boots on the web entry: manifests only, ZERO bytes at boot (§5.5, §10.3)', async () => {
    const namespace = {
      registerChat: () => ({
        send: t => `web ${t}`,
      }),
    }
    const source = createWebManifestSource({
      plugins: [
        {
          manifest: {
            apiVersion: 'v1',
            kind: 'manifest.plugin.airi.moeru.ai',
            name: 'web-greeter',
            version: '1.0.0',
            sdkKeys: ['chat'],
          },
          namespace,
        },
      ],
    })
    const store = createMemoryPolicyStore({
      enabled: ['web-greeter'],
      disabled: [],
      boot: [],
      known: {},
    })
    const chat = createChatSdk()
    const platform = createPlatform({ store })
    platform.addSource(source)
    await platform.registerSdkHook('chat', chat.hook)

    const boot = await platform.start()
    assert.deepEqual(boot.loadedAtBoot, [])
    assert.equal(source.loadsFor('web-greeter'), 0, 'enabled + no boot opt-in => NO bytes fetched at boot (§5.4)')

    // A surface asks -> module-granularity law: the enabled module arrives in
    // full (§6) and hands off raw.
    await platform.ensureLoaded('web-greeter')
    assert.equal(source.loadsFor('web-greeter'), 1)
    assert.equal(chat.handoffs.get('web-greeter')[0], namespace)
    assert.equal(chat.send('web-greeter', 'hi'), 'web hi')
  })

  it('boot opt-in works on the web entry too (§5.4, §7.1)', async () => {
    const namespace = {
      registerChat: () => ({
        send: t => t,
      }),
    }
    const source = createWebManifestSource({
      plugins: [
        {
          manifest: {
            apiVersion: 'v1',
            kind: 'manifest.plugin.airi.moeru.ai',
            name: 'web-booter',
            version: '1.0.0',
            sdkKeys: ['chat'],
          },
          namespace,
        },
      ],
    })
    const store = createMemoryPolicyStore({
      enabled: ['web-booter'],
      disabled: [],
      boot: ['web-booter'],
      known: {},
    })
    const chat = createChatSdk()
    const platform = createPlatform({ store })
    platform.addSource(source)
    await platform.registerSdkHook('chat', chat.hook)
    const boot = await platform.start()
    assert.deepEqual(boot.loadedAtBoot, ['web-booter'])
    assert.equal(source.loadsFor('web-booter'), 1)
  })

  it('a bridge over an IN-MEMORY link runs the identical hub protocol (§2.3 transport agnosticism)', async () => {
    const auth = createAuthSdk({
      tokens: new Set(['tok-lamp']),
    })
    const telemetry = createTelemetrySdk()
    const platform = createPlatform({
      store: createMemoryPolicyStore(),
      authSdk: auth,
    })
    await platform.registerSdkHook('telemetry', telemetry.hook)
    await platform.start()

    const { host, peer } = createInMemoryPair()
    platform.attachPeer(host)
    let seq = 0
    const mock = runMockPeer(peer, {
      token: 'tok-lamp',
      manifest: {
        apiVersion: 'v1',
        kind: 'manifest.plugin.airi.moeru.ai',
        name: 'lamp-daemon',
        version: '0.2.0',
        sdkKeys: ['telemetry'],
      },
      heartbeatMs: 25,
      heartbeat: () => ({ topic: 'spark', seq: (seq += 1) }),
      onSdk: (key, msg, reply) => {
        if (msg?.t === 'hello') {
          reply({
            t: 'cap',
            capabilities: ['spark'],
          })
        }
      },
    })
    void mock

    // Disabled by default: connected, never handed off, delivery blocked.
    await until(() => platform.view().find(e => e.name === 'lamp-daemon')?.state === RegistryStates.Connected, { message: 'connected over memory link' })
    await wait(200)
    assert.deepEqual(telemetry.sparksFor('lamp-daemon'), [], 'same enablement gate over a non-WebSocket transport')

    await platform.enable('lamp-daemon')
    await until(() => telemetry.sparksFor('lamp-daemon').length >= 2, { message: 'sparks over memory link' })
    assert.equal(platform.view().find(e => e.name === 'lamp-daemon').state, RegistryStates.HandedOff)

    // §4.4: SDK listings derive from the core registry — no parallel truth.
    const view = platform.view()
    const [row] = telemetry.listing(view.filter(e => e.name === 'lamp-daemon'))
    assert.equal(row.coreState, view.find(e => e.name === 'lamp-daemon').state)

    // Disable cuts delivery; the socket may stay open (§7.2).
    await platform.disable('lamp-daemon')
    const frozen = telemetry.sparksFor('lamp-daemon').length
    await wait(150)
    assert.equal(telemetry.sparksFor('lamp-daemon').length, frozen)
    assert.ok(platform.bridgeStats('lamp-daemon').blockedAfterDisable > 0)

    // Close = disconnected, not faulted (§7.2).
    peer.close()
    await until(() => platform.view().find(e => e.name === 'lamp-daemon')?.state === RegistryStates.Disconnected, { message: 'disconnected on link close' })
  })

  it('§8.3 surfaces: sessions carry ids/phases/module ids for both categories', async () => {
    const s = await createScenario('devtools', { withHub: true })
    try {
      await s.platform.start()
      await s.platform.enable('greeter')
      await s.platform.load('greeter')
      const child = s.spawnPeer([
        '--name',
        'home-automation',
        '--sdk-keys',
        'telemetry',
        '--sparks',
        '100',
        '--spark-delay',
        '50',
      ], 'home')
      await until(() => s.entry('home-automation')?.state === RegistryStates.Connected, { message: 'connected' })
      await s.platform.enable('home-automation')

      const sessions = s.platform.sessions()
      const inProcess = sessions.find(item => item.name === 'greeter')
      const bridge = sessions.find(item => item.name === 'home-automation')
      assert.equal(inProcess.runtime, 'in-process')
      assert.equal(inProcess.phase, RegistryStates.Loaded)
      assert.ok(inProcess.moduleId.includes('greeter'))
      assert.equal(bridge.runtime, 'out-of-process')
      assert.equal(bridge.phase, RegistryStates.HandedOff)
      assert.equal(bridge.sdkStatuses.telemetry, SdkStatuses.HandedOff)
      void child
    }
    finally {
      await s.cleanup()
    }
  })
})

describe('§3/§5.5 structural laws of the core', () => {
  it('core modules carry no node: imports and no plugin/SDK vocabulary (§5.5, §3)', () => {
    const banned = [
      'greeter',
      'home-automation',
      'kit-alpha',
      'boomer',
      'unobtainium',
      'registerChat',
      'exportTelemetry',
      'spark:notify',
      'chat',
      'telemetry',
    ]
    for (const file of CORE_FILES) {
      const source = readFileSync(join(trialRoot, 'src', file), 'utf-8')
      const code = source.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      assert.equal(/\bfrom\s+['"]node:/.test(code), false, `${file} must not import node: APIs (§5.5)`)
      for (const word of banned) {
        // Comment-stripped check: the core must not NAME any SDK vocabulary
        // or plugin package outside §-citations in comments.
        assert.equal(code.includes(`'${word}'`) || code.includes(`"${word}"`), false, `${file} names "${word}" in code (§3)`)
      }
    }
  })

  it('the web entry could run core untouched: core imports are pure ESM specifiers', () => {
    // Every non-relative import in the core is zero — the platform-agnostic
    // rule means a bundler never sees a Node specifier from these files.
    for (const file of CORE_FILES) {
      const source = readFileSync(join(trialRoot, 'src', file), 'utf-8')
      const specifiers = [
        ...source.matchAll(/from\s+['"]([^'"]+)['"]/g),
      ].map(match => match[1])
      for (const specifier of specifiers) {
        assert.ok(specifier.startsWith('.') || specifier.startsWith('node:'), `${file}: unexpected bare specifier "${specifier}"`)
        assert.ok(!specifier.startsWith('node:'), `${file}: node: specifier violates §5.5`)
      }
    }
  })
})

after(() => {
  // Leave no scenario state behind except policy stores under state/runs.
  const runs = join(trialRoot, 'state', 'runs')
  if (existsSync(runs)) {
    for (const name of readdirSync(runs)) {
      void name
    }
  }
})

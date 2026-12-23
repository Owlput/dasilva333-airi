// The end-to-end narrative demo — `node trials/plugin-platform/run-trial.mjs`.
// Walks one live platform through the whole contract and prints what the core
// sees at each step. The machine-checked version of every claim here lives in
// conformance.test.mjs (§10.1).

import process from 'node:process'

import { RegistryStates } from './src/registry'
import { createScenario, until, wait } from './tools/harness'

function table(rows) {
  for (const row of rows) {
    console.info(`   ${String(row.name).padEnd(17)} ${String(row.category).padEnd(9)} ${String(row.state).padEnd(13)} ${Object.entries(row.sdkStatuses).map(([k, v]) => `${k}:${v}`).join(' ') || '-'}`)
  }
}
let failures = 0
function expect(label, ok) {
  console.info(`   ${ok ? '✔' : '✘ FAIL'} ${label}`)
  if (!ok) {
    failures += 1
  }
}

async function main() {
  const s = await createScenario('demo', {
    withHub: true,
    policy: {
      enabled: ['boot-oneshot'],
      disabled: [],
      boot: ['boot-oneshot'],
      known: {},
    },
  })
  let child = null

  try {
    console.info('\n═══ 1. boot: manifests fetched, ZERO plugin bytes loaded (§5.4) ═══')
    const boot = await s.platform.start()
    expect(`loadedAtBoot = [${boot.loadedAtBoot}] (only the boot opt-in)`, boot.loadedAtBoot.length === 1 && boot.loadedAtBoot[0] === 'boot-oneshot')
    expect('nothing else executed', !s.executedAny().includes('greeter'))
    expect('bundled ships enabled, bytes still lazy (§7.1)', s.entry('kit-alpha').state === RegistryStates.Enabled)
    table(s.platform.view().filter(e => !['bridge-listed', 'hub'].includes(e.sourceId)).slice(0, 11))

    console.info('\n═══ 2. in-process demand load + live toggle (§5.2, §7.2) ═══')
    await s.platform.enable('greeter')
    await s.platform.load('greeter')
    expect('chat SDK hand-off: raw ESM namespace', s.chat.handoffs.get('greeter')[0] !== undefined)
    expect(`chat.send -> "${s.chat.send('greeter', 'airi')}"`, s.chat.send('greeter', 'airi') === 'hello airi')
    const ns = s.chat.handoffs.get('greeter')[0]
    await s.platform.disable('greeter')
    let blocked = false
    try {
      s.chat.send('greeter', 'ghost')
    }
    catch {
      blocked = true
    }
    expect('after disable no SDK call reaches the plugin (§7.2)', blocked)
    await s.platform.enable('greeter')
    expect('re-enable re-hands the SAME cached namespace (§7.2)', s.chat.handoffs.get('greeter')[1] === ns)

    console.info('\n═══ 3. out-of-process bridge over the live WebSocket hub (§9) ═══')
    child = s.spawnPeer([
      '--name',
      'home-automation',
      '--sdk-keys',
      'telemetry',
      '--token',
      'valid-token',
      '--sparks',
      '100000',
      '--spark-delay',
      '60',
    ], 'demo')
    await until(() => s.entry('home-automation')?.state === RegistryStates.Connected, { message: 'connected' })
    expect('new peer: connected but NOT handed off (disabled default, §7.1)', s.entry('home-automation').state === RegistryStates.Connected)
    await wait(400)
    expect('hub delivers nothing from a disabled peer (§7.2)', s.telemetry.sparksFor('home-automation').length === 0)
    await s.platform.enable('home-automation')
    expect('enablement is an independent gate: enabled => handed-off at once (§9.2 step 3)', s.entry('home-automation').state === RegistryStates.HandedOff)
    await until(() => s.telemetry.sparksFor('home-automation').length > 2, { message: 'sparks' })
    console.info(`   telemetry SDK received ${s.telemetry.sparksFor('home-automation').length} sparks over the session (payloads opaque to core, §3)`)
    await s.platform.disable('home-automation')
    const frozen = s.telemetry.sparksFor('home-automation').length
    await wait(400)
    const stats = s.platform.bridgeStats('home-automation')
    expect(`disable cuts delivery externally: peer sent ${stats.fromPeer}, hub blocked ${stats.blockedAfterDisable} (§7.2)`, s.telemetry.sparksFor('home-automation').length === frozen)
    await s.platform.enable('home-automation')
    expect('re-enable re-hands the SAME live session (§7.2)', s.telemetry.handoffs.get('home-automation')[1] === s.telemetry.handoffs.get('home-automation')[0])
    child.kill()
    await until(() => s.entry('home-automation')?.state === RegistryStates.Disconnected, { message: 'disconnected' })
    expect('peer drop = normal lifecycle, enablement retained (§7.2, §7.5)', s.policyRaw().enabled.includes('home-automation'))
    child = null

    console.info('\n═══ 4. faults are contained, listing is honest (§4.2, §7.5) ═══')
    await s.platform.enable('boomer')
    await s.platform.load('boomer').catch(() => {})
    expect('crashed plugin = faulted(runtime); host alive', s.entry('boomer').state === RegistryStates.Faulted)
    expect('persisted enablement untouched by the fault (§7.5)', s.policyRaw().enabled.includes('boomer'))
    const badVersion = s.entry('bad-version')
    expect('unknown apiVersion = incompatible, LISTED not dropped (§4.2)', badVersion.state === RegistryStates.Incompatible)
    await expect0(async () => {
      try {
        await s.platform.overrideLoad('bad-version')
        return false
      }
      catch {
        return true
      }
    }, 'developer override cannot revive version rejection (§7.4)')
    const dups = s.platform.view().filter(e => e.name === 'dup-plugin')
    expect('name conflict: both listed, neither loads (§4.5)', dups.length === 2 && dups.every(e => e.state === RegistryStates.Conflict))

    console.info('\n═══ final registry view ═══')
    table(s.platform.view())
    console.info(`\n${failures === 0
      ? 'TRIAL PASSED'
      : `TRIAL FAILURES: ${failures}`} — ${s.platform.transitions().length} registry transitions observed, one published state model (§5.6)`)
  }
  finally {
    if (child) {
      child.kill()
    }
    await s.cleanup()
    process.exitCode = failures === 0
      ? 0
      : 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

async function expect0(fn, label) {
  expect(label, await fn())
}

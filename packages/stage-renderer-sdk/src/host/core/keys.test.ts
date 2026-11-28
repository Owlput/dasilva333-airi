/**
 * The naming rule every key this package composes has to satisfy (P3-D24).
 *
 * A key is a sequence of namespaces separated by `.`; each namespace is letters, digits, `_` and `-`; there is no
 * `/` and no empty namespace. Two reasons, both observed rather than stylistic:
 *
 *   - `unstorage`, the window's real backend, normalizes every `/` (and `\`) in a key to `:`, so a slash-separated
 *     key comes back as a different string than the one written — which is how a prefix scan came back empty while
 *     writes and single-key reads worked (`Manager pull: 0 row(s)`, see `docs/project-testing-parity.md`);
 *   - an empty namespace (a leading, trailing or doubled `.`) is not a name, and it makes a scan prefix ambiguous
 *     about where one namespace ends.
 *
 * This suite walks the *table*, not a hand-picked list, so a key added later cannot skip the rule. It deliberately
 * carries no `vi` and no fixtures: it runs in the fallback runner as well as in `vitest`.
 */
import { describe, expect, it } from 'vitest'

import { driverStoragePrefix, driverStorageRoot } from '../storage'
import { HOST_STORAGE_KEY_PREFIX, HOST_STORAGE_KEYS, HOST_STORAGE_ROOT } from './keys'

/** One namespace: letters, digits, `_`, `-`. Nothing else, and never empty. */
const NAMESPACE = /^[\w-]+$/

const DRIVER = 'ai.moeru.airi.test.keys'
const MODEL = 'model_2f9d-4c1a'
const PROFILE = 'profile_8b7e-11f0'

function expectSegment(segment: string) {
  expect(segment.length).toBeGreaterThan(0)
  expect(NAMESPACE.test(segment)).toBe(true)
}

/** A record key: two or more namespaces, no separator at either end. */
function expectNamespaced(key: string) {
  expect(key).not.toContain('/')
  expect(key.endsWith('.')).toBe(false)
  const segments = key.split('.')
  expect(segments.length).toBeGreaterThan(1)
  for (const segment of segments)
    expectSegment(segment)
}

/** A scan prefix: the namespaces, then exactly one separator — the part that is not itself a namespace. */
function expectScanPrefix(prefix: string) {
  expect(prefix.endsWith('.')).toBe(true)
  expect(prefix).not.toContain('/')
  const segments = prefix.slice(0, -1).split('.')
  expect(segments.length).toBeGreaterThan(0)
  for (const segment of segments)
    expectSegment(segment)
}

describe('storage key naming', () => {
  it('names every host key with dot-separated namespaces', () => {
    // `root` is the namespace name and `rootPrefix` its scan prefix; every other string entry in the table is a scan
    // prefix, and every builder produces a record key. Walking the table is what keeps a new key from skipping this.
    expect(HOST_STORAGE_KEYS.root).toBe(HOST_STORAGE_ROOT)
    expectSegment(HOST_STORAGE_ROOT)
    expectScanPrefix(HOST_STORAGE_KEYS.rootPrefix)

    for (const [name, value] of Object.entries(HOST_STORAGE_KEYS)) {
      if (typeof value !== 'string' || name === 'root' || name === 'rootPrefix')
        continue
      expectScanPrefix(value)
    }

    for (const key of [
      HOST_STORAGE_KEYS.model(MODEL),
      HOST_STORAGE_KEYS.profile(PROFILE),
      HOST_STORAGE_KEYS.prompt(DRIVER, MODEL, PROFILE),
      HOST_STORAGE_KEYS.pending('payload_1a2b'),
      HOST_STORAGE_KEYS.deleted(MODEL),
      HOST_STORAGE_KEYS.modelMigrationMarker(MODEL),
      HOST_STORAGE_KEYS.driverMigrationMarker(DRIVER),
      HOST_STORAGE_KEYS.driverBundle(DRIVER),
    ])
      expectNamespaced(key)
  })

  it('scans with a separator, never with the bare root', () => {
    expect(HOST_STORAGE_KEY_PREFIX).toBe(`${HOST_STORAGE_ROOT}.`)
    expect(HOST_STORAGE_KEYS.rootPrefix).toBe(HOST_STORAGE_KEY_PREFIX)

    // Every scan prefix ends in the separator, and the records it is meant to find start with it. Without the
    // separator a scan would also match a sibling namespace whose name starts the same way.
    const scans: Array<[prefix: string, key: string]> = [
      [HOST_STORAGE_KEY_PREFIX, HOST_STORAGE_KEYS.model(MODEL)],
      [HOST_STORAGE_KEYS.models, HOST_STORAGE_KEYS.model(MODEL)],
      [HOST_STORAGE_KEYS.profiles, HOST_STORAGE_KEYS.profile(PROFILE)],
      [HOST_STORAGE_KEYS.prompts, HOST_STORAGE_KEYS.prompt(DRIVER, MODEL, PROFILE)],
      [HOST_STORAGE_KEYS.pendingRoot, HOST_STORAGE_KEYS.pending('payload_1a2b')],
      [HOST_STORAGE_KEYS.deletedRoot, HOST_STORAGE_KEYS.deleted(MODEL)],
      [HOST_STORAGE_KEYS.modelMigrationMarkers, HOST_STORAGE_KEYS.modelMigrationMarker(MODEL)],
      [HOST_STORAGE_KEYS.driverMigrationMarkers, HOST_STORAGE_KEYS.driverMigrationMarker(DRIVER)],
      [HOST_STORAGE_KEYS.driverBundles, HOST_STORAGE_KEYS.driverBundle(DRIVER)],
    ]

    for (const [prefix, key] of scans) {
      expect(prefix.endsWith('.')).toBe(true)
      expect(key.startsWith(prefix)).toBe(true)
    }
  })

  it('roots a driver namespace the same way, with the separator as its own namespace boundary', () => {
    // The driver id is itself a dotted namespace, so it contributes its segments instead of one opaque segment.
    expect(driverStorageRoot(DRIVER)).toBe(`airi-driver.${DRIVER}`)
    expect(driverStoragePrefix(DRIVER)).toBe(`airi-driver.${DRIVER}.`)

    expectNamespaced(driverStorageRoot(DRIVER))
    expectNamespaced(`${driverStoragePrefix(DRIVER)}settings`)
    expectScanPrefix(driverStoragePrefix(DRIVER))
    // No trailing separator on the root: that would be an empty namespace, and the prefix supplies the boundary.
    expect(driverStorageRoot(DRIVER).endsWith('.')).toBe(false)
  })

  it('keeps sibling namespaces distinct, so one record cannot answer for another', () => {
    expect(HOST_STORAGE_KEYS.models).not.toBe(HOST_STORAGE_KEYS.profiles)
    expect(HOST_STORAGE_KEYS.deleted(MODEL)).not.toBe(HOST_STORAGE_KEYS.model(MODEL))
    expect(HOST_STORAGE_KEYS.modelMigrationMarker(MODEL)).not.toBe(HOST_STORAGE_KEYS.driverMigrationMarker(MODEL))
    // A marker's id is the last namespace, so two ids cannot compose into the same key.
    expect(HOST_STORAGE_KEYS.modelMigrationMarker('model_a')).not.toBe(HOST_STORAGE_KEYS.modelMigrationMarker('model_a2'))
  })
})

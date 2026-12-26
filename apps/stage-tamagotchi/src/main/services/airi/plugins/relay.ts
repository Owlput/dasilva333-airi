/**
 * The relay snapshot (handover plan §6.2.3): what the renderer's paired platform
 * instance needs to mirror the canonical one — manifests, the authoritative
 * enablement (D2), and the app-owned transport address for bytes (§5.5). No
 * Electron here: this is pure projection over the platform view, so the web lane
 * and the suites exercise the exact production shape.
 */

import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import type { PluginRelayEntry } from '../../../../shared/eventa'

import { Buffer } from 'node:buffer'
import { dirname, isAbsolute } from 'node:path'

import { resolveEntrypointPath } from '@proj-airi/plugin-sdk/plugin-host'

/**
 * §5.5: the constant host keeps the record token in the PATH, where case and
 *  punctuation survive; a standard scheme lowercases hosts, which would corrupt
 *  a recordKey placed there.
 */
export const RELAY_SCHEME_BASE = 'airi-plugin://local'

export function serveTokenFor(recordKey: string): string {
  return Buffer.from(recordKey, 'utf8').toString('base64url')
}

export function decodeServeToken(token: string): string {
  return Buffer.from(token, 'base64url').toString('utf8')
}

/**
 * Only in-process records carrying a parsed manifest relay. Grammar-invalid
 * records stay visible on the canonical instance (devtools), never in the
 * mirror — the renderer would only re-derive the same invalid verdict.
 */
export function toRelayEntries(
  platform: PluginPlatform,
  urlFor: (token: string, relPath: string) => string = (token, relPath) => `${RELAY_SCHEME_BASE}/${token}/${relPath}`,
  localesByAddress: Readonly<Record<string, Record<string, unknown>>> = {},
): PluginRelayEntry[] {
  const entries: PluginRelayEntry[] = []
  for (const record of platform.view()) {
    if (record.category === 'bridge' || record.state === 'invalid' || record.faultKind === 'terminal' || record.manifest === null || record.manifest === undefined) {
      // §4.2: grammar-invalid stays canonical, never mirrors. §7.2: a terminal
      // removal-fault is DISCARDED state — mirroring it would mask the
      // disappearance the renderer must itself fault on.
      continue
    }
    const entry = resolveEntrypointPath(record.manifest, 'electron-renderer')
    // §5.1: no resolvable bytes is relayed as a visible, load-faulting record.
    // `..` segments are deliberately NOT normalized away here — the scheme
    // resolver rejects them; a silently rewritten entry point would mask that.
    const relPath = entry && record.path && !isAbsolute(entry)
      ? entry.split('/').filter(segment => segment !== '' && segment !== '.').join('/')
      : null
    const token = serveTokenFor(record.recordKey)
    entries.push({
      recordKey: record.recordKey,
      address: record.address,
      manifest: record.manifest as Record<string, unknown>,
      // D2: main's policy is the truth the mirror copies.
      enabled: platform.policy.isAllowed(record.address, record.category),
      importUrl: relPath
        ? urlFor(token, relPath)
        : null,
      serveToken: token,
      ...(localesByAddress[record.address] ? { locales: localesByAddress[record.address] } : {}),
    })
    // Absolute entry points never relay: the scheme is an allowlist confined to
    // plugin roots (§5.5), and an absolute path escapes it by construction.
  }
  return entries
}

/**
 * The plugin root registered by the last scan, per serve token — the scheme
 *  handler's allowlist input (§5.5 rule 2).
 */
export function relayRoots(platform: PluginPlatform): Map<string, string> {
  const roots = new Map<string, string>()
  for (const record of platform.view()) {
    if (record.category === 'bridge' || !record.path) {
      continue
    }
    roots.set(serveTokenFor(record.recordKey), dirname(record.path))
  }
  return roots
}

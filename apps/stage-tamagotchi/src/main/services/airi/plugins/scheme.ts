/**
 * Electron plumbing for the `airi-plugin://` transport (§5.5). Every security rule
 * lives in scheme-resolve.ts (and is tested there); this file is registration and
 * byte-streaming only — "Electron then adds only the transport, with the same source
 * implementation behind a different base URL."
 */

import { readFile } from 'node:fs/promises'

import { protocol } from 'electron'

import { PLUGIN_SCHEME, resolvePluginRequest } from './scheme-resolve'

export function registerPluginSchemePrivileges(): void {
  // §5.5 rule 1: MUST run before app is ready. `standard` gives real URL semantics so
  // multi-chunk ESM relative imports resolve against the module URL; `corsEnabled`
  // matters because the dev-server page origin (http://localhost) imports from this
  // scheme the same way it would from http: module fetches are CORS fetches.
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PLUGIN_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ])
}

export function attachPluginSchemeHandler(roots: () => Map<string, string>): void {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    const target = await resolvePluginRequest(request.url, roots)
    if (!target.ok) {
      // §5.5 rule 2: unknown shapes answer 404 with a reason, never a guess.
      return new Response(`${target.reason} (${PLUGIN_SCHEME} allowlist)\n`, {
        status: target.status,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    }
    // §5.5 rule 3: stream the real bytes, never synthesize; module MIME is mandatory
    // (browsers refuse to import() a mis-typed script). Containment stays the
    // resolver's job — imported modules are ordinary renderer page scripts (§5.5
    // rule 4), no Node, no preload, no widened surface.
    const bytes = await readFile(target.filePath)
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': target.mime,
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': '*',
      },
    })
  })
}

import type { PluginService } from '../services/plugins'
import type { HonoEnv } from '../types/hono'

import { Hono } from 'hono'

/**
 * Static plugin tree endpoints (handover plan P5): a discovery listing plus
 * artifact bytes for the web lane's served source. Read-only and unauthenticated
 * by design — this serves what the platform will validate again at discovery
 * (§4.2), it never executes and never accepts writes.
 */
export function createPluginRoutes(pluginService: PluginService) {
  return new Hono<HonoEnv>()
    .get('/', async c => c.json({ plugins: await pluginService.list() }))

    .get('/:slug/*', async (c) => {
      // This Hono version does not expose the wildcard tail as a `*` param
      // (verified empirically), so it is derived positionally against the
      // matched route pattern — correct under any mount prefix.
      const pattern = c.req.routePath.split('/')
      const tail = c.req.path.split('/').slice(pattern.indexOf('*'))
      const bytes = await pluginService.artifact(c.req.param('slug'), tail.join('/'))
      if (!bytes) {
        return c.notFound()
      }

      // text/javascript is load-bearing, not cosmetic: import() sniffs the MIME
      // and refuses to execute anything served otherwise (E2E-2b's wrong-MIME
      // rule, from the serving side this time).
      return c.body(new Uint8Array(bytes), 200, {
        'Cache-Control': 'no-cache',
        'Content-Type': 'text/javascript; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      })
    })
}

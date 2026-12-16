import { PGlite } from '@electric-sql/pglite'
import { migrate } from '@proj-airi/drizzle-orm-browser-migrator/pg'
import { migrations } from '@proj-airi/server-schema'
import { drizzle } from 'drizzle-orm/pglite'

import * as fullSchema from '../schemas'

export type Database = any

// NOTICE: embedded PGlite (Postgres compiled to WASM, in-process) is the only
// storage backend. The external-Postgres path (pg + drizzle-orm/node-postgres)
// was dropped because every shipped DSN — the tracked example .env and the
// delivery guide both use `@db:5432` — hit the old heuristic's PGlite branch,
// so the compose `db` container was started and health-checked but never
// connected; the vchord image it pinned belonged to the abandoned pgvector plan.
export function createDrizzle() {
  console.info('[Database] Using local embedded PGlite database (no Postgres server required)')
  const client = new PGlite()
  const db = drizzle(client, { schema: fullSchema })
  return {
    db,
    pool: {
      end: async () => {
        await client.close()
      },
    },
  }
}

export function migrateDatabase(db: Database) {
  return migrate(db, migrations)
}

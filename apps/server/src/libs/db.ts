import type { PgliteDatabase } from 'drizzle-orm/pglite'

import type * as fullSchemaTypes from '../schemas'

import { PGlite } from '@electric-sql/pglite'
import { migrate } from '@proj-airi/drizzle-orm-browser-migrator/pg'
import { migrations } from '@proj-airi/server-schema'
import { drizzle } from 'drizzle-orm/pglite'

import * as fullSchema from '../schemas'

export type Database = PgliteDatabase<typeof fullSchemaTypes>

// NOTICE: embedded PGlite is the only storage backend. External Postgres was
// removed: shipped DSNs use `@db:5432`, which made the compose container health
// check succeed without ever connecting to it.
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

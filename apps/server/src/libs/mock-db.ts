import type { Database } from './db'

import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { vi } from 'vitest'

/**
 * Create a mock database for testing purposes.
 *
 * @see https://github.com/drizzle-team/drizzle-orm/issues/4205#issuecomment-2747745901
 */
export async function mockDB(schema: Record<string, unknown>): Promise<Database> {
  // Hack: dynamic require to bypass ESM/CJS issues with drizzle-kit in Vitest
  const { createRequire } = await vi.importActual<typeof import('node:module')>('node:module')
  const require = createRequire(import.meta.url)
  const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api')

  const client = new PGlite()

  // Create Drizzle instance without running full migrations
  const db = drizzle(client, { schema }) as Database

  // Sync the in-memory DB with the provided schema definition
  const { apply } = await pushSchema(schema, db as Parameters<typeof pushSchema>[1])
  await apply()

  return db
}

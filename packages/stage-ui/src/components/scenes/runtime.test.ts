import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('stage host runtime isolation', () => {
  it('keeps stage mount independent from the experimental DuckDB runtime', () => {
    const source = readFileSync(new URL('./ControlStripHost.vue', import.meta.url), 'utf8')

    expect(source).not.toContain('@proj-airi/drizzle-duckdb-wasm')
    expect(source).not.toContain('getImportUrlBundles')
    expect(source).not.toContain('memory_test')
    expect(source).toMatch(/if\s*\(isElectron\.value\)\s*state\.value\s*=\s*['"]mounted['"]/)
  })
})

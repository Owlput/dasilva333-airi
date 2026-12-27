import { describe, expect, it } from 'vitest'

import { createRuntimeWorkerImportScript, isAiriPluginModuleWorker } from './runtime-worker'

describe('airi-plugin worker URL adapter', () => {
  it('wraps only airi-plugin module workers', () => {
    expect(isAiriPluginModuleWorker('airi-plugin://local/token/assets/worker.js', { type: 'module' })).toBe(true)
    expect(isAiriPluginModuleWorker('airi-plugin://local/token/assets/worker.js', { type: 'classic' })).toBe(false)
    expect(isAiriPluginModuleWorker('http://localhost:5173/assets/worker.js', { type: 'module' })).toBe(false)
  })

  it('builds a same-origin module import without altering the plugin URL', () => {
    const url = 'airi-plugin://local/token/assets/worker.js'
    expect(createRuntimeWorkerImportScript(url)).toBe(`import ${JSON.stringify(url)};`)
  })
})

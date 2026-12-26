// NOTICE: collection workers run in Tinypool behind JSDOM (no localStorage), while
// globalThis.BroadcastChannel is Node's native implementation. Module-scope
// localStorage calls and raw BroadcastChannel uses crash collection: missing storage
// with TypeError, and cross-realm posts with ERR_INVALID_ARG_TYPE. Stub both before
// story setup imports the UI package.
const g = globalThis as any

const memoryStorage = (() => {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => (store.has(key)
      ? store.get(key)!
      : null),
    setItem: (key: string, value: string) => { store.set(key, String(value)) },
    removeItem: (key: string) => { store.delete(key) },
    clear: () => { store.clear() },
  }
})()
if (typeof g.localStorage === 'undefined')
  g.localStorage = memoryStorage
if (typeof g.sessionStorage === 'undefined')
  g.sessionStorage = memoryStorage

class NoopBroadcastChannel {
  name: string
  onmessage: ((event: any) => void) | null = null
  constructor(name: string) {
    this.name = name
  }

  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  close() {}
}
g.BroadcastChannel = NoopBroadcastChannel

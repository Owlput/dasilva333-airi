// Setup file for stage-ui vitest unit test execution
import { startMultimodalRuntimeHost } from '@proj-airi/multimodal-sdk/plugin-host'

import { STAGE_UI_TEST_MULTIMODAL_RUNTIME_RECORDS } from './vitest.multimodal-plugin-records'

if (typeof window === 'undefined') {
  (globalThis as unknown).window = globalThis
}

// Window EventTarget methods for Node.js test environment
const eventTarget = new EventTarget()
if (!globalThis.window.addEventListener) {
  globalThis.window.addEventListener = eventTarget.addEventListener.bind(eventTarget)
}
if (!globalThis.window.removeEventListener) {
  globalThis.window.removeEventListener = eventTarget.removeEventListener.bind(eventTarget)
}
if (!globalThis.window.dispatchEvent) {
  globalThis.window.dispatchEvent = eventTarget.dispatchEvent.bind(eventTarget)
}

// Web Audio API stubs for headless Node.js unit tests (required by wlipsync / audio pipelines)
if (typeof (globalThis as unknown).AudioWorkletNode === 'undefined') {
  (globalThis as unknown).AudioWorkletNode = class AudioWorkletNode {}
}
if (typeof (globalThis as unknown).AudioNode === 'undefined') {
  (globalThis as unknown).AudioNode = class AudioNode {}
}
if (typeof (globalThis as unknown).AudioContext === 'undefined') {
  (globalThis as unknown).AudioContext = class AudioContext {}
}

function createStorageMock() {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, String(val)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size
    },
  }
}

let needsStorageMock = false
try {
  if (!globalThis.localStorage) {
    needsStorageMock = true
  }
  else {
    globalThis.localStorage.setItem('__test__', '1')
    globalThis.localStorage.removeItem('__test__')
  }
}
catch {
  needsStorageMock = true
}

if (needsStorageMock) {
  const storage = createStorageMock()
  try {
    delete (globalThis as unknown).localStorage
  }
  catch {}
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    writable: true,
    configurable: true,
  })
  if (globalThis.window) {
    try {
      delete (globalThis.window as unknown).localStorage
    }
    catch {}
    Object.defineProperty(globalThis.window, 'localStorage', {
      value: storage,
      writable: true,
      configurable: true,
    })
  }
}

try {
  // This setup must finish registering the SSR storage handler before test collection.
  // eslint-disable-next-line antfu/no-top-level-await
  const { setSSRHandler } = await import('@vueuse/core')
  setSSRHandler('getDefaultStorage', () => globalThis.localStorage)
}
catch {}

if (!globalThis.sessionStorage) {
  const storage = createStorageMock()
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage,
    writable: true,
  })
  if (globalThis.window) {
    Object.defineProperty(globalThis.window, 'sessionStorage', {
      value: storage,
      writable: true,
    })
  }
}

if (!globalThis.window.Live2DCubismCore) {
  (globalThis.window as unknown).Live2DCubismCore = {}
}

if (!globalThis.window.location) {
  (globalThis.window as unknown).location = {
    hash: '',
    pathname: '/',
    search: '',
    origin: 'http://localhost',
    href: 'http://localhost/',
  }
}

// DOMParser polyfill for XML parsing in Node test runner
if (typeof (globalThis as unknown).DOMParser === 'undefined') {
  try {
    // DOMParser must exist before tests that parse XML are collected.
    // eslint-disable-next-line antfu/no-top-level-await
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM()
    ;(globalThis as unknown).DOMParser = dom.window.DOMParser
    if (globalThis.window) {
      ;(globalThis.window as unknown).DOMParser = dom.window.DOMParser
    }
  }
  catch {}
}

// eslint-disable-next-line antfu/no-top-level-await
await startMultimodalRuntimeHost({
  entries: STAGE_UI_TEST_MULTIMODAL_RUNTIME_RECORDS,
})

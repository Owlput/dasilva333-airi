import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import { resolveRemoteWebSocketUrl, useSettingsRemoteHost } from './remote-host'

describe('resolveRemoteWebSocketUrl', () => {
  it('appends the gateway route to a bare host', () => {
    expect(resolveRemoteWebSocketUrl('192.168.1.20:6121')).toBe('ws://192.168.1.20:6121/ws')
  })

  it('maps http to ws and https to wss', () => {
    expect(resolveRemoteWebSocketUrl('http://desk.local:6121')).toBe('ws://desk.local:6121/ws')
    expect(resolveRemoteWebSocketUrl('https://desk.local')).toBe('wss://desk.local/ws')
  })

  it('keeps an explicit websocket scheme', () => {
    expect(resolveRemoteWebSocketUrl('ws://desk.local:6121/ws')).toBe('ws://desk.local:6121/ws')
    expect(resolveRemoteWebSocketUrl('wss://desk.local/ws')).toBe('wss://desk.local/ws')
  })

  it('keeps an explicit base path and appends the route once', () => {
    expect(resolveRemoteWebSocketUrl('http://desk.local:6121/client')).toBe('ws://desk.local:6121/client/ws')
    expect(resolveRemoteWebSocketUrl('http://desk.local:6121/client/')).toBe('ws://desk.local:6121/client/ws')
    expect(resolveRemoteWebSocketUrl('http://desk.local:6121/client/ws')).toBe('ws://desk.local:6121/client/ws')
  })

  it('falls back to the supplied origin when the address is empty', () => {
    expect(resolveRemoteWebSocketUrl('', 'http://192.168.1.20:6121')).toBe('ws://192.168.1.20:6121/ws')
    expect(resolveRemoteWebSocketUrl('   ', 'https://desk.local')).toBe('wss://desk.local/ws')
  })

  it('returns an empty string rather than a guess when there is nothing to resolve', () => {
    expect(resolveRemoteWebSocketUrl('', '')).toBe('')
    expect(resolveRemoteWebSocketUrl('http://')).toBe('')
  })
})

describe('useSettingsRemoteHost', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('is not a remote client by default', () => {
    const store = useSettingsRemoteHost()
    expect(store.enabled).toBe(false)
    expect(store.isRemoteClient).toBe(false)
  })

  it('defaults the address to the page origin', () => {
    const store = useSettingsRemoteHost()
    expect(store.address).toBe('')
    expect(store.resolvedAddress).toBe(store.pageOrigin)
    expect(store.websocketUrl).toBe(resolveRemoteWebSocketUrl('', store.pageOrigin))
  })

  it('becomes a remote client once enabled with a resolvable address', async () => {
    const store = useSettingsRemoteHost()
    store.enabled = true
    await nextTick()

    expect(store.isRemoteClient).toBe(true)
    expect(store.websocketUrl).toBe(resolveRemoteWebSocketUrl('', store.pageOrigin))
  })

  it('prefers an explicit address over the page origin', async () => {
    const store = useSettingsRemoteHost()
    store.enabled = true
    store.address = '192.168.1.20:6121'
    await nextTick()

    expect(store.resolvedAddress).toBe('192.168.1.20:6121')
    expect(store.websocketUrl).toBe('ws://192.168.1.20:6121/ws')
  })

  it('stays out of client mode when the supplied address is unusable', async () => {
    const store = useSettingsRemoteHost()
    store.enabled = true
    store.address = 'http://'
    await nextTick()

    expect(store.websocketUrl).toBe('')
    expect(store.isRemoteClient).toBe(false)
  })

  it('resets back to standalone', async () => {
    const store = useSettingsRemoteHost()
    store.enabled = true
    store.address = 'desk.local:6121'
    await nextTick()

    store.resetState()
    await nextTick()

    expect(store.enabled).toBe(false)
    expect(store.address).toBe('')
    expect(store.isRemoteClient).toBe(false)
  })
})

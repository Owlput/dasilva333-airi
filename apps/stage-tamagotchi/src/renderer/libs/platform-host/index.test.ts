import { afterEach, expect, it, vi } from 'vitest'

import { getRendererPlatformHost, startRendererPlatformHost } from './index'

vi.mock('@proj-airi/electron-vueuse', () => ({
  getElectronEventaContext: () => undefined,
}))

afterEach(() => {
  delete (globalThis as { __airiPlatform?: unknown }).__airiPlatform
})

it('shares one platform promise through the renderer process global', async () => {
  expect(getRendererPlatformHost()).toBeUndefined()

  const first = startRendererPlatformHost()
  expect(startRendererPlatformHost()).toBe(first)
  expect(getRendererPlatformHost()).toBe(first)
  await expect(first).resolves.toBeNull()
})

it('starts a new platform after a reload clears the process global', async () => {
  const first = startRendererPlatformHost()
  await first

  delete (globalThis as { __airiPlatform?: unknown }).__airiPlatform
  const second = startRendererPlatformHost()

  expect(second).not.toBe(first)
  await expect(second).resolves.toBeNull()
})

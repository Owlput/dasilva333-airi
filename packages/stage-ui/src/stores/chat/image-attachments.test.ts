import { createMediaHost } from '@proj-airi/multimodal-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createChatImageAttachments } from './image-attachments'

function base64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('chat image attachment manager', () => {
  it('turns a pasted chat image into a host asset, preview and send payload', async () => {
    const close = vi.fn()
    const decode = vi.fn(async () => ({
      width: 32,
      height: 16,
      close,
    }))
    vi.stubGlobal('createImageBitmap', decode)
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chat-image-preview')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const host = createMediaHost({ id: 'chat-image-test' })
    const chatImages = createChatImageAttachments(host)
    const bytes = [137, 80, 78, 71, 13, 10, 26, 10]
    const draft = await chatImages.add({
      type: 'image',
      data: base64(bytes),
      mimeType: 'image/png',
      fileName: 'pasted.png',
    })

    expect(draft).toMatchObject({
      type: 'image',
      fileName: 'pasted.png',
      mimeType: 'image/png',
      size: bytes.length,
      url: 'blob:chat-image-preview',
    })
    const asset = host.getAsset(draft.assetId)
    expect(asset).toMatchObject({
      kind: 'image',
      mediaType: 'image/png',
      info: { width: 32, height: 16 },
      derivation: { operation: 'import' },
    })
    expect(new Uint8Array(await asset.bytes.arrayBuffer())).toEqual(Uint8Array.from(bytes))
    expect(createObjectURL).toHaveBeenCalledWith(asset.bytes)
    expect(close).toHaveBeenCalledOnce()

    await expect(chatImages.toSend(draft)).resolves.toEqual({
      type: 'image',
      data: base64(bytes),
      mimeType: 'image/png',
      fileName: 'pasted.png',
      size: bytes.length,
    })
  })

  it('keeps the asset until release then removes the source and preview', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: 8,
      height: 8,
      close: vi.fn(),
    })))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:retryable-image')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const host = createMediaHost({ id: 'chat-image-retry-test' })
    const chatImages = createChatImageAttachments(host)
    const draft = await chatImages.add({
      type: 'image',
      data: base64([1, 2, 3]),
      mimeType: 'image/png',
    })

    await chatImages.toSend(draft)
    await chatImages.toSend(draft)
    expect(host.hasAsset(draft.assetId)).toBe(true)
    expect(revokeObjectURL).not.toHaveBeenCalled()

    chatImages.release(draft)

    expect(host.hasAsset(draft.assetId)).toBe(false)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:retryable-image')
    await expect(chatImages.toSend(draft)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('rejects an undecodable image without creating a preview or host source', async () => {
    const decode = vi.fn(async () => {
      throw new DOMException('cannot decode', 'InvalidStateError')
    })
    vi.stubGlobal('createImageBitmap', decode)
    const createObjectURL = vi.spyOn(URL, 'createObjectURL')
    const host = createMediaHost({ id: 'chat-image-invalid-test' })
    const chatImages = createChatImageAttachments(host)

    await expect(chatImages.add({
      type: 'image',
      data: base64([1, 2, 3]),
      mimeType: 'image/png',
    })).rejects.toMatchObject({ code: 'unsupported' })

    expect(decode).toHaveBeenCalledOnce()
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(host.availableSources()).toHaveLength(0)
  })
})

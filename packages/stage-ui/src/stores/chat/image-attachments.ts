import type { ChatImageAttachment } from '@proj-airi/multimodal-input'
import type { MediaHost } from '@proj-airi/multimodal-sdk'

import { addChatImageAttachmentSource } from '@proj-airi/multimodal-input'
import { createMediaHost } from '@proj-airi/multimodal-sdk'

export interface ChatImageSendAttachment {
  type: 'image'
  data: string
  mimeType: string
  fileName?: string
  size?: number
  url?: string
}

export interface ChatImageDraft {
  type: 'image'
  assetId: string
  url: string
  mimeType: string
  fileName: string
  size: number
}

export interface ChatImageAttachments {
  readonly host: MediaHost
  add: (attachment: ChatImageAttachment) => Promise<ChatImageDraft>
  toSend: (draft: ChatImageDraft) => Promise<ChatImageSendAttachment>
  release: (draft: ChatImageDraft) => void
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  return btoa(binary)
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
}

/**
 * Owns the original image bytes for one chat composer instance. The composer
 * keeps the returned draft for preview and send; releasing it removes both the
 * object URL and the asset from this host.
 */
export function createChatImageAttachments(
  host: MediaHost = createMediaHost({ id: 'stage-ui:chat-images' }),
): ChatImageAttachments {
  return {
    host,
    async add(attachment) {
      const asset = await addChatImageAttachmentSource(host, attachment)
      const bytes = asset.bytes
      const assetName = 'name' in bytes && typeof bytes.name === 'string' && bytes.name
        ? bytes.name
        : ''
      return {
        type: 'image',
        assetId: asset.id,
        url: URL.createObjectURL(bytes),
        mimeType: asset.mediaType,
        fileName: assetName || attachment.fileName?.trim() || 'image',
        size: bytes.size,
      }
    },
    async toSend(draft) {
      const asset = host.getAsset(draft.assetId)
      if (asset.kind !== 'image')
        throw new Error(`Chat image ${draft.assetId} is not an image asset.`)

      return {
        type: 'image',
        data: await blobToBase64(asset.bytes),
        mimeType: asset.mediaType,
        fileName: draft.fileName,
        size: asset.bytes.size,
      }
    },
    release(draft) {
      URL.revokeObjectURL(draft.url)
      host.removeAsset(draft.assetId)
    },
  }
}

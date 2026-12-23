import type { ChatProvider } from '@xsai-ext/providers/utils'

export interface ImageCaptionProvider extends ChatProvider {
  loadModel: (options?: { onProgress?: (progress: { percent?: number }) => void }) => Promise<unknown>
  captionImage: (image: string, options?: { prompt?: string }) => Promise<string>
}

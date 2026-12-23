import type { Tool } from '@xsai/shared-chat'

import { useStickersStore } from '@proj-airi/stage-ui/stores/stickers'

interface StickerToolArgs {
  stickerId: string
  x?: number
  y?: number
  duration?: number
}

function isStickerToolArgs(value: unknown): value is StickerToolArgs {
  if (!value || typeof value !== 'object' || !('stickerId' in value))
    return false
  return typeof value.stickerId === 'string'
    && (!('x' in value) || value.x === undefined || typeof value.x === 'number')
    && (!('y' in value) || value.y === undefined || typeof value.y === 'number')
    && (!('duration' in value) || value.duration === undefined || typeof value.duration === 'number')
}

/**
 * Tools for interacting with the sticker system.
 */
export function stickersTools(): Tool[] {
  return [
    {
      type: 'function',
      function: {
        name: 'spawn_sticker',
        description: 'Spawns a sticker on the screen to express an emotion, reaction, or decoration. Use specific sticker IDs to choose the visual.',
        parameters: {
          type: 'object',
          properties: {
            stickerId: {
              type: 'string',
              description: 'The unique ID/label of the sticker to spawn.',
            },
            x: {
              type: 'number',
              description: 'Horizontal position (0-100 as percentage of screen width). Random if omitted.',
            },
            y: {
              type: 'number',
              description: 'Vertical position (0-100 as percentage of screen height). Random if omitted.',
            },
            duration: {
              type: 'integer',
              description: 'Lifespan in seconds before the sticker fades out. Default is 60s.',
            },
          },
          required: ['stickerId'],
        },
      },
      async execute(value: unknown) {
        if (!isStickerToolArgs(value))
          return 'Invalid sticker arguments. "stickerId" must be a string; "x", "y", and "duration" must be numbers when provided.'

        const { stickerId, x, y, duration } = value
        const stickersStore = useStickersStore()
        const placement = stickersStore.spawnSticker(stickerId, { x, y, duration })

        if (placement && typeof placement === 'object') {
          const expirationInfo = duration
            ? ` for ${duration}s`
            : ''
          return `Successfully spawned sticker "${stickerId}"${expirationInfo} at (${Math.round(placement.x)}%, ${Math.round(placement.y)}%).`
        }
        else if (typeof placement === 'string') {
          // Store already provides a helpful message with available labels:
          // "Sticker label '...' not found... Available labels: ..."
          return placement
        }
        else {
          const available = stickersStore.currentLibrary.map(s => s.label).join(', ')
          return `Sticker "${stickerId}" not found. Available stickers in your library: ${available || 'None (Upload some first!)'}`
        }
      },
    },
  ]
}

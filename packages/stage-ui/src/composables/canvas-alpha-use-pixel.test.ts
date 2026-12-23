import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { useCanvasPixelAtPoint } from './canvas-alpha'

type PixelContext = Pick<WebGLRenderingContext, 'drawingBufferWidth' | 'drawingBufferHeight' | 'RGBA' | 'UNSIGNED_BYTE' | 'readPixels'>

/** A canvas whose only contribution to the pixel reader is its WebGL context. */
interface PixelCanvas {
  getContext: (contextId: 'webgl2' | 'webgl') => PixelContext | null
}

vi.mock('@vueuse/core', async () => {
  const vue = await import('vue')

  return {
    toRef: (value: unknown) => vue.isRef(value)
      ? value
      : vue.ref(value),
    unrefElement: (value: unknown) => vue.unref(value),
    useElementBounding: () => ({
      left: vue.ref(10),
      top: vue.ref(20),
      width: vue.ref(100),
      height: vue.ref(100),
    }),
  }
})

describe('useCanvasPixelAtPoint', () => {
  it('flips the Y coordinate before reading the WebGL pixel', () => {
    const readPixels = vi.fn((_x, _y, _width, _height, _format, _type, data: Uint8Array) => {
      data[3] = 255
    })
    // Only the members the pixel reader touches; typed against the WebGL
    // interface so a DOM-shaped canvas double can carry it.
    const gl: PixelContext = {
      drawingBufferWidth: 200,
      drawingBufferHeight: 100,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      readPixels,
    }
    const canvas: PixelCanvas = {
      getContext: vi.fn(() => gl),
    }

    const { pixel } = useCanvasPixelAtPoint(ref(canvas as HTMLCanvasElement), ref(60), ref(30))

    expect(Array.from(pixel.value)).toEqual([0, 0, 0, 255])
    expect(readPixels).toHaveBeenCalledWith(100, 89, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, expect.any(Uint8Array))
  })
})

import JSZip from 'jszip'

import { describe, expect, it, vi } from 'vitest'

import { convertSpineSkeleton } from './converter'
import { upgradeLegacySpineZip } from './upgrade-zip'

vi.mock('./converter', () => ({
  convertSpineSkeleton: vi.fn(async () => new Uint8Array([9, 8, 7])),
}))

const ATLAS = 'Body.png\nsize: 512,512\nformat: RGBA8888\nfilter: Linear,Linear\nrepeat: none\n'

async function makeArchive(entries: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(entries))
    zip.file(name, content)
  return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }))
}

describe('upgradeLegacySpineZip', () => {
  it('upgrades a Spine 3.x JSON skeleton and renames it to a binary skeleton', async () => {
    const bytes = await makeArchive({
      'body.json': JSON.stringify({
        skeleton: { spine: '3.8.99' },
        bones: [
          { name: 'root' },
        ],
      }),
      'body.atlas': ATLAS,
      'Body.png': new Uint8Array([1]),
    })

    const upgraded = await upgradeLegacySpineZip(bytes)
    expect(upgraded?.detectedVersion).toBe('3.8')
    expect(upgraded?.skeletonPath).toBe('body.json')
    expect(convertSpineSkeleton).toHaveBeenCalledWith(expect.any(Uint8Array), 'body.json', '4.1.20')

    const zip = await JSZip.loadAsync(upgraded!.bytes)
    expect(zip.file('body.json')).toBeNull()
    expect(zip.file('body.skel')).toBeDefined()
    expect([...(await zip.file('body.skel')!.async('uint8array'))]).toEqual([9, 8, 7])
  })

  it('leaves a 4.x archive untouched', async () => {
    const bytes = await makeArchive({
      'body.json': JSON.stringify({
        skeleton: { spine: '4.1.20' },
        bones: [
          { name: 'root' },
        ],
      }),
      'body.atlas': ATLAS,
    })

    await expect(upgradeLegacySpineZip(bytes)).resolves.toBeUndefined()
    expect(convertSpineSkeleton).not.toHaveBeenCalled()
  })
})

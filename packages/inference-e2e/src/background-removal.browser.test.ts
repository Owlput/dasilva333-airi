/**
 * Background removal (MODNet), end to end.
 *
 * The smallest real model in the repository (25.9 MB) and the only provider whose
 * input and output are both pixels, which makes it the one place where the
 * promise of the `convert` kind can be checked directly: the same information,
 * in another representation. What has to hold is narrow and checkable —the
 * geometry is preserved, the colour is passed through untouched, and the alpha
 * channel is the model's answer.
 *
 * The fixture is a subject against a background on purpose. A flat image would
 * pass every structural assertion while proving nothing about the matte, because
 * a constant alpha is also "not the input".
 */

import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { createBackgroundRemovalProvider } from '@proj-airi/inference-transformers/background-removal/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveImageData } from './support/artifacts'
import { subjectCanvas, toImageData } from './support/fixtures'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

const provider = createBackgroundRemovalProvider()

let input: ImageData
let output: ImageData

beforeAll(async () => {
  const startedAt = Date.now()
  const activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID }), 'activate modnet')
  stamp(`modnet ready: ${JSON.stringify(activation.details)}`, startedAt)

  input = toImageData(subjectCanvas(256, 256))
  output = await settle(provider.invoke(input, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
  stamp('matte produced', startedAt)
  await preserveImageData('background-removal', 'subject', output)
})

describe('modnet', () => {
  it('returns pixels of the same size', () => {
    expect(output).toBeInstanceOf(ImageData)
    expect(output.width).toBe(input.width)
    expect(output.height).toBe(input.height)
    expect(output.data.length).toBe(input.width * input.height * 4)
  })

  it('passes the colour through and replaces only the alpha', () => {
    // The provider's contract is "the same image, matted": a converter that
    // re-encoded or resampled the colour would break compositing downstream.
    for (let index = 0; index < 4 * 97; index++) {
      const pixel = index * 37 % (input.data.length / 4)
      const offset = pixel * 4
      expect(output.data[offset]).toBe(input.data[offset])
      expect(output.data[offset + 1]).toBe(input.data[offset + 1])
      expect(output.data[offset + 2]).toBe(input.data[offset + 2])
    }
  })

  it('produces a matte, not a constant', () => {
    const alphas = new Set<number>()
    for (let index = 3; index < output.data.length; index += 4)
      alphas.add(output.data[index])

    // A constant alpha means the model contributed nothing; a real matte on a
    // subject-against-background fixture spans many values.
    expect(alphas.size).toBeGreaterThan(8)
  })

  it('keeps the subject and drops the background', () => {
    const alphaAt = (x: number, y: number) => output.data[(y * output.width + x) * 4 + 3]
    const centre = alphaAt(output.width / 2, output.height / 2)
    const corner = alphaAt(4, 4)

    expect(centre).toBeGreaterThan(corner)
    expect(centre).toBeGreaterThan(180)
    expect(corner).toBeLessThan(80)
  })

  it('leaves the caller\'s pixels intact', async () => {
    // The client copies the buffer before transferring it, so a second call sees
    // the same input; if it transferred the caller's array the next read would
    // return zeros.
    const again = await settle(provider.invoke(input, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

    expect(input.data[0]).toBe(output.data[0])
    expect(again.data.length).toBe(output.data.length)
  })
})

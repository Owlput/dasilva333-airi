import type { AudioMediaAsset, ImageMediaAsset, VideoMediaAsset } from './types'

import { describe, expect, it } from 'vitest'

import { availableSourceOf, filterAvailableSources, sourceDeclarationOf, sourceSatisfies } from './source'

const audio: AudioMediaAsset = {
  id: 'a1',
  kind: 'audio',
  info: {
    sampleRate: 16000,
    channels: 1,
    durationMs: 800,
    format: 'wav',
  },
  bytes: new Blob([
    new Uint8Array(20),
  ]),
  mediaType: 'audio/wav',
  originId: 'a1',
  coverage: [],
  warnings: [],
}

const image: ImageMediaAsset = {
  id: 'i1',
  kind: 'image',
  info: { width: 640, height: 480 },
  bytes: new Blob([
    new Uint8Array(30),
  ]),
  mediaType: 'image/png',
  originId: 'i1',
  coverage: [],
  warnings: [],
}

function video(hasAudio?: boolean): VideoMediaAsset {
  return {
    id: 'v1',
    kind: 'video',
    info: {
      width: 1280,
      height: 720,
      durationMs: 2000,
      hasAudio,
    },
    bytes: new Blob([
      new Uint8Array(40),
    ]),
    mediaType: 'video/mp4',
    originId: 'v1',
    coverage: [],
    warnings: [],
  }
}

describe('source availability', () => {
  it('declares retained assets without adding evidence they did not state', () => {
    expect(sourceDeclarationOf(audio)).toMatchObject({
      mediaKinds: ['audio'],
      evidence: ['audio'],
      timing: 'recorded',
      limits: {
        mediaTypes: ['audio/wav'],
        maxBytes: 20,
        maxDurationMs: 800,
      },
    })
    expect(sourceDeclarationOf(image)).toMatchObject({
      mediaKinds: ['image'],
      evidence: [],
      timing: 'recorded',
      limits: { maxWidth: 640, maxHeight: 480 },
    })
    expect(sourceDeclarationOf(video(true)).evidence).toEqual(['audio', 'picture'])
    expect(sourceDeclarationOf(video(false)).evidence).toEqual(['picture'])
    expect(sourceDeclarationOf(video()).evidence).toEqual(['picture'])
  })

  it('matches declared evidence, timing, media kinds and limits', () => {
    const declaration = sourceDeclarationOf(audio)
    expect(sourceSatisfies(declaration, {
      evidence: ['audio'],
      timing: 'recorded',
    })).toBe(true)
    expect(sourceSatisfies(declaration, {
      evidence: ['audio'],
      timing: 'live',
    })).toBe(false)
    expect(sourceSatisfies(declaration, {
      evidence: ['picture'],
    })).toBe(false)
    expect(sourceSatisfies(declaration, {
      mediaKinds: ['video', 'audio'],
    })).toBe(true)
    expect(sourceSatisfies(declaration, {
      mediaKinds: ['image'],
    })).toBe(false)
    expect(sourceSatisfies(declaration, {
      limits: { maxDurationMs: 800, maxBytes: 20 },
    })).toBe(true)
    expect(sourceSatisfies(declaration, {
      limits: { maxDurationMs: 799 },
    })).toBe(false)
    expect(sourceSatisfies(declaration, {
      limits: {
        mediaTypes: ['audio/wav'],
      },
    })).toBe(true)
    expect(sourceSatisfies(declaration, {
      limits: {
        mediaTypes: ['audio/mpeg'],
      },
    })).toBe(false)
    expect(sourceSatisfies({ ...declaration, limits: undefined }, {
      limits: { maxBytes: 20 },
    })).toBe(false)
  })

  it('offers only sources that satisfy a requirement', () => {
    const sources = [
      availableSourceOf(audio),
      availableSourceOf(image),
      availableSourceOf(video(true)),
    ]
    expect(sources.map(source => source.id)).toEqual(['a1', 'i1', 'v1'])
    expect(filterAvailableSources(sources, {
      evidence: ['audio', 'picture'],
    }).map(source => source.id)).toEqual(['v1'])
    expect(filterAvailableSources(sources, {
      timing: 'recorded',
      mediaKinds: ['image'],
    }).map(source => source.id)).toEqual(['i1'])
    expect(filterAvailableSources(sources, { timing: 'live' })).toEqual([])
  })
})

/**
 * The staged edit record.
 *
 * Small on purpose: this module is the difference between "the texture looks different" and "the archive we export
 * says so", and its whole surface is three functions. The assertions pin the two ways it can be wrong — an edit leaking
 * between models, and a revert that forgets only part of a model.
 */
import { describe, expect, it } from 'vitest'

import { atlasEdits, clearAtlasEdits, recordAtlasEdit } from './edits'

describe('staged atlas edits', () => {
  it('stages an edit against the model and the atlas index that named it', () => {
    recordAtlasEdit('model_a', 2, 'data:image/png;base64,AAA')

    expect(atlasEdits('model_a').get(2)).toBe('data:image/png;base64,AAA')
    expect(atlasEdits('model_b').size).toBe(0)
  })

  it('keeps two models that both have an atlas 0 apart', () => {
    recordAtlasEdit('model_c', 0, 'data:image/png;base64,CCC')
    recordAtlasEdit('model_d', 0, 'data:image/png;base64,DDD')

    expect(atlasEdits('model_c').get(0)).toBe('data:image/png;base64,CCC')
    expect(atlasEdits('model_d').get(0)).toBe('data:image/png;base64,DDD')
  })

  it('replaces a staged index rather than keeping both', () => {
    recordAtlasEdit('model_e', 1, 'data:image/png;base64,ONE')
    recordAtlasEdit('model_e', 1, 'data:image/png;base64,TWO')

    expect(atlasEdits('model_e').size).toBe(1)
    expect(atlasEdits('model_e').get(1)).toBe('data:image/png;base64,TWO')
  })

  it('forgets one model\'s edits without touching another\'s', () => {
    recordAtlasEdit('model_f', 0, 'data:image/png;base64,FFF')
    recordAtlasEdit('model_g', 0, 'data:image/png;base64,GGG')

    clearAtlasEdits('model_f')

    expect(atlasEdits('model_f').size).toBe(0)
    expect(atlasEdits('model_g').size).toBe(1)
  })
})

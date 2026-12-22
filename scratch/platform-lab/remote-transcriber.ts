// PROTOTYPE — the multimodal Transcriber consumes the inference SDK provider
// interface only. It has no platform call, transport, handle or payload shape.

import type { InferenceProvider } from '../../packages/inference-sdk/src/provider-contract/index'
import type { Transcriber, TranscriptEvent } from '../../packages/multimodal/multimodal-sdk/src/types'
import type { ToneAsrInput } from './tone-asr'

import { settle } from '../../packages/inference-sdk/src/consume'
import { DEFAULT_PROVIDER_PROFILE_ID } from '../../packages/inference-sdk/src/provider-contract/index'

export function createInferenceTranscriber(
  provider: InferenceProvider<'text', ToneAsrInput, string>,
): Transcriber {
  return {
    id: 'lab-remote-transcriber',
    capabilities: {
      input: ['recorded'],
      evidence: ['audio'],
      combined: false,
      wordTimestamps: false,
      languageDetection: false,
      diarization: false,
    },

    async* transcribe(input): AsyncIterable<TranscriptEvent> {
      if (input.evidence !== 'audio' || input.source.kind !== 'recorded' || input.source.asset.kind !== 'audio')
        throw new Error('The inference transcriber only accepts recorded audio evidence.')

      const asset = input.source.asset
      const audio = new Uint8Array(await asset.bytes.arrayBuffer())
      const language = input.language ?? 'en'
      const text = await settle(provider.invoke(
        { audio, language },
        { profileId: DEFAULT_PROVIDER_PROFILE_ID },
      ))

      const segment = {
        text,
        evidence: 'audio' as const,
        startMs: 0,
        endMs: asset.info.durationMs,
      }

      yield { type: 'final', segment }
      yield {
        type: 'done',
        transcript: {
          kind: 'transcript',
          originId: asset.originId,
          segments: [segment],
          coverage: {
            audio: [
              { startMs: 0, endMs: asset.info.durationMs },
            ],
          },
          language,
          producedBy: {
            transcriberId: 'lab-remote-transcriber',
            model: provider.manifest.id,
          },
        },
      }
    },
  }
}

import { ContractFailureCode } from '../contract/shared'

/** Refuse a cue whose kind or payload claims to carry a speech frame. */
export function assertNotSpeechCue(payload: unknown): { ok: true } | { ok: false, code: ContractFailureCode, message: string } {
  if (typeof payload !== 'object' || payload === null)
    return { ok: true }

  const record = payload as Record<string, unknown>
  if (record.kind === 'speech-frame' || record.kind === 'speech') {
    return {
      ok: false,
      code: ContractFailureCode.INVALID_ENVELOPE,
      message: 'A speech frame is observation traffic, not a cue: subscribe to the frame bus instead',
    }
  }

  if (record.rms !== undefined || record.mouthOpen !== undefined) {
    return {
      ok: false,
      code: ContractFailureCode.INVALID_ENVELOPE,
      message: 'A cue payload carries no `rms`/`mouthOpen`: speech frames never travel as cues',
    }
  }

  return { ok: true }
}

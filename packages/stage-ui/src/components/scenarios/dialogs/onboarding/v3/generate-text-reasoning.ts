import type { GenerateTextResult } from '@xsai/generate-text'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readStringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value))
    return

  const field = value[key]
  return typeof field === 'string' && field.length > 0 ? field : undefined
}

function readNumberField(value: unknown, key: string): number | undefined {
  if (!isRecord(value))
    return

  const field = value[key]
  if (typeof field === 'number')
    return field
  if (typeof field === 'string' && field.trim().length > 0) {
    const parsed = Number(field)
    return Number.isFinite(parsed) ? parsed : undefined
  }
}

/** Reads reasoning from xsai's normalized result, with the provider-shaped fields older builds persisted. */
export function getGenerateTextReasoning(result: GenerateTextResult): string {
  const direct = result.reasoningText
    || readStringField(result, 'reasoning')
    || readStringField(result, 'reasoning_content')
  if (direct)
    return direct

  const lastMessage = result.messages.at(-1)
  return readStringField(lastMessage, 'reasoning_content')
    || readStringField(lastMessage, 'reasoning')
    || ''
}

export function getGenerateTextReasoningTokens(result: GenerateTextResult): number {
  const usage: unknown = result.usage
  const completionDetails = isRecord(usage) ? usage.completion_tokens_details : undefined
  return readNumberField(completionDetails, 'reasoning_tokens')
    || readNumberField(usage, 'reasoning_tokens')
    || 0
}

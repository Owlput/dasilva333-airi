import type { WebLlmChatMessage } from '@proj-airi/inference-sdk/providers/web-llm'

/**
 * Fold system messages into the one leading system turn WebLLM accepts.
 *
 * AIRI inserts retrieved context as a system message right after the persona.
 * WebLLM rejects every system message after index 0, so forwarding that list
 * verbatim makes any grounded turn fail before generation starts. Merge their
 * text in order into the leading system turn and leave the conversation turns
 * untouched.
 */
export function mergeSystemMessagesForWebLlm(messages: readonly WebLlmChatMessage[]): WebLlmChatMessage[] {
  const systemMessages = messages.filter(message => message.role === 'system')
  if (systemMessages.length === 0 || (systemMessages.length === 1 && messages[0]?.role === 'system' && systemMessages[0]!.content.trim()))
    return [...messages]

  const systemText = systemMessages
    .map(message => message.content)
    .filter(content => content.trim().length > 0)
    .join('\n\n')
  const conversation = messages
    .filter(message => message.role !== 'system')
    .map(message => ({ ...message }))

  return systemText
    ? [{ role: 'system', content: systemText }, ...conversation]
    : conversation
}

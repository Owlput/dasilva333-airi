import type { ChatProvider } from '@xsai-ext/providers/utils'
import type { CommonContentPart, CompletionToolCall, Message, TextContentPart, Tool, ToolCall, ToolExecuteResult, Event as XsaiStreamEvent } from '@xsai/shared-chat'

import { sanitizeTools } from '@proj-airi/inference-sdk'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { debug } from '@proj-airi/stage-shared'
import { generateText } from '@xsai/generate-text'
import { listModels } from '@xsai/model'
import { streamText } from '@xsai/stream-text'
import { defineStore } from 'pinia'
import { toRaw } from 'vue'

import { adaptXsaiStreamEvent } from './llm-stream-events'
import { useAiriCardStore } from './modules/airi-card'
import { providerProvides } from './providers/derived'
import { useSettingsChat } from './settings/chat'

export type StreamEvent
  = | { type: 'text-delta', text: string }
    | { type: 'reasoning-delta', text: string }
    | { type: 'finish', finishReason?: string }
    | ({ type: 'tool-call' } & CompletionToolCall)
    | { type: 'tool-result', toolCallId: string, result?: ToolExecuteResult }
    | { type: 'usage', usage: number | object | null | undefined }
    | { type: 'error', error: unknown }

export interface StreamOptions {
  headers?: Record<string, string>
  onStreamEvent?: (event: StreamEvent) => void | Promise<void>
  toolsCompatibility?: Record<string, boolean>
  supportsTools?: boolean
  waitForTools?: boolean // when true,won't resolve on finishReason=='tool_calls';
  tools?: Tool[] | (() => Promise<Tool[] | undefined>)
  abortSignal?: AbortSignal
  temperature?: number
  top_p?: number
  max_tokens?: number
  contextWidth?: number
  vision?: boolean
  requestOverrides?: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCommonContentPart(value: unknown): value is CommonContentPart {
  if (!isRecord(value))
    return false

  switch (value.type) {
    case 'text':
      return typeof value.text === 'string'
    case 'image_url':
      return isRecord(value.image_url) && typeof value.image_url.url === 'string'
    case 'input_audio':
      return isRecord(value.input_audio)
        && typeof value.input_audio.data === 'string'
        && (value.input_audio.format === 'mp3' || value.input_audio.format === 'wav')
    case 'file':
      return isRecord(value.file)
    default:
      return false
  }
}

function isToolCall(value: unknown): value is ToolCall {
  if (!isRecord(value) || value.type !== 'function' || typeof value.id !== 'string')
    return false

  const fn = value.function
  return isRecord(fn)
    && typeof fn.name === 'string'
    && (fn.arguments === undefined || typeof fn.arguments === 'string')
}

function getToolName(tool: Tool): string {
  const functionName = tool.function?.name
  if (functionName)
    return functionName
  if ('name' in tool && typeof tool.name === 'string')
    return tool.name
  return ''
}

function sanitizeRequestOverrides(overrides?: Record<string, unknown>) {
  if (!overrides)
    return {}

  const reservedKeys = new Set([
    'messages',
    'headers',
    'tools',
    'onEvent',
    'abortSignal',
    'maxSteps',
  ])

  return Object.fromEntries(
    Object.entries(overrides).filter(([key]) => !reservedKeys.has(key)),
  )
}

function getChatConfig(model: string, chatProvider: ChatProvider | null | undefined) {
  if (!chatProvider || typeof chatProvider.chat !== 'function')
    throw new Error(`AIRI Chat Provider 未初始化，无法发送聊天请求：${model || '未选择模型'}`)
  return chatProvider.chat(model)
}

function toTokenCount(value: unknown): number {
  const num = Number(value)
  return (Number.isFinite(num) && num > 0)
    ? Math.floor(num)
    : 0
}

/**
 * Aggregate token usage across completed stream steps.
 *
 * - sums each step's FINAL `usage` object, not `result.totalUsage` from @xsai/stream-text
 * - NOTICE: that library's `pushUsage` adds every SSE chunk's `usage`, so cumulative-usage
 *   gateways (Groq-style) inflate `totalUsage` quadratically
 * - the last usage in a step is the provider's cumulative final
 */
function aggregateStepUsage(steps: Array<{ usage?: unknown }> | undefined | null) {
  let promptTokens = 0
  let completionTokens = 0
  let totalTokens = 0
  let hasUsage = false

  for (const step of steps ?? []) {
    const usage = step?.usage
    if (!isRecord(usage))
      continue

    const stepPrompt = toTokenCount(
      usage.prompt_tokens
      ?? usage.promptTokens
      ?? usage.promptTokenCount
      ?? usage.input_tokens
      ?? usage.inputTokens,
    )
    const stepCompletion = toTokenCount(
      usage.completion_tokens
      ?? usage.completionTokens
      ?? usage.candidatesTokenCount
      ?? usage.outputTokenCount
      ?? usage.output_tokens
      ?? usage.outputTokens,
    )
    const stepTotal = toTokenCount(
      usage.total_tokens
      ?? usage.totalTokens
      ?? usage.totalTokenCount,
    ) || (stepPrompt + stepCompletion)

    if (stepTotal === 0 && stepPrompt === 0 && stepCompletion === 0)
      continue

    hasUsage = true
    promptTokens += stepPrompt
    completionTokens += stepCompletion
    totalTokens += stepTotal
  }

  if (!hasUsage)
    return undefined

  return {
    completion_tokens: completionTokens,
    prompt_tokens: promptTokens,
    total_tokens: totalTokens,
  }
}

// TODO: proper format for other error messages.
export function sanitizeMessages(messages: unknown[], options?: { vision?: boolean }): Message[] {
  // JSON snapshotting strips Vue reactivity and keeps messages cloneable; the @xsai
  // libraries use structuredClone internally.
  const rawMessages: unknown = JSON.parse(JSON.stringify(toRaw(messages)))
  if (!Array.isArray(rawMessages))
    return []

  const sanitizedMessages: Message[] = []

  for (const rawMessage of rawMessages) {
    if (!isRecord(rawMessage))
      continue

    let role = typeof rawMessage.role === 'string' ? rawMessage.role : ''
    const rawContent = rawMessage.content ?? ''
    let content: string | CommonContentPart[]
    if (typeof rawContent === 'string')
      content = rawContent
    else if (Array.isArray(rawContent))
      content = rawContent.filter(isCommonContentPart)
    else
      content = ''

    if (role === 'error') {
      role = 'user'
      content = `User encountered error: ${String(rawMessage.content ?? '')}`
    }

    if (Array.isArray(content)) {
      const contentParts = content

      // If vision is explicitly disabled, strip all image_url parts
      if (options?.vision === false && contentParts.some(p => p.type === 'image_url')) {
        content = contentParts
          .map(p => p.type === 'image_url'
            ? '[Image]'
            : (p.type === 'text' ? p.text : ''))
          .filter(Boolean)
          .join(' ')
      }
      // NOTICE: Flatten array content if no images are present for compatibility
      else if (!contentParts.some(p => p.type === 'image_url')) {
        content = contentParts.map(p => p.type === 'text' ? p.text : '').join('')
      }
    }

    const name = typeof rawMessage.name === 'string' && rawMessage.name ? rawMessage.name : undefined

    if (role === 'system' || role === 'developer') {
      const textContent = typeof content === 'string'
        ? content
        : content.filter((part): part is TextContentPart => part.type === 'text')
      sanitizedMessages.push(name
        ? { role, content: textContent, name }
        : { role, content: textContent })
    }
    else if (role === 'assistant') {
      const assistantContent = typeof content === 'string'
        ? content
        : content.filter((part): part is TextContentPart => part.type === 'text')
      const rawToolCalls = rawMessage.tool_calls
      const toolCalls = Array.isArray(rawToolCalls) ? rawToolCalls.filter(isToolCall) : undefined
      sanitizedMessages.push({
        role: 'assistant',
        content: assistantContent,
        ...(name ? { name } : {}),
        ...(toolCalls !== undefined ? { tool_calls: toolCalls } : {}),
      })
    }
    else if (role === 'user') {
      sanitizedMessages.push(name
        ? { role: 'user', content, name }
        : { role: 'user', content })
    }
    else if (role === 'tool') {
      const toolCallId = typeof rawMessage.tool_call_id === 'string' && rawMessage.tool_call_id
        ? rawMessage.tool_call_id
        : undefined
      if (toolCallId)
        sanitizedMessages.push({ role: 'tool', content, tool_call_id: toolCallId })
    }
  }

  return sanitizedMessages
}

function combineSystemMessagesIfNeeded(
  messages: Message[],
  chatConfig: ReturnType<typeof getChatConfig>,
  settingsChat: ReturnType<typeof useSettingsChat>,
): Message[] {
  const providerId = 'providerId' in chatConfig && typeof chatConfig.providerId === 'string'
    ? chatConfig.providerId
    : undefined
  const shouldCombine = settingsChat.combineSystemMessages
    || String(chatConfig.baseURL ?? '').includes('googleapis.com')
    || providerProvides(providerId, PROVIDER_SERVICES.singleSystemMessage)

  if (!shouldCombine) {
    return messages
  }

  const systemMessages = messages.filter(m => m.role === 'system')
  if (systemMessages.length <= 1) {
    return messages
  }

  const personaMessages: Message[] = []
  const contextMessages: Message[] = []

  for (const m of systemMessages) {
    const content = typeof m.content === 'string'
      ? m.content
      : ''
    const isContext = content.startsWith('These are the contextual information retrieved')
      || content.startsWith('[ENVIRONMENTAL AWARENESS]')
      || content.includes('[CONTEXT_AWARENESS]')

    if (isContext) {
      contextMessages.push(m)
    }
    else {
      personaMessages.push(m)
    }
  }

  const uniquePersonaContents = [
    ...new Set(personaMessages.map(m => typeof m.content === 'string'
      ? m.content
      : '')),
  ]
  const dedupedPersonaContent = uniquePersonaContents.join('\n\n')

  const lastContextMessage = contextMessages[contextMessages.length - 1]
  const lastContextContent = lastContextMessage
    ? (typeof lastContextMessage.content === 'string'
        ? lastContextMessage.content
        : '')
    : ''

  const combinedContent = [dedupedPersonaContent, lastContextContent].filter(Boolean).join('\n\n')

  const nonSystemMessages = messages.filter(m => m.role !== 'system')
  return [
    { role: 'system', content: combinedContent } as Message,
    ...nonSystemMessages,
  ]
}

// Runtime auto-degrade: patterns that indicate the model/provider does not support tool calling.
const TOOLS_RELATED_ERROR_PATTERNS: RegExp[] = [
  /does not support tools/i, // Ollama
  /no endpoints found that support tool use/i, // OpenRouter
  /invalid schema for function/i, // OpenAI-compatible / Groq
  /invalid.?function.?parameters/i, // OpenAI-compatible
  /functions are not supported/i, // Azure AI Foundry
  /unrecognized request argument.+tools/i, // Azure AI Foundry
  /tool use with function calling is unsupported/i, // Google Generative AI
  /tool_use_failed/i, // Groq
  /does not support function.?calling/i, // Anthropic
  /tools?\s+(is|are)\s+not\s+supported/i, // Cloudflare Workers AI
]

export function isToolRelatedError(err: unknown): boolean {
  const msg = String(err)
  return TOOLS_RELATED_ERROR_PATTERNS.some(p => p.test(msg))
}

function filterToolsByAllowedTools(tools: Tool[] | undefined): Tool[] | undefined {
  if (!tools)
    return undefined

  const cardStore = useAiriCardStore()
  const activeCard = cardStore.activeCard
  const allowedTools = activeCard?.extensions?.airi?.generation?.known?.allowedTools

  // Default to allowing text_journal and image_journal only if allowedTools is not specifically set.
  // Advanced tools (generate_motion, mcp, web_search, filesystem) are strictly opt-in.
  if (!allowedTools) {
    return tools.filter((tool) => {
      const name = getToolName(tool)
      return !name.includes('generate_motion') && !name.includes('mcp')
    })
  }

  return tools.filter((tool) => {
    const name = getToolName(tool)
    if (name.includes('text_journal')) {
      return allowedTools.includes('text_journal')
    }
    if (name.includes('image_journal')) {
      return allowedTools.includes('image_journal')
    }
    if (name.includes('mcp_') || name.startsWith('mcp')) {
      return allowedTools.includes('mcp')
        || allowedTools.includes('web_search')
        || allowedTools.includes('filesystem')
        || allowedTools.includes('mcp_web_search')
        || allowedTools.includes('mcp_filesystem')
    }
    if (name.includes('generate_motion')) {
      return allowedTools.includes('generate_motion')
    }
    // Allow other custom/unmapped tools by default
    return true
  })
}

async function streamFrom(model: string, chatProvider: ChatProvider, messages: Message[], options?: StreamOptions) {
  const headers = options?.headers
  const chatConfig = getChatConfig(model, chatProvider)

  const settingsChat = useSettingsChat()
  const processedMessages = combineSystemMessagesIfNeeded(messages, chatConfig, settingsChat)
  const sanitized = sanitizeMessages(processedMessages, { vision: options?.vision })
  const requestOverrides = sanitizeRequestOverrides(options?.requestOverrides)
  const resolveTools = async () => {
    const tools = typeof options?.tools === 'function'
      ? await options.tools()
      : options?.tools
    return tools ?? []
  }

  const rawResolvedTools = options?.tools
    ? await resolveTools()
    : undefined
  const sanitizedTools = sanitizeTools(rawResolvedTools)

  if (sanitizedTools && sanitizedTools.length > 0) {
    debug('[llmStore] Resolved system tools before filtering:', sanitizedTools.map(getToolName))
  }
  const tools = filterToolsByAllowedTools(sanitizedTools)

  if (tools && tools.length > 0) {
    debug('Calling LLM with tools', tools.map(getToolName))
  }
  else {
    debug('Calling LLM with NO tools available')
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false
    const resolveOnce = () => {
      if (settled)
        return
      settled = true
      resolve()
    }
    const rejectOnce = (err: unknown) => {
      if (settled)
        return
      settled = true
      reject(err)
    }

    const onEvent = async (event: unknown) => {
      try {
        const streamEvent = adaptXsaiStreamEvent(event as XsaiStreamEvent)
        if (!streamEvent)
          return

        await options?.onStreamEvent?.(streamEvent)
        if (streamEvent?.type === 'finish') {
          // Without `waitForTools`, resolve on the first finish event. With it, settle via
          // `result.messages.then()`: Gemini's OpenAI proxy may return `stop` instead of
          // `tool_calls` on the first step of a multi-turn tool interaction.
          if (!options?.waitForTools)
            resolveOnce()
        }
        else if (streamEvent?.type === 'error') {
          const error = streamEvent.error ?? new Error('Stream error')
          rejectOnce(error)
        }
      }
      catch (err) {
        rejectOnce(err)
      }
    }

    try {
      const result = streamText({
        ...chatConfig,
        ...requestOverrides,
        streamOptions: {
          includeUsage: true,
        },
        maxSteps: 10,
        messages: sanitized,
        headers: {
          ...(chatConfig.headers as Record<string, string> | undefined),
          ...headers,
        },
        temperature: options?.temperature,
        top_p: options?.top_p,
        max_tokens: options?.max_tokens,
        ...(options?.contextWidth
          ? { num_ctx: options.contextWidth }
          : {}),
        // TODO: we need Automatic tools discovery
        ...(tools && tools.length > 0
          ? { tools }
          : {}),
        onEvent,
        model,
        abortSignal: options?.abortSignal,
      })

      // Catch every `streamText` promise so the main promise settles and an initial
      // handshake failure (e.g. 429) is not an unhandled rejection. `result.messages`
      // settles first; a step error before the first message also rejects.
      void result.messages.then(() => resolveOnce()).catch((err) => {
        rejectOnce(err)
        console.error('Stream messages error:', err)
      })

      void result.steps.catch((err) => {
        // If the stream steps fail before messages settle, propagate it.
        rejectOnce(err)
        console.error('Stream steps error:', err)
      })

      void result.usage.catch(err => console.error('Stream usage error:', err))

      // Derive usage from per-step final usage objects (see aggregateStepUsage) to
      // avoid the per-chunk cumulative-usage inflation in @xsai/stream-text.
      void result.steps.then(async (steps) => {
        let usage = aggregateStepUsage(steps)
        if (!usage) {
          const rawUsage = await result.usage.catch(() => undefined)
          if (rawUsage) {
            usage = aggregateStepUsage([
              { usage: rawUsage },
            ])
          }
        }
        if (usage) {
          debug('[LLM:Stream] Step usage resolved:', usage)
          onEvent({ type: 'usage', usage })
        }
        else {
          debug('[LLM:Stream] Provider returned no usage statistics for this stream')
        }
      }).catch(err => console.error('Stream steps usage error:', err))
    }
    catch (err) {
      rejectOnce(err)
    }
  })
}

async function generateFrom(model: string, chatProvider: ChatProvider, messages: Message[], options?: StreamOptions) {
  const headers = options?.headers
  const chatConfig = getChatConfig(model, chatProvider)
  const settingsChat = useSettingsChat()
  const processedMessages = combineSystemMessagesIfNeeded(messages, chatConfig, settingsChat)
  const sanitized = sanitizeMessages(processedMessages, { vision: options?.vision })
  const requestOverrides = sanitizeRequestOverrides(options?.requestOverrides)

  const resolveTools = async () => {
    const tools = typeof options?.tools === 'function'
      ? await options.tools()
      : options?.tools
    return tools ?? []
  }

  const rawResolvedTools = options?.tools
    ? await resolveTools()
    : undefined
  const sanitizedTools = sanitizeTools(rawResolvedTools)

  if (sanitizedTools && sanitizedTools.length > 0) {
    debug('[llmStore] Resolved system tools before filtering:', sanitizedTools.map(getToolName))
  }
  const tools = filterToolsByAllowedTools(sanitizedTools)

  if (tools && tools.length > 0) {
    debug('Calling LLM with tools', tools.map(getToolName))
  }
  else {
    debug('Calling LLM with NO tools available')
  }

  return await generateText({
    ...chatConfig,
    ...requestOverrides,
    maxSteps: 10,
    messages: sanitized,
    headers: {
      ...(chatConfig.headers as Record<string, string> | undefined),
      ...headers,
    },
    temperature: options?.temperature,
    top_p: options?.top_p,
    max_tokens: options?.max_tokens,
    ...(options?.contextWidth
      ? { num_ctx: options.contextWidth }
      : {}),
    model,
    ...(tools && tools.length > 0
      ? { tools }
      : {}),
  })
}

export async function attemptForToolsCompatibilityDiscovery(model: string, chatProvider: ChatProvider, _: Message[], options?: Omit<StreamOptions, 'supportsTools'>): Promise<boolean> {
  async function attempt(enable: boolean) {
    let toolsError = false
    try {
      await streamFrom(model, chatProvider, [
        { role: 'user', content: 'Hello, world!' },
      ], {
        ...options,
        supportsTools: enable,
        vision: false,
        onStreamEvent: (event) => {
          if (event.type === 'error') {
            const errStr = String(event.error)
            if (errStr.includes('does not support tools') || errStr.includes('No endpoints found that support tool use.')) {
              toolsError = true
            }
          }
        },
      })
      return !toolsError
    }
    catch (err) {
      if (toolsError)
        return false
      throw err
    }
  }

  function promiseAllWithInterval<T>(promises: (() => Promise<T>)[], interval: number): Promise<{ result?: T, error?: unknown }[]> {
    return new Promise((resolve) => {
      const results: { result?: T, error?: unknown }[] = []
      let completed = 0

      promises.forEach((promiseFn, index) => {
        setTimeout(() => {
          promiseFn()
            .then((result) => {
              results[index] = { result }
            })
            .catch((err) => {
              results[index] = { error: err }
            })
            .finally(() => {
              completed++
              if (completed === promises.length) {
                resolve(results)
              }
            })
        }, index * interval)
      })
    })
  }

  const attempts = [
    () => attempt(true),
    () => attempt(false),
  ]

  const attemptsResults = await promiseAllWithInterval<boolean | undefined>(attempts, 1000)
  if (attemptsResults.some(res => res.error)) {
    const err = new Error(`Error during tools compatibility discovery for model: ${model}. Errors: ${attemptsResults.map(res => res.error).filter(Boolean).join(', ')}`)
    err.cause = attemptsResults.map(res => res.error).filter(Boolean)
    throw err
  }

  return attemptsResults[0].result === true && attemptsResults[1].result === true
}

export const useLLM = defineStore('llm', () => {
  // Clear any legacy auto-degraded / poisoned tool compatibility cache from localStorage
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem('settings/llm/tools-compatibility-v3')
  }

  async function stream(model: string, chatProvider: ChatProvider, messages: Message[], options?: StreamOptions) {
    await streamFrom(model, chatProvider, messages, options)
  }

  function generate(model: string, chatProvider: ChatProvider, messages: Message[], options?: StreamOptions) {
    return generateFrom(model, chatProvider, messages, options)
  }

  async function generateObject<T>(
    model: string,
    chatProvider: ChatProvider,
    options: Omit<import('@proj-airi/stage-shared').StructuredOutputOptions<T>, 'model' | 'apiKey' | 'baseURL'>,
  ) {
    const { generateObject: sharedGenerateObject } = await import('@proj-airi/stage-shared')
    const chatConfig = getChatConfig(model, chatProvider)
    const settingsChat = useSettingsChat()
    const processedMessages = combineSystemMessagesIfNeeded(options.messages, chatConfig, settingsChat)

    return await sharedGenerateObject({
      ...options,
      messages: processedMessages,
      model,
      apiKey: chatConfig.apiKey,
      baseURL: String(chatConfig.baseURL),
      ...(chatConfig.fetch
        ? { fetch: chatConfig.fetch }
        : {}),
    })
  }

  async function discoverToolsCompatibility(_model: string, _chatProvider: ChatProvider, _messages: Message[], _options?: Omit<StreamOptions, 'supportsTools'>) {
    // No-op: tool usage is controlled by user settings and card configuration.
    return Promise.resolve()
  }

  async function models(apiUrl: string, apiKey: string) {
    if (apiUrl === '') {
      return []
    }

    try {
      return await listModels({
        baseURL: (apiUrl.endsWith('/')
          ? apiUrl
          : `${apiUrl}/`) as `${string}/`,
        apiKey,
      })
    }
    catch (err) {
      if (String(err).includes(`Failed to construct 'URL': Invalid URL`)) {
        return []
      }

      throw err
    }
  }

  return {
    models,
    stream,
    generate,
    generateObject,
    discoverToolsCompatibility,
  }
})

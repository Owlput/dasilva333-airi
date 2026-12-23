import type { CommonRequestOptions } from '@xsai/shared'
import type { Message } from '@xsai/shared-chat'
import type { BaseIssue, BaseSchema } from 'valibot'

import { generateObject as sharedGenerateObject } from '@proj-airi/stage-shared'

/**
 * Processes user input and generates LLM response along with thought nodes.
 */
export async function generateObject<T>(
  options: { messages: Message[], model: string, apiKey?: string, baseURL: string } & Partial<CommonRequestOptions>,
  schema: BaseSchema<unknown, T, BaseIssue<unknown>>,
): Promise<T> {
  // Use the shared canary structured output protocol
  return await sharedGenerateObject({
    ...options,
    schema,
    maxAttempts: 3,
  })
}

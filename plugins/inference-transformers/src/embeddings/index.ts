/**
 * Local semantic-embedding provider (`Xenova/bge-small-en-v1.5` via
 * `@huggingface/transformers`) and its main-thread client.
 *
 * Consumers import from here, never from `./worker.ts`.
 */
export * from './client'

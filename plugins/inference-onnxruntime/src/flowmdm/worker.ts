/**
 * FlowMDM motion worker.
 *
 * Owns the CLIP encoder, the ONNX denoising session and the 50-step loop, so the
 * main thread never drives GPU work for text-to-motion. It is an ordinary
 * `worker-sdk` runtime: `./contract` is the only thing it shares with the client,
 * and the transport is chosen on the main thread, so nothing here knows it is
 * reached over Eventa.
 *
 * Cancellation arrives as `context.signal` — the transport aborts it when the
 * caller stops consuming the stream. Returning from the loop below closes the
 * inner generator at its next step boundary, which is the whole reason the loop
 * is written as a generator.
 */

import type { OpContext } from '@proj-airi/worker-sdk/contract'

import type { FlowMdmEvent, FlowMdmGenerateRequest } from './contract'

import { serveWorker } from '@proj-airi/worker-sdk/serve'
import { createEventaServeConnection } from '@proj-airi/worker-sdk/transport/eventa-worker'

import { getClipEmbedding } from './clipEncoder'
import { flowMdmContract } from './contract'
import { getDenoisingSession, runDdimLoop } from './ddimSolver'

async function* generate(
  request: FlowMdmGenerateRequest,
  context: OpContext,
): AsyncGenerator<FlowMdmEvent> {
  // Log lines from the loaders are collected and flushed as events after each
  // await. A callback cannot yield, and inventing a channel for three stages
  // would be more machinery than the stages are worth.
  const pending: string[] = []
  const log = (message: string) => {
    pending.push(message)
  }

  yield { type: 'log', message: 'Loading CLIP text encoder (Xenova/clip-vit-base-patch32)...' }
  const embedding = await getClipEmbedding(request.prompt, log)
  for (const message of pending.splice(0))
    yield { type: 'log', message }

  if (context.signal.aborted)
    return

  yield { type: 'log', message: 'Loading ONNX motion denoiser (dasilva333/flowmdm-onnx)...' }
  const session = await getDenoisingSession(log)
  for (const message of pending.splice(0))
    yield { type: 'log', message }

  if (!session) {
    // NOTICE: preserved from the main-thread implementation — a dead session
    // still produces a (meaningless) clip rather than failing. Worth turning
    // into an error once text-to-motion has a release path that can surface it.
    yield { type: 'log', message: '[WARN] Denoiser session unavailable; the loop will run without model output.' }
  }

  if (context.signal.aborted)
    return

  for await (const event of runDdimLoop(session, embedding, request.seqLen)) {
    if (context.signal.aborted)
      return
    yield event
  }
}

serveWorker({
  contract: flowMdmContract,
  ops: { generate },
}, createEventaServeConnection())

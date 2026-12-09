/**
 * The Node lane's execution provider, from this harness' own flags.
 *
 * Which providers exist and which DXGI index is the discrete adapter belongs to
 * `@proj-airi/onnx-runner` — it owns the ONNX Runtime pin and the vocabulary of
 * execution providers. This file only reads the environment the test lane uses
 * and reports what was chosen, so a run says whether it measured the GPU:
 *
 * - `AIRI_E2E_GPU=1` asks for DirectML;
 * - `AIRI_E2E_DML_DEVICE_ID` names the adapter (default 1, the discrete one on
 *   the reference hybrid machine; 0 is the integrated adapter).
 */

import { platform, env as processEnv } from 'node:process'

import { describeExecutionProviders, resolveExecutionProviders } from '@proj-airi/onnx-runner/node-device'

const resolved = resolveExecutionProviders({
  gpu: processEnv.AIRI_E2E_GPU === '1',
  windows: platform === 'win32',
  adapterIndex: Number(processEnv.AIRI_E2E_DML_DEVICE_ID ?? 1),
})

export const NODE_DEVICE = resolved.device

/** What every suite spreads into its `from_pretrained`/`pipeline` options. */
export const NODE_DEVICE_OPTIONS = resolved.sessionOptions
  ? { device: resolved.device, session_options: resolved.sessionOptions }
  : { device: resolved.device }

/** A one-line description for the log, so a run says which provider it measured. */
export function describeNodeDevice(): string {
  return describeExecutionProviders(resolved)
}

/**
 * The same provider in ONNX Runtime's own shape, for the runtime seam.
 *
 * `NODE_DEVICE_OPTIONS` is transformers' vocabulary (`device: 'dml'`); the Node
 * entry of `@proj-airi/onnx-runner` takes `{ name, deviceId }`. Both values come
 * from the one `resolveExecutionProviders()` call above, so the transformers half
 * of the lane and the providers that build sessions themselves cannot end up
 * naming different adapters.
 */
export const NODE_ACCELERATED_PROVIDER = resolved.sessionOptions?.executionProviders[0] ?? null

/**
 * Which execution providers a Node process should ask ONNX Runtime for.
 *
 * `onnxruntime-node` on Windows ships a DirectML build beside the CPU one, and
 * `transformers` maps `device: 'dml'` onto it. That is the only GPU provider the
 * Node binding has here: its CUDA build is Linux-only, and the browser's WebGPU
 * does not exist in Node at all.
 *
 * The adapter is not a detail. DirectML takes a **DXGI adapter index**, and index
 * 0 is the integrated adapter on a hybrid machine — the same one Chromium picks
 * when it is not told otherwise. Measured on the reference laptop (RTX 2070 +
 * Intel Xe), MODNet at 512², three runs each after warm-up:
 *
 * | provider | per run |
 * | --- | ---: |
 * | `cpu` | 733 ms |
 * | DirectML, adapter 0 (integrated) | 401 ms |
 * | DirectML, adapter 1 (discrete) | 28 ms |
 *
 * So "use the GPU" has to name the adapter. The index is a parameter rather than
 * a discovered value because ONNX Runtime exposes no adapter enumeration, and
 * picking one by timing a benchmark would make a test depend on timing noise.
 *
 * The module is pure: it reads no environment and imports nothing, so the caller
 * (an app, a script, a test lane) decides what its own flags mean.
 */

export interface ExecutionProviderOptions {
  /** Ask for the GPU. Defaults to the CPU provider. */
  gpu?: boolean
  /**
   * Whether the DirectML build can exist here.
   *
   * Windows-only in `onnxruntime-node`; injected instead of read from `process`
   * so the policy is testable without spoofing a global.
   */
  windows?: boolean
  /** DXGI adapter index DirectML runs on. Defaults to 1, the discrete adapter. */
  adapterIndex?: number
}

export interface ExecutionProviderConfig {
  /** What to pass as `device` to a model loader. */
  device: 'cpu' | 'dml'
  /** What to pass as `session_options`; absent on the CPU provider. */
  sessionOptions?: { executionProviders: Array<{ name: 'dml', deviceId: number }> }
  /** True when a GPU was asked for but no GPU provider exists on this platform. */
  gpuUnavailable: boolean
}

export function resolveExecutionProviders(options: ExecutionProviderOptions = {}): ExecutionProviderConfig {
  const { gpu = false, windows = false, adapterIndex = 1 } = options

  if (!gpu)
    return { device: 'cpu', gpuUnavailable: false }

  if (!windows)
    return { device: 'cpu', gpuUnavailable: true }

  return {
    device: 'dml',
    // `session_options.executionProviders` wins over the loader's own device
    // mapping (`??=`), which is the only way to name the adapter.
    sessionOptions: {
      executionProviders: [
        { name: 'dml', deviceId: adapterIndex },
      ],
    },
    gpuUnavailable: false,
  }
}

/** A one-line description for a run log. */
export function describeExecutionProviders(config: ExecutionProviderConfig): string {
  if (config.device === 'dml')
    return `dml (DirectML adapter ${config.sessionOptions?.executionProviders[0]?.deviceId ?? 0})`
  if (config.gpuUnavailable)
    return 'cpu (no DirectML outside Windows)'
  return 'cpu'
}

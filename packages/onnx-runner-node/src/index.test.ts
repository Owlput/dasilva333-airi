/**
 * What the Node runtime decides, without loading a model.
 *
 * The tests that matter here are the translations: an engine asks for `webgpu`
 * because that is the word the browser uses, and this host has to turn that into
 * "whatever the host configured" without the engine learning the difference. A
 * second group pins the model-source rule — a URL goes through the host's fetcher,
 * a path and a buffer do not — because that hook is how the Node lane reuses the
 * same disk cache the browser lane fills.
 *
 * The policy is module state that freezes at the first session, so each case
 * re-imports the entry after `vi.resetModules()` and starts from an unconfigured
 * host, the same way `onnx-runner`'s `env.test.ts` treats the browser environment.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

type Runner = typeof import('./index')

async function loadRunner(): Promise<Runner> {
  return await import('./index')
}

beforeEach(() => {
  vi.resetModules()
  vi.restoreAllMocks()
})

describe('translateExecutionProviders', () => {
  it('answers a request the host said nothing about with its portable provider', async () => {
    const { translateExecutionProviders } = await loadRunner()

    expect(translateExecutionProviders(undefined)).toEqual(['cpu'])
    expect(translateExecutionProviders([])).toEqual(['cpu'])
    expect(translateExecutionProviders(['wasm'])).toEqual(['cpu'])
  })

  it('maps the browser words onto the host\'s pair of providers', async () => {
    const { translateExecutionProviders } = await loadRunner()
    const target = {
      accelerated: { name: 'dml', deviceId: 1 },
      portable: 'cpu',
    } as const

    // `webgpu` is "the accelerated one", `wasm` is "the portable one" — the two
    // words an engine already writes, answered by a host that has neither.
    expect(translateExecutionProviders(['webgpu'], target)).toEqual([
      { name: 'dml', deviceId: 1 },
    ])
    expect(translateExecutionProviders(['wasm'], target)).toEqual(['cpu'])
    expect(translateExecutionProviders(['webgpu', 'wasm'], target)).toEqual([
      { name: 'dml', deviceId: 1 },
      'cpu',
    ])
  })

  it('collapses the fallback chain when both words mean one provider', async () => {
    const { translateExecutionProviders } = await loadRunner()

    // An engine's `['webgpu', 'wasm']` is a preference plus a fallback; on a host
    // where both are cpu, asking twice would create the session twice.
    expect(translateExecutionProviders(['webgpu', 'wasm'])).toEqual(['cpu'])
  })

  it('passes a provider it does not know through, so a host can name one directly', async () => {
    const { translateExecutionProviders } = await loadRunner()

    expect(translateExecutionProviders(['dml', 'cuda'])).toEqual(['dml', 'cuda'])
  })

  it('names a provider with its adapter when one is configured', async () => {
    const { describeProvider } = await loadRunner()

    expect(describeProvider('cpu')).toBe('cpu')
    expect(describeProvider({ name: 'dml', deviceId: 1 })).toBe('dml:1')
    expect(describeProvider({ name: 'dml' })).toBe('dml')
  })
})

describe('configureOrt on Node', () => {
  it('reports the host\'s policy for the run log', async () => {
    const { configureOrt, describeNodeOrt } = await loadRunner()

    expect(describeNodeOrt()).toBe('node (portable: cpu, accelerated: cpu)')

    configureOrt({
      accelerated: { name: 'dml', deviceId: 1 },
    })

    expect(describeNodeOrt()).toBe('node (portable: cpu, accelerated: dml:1)')
  })

  it('does not let an engine\'s argument-less call lock out the host\'s policy', async () => {
    const { configureOrt, describeNodeOrt } = await loadRunner()

    // Several engines call `configureOrt()` at module scope. That must be
    // harmless, or a host that configures after its imports silently gets CPU.
    configureOrt()
    configureOrt({
      accelerated: { name: 'dml', deviceId: 1 },
    })

    expect(describeNodeOrt()).toContain('dml:1')
  })

  it('freezes the policy at the first session, then ignores later calls', async () => {
    const { configureOrt, describeNodeOrt, InferenceSession } = await loadRunner()

    configureOrt({
      accelerated: { name: 'dml', deviceId: 1 },
    })

    // No model needed: the policy is taken before the runtime is asked, and a
    // missing file is still a session attempt.
    await expect(InferenceSession.create('/nonexistent-e2e-model.onnx')).rejects.toThrow()
    configureOrt({ accelerated: 'cuda' })

    expect(describeNodeOrt()).toContain('dml:1')
  })

  it('warns, once, when a request for acceleration is served by the portable provider', async () => {
    const { InferenceSession } = await loadRunner()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(InferenceSession.create('/nonexistent-e2e-model.onnx', {
        executionProviders: ['webgpu'],
      })).rejects.toThrow()
    }

    const messages = warn.mock.calls.map(call => String(call[0]))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('\'webgpu\' resolved to \'cpu\'')
  })
})

describe('resolveModelSource', () => {
  it('fetches a remote URL through the host\'s fetcher, and returns its bytes', async () => {
    const { resolveModelSource } = await loadRunner()
    const bytes = new Uint8Array([1, 2, 3])
    const fetchModel = vi.fn(async () => bytes)

    const resolved = await resolveModelSource('https://huggingface.co/x/y.onnx', fetchModel)

    expect(fetchModel).toHaveBeenCalledWith('https://huggingface.co/x/y.onnx')
    expect(resolved).toBe(bytes)
  })

  it('passes a local path through without calling the fetcher', async () => {
    const { resolveModelSource } = await loadRunner()
    const fetchModel = vi.fn(async () => new Uint8Array())

    const resolved = await resolveModelSource('model-cache/huggingface.co/a/b.onnx', fetchModel)

    expect(fetchModel).not.toHaveBeenCalled()
    expect(resolved).toBe('model-cache/huggingface.co/a/b.onnx')
  })

  it('keeps a byte buffer as it is and views an ArrayBuffer as bytes', async () => {
    const { resolveModelSource } = await loadRunner()
    const source = new Uint8Array([9, 8, 7])

    expect(await resolveModelSource(source)).toBe(source)

    const view = await resolveModelSource(source.buffer)
    expect(view).toBeInstanceOf(Uint8Array)
    expect([...(view as Uint8Array)]).toEqual([9, 8, 7])
  })
})

describe('the entry\'s surface', () => {
  it('re-exports a working Tensor, so an engine\'s tensor code compiles and runs unchanged', async () => {
    const { Tensor } = await loadRunner()

    const tensor = new Tensor('float32', new Float32Array([1, 2]), [2])

    expect(tensor.dims).toEqual([2])
    expect([...(tensor.data as Float32Array)]).toEqual([1, 2])
  })
})

import type { ArtistryDriverDeclaration, ArtistryPolledJob } from './artistry-runtime'

import { describe, expect, it, vi } from 'vitest'

import { runArtistryJob } from './artistry-runtime'

/** A fetch stand-in that answers each call in order and records what it was asked. */
function recordingFetch(answers: Array<{ status?: number, body?: unknown, contentType?: string, bytes?: Uint8Array }>) {
  const calls: Array<{ url: string, init: RequestInit }> = []
  let index = 0

  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      init: init ?? {},
    })
    const answer = answers[Math.min(index, answers.length - 1)]
    index++

    const body = answer.bytes ?? answer.body
    const status = answer.status ?? 200
    // NOTICE: `Blob` only accepts an `ArrayBuffer`-backed view under the DOM lib types;
    // slicing keeps the copy honest instead of casting the whole buffer.
    const bytesView = answer.bytes
      ? answer.bytes.buffer.slice(answer.bytes.byteOffset, answer.bytes.byteOffset + answer.bytes.byteLength) as ArrayBuffer
      : undefined
    return new Response(
      bytesView
        ? new Blob([bytesView])
        : typeof body === 'string'
          ? body
          : JSON.stringify(body ?? {}),
      {
        status,
        headers: { 'content-type': answer.contentType ?? 'application/json' },
      },
    )
  }) as typeof fetch

  return { impl, calls }
}

/** A job that submits, then needs two polls before it settles. */
function pollingJob(): ArtistryPolledJob {
  return {
    submit: () => [
      {
        url: 'https://example.test/jobs',
        method: 'POST',
        body: { prompt: 'x' },
      },
    ],
    jobId: payload => (payload as { id?: string })?.id,
    poll: jobId => ({ url: `https://example.test/jobs/${jobId}` }),
    settle: (payload) => {
      const state = (payload as { state?: string })?.state
      if (state === 'done')
        return { state: 'succeeded' }
      return { state: 'running', progress: 50 }
    },
    artifact: payload => ({ url: (payload as { image?: string })?.image }),
  }
}

describe('runArtistryJob', () => {
  it('submits, polls until settled, and returns the artifact', async () => {
    const { impl, calls } = recordingFetch([
      {
        body: { id: 'job-1' },
      },
      {
        body: { state: 'running' },
      },
      {
        body: { state: 'done', image: 'https://cdn.test/1.png' },
      },
    ])
    const settlements: string[] = []

    const result = await runArtistryJob(
      pollingJob(),
      { prompt: 'a cat' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
        onSettlement: settlement => settlements.push(settlement.state),
      },
    )

    expect(result).toEqual({
      ok: true,
      artifact: { url: 'https://cdn.test/1.png' },
    })
    expect(calls.map(call => call.url)).toEqual([
      'https://example.test/jobs',
      'https://example.test/jobs/job-1',
      'https://example.test/jobs/job-1',
    ])
    // The submit is a POST with the JSON body the driver asked for.
    expect(calls[0].init.method).toBe('POST')
    expect(calls[0].init.body).toBe('{"prompt":"x"}')
    // Queued, one running poll, then the settle that carried the picture.
    expect(settlements).toEqual(['running', 'running', 'succeeded'])
  })

  it('runs every submit call in order and reads the job id from the last one', async () => {
    const { impl, calls } = recordingFetch([
      {
        body: { uploaded: 'source.png' },
      },
      {
        body: { id: 'job-2' },
      },
      {
        body: { state: 'done', image: 'https://cdn.test/2.png' },
      },
    ])
    const result = await runArtistryJob(
      {
        ...pollingJob(),
        submit: () => [
          { url: 'https://example.test/upload', method: 'POST' },
          { url: 'https://example.test/jobs', method: 'POST' },
        ],
      },
      { prompt: 'x' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
      },
    )

    expect(result.ok).toBe(true)
    expect(calls[0].url).toBe('https://example.test/upload')
    expect(calls[1].url).toBe('https://example.test/jobs')
  })

  it('answers a direct-image driver with the bytes instead of polling', async () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const { impl, calls } = recordingFetch([
      { bytes: png, contentType: 'image/png' },
    ])

    const result = await runArtistryJob(
      {
        kind: 'direct',
        submit: () => [
          { url: 'https://example.test/image.png?prompt=cat' },
        ],
      },
      { prompt: 'cat' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
      },
    )

    expect(result.ok).toBe(true)
    expect(result.artifact?.url).toBe('https://example.test/image.png?prompt=cat')
    // The bytes come back base64-encoded, readable without a Node `Buffer`.
    expect([
      ...atob(result.artifact?.base64 ?? ''),
    ].map(char => char.charCodeAt(0))).toEqual([...png])
    expect(calls).toHaveLength(1)
  })

  it('reads the picture out of an inline JSON answer', async () => {
    const { impl, calls } = recordingFetch([
      {
        body: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: { data: 'aGVsbG8=' },
                  },
                ],
              },
            },
          ],
        },
      },
    ])

    const result = await runArtistryJob(
      {
        kind: 'inline',
        submit: () => ({
          url: 'https://example.test/generate',
          method: 'POST',
          body: { prompt: 'x' },
        }),
        artifact: payload => ({
          base64: (payload as any)?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data,
        }),
      },
      { prompt: 'x' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
      },
    )

    expect(result).toEqual({
      ok: true,
      artifact: { base64: 'aGVsbG8=' },
    })
    expect(calls).toHaveLength(1)
  })

  it('reports the provider message when a request fails', async () => {
    const { impl } = recordingFetch([
      { status: 402, body: 'payment required' },
    ])

    const result = await runArtistryJob(
      pollingJob(),
      { prompt: 'x' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
      },
    )

    expect(result.ok).toBe(false)
    expect(result.error).toContain('402')
    expect(result.error).toContain('payment required')
  })

  it('fails when the provider settles without an image', async () => {
    const { impl } = recordingFetch([
      {
        body: { id: 'job-3' },
      },
      {
        body: { state: 'done' },
      },
    ])

    const result = await runArtistryJob(
      {
        ...pollingJob(),
        artifact: undefined,
      },
      { prompt: 'x' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
      },
    )

    expect(result).toEqual({ ok: false, error: 'The provider finished without returning an image.' })
  })

  it('fails when the submit answer carries no job id', async () => {
    const { impl } = recordingFetch([
      { body: {} },
    ])

    const result = await runArtistryJob(
      pollingJob(),
      { prompt: 'x' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
      },
    )

    expect(result).toEqual({ ok: false, error: 'The provider did not return a job to track.' })
  })

  it('stops at the timeout instead of polling forever', async () => {
    const { impl } = recordingFetch([
      {
        body: { id: 'job-4' },
      },
      {
        body: { state: 'running' },
      },
    ])

    const result = await runArtistryJob(
      pollingJob(),
      { prompt: 'x' },
      {},
      {
        fetch: impl,
        sleep: async () => {},
        timeoutMs: 0,
      },
    )

    expect(result.ok).toBe(false)
    expect(result.error).toContain('timed out')
  })

  it('reports cancellation rather than a transport error', async () => {
    const controller = new AbortController()
    const { impl } = recordingFetch([
      {
        body: { id: 'job-5' },
      },
      {
        body: { state: 'running' },
      },
    ])
    const aborting = (async (url: string | URL | Request, init?: RequestInit) => {
      controller.abort()
      await impl(url, init)
      throw new DOMException('Aborted', 'AbortError')
    }) as typeof fetch

    const result = await runArtistryJob(
      pollingJob(),
      { prompt: 'x' },
      {},
      {
        fetch: aborting,
        sleep: async () => {},
        signal: controller.signal,
      },
    )

    expect(result).toEqual({ ok: false, error: 'Cancelled.' })
  })

  it('stops at a cancel signal even when the poll answers keep saying running', async () => {
    const controller = new AbortController()
    const { impl } = recordingFetch([
      {
        body: { id: 'job-6' },
      },
      {
        body: { state: 'running' },
      },
    ])

    const result = await runArtistryJob(
      pollingJob(),
      { prompt: 'x' },
      {},
      {
        fetch: impl,
        signal: controller.signal,
        sleep: async () => {
          controller.abort()
        },
      },
    )

    expect(result).toEqual({ ok: false, error: 'Cancelled.' })
  })

  it('leaves the vendor name and fields to the driver module', () => {
    const declaration: ArtistryDriverDeclaration = {
      name: 'Test vendor',
      fields: [
        { key: 'apiKey', label: 'API key', control: 'password' },
      ],
      job: pollingJob(),
    }

    expect(declaration.fields?.[0].control).toBe('password')
  })
})

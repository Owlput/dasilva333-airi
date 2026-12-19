import type { GraphRunHandle, GraphSpec } from '@proj-airi/multimodal-sdk'

import { createMediaHost } from '@proj-airi/multimodal-sdk'
import { displaySource, listMicrophoneSources, microphoneSource } from '@proj-airi/multimodal-source-browser-capture'
import { describe, expect, it } from 'vitest'

const microphoneGraph: GraphSpec = {
  nodes: [
    {
      id: 'input',
      type: 'source.input',
      config: {
        accepts: {
          mediaKinds: ['audio'],
          evidence: ['audio'],
          timing: 'live',
        },
      },
    },
  ],
  edges: [],
  outputs: [
    {
      name: 'stream',
      from: { node: 'input', port: 'out' },
    },
  ],
}

async function stopRun(run: GraphRunHandle): Promise<void> {
  await run.stop()
  await run.outcome
}

describe('browser capture sources in a real browser', () => {
  it('opens a live microphone stream through a graph and ends its audio track when the run stops', async () => {
    const host = createMediaHost({ id: 'microphone-e2e' })
    const source = microphoneSource({ id: 'microphone:e2e', label: 'E2E microphone' })
    host.registerSource(source)
    expect(host.sourcesFor({
      mediaKinds: ['audio'],
      evidence: ['audio'],
      timing: 'live',
    }).map(candidate => candidate.id)).toEqual([source.id])

    const run = host.startGraph(microphoneGraph, {
      sources: { input: source.id },
    })
    let track: MediaStreamTrack | undefined
    try {
      const first = await run.open('stream')[Symbol.asyncIterator]().next()
      expect(first.done).toBe(false)
      const stream = first.value as MediaStream
      expect(stream).toBeInstanceOf(MediaStream)
      expect(stream.getVideoTracks()).toHaveLength(0)
      track = stream.getAudioTracks()[0]
      expect(track).toBeDefined()
      expect(track?.readyState).toBe('live')
    }
    finally {
      await stopRun(run)
    }
    expect(track?.readyState).toBe('ended')
  })

  it('lists real audio input devices and opens a listed microphone connection', async () => {
    const sources = await listMicrophoneSources()
    expect(sources.length).toBeGreaterThan(0)
    const listed = sources[0]
    const host = createMediaHost({ id: 'microphone-list-e2e' })
    host.registerSource(listed)
    const run = host.startGraph(microphoneGraph, {
      sources: { input: listed.id },
    })

    let track: MediaStreamTrack | undefined
    try {
      const first = await run.open('stream')[Symbol.asyncIterator]().next()
      expect(first.done).toBe(false)
      track = (first.value as MediaStream).getAudioTracks()[0]
      expect(track).toBeDefined()
      expect(track?.readyState).toBe('live')
    }
    finally {
      await stopRun(run)
    }
    expect(track?.readyState).toBe('ended')
  })

  it('opens a real display stream through a graph and ends its video track when the run stops', async () => {
    const host = createMediaHost({ id: 'display-e2e' })
    const source = displaySource({ id: 'display:e2e', label: 'E2E display' })
    host.registerSource(source)
    const graph: GraphSpec = {
      nodes: [
        {
          id: 'input',
          type: 'source.input',
          config: {
            accepts: {
              mediaKinds: ['video'],
              evidence: ['picture'],
              timing: 'live',
            },
          },
        },
      ],
      edges: [],
      outputs: [
        {
          name: 'stream',
          from: { node: 'input', port: 'out' },
        },
      ],
    }
    const run = host.startGraph(graph, {
      sources: { input: source.id },
    })

    let track: MediaStreamTrack | undefined
    try {
      const first = await run.open('stream')[Symbol.asyncIterator]().next()
      expect(first.done).toBe(false)
      const stream = first.value as MediaStream
      expect(stream).toBeInstanceOf(MediaStream)
      expect(stream.getAudioTracks()).toHaveLength(0)
      track = stream.getVideoTracks()[0]
      expect(track).toBeDefined()
      expect(track?.readyState).toBe('live')
    }
    finally {
      await stopRun(run)
    }
    expect(track?.readyState).toBe('ended')
  })
})

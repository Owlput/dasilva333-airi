import type { BrowserCaptureStream, BrowserCaptureTrack } from './index'

import { describe, expect, it, vi } from 'vitest'

import { displaySource, listMicrophoneSources, microphoneSource } from './index'

function fakeCapture(kind: 'audio' | 'video') {
  const listeners = new Set<() => void>()
  let stopped = 0
  const track: BrowserCaptureTrack = {
    kind,
    stop() {
      stopped++
    },
    addEventListener(_type, listener) {
      listeners.add(listener)
    },
  }
  const stream: BrowserCaptureStream = {
    getTracks: () => [track],
  }
  return {
    stream,
    end() {
      for (const listener of listeners)
        listener()
    },
    stopCount: () => stopped,
  }
}

describe('browser capture sources', () => {
  it('opens a live microphone stream and stops it when the source signal aborts', async () => {
    const fake = fakeCapture('audio')
    const getUserMedia = vi.fn(async () => fake.stream)
    const source = microphoneSource({
      id: 'microphone:test',
      label: 'Test microphone',
      constraints: { echoCancellation: true },
      mediaDevices: { getUserMedia },
    })

    expect(source).toMatchObject({
      id: 'microphone:test',
      label: 'Test microphone',
      kind: 'media-stream',
      declaration: {
        mediaKinds: ['audio'],
        evidence: ['audio'],
        timing: 'live',
      },
    })

    const controller = new AbortController()
    const session = await source.open({ signal: controller.signal })
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true },
      video: false,
    })
    const iterator = session.values[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ value: fake.stream, done: false })
    controller.abort()
    await expect(iterator.next()).resolves.toEqual({ value: undefined, done: true })
    expect(fake.stopCount()).toBe(1)
    await session.close()
  })

  it('ends a microphone source when its track ends', async () => {
    const fake = fakeCapture('audio')
    const source = microphoneSource({
      mediaDevices: {
        getUserMedia: async () => fake.stream,
      },
    })
    const session = await source.open({ signal: new AbortController().signal })
    const iterator = session.values[Symbol.asyncIterator]()
    await iterator.next()
    fake.end()
    await expect(iterator.next()).resolves.toEqual({ value: undefined, done: true })
    expect(fake.stopCount()).toBe(1)
  })

  it('lists audio inputs as microphone connections', async () => {
    const fake = fakeCapture('audio')
    const getUserMedia = vi.fn(async () => fake.stream)
    const sources = await listMicrophoneSources({
      mediaDevices: {
        getUserMedia,
        enumerateDevices: async () => [
          { kind: 'audioinput', deviceId: 'mic-1', label: 'Desk mic' },
          { kind: 'audiooutput', deviceId: 'speaker-1', label: 'Speakers' },
        ],
      },
    })

    expect(sources.map(source => ({ id: source.id, label: source.label }))).toEqual([
      { id: 'microphone:mic-1', label: 'Desk mic' },
    ])
    await sources[0].open({ signal: new AbortController().signal })
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        deviceId: { exact: 'mic-1' },
      },
      video: false,
    })
  })

  it('opens a display stream with video only and picture evidence', async () => {
    const fake = fakeCapture('video')
    const getDisplayMedia = vi.fn(async () => fake.stream)
    const source = displaySource({
      id: 'display:test',
      mediaDevices: { getDisplayMedia },
    })
    const session = await source.open({ signal: new AbortController().signal })

    expect(source.declaration).toEqual({
      mediaKinds: ['video'],
      evidence: ['picture'],
      timing: 'live',
    })
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false })
    expect(fake.stopCount()).toBe(0)
    await session.close()
    expect(fake.stopCount()).toBe(1)
  })

  it('maps a denied browser permission to permission-denied', async () => {
    const source = microphoneSource({
      mediaDevices: {
        getUserMedia: async () => {
          throw new DOMException('denied', 'NotAllowedError')
        },
      },
    })
    await expect(source.open({ signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'permission-denied',
    })
  })
})

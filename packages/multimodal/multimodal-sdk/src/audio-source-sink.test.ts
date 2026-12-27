import type { AudioCaptureRuntime, LiveMediaStreamCapture } from './runtime'

import { describe, expect, it, vi } from 'vitest'

import { createAudioSourcesAndSinks } from './audio-source-sink'

const microphoneArray = { id: 'microphone-array', label: 'USB Microphone Array' }
const communicationsMicrophone = { id: 'communications', label: 'Microphone Array (Communications)' }
const defaultMicrophone = { id: 'default', label: 'Default Microphone' }
const speakers = { id: 'speakers', label: 'Built-in Speakers' }
const headset = { id: 'headset', label: 'USB Headset' }

function fakeCapture(stream: MediaStream): LiveMediaStreamCapture {
  return {
    stream,
    runId: 'run-1',
    outcome: new Promise(() => {}),
    stop: vi.fn(async () => ({ status: 'stopped' as const })),
  }
}

function createRuntime(overrides: {
  sources?: typeof microphoneArray[]
  sinks?: typeof speakers[]
} = {}) {
  const capture = fakeCapture({} as MediaStream)
  const sources = overrides.sources ?? [defaultMicrophone, communicationsMicrophone, microphoneArray]
  const sinks = overrides.sinks ?? [speakers, headset]
  const runtime: AudioCaptureRuntime = {
    sourcesAndSinks: {
      list: vi.fn(async () => ({ sources, sinks })),
      requestAccess: vi.fn(async () => {}),
      openSource: vi.fn(async () => capture),
      watch: vi.fn(() => () => {}),
    },
    useAudioRecorder: vi.fn(),
  }
  return { runtime, capture }
}

describe('audio sources and sinks', () => {
  it('is unavailable with empty lists when no audio runtime exists', async () => {
    const manager = createAudioSourcesAndSinks(() => undefined)
    const listener = vi.fn()
    manager.subscribe(listener)

    await manager.refresh()
    expect(manager.getSnapshot()).toMatchObject({
      available: false,
      sources: [],
      sinks: [],
      stream: undefined,
    })
    expect(listener).toHaveBeenCalled()
    await expect(manager.start()).resolves.toBeUndefined()
    await expect(manager.requestAccess()).resolves.toBeUndefined()
  })

  it('lists sources and sinks and chooses the preferred source', async () => {
    const { runtime } = createRuntime()
    const manager = createAudioSourcesAndSinks(() => runtime)

    await manager.refresh()

    expect(manager.getSnapshot()).toMatchObject({
      available: true,
      sources: [defaultMicrophone, communicationsMicrophone, microphoneArray],
      sinks: [speakers, headset],
      selectedSourceId: 'microphone-array',
      selectedSourceLabel: 'USB Microphone Array',
      selectedSinkId: '',
      selectedSinkLabel: 'Default Output Device',
    })
  })

  it('requests access for the selected source before refreshing the inventory', async () => {
    const { runtime } = createRuntime()
    const manager = createAudioSourcesAndSinks(() => runtime)
    await manager.refresh()
    vi.mocked(runtime.sourcesAndSinks.list).mockClear()

    await manager.requestAccess()

    expect(runtime.sourcesAndSinks.requestAccess).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: { exact: 'microphone-array' },
    }))
    expect(runtime.sourcesAndSinks.list).toHaveBeenCalledOnce()
    expect(manager.getSnapshot()).toMatchObject({ access: 'granted', error: undefined })
  })

  it('retains the selected source when its device disappears', async () => {
    const { runtime } = createRuntime()
    const manager = createAudioSourcesAndSinks(() => runtime)
    await manager.refresh()
    vi.mocked(runtime.sourcesAndSinks.list).mockResolvedValue({ sources: [defaultMicrophone], sinks: [] })

    await manager.refresh()

    expect(manager.getSnapshot().selectedSourceId).toBe('default')
  })

  it('starts and stops the selected source through the runtime adapter', async () => {
    const { runtime, capture } = createRuntime()
    const manager = createAudioSourcesAndSinks(() => runtime)
    await manager.refresh()

    await manager.start()
    expect(runtime.sourcesAndSinks.openSource).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: { exact: 'microphone-array' },
    }))
    expect(manager.getSnapshot().stream).toBe(capture.stream)

    manager.stop()
    expect(capture.stop).toHaveBeenCalledOnce()
    expect(manager.getSnapshot().stream).toBeUndefined()
  })

  it('stops an active source when the runtime becomes unavailable', async () => {
    const fixture = createRuntime()
    let available: AudioCaptureRuntime | undefined = fixture.runtime
    const manager = createAudioSourcesAndSinks(() => available)
    await manager.refresh()
    await manager.start()

    available = undefined
    await manager.refresh()

    expect(fixture.capture.stop).toHaveBeenCalledOnce()
    expect(manager.getSnapshot()).toMatchObject({ available: false, stream: undefined })
  })

  it('restarts an active source when the selected source changes', async () => {
    const { runtime, capture } = createRuntime()
    const manager = createAudioSourcesAndSinks(() => runtime)
    await manager.refresh()
    await manager.start()

    manager.selectSource('default')
    await Promise.resolve()
    await Promise.resolve()

    expect(capture.stop).toHaveBeenCalledOnce()
    expect(runtime.sourcesAndSinks.openSource).toHaveBeenLastCalledWith(expect.objectContaining({
      deviceId: { exact: 'default' },
    }))
    expect(manager.getSnapshot().selectedSourceId).toBe('default')
  })

  it('reports access failure and does not throw when access is unavailable', async () => {
    const { runtime } = createRuntime()
    vi.mocked(runtime.sourcesAndSinks.requestAccess).mockRejectedValue(new Error('denied'))
    const manager = createAudioSourcesAndSinks(() => runtime)

    await expect(manager.requestAccess()).rejects.toThrow('denied')
    expect(manager.getSnapshot()).toMatchObject({ access: 'denied', error: 'denied' })
  })

  it('applies the selected sink to current and later registered targets', async () => {
    const { runtime } = createRuntime()
    const manager = createAudioSourcesAndSinks(() => runtime)
    await manager.refresh()
    const first = vi.fn(async () => {})
    const second = vi.fn(async () => {})
    const unbindFirst = manager.bindSink({ setSinkId: first })

    expect(first).toHaveBeenCalledWith('')
    manager.selectSink('headset')
    expect(first).toHaveBeenLastCalledWith('headset')

    const unbindSecond = manager.bindSink({ setSinkId: second })
    expect(second).toHaveBeenCalledWith('headset')

    unbindFirst()
    first.mockClear()
    manager.selectSink('speakers')
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenLastCalledWith('speakers')

    unbindSecond()
    manager.dispose()
  })

  it('refreshes the inventory when the adapter reports a device change', async () => {
    const { runtime } = createRuntime()
    let notify = () => {}
    vi.mocked(runtime.sourcesAndSinks.watch).mockImplementation((listener) => {
      notify = listener
      return () => {}
    })
    const manager = createAudioSourcesAndSinks(() => runtime)
    await manager.refresh()
    vi.mocked(runtime.sourcesAndSinks.list).mockClear()

    notify()
    await Promise.resolve()
    await Promise.resolve()

    expect(runtime.sourcesAndSinks.list).toHaveBeenCalledOnce()
    manager.dispose()
  })
})

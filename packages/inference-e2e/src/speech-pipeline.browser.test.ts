/**
 * One predetermined sentence through the whole speech-observation pipeline:
 * real local Kokoro synthesis -> decoded PCM playback -> multimodal speech analysis ->
 * the window speech-frame bus -> the read-only HostServices.speech port a model driver reads.
 *
 * The browser drives real WebAudio and the real wLipSync AudioWorklet. The only stand-in is the
 * model driver's HostServices container, because this lane observes the contract boundary rather
 * than rendering a particular model.
 */
import type { AudioClip } from '@proj-airi/inference-sdk/provider-contract'
import type { SpeechAnalysisFrame, SpeechAnalysisSession } from '@proj-airi/multimodal-sdk'
import type { CueChannel, HostLogger, HostPromptService, HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { getKokoroProvider } from '@proj-airi/inference-kokoro'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav } from '@proj-airi/inference-sdk/provider-contract'
import { createSpeechAnalysisRuntime } from '@proj-airi/multimodal-audio-capture'
import { getSpeechAnalysisRuntime, getSpeechFrameBus, registerSpeechAnalysisRuntime } from '@proj-airi/multimodal-sdk'
import { createDriverWindowServices, HostWindowKind } from '@proj-airi/stage-renderer-sdk/host-services'
import { beforeAll, describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'

import { expectOk, stamp } from './support/provider'

import './support/runtime'

const PHRASE = 'Hello from the local speech pipeline. The owl opens its mouth.'
let clip: AudioClip

beforeAll(async () => {
  const provider = await getKokoroProvider()
  const startedAt = Date.now()
  expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q8' }), 'activate kokoro q8')
  clip = await settle(provider.invoke({ text: PHRASE, voice: 'af_heart' }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
  stamp(`synthesised ${clip.samples.length} samples at ${clip.sampleRate}Hz`, startedAt)
})

function createDriverSpeechProbe() {
  const frames: SpeechAnalysisFrame[] = []
  const logger: HostLogger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  }
  const cues: CueChannel = {
    send: async () => { throw new Error('The speech probe never sends cues') },
    subscribe: () => () => {},
  }
  const storage: HostStorageInterface = {
    get: async <T>() => undefined as T | undefined,
    set: async <T>(_key: string, _value: T) => {},
    getBytes: async () => undefined,
    setBytes: async () => {},
    remove: async () => {},
    keys: async () => [],
    watch: () => () => {},
  }
  const prompt: HostPromptService = {
    publish: () => {},
    onResolution: () => () => {},
  }
  const services = createDriverWindowServices({
    driverId: 'ai.moeru.airi.e2e.speech-probe',
    cues,
    storage,
    prompt,
    logger,
    windowKind: HostWindowKind.ACTING,
  })
  const unsubscribe = services.speech!.subscribe(frame => frames.push(frame))
  return { frames, unsubscribe }
}

async function playThroughPipeline(): Promise<{
  busFrames: SpeechAnalysisFrame[]
  driverFrames: SpeechAnalysisFrame[]
  contextState: AudioContextState
  duration: number
}> {
  const audioContext = new AudioContext()
  const busFrames: SpeechAnalysisFrame[] = []
  const stopBusObserver = getSpeechFrameBus().subscribe(frame => busFrames.push(frame))
  const driver = createDriverSpeechProbe()
  const withdrawRuntime = registerSpeechAnalysisRuntime(createSpeechAnalysisRuntime())
  let session: SpeechAnalysisSession | undefined
  let stopSessionObserver: (() => void) | undefined

  try {
    await audioContext.resume()
    const audioBuffer = await audioContext.decodeAudioData(encodeWav(clip))
    session = await getSpeechAnalysisRuntime().create({
      audioContext,
      options: {
        frameIntervalMs: 20,
        mouthUpdateIntervalMs: 20,
        mouthLerpWindowMs: 20,
      },
    })
    stopSessionObserver = session.subscribe(frame => getSpeechFrameBus().publish(frame))

    const source = audioContext.createBufferSource()
    source.buffer = audioBuffer
    source.connect(audioContext.destination)
    session.connectSource(source)

    const ended = new Promise<void>((resolve) => {
      source.addEventListener('ended', () => resolve(), { once: true })
    })
    source.start()
    await ended
    await new Promise(resolve => setTimeout(resolve, 120))

    // The host publishes the session's output; close publishes the single final silent frame.
    await session.close()
    session = undefined
    stopSessionObserver()
    stopSessionObserver = undefined
    const framesAtClose = driver.frames.length
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(driver.frames).toHaveLength(framesAtClose)
    source.disconnect()

    return {
      busFrames,
      driverFrames: driver.frames,
      contextState: audioContext.state,
      duration: audioBuffer.duration,
    }
  }
  finally {
    stopSessionObserver?.()
    await session?.close()
    stopBusObserver()
    driver.unsubscribe()
    withdrawRuntime()
    await audioContext.close()
  }
}

describe('text to model-driver speech frames', () => {
  it('takes predetermined text through local TTS, live WebAudio analysis and the driver host-services speech port', async () => {
    let run: Promise<Awaited<ReturnType<typeof playThroughPipeline>>> | undefined
    const button = document.createElement('button')
    button.textContent = 'Play the local speech pipeline'
    button.addEventListener('click', () => {
      run = playThroughPipeline()
    }, { once: true })
    document.body.append(button)

    // A trusted click unlocks AudioContext in Chromium, matching a user pressing play.
    await page.getByRole('button', { name: 'Play the local speech pipeline' }).click()
    if (!run)
      throw new Error('The play button did not start the pipeline')
    const result = await run

    expect(result.contextState).toBe('running')
    expect(result.duration).toBeGreaterThan(1)
    expect(result.driverFrames.length).toBeGreaterThan(20)
    expect(result.driverFrames).toEqual(result.busFrames)

    const rms = result.driverFrames.map(frame => frame.rms)
    const mouthOpen = result.driverFrames.flatMap(frame => frame.mouthOpen === undefined ? [] : [frame.mouthOpen])
    const peakRms = Math.max(...rms)
    const peakMouth = Math.max(...mouthOpen)
    const visemes = new Set(result.driverFrames.flatMap(frame => frame.viseme === undefined ? [] : [frame.viseme]))
    console.info(`[speech-pipeline] clip=${result.duration.toFixed(2)}s frames=${result.driverFrames.length} peakRms=${peakRms.toFixed(3)} peakMouth=${peakMouth.toFixed(3)} visemes=${[...visemes].join(',')}`)
    expect(peakRms).toBeGreaterThan(0.005)
    expect(peakMouth).toBeGreaterThan(0.005)
    expect(visemes.size).toBeGreaterThan(1)
    expect(result.driverFrames.every((frame, index) => index === 0 || frame.at >= result.driverFrames[index - 1]!.at)).toBe(true)
    expect(result.driverFrames.at(-1)).toMatchObject({ rms: 0, mouthOpen: 0 })
  })
})

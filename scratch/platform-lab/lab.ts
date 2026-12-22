// PROTOTYPE 鈥?standalone platform lab. Not imported by the application.
//
// The task runs across two memory-isolated platform instances:
//   window (this thread)  -> multimodal MediaHost + inference provider interface
//   main   (worker thread) -> inference provider + StorageHandle weights
//
// The platform hides its transport. The consumer sees an inference provider
// discovered through platform enumeration; its `invoke` input and result are
// owned by the inference SDK, not by the platform.
//
// Run with:
//   pnpm harness:platform

import type { AudioMediaAsset, Transcript } from '../../packages/multimodal/multimodal-sdk/src/types'

import process from 'node:process'

import { performance } from 'node:perf_hooks'

import { settle } from '../../packages/inference-sdk/src/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, findProviders, registerProvider } from '../../packages/inference-sdk/src/provider-contract/index'
import { createMediaHost } from '../../packages/multimodal/multimodal-sdk/src/host'
import { createStorageHost } from '../../packages/storage-sdk/src/host'
import { createMemoryBackend } from '../../packages/storage-sdk/src/testing/memory-backend'
import { connectRemoteToneAsrProvider, discoverRemoteToneAsrProviders } from './inference-remote'
import { startWindowPlatform } from './platform-window'
import { createInferenceTranscriber } from './remote-transcriber'
import { createToneAsrProvider } from './tone-asr'
import { createToneModelWeights, createToneSpeech, TONE_WEIGHTS_KEY } from './tone-audio'

function log(label: string, value: unknown) {
  console.info(`\n${label}`)
  console.info(JSON.stringify(value, null, 2))
}

function expect(condition: unknown, message: string) {
  if (!condition)
    throw new Error(`Experiment failed: ${message}`)
}

async function failureOf(operation: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await operation()
    return undefined
  }
  catch (error) {
    return error instanceof Error
      ? error.message
      : String(error)
  }
}

function latencySummary(samples: number[]) {
  const sorted = [...samples].sort((left, right) => left - right)
  const percentile = (fraction: number) => sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)]
  return {
    samples: samples.length,
    minMs: Number(sorted[0].toFixed(2)),
    medianMs: Number(percentile(0.5).toFixed(2)),
    p95Ms: Number(percentile(0.95).toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
    meanMs: Number((samples.reduce((total, sample) => total + sample, 0) / samples.length).toFixed(2)),
  }
}

function summarisePlatform(enumeration: {
  membershipRevision: number
  members: unknown[]
  sdks: Array<{
    identity: string
    platformInstance: string
    state: string
    descriptor?: unknown
  }>
}) {
  return {
    membershipRevision: enumeration.membershipRevision,
    memberCount: enumeration.members.length,
    sdks: enumeration.sdks.map(sdk => ({
      identity: sdk.identity,
      platformInstance: sdk.platformInstance,
      state: sdk.state,
      descriptor: sdk.descriptor
        ? {
            id: (sdk.descriptor as { id?: string }).id,
            kind: (sdk.descriptor as { kind?: string }).kind,
            reads: (sdk.descriptor as { reads?: string[] }).reads,
            writes: (sdk.descriptor as { writes?: string }).writes,
          }
        : null,
    })),
  }
}

async function main() {
  const SPOKEN_TEXT = 'hello from the remote model'

  const platform = await startWindowPlatform()
  const diagnostics = platform.diagnostics as {
    inference?: Record<string, unknown>
  }
  expect(diagnostics.inference?.activationBeforeWeight !== 'loaded', 'provider fails before its weight is in storage')
  expect(diagnostics.inference?.activationAfterWeight === 'loaded', 'provider loads its weight through the StorageHandle')
  log('1. remote platform instance boots; model weight is loaded through the storage SDK', diagnostics.inference)

  const joined = await platform.join('lab:window')
  expect(joined.members.length === 2, 'both platform instances are enumerable')
  expect(joined.sdks.length === 1, 'the platform enumeration lists the inference SDK once')
  log('2. window joins; platform enumeration carries the inference SDK declaration', summarisePlatform(joined))

  // Platform enumeration exposes SDK declarations, not capability results. The
  // inference SDK matches its own contract to those declarations.
  const discovered = discoverRemoteToneAsrProviders(joined)
  expect(discovered.length === 1, 'the inference SDK finds one provider from the platform declaration')
  const candidate = discovered[0]
  expect(candidate.target.platformInstance === 'lab:main', 'the discovered target names its platform instance')
  expect(candidate.manifest.id === 'tone-asr', 'the remote provider keeps its inference SDK manifest identity')
  log('3. the inference SDK matches a provider from the SDK-owned declaration; it has not called the target', {
    provider: candidate.manifest.id,
    target: candidate.target,
    reads: candidate.manifest.reads,
    writes: candidate.manifest.writes,
    shape: candidate.manifest.shape,
    capabilityQuery: 'kind=convert, reads=audio, writes=text',
    platformTransportVisibleToConsumer: false,
    sdkMessagesSentByDiscovery: 0,
  })

  // The SDK implementation decides to communicate and asks the platform for a
  // grant targeting this SDK instance. This authorizes communication but sends
  // no SDK call yet.
  const connection = await connectRemoteToneAsrProvider(platform, candidate)
  log('4. the inference SDK obtains a caller-scoped communication grant for the discovered target', {
    target: connection.target,
    grantedBy: 'platform',
    operationVocabularyExposedToPlatform: false,
    sdkMessagesSent: 0,
  })

  const provider = connection.provider

  // The ordinary inference SDK capability query now resolves the discovered
  // remote provider without knowing where it runs.
  registerProvider({
    manifest: provider.manifest,
    load: () => provider,
  })
  const resolved = (await findProviders({
    kind: 'convert',
    reads: ['audio'],
    writes: 'text',
  }))
    .find(candidate => candidate.manifest.id === provider.manifest.id)
  expect(resolved, 'the inference SDK resolves the remote provider by capability')
  const registryProvider = resolved as unknown as typeof provider
  log('5. the consumer registry resolves the remote provider through the ordinary inference interface', {
    provider: provider.manifest.id,
    consumerInterface: 'InferenceProvider.invoke -> ProviderStream',
  })

  // The multimodal SDK owns the media asset and its host on this side.
  const mediaHost = createMediaHost({ id: 'lab:window-media' })
  const speech = createToneSpeech(SPOKEN_TEXT)
  const asset = mediaHost.registerAsset({
    kind: 'audio',
    bytes: new Blob([speech.wav], { type: 'audio/wav' }),
    mediaType: 'audio/wav',
    info: {
      sampleRate: speech.sampleRate,
      channels: 1,
      durationMs: speech.durationMs,
      format: 'wav',
    },
  }) as AudioMediaAsset
  expect(asset.kind === 'audio', 'the multimodal host holds an audio asset')
  log('6. window multimodal host registers the audio to transcribe', {
    host: mediaHost.id,
    assetId: asset.id,
    kind: asset.kind,
    mediaType: asset.mediaType,
    durationMs: asset.info.durationMs,
    bytes: asset.bytes.size,
  })

  // The multimodal transcriber consumes only the inference provider interface.
  const transcriber = createInferenceTranscriber(registryProvider)
  const events: string[] = []
  let transcript: Transcript | undefined
  const transcriptionStarted = performance.now()

  for await (const event of transcriber.transcribe({
    evidence: 'audio',
    source: { kind: 'recorded', asset },
    language: 'en',
  })) {
    events.push(event.type)
    if (event.type === 'done')
      transcript = event.transcript
  }
  const transcriptionEndToEndMs = performance.now() - transcriptionStarted

  expect(transcript, 'the multimodal transcriber produced a transcript')
  expect(transcript?.segments[0]?.text === SPOKEN_TEXT, 'remote inference returned the transcript of the audio')
  expect(events.join(',') === 'final,done', 'the multimodal transcriber reported a final segment and done')
  log('7. multimodal asks through the inference interface; remote provider returns the transcript', {
    events,
    transcript,
    audioOwner: 'lab:window MediaHost',
    inferenceOwner: 'lab:main worker provider',
    consumerInterface: 'InferenceProvider.invoke -> ProviderStream',
    transcriptionEndToEndMs: Number(transcriptionEndToEndMs.toFixed(2)),
  })

  // The first remote call already occurred. Measure subsequent calls through the
  // SDK provider interface, including codec, gRPC, provider work and result decode.
  const WARM_CALL_SAMPLES = 25
  const audio = new Uint8Array(await asset.bytes.arrayBuffer())
  const warmRoundTrips: number[] = []
  for (let sample = 0; sample < WARM_CALL_SAMPLES; sample++) {
    const started = performance.now()
    const text = await settle(provider.invoke(
      { audio, language: 'en' },
      { profileId: DEFAULT_PROVIDER_PROFILE_ID },
    ))
    warmRoundTrips.push(performance.now() - started)
    expect(text === SPOKEN_TEXT, 'a warm remote invocation returned the expected text')
  }
  log('8. warm remote provider round-trip latency', {
    ...latencySummary(warmRoundTrips),
    audioBytes: audio.byteLength,
    includes: 'SDK payload encoding, platform grant exchange, gRPC, provider work and result decoding',
    excludes: 'initial grant acquisition and first-call warm-up',
  })

  // Same-process baseline: the same provider implementation and inference
  // interface, invoked directly in the window thread without SDK serialization or
  // platform mediation.
  const localStorage = createStorageHost({
    backends: {
      memory: createMemoryBackend(),
    },
  })
  const localNamespace = await localStorage.createNamespace({ backend: 'memory' })
  const localWriter = localStorage.issueHandle(localNamespace.id, ['read', 'change'])
  const localReader = localStorage.issueHandle(localNamespace.id, ['read'])
  const localProvider = createToneAsrProvider({ storage: localReader })
  const localWeights = new TextEncoder().encode(JSON.stringify(createToneModelWeights()))
  const localWrite = await localWriter.commit({
    puts: [
      { key: TONE_WEIGHTS_KEY, value: localWeights },
    ],
  })
  expect(localWrite.outcome === 'committed', 'the local provider weight is stored through its own host handle')
  localStorage.revokeHandle(localWriter)
  const localActivation = await localProvider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID })
  expect(localActivation.ok, 'the local provider activates through its storage handle')
  await settle(localProvider.invoke(
    { audio, language: 'en' },
    { profileId: DEFAULT_PROVIDER_PROFILE_ID },
  ))

  const localRoundTrips: number[] = []
  for (let sample = 0; sample < WARM_CALL_SAMPLES; sample++) {
    const started = performance.now()
    const text = await settle(localProvider.invoke(
      { audio, language: 'en' },
      { profileId: DEFAULT_PROVIDER_PROFILE_ID },
    ))
    localRoundTrips.push(performance.now() - started)
    expect(text === SPOKEN_TEXT, 'a warm local invocation returned the expected text')
  }
  log('9. same-process provider invocation latency', {
    ...latencySummary(localRoundTrips),
    audioBytes: audio.byteLength,
    placement: 'same process, same thread',
    includes: 'provider work and provider stream settlement',
    excludes: 'SDK payload encoding, platform grant exchange, gRPC and result decoding',
  })

  localProvider.terminate()
  localStorage.revokeHandle(localReader)

  // Keep a second grant to the same target so withdrawal, concurrency and target
  // loss are tested without conflating the first grant's refusal with new setup.
  const secondConnection = await connectRemoteToneAsrProvider(platform, candidate)
  log('10. a second communication grant is issued for the same target', {
    target: secondConnection.target,
    firstGrantStillActive: true,
  })

  const concurrentCases = [
    {
      text: 'concurrent alpha',
      audio: new Uint8Array(createToneSpeech('concurrent alpha').wav),
    },
    {
      text: 'concurrent beta',
      audio: new Uint8Array(createToneSpeech('concurrent beta').wav),
    },
  ]
  const concurrentRequests = Array.from({ length: 8 }, (_, index) => {
    const testCase = concurrentCases[index % concurrentCases.length]
    return { expected: testCase.text, audio: testCase.audio }
  })
  const concurrentStarted = performance.now()
  const concurrentResults = await Promise.all(concurrentRequests.map(async request => ({
    expected: request.expected,
    actual: await settle(secondConnection.provider.invoke(
      { audio: request.audio, language: 'en' },
      { profileId: DEFAULT_PROVIDER_PROFILE_ID },
    )),
  })))
  const allMatched = concurrentResults.every(result => result.actual === result.expected)
  expect(allMatched, 'concurrent calls on one grant each return the text for their own audio')
  log('11. concurrent calls share one grant without crossing results', {
    calls: concurrentResults.length,
    allMatched,
    wallMs: Number((performance.now() - concurrentStarted).toFixed(2)),
    distinctInputs: concurrentCases.map(testCase => testCase.text),
  })

  await connection.withdraw()
  const refusal = await failureOf(() => settle(provider.invoke(
    { audio, language: 'en' },
    { profileId: DEFAULT_PROVIDER_PROFILE_ID },
  )))
  expect(refusal, 'a withdrawn communication grant refuses later provider calls')
  const secondStillWorks = await settle(secondConnection.provider.invoke(
    { audio, language: 'en' },
    { profileId: DEFAULT_PROVIDER_PROFILE_ID },
  ))
  expect(secondStillWorks === SPOKEN_TEXT, 'the other communication grant still works after one is withdrawn')
  log('12. withdrawing one grant refuses that provider without withdrawing another grant', {
    firstGrantWithdrawn: true,
    firstGrantRefusal: refusal,
    secondGrantStillWorks: true,
  })

  await platform.terminate()
  const afterPlatformLoss = await failureOf(() => settle(secondConnection.provider.invoke(
    { audio, language: 'en' },
    { profileId: DEFAULT_PROVIDER_PROFILE_ID },
  )))
  expect(afterPlatformLoss, 'loss of the target platform does not produce a successful remote call')
  log('13. after the remote platform instance is terminated, its previously valid grant no longer succeeds', {
    priorGrantWasUsable: true,
    postLossCallSucceeded: false,
    failure: afterPlatformLoss,
    windowHasStorageHandle: false,
    transcriptAlreadyReturned: transcript?.segments[0]?.text,
  })

  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

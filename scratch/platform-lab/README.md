# Platform lab — throwaway probe

This is a standalone experiment for RFC 0011, not application code. It is not imported by
any app, host, SDK or record path.

Task: a multimodal window asks for a recorded audio to be transcribed. The transcription
is an inference SDK provider running in another platform instance, and that provider
loads its model weight through the storage SDK.

The platform enumerates SDK instances with opaque SDK declarations, issues caller-scoped
communication grants for a target SDK instance, and mediates opaque messages. It does not
know the inference SDK's capability vocabulary, call shape or operation names. Whether an
SDK calls another SDK at all is its own implementation decision; the platform neither
starts the call nor requires that it happen.

Run:

```sh
pnpm harness:platform
```

The window instance runs on this thread and owns a multimodal `MediaHost` with the audio
asset. The remote provider runs in a worker thread, so the two platform instances do not
share memory. The worker is a configured master; no election is involved. The worker
port is used only for the platform's private start/join/enumeration and grant control;
SDK messages use the platform's internal transport.

## Boundaries

- **Platform**: `platform-window.ts` exposes `join`, `enumerate`, and
  `grantCommunication(target)`. A grant is a handle to a `PlatformCommunication` object
  with `exchange(payloadBytes)` and `withdraw()`. Its enumeration contains each SDK
  instance's owning platform instance, identity, state and opaque SDK declaration. It has
  no operation name, capability vocabulary, endpoint, protocol binding or payload shape.
  The internal `relay.proto` binding carries a communication grant and opaque payload.
- **Inference SDK**: `inference-remote.ts` matches SDK declarations against the inference
  contract and returns provider candidates. The SDK chooses a candidate, asks the platform
  for a grant for that target instance, and turns the grant plus its own message codec into
  an ordinary `InferenceProvider`. It owns the message shape (`invoke` / `activate`, profile
  id and base64 audio), provider errors and provider streams. Discovery alone makes no
  call and issues no grant. `remote-transcriber.ts` consumes only
  `InferenceProvider.invoke`; it has no endpoint, gRPC call, grant or payload shape.
- **Storage SDK**: the provider's explicit host interface is one read-only
  `StorageHandle`. `createStorageHost`, the namespace, handle scopes, writes and
  revocation are real; the model weight is read through the handle. The window never gets
  a storage handle.

`relay.proto` is the platform's internal gRPC binding, not the application's call
contract. `@grpc/grpc-js` and `@grpc/proto-loader` are workspace dev dependencies for
that implementation. The platform boot reply carries the worker endpoint only through
its private control client; it is not in the public platform API or the enumeration.
The platform does not provide an `invoke`, `transcribe`, named-capability query or
capability-handle abstraction.

## Discovery and grants

The window calls platform `join`, then reads the platform enumeration. The enumeration
carries the inference provider's manifest as an opaque SDK declaration plus the target
SDK instance's owning platform and identity. `discoverRemoteToneAsrProviders` uses the
inference SDK's own contract to decide that this declaration is an audio-to-text
conversion provider. It returns a candidate; it does not contact the target.

`connectRemoteToneAsrProvider` then requests a communication grant for that target through
the platform. The grant is caller-scoped, bound to the target SDK instance and
withdrawable. The inference SDK constructs the ordinary `InferenceProvider` from the grant
and its own message codec; the lab registers that provider with the inference SDK and
resolves it by capability (`kind=convert, reads=audio, writes=text`) before handing it to
the multimodal transcriber. No SDK call is made until the multimodal transcriber invokes
the provider. After the transcript is produced, the lab runs the concurrency and
revocation cases below.

## What is a stand-in

- `tone-asr-v1` is a deterministic **tone-codec probe**, not speech recognition or
  Whisper. Its 129-byte stored model describes a bit/tone mapping; the provider decodes
  ASCII text from a synthetic WAV. It exercises the provider lifecycle, weight authority,
  audio-in/text-out contract and remote call without downloading a neural model. The
  "audio" is a generated tone waveform, not a recording.
- `lab:main` and `lab:window` are worker/main-thread stand-ins for two platform
  instances, not Electron processes.
- gRPC listens on an insecure loopback address. There is no TLS, retry policy, streaming
  RPC or reflection; discovery, failover and multiple SDK instances of one identity are
  not attempted.
- This probe has one window caller boundary. The worker records the joined window as the
  scope for grants requested through its control port; message exchange is then checked
  by the opaque grant handle. It does not demonstrate authenticated distinct callers or a
  grant capability that survives the issuing platform instance.

The run shows the complete path: weight absent → storage write → provider activation →
window joins and enumerates → inference SDK matches the declaration and requests a grant
for the target SDK instance → window registers audio → multimodal `Transcriber` calls the
inference provider's `invoke` → only then does the inference SDK ask the platform to carry
opaque bytes through the grant over its internal unary gRPC call → provider decodes with
the inference-SDK message shape, reads the weight through its storage handle and returns
text → transcript reaches the multimodal side.

## Latency

The harness times the first end-to-end multimodal transcription, then measures 25 warm
remote provider calls. Timing starts before `InferenceProvider.invoke`, includes SDK
payload encoding, the platform grant exchange, the gRPC round trip, provider work and
result decoding, and ends when `settle` returns. It excludes initial grant acquisition and
first-call warm-up. The result is reported as min, median, p95, max and mean.

It then measures 25 warm calls to the same provider implementation in the window thread,
using the same `InferenceProvider.invoke` interface and its own local storage handle. That
same-process baseline includes provider work and stream settlement but excludes payload
encoding, the platform grant exchange, gRPC and result decoding.

This is a same-host worker and loopback measurement of a 144,684-byte synthetic WAV. It
includes the tone-codec probe's work and is not a production speech-recognition latency
benchmark.

## Concurrency and failure

After measuring latency, the harness issues a second communication grant to the same target
while the first is still active. It starts eight concurrent `InferenceProvider.invoke`
calls on that second grant using two different WAV inputs; every call must return the text
of its own audio. It then withdraws the first grant: the first provider is refused with
the grant-withdrawn error while the second grant continues to work. Finally it terminates
the remote platform instance and confirms that a call through the previously valid second
grant fails with `Channel has been shut down` rather than returning a successful result.

The probe does not test an in-flight call accepted before a concurrent withdrawal,
multiple distinct caller boundaries, failure of one call while another is running,
in-flight cancellation or retry.

It does not show: neural speech-to-text accuracy, live capture, streaming partials,
in-flight cancellation or provider failure mid-call, writer-handle misuse, multiple
distinct callers, Electron IPC or network partitions. This is a feasibility read for the
wiring, not validation of the whole RFC.

# @proj-airi/inference-e2e

Real-browser end-to-end tests for the local inference engines: a real Chromium, a
real worker, a real model, and one suite per engine (all fourteen). A second,
browser-free half runs the same weights on `onnxruntime-node`, so the model itself
can be checked without launching Chromium.

This package is deliberately **not** in the root `vitest.config.ts` project list.
It launches a browser and downloads gigabytes of weights, so it runs on purpose.

```bash
# CPU mode — the adapter is hidden, so every engine that has a CPU path takes its
# real WASM path and the two that do not skip with a reason.
# This is the mode CI can run and the mode a machine without a usable GPU gets.
pnpm -F @proj-airi/inference-e2e test

# GPU mode — the same Chromium with a real adapter, for the engines with no CPU
# path (web-llm, web-rwkv) and for the suites that need one (blip, whisper's
# round trip).
AIRI_E2E_GPU=1 pnpm -F @proj-airi/inference-e2e test

# Node mode — the model half through onnxruntime-node: no browser, no Chromium.
pnpm -F @proj-airi/inference-e2e test:node

# Both halves, browser first.
pnpm -F @proj-airi/inference-e2e test:all

# One-time browser install.
pnpm -F @proj-airi/inference-e2e exec playwright install chromium
```

Each suite names the mode it needs and prints why it skipped if it did.

`src/speech-pipeline.browser.test.ts` extends the model lane into the speech observation
pipeline: a fixed sentence is synthesised by local Kokoro, decoded and played through a
real `AudioContext`, converted to mouth/viseme frames by the multimodal speech-analysis
runtime's real wLipSync `AudioWorklet`, published on the window speech-frame bus, and
received through the read-only `HostServices.speech` port a model driver reads.

## The model cache

`model-cache/` (gitignored) holds every model file the engines have asked for,
keyed by the URL they asked for. `src/support/commands.ts` installs a router on
the browser context that intercepts `huggingface.co` (and `hf.co`, jsDelivr,
raw.githubusercontent.com) and **redirects** each request onto that directory,
which the dev server streams from disk:

- a miss is downloaded once in Node — streamed to a `.part` file, so a 1.5 GB
  shard never has to fit in memory — and then served;
- a hit is served immediately, so a warm run touches the network zero times.

The router learns each engine's file list from the requests themselves. A cache
with its own list of files drifts from the engines, and the drift is silent: the
engine simply stops hitting the cache.

Two details are load-bearing and easy to undo by accident. Fulfilling the body
directly (`route.fulfill({ path })`) pushes the whole file through Chromium's
DevTools pipe, whose budget is 100 MB: at ~90 MB the browser closes the
connection mid-load, and the test fails with a dead page and no engine error at
all. And the redirect needs `access-control-allow-origin` on the dev server,
because the engine's original request is a cross-origin `fetch` to
`huggingface.co`.

Set `AIRI_E2E_PROXY` (or `HTTPS_PROXY`) when the one-time downloads need a proxy,
or when the machine's DNS answers for `huggingface.co` are wrong — Chromium
resolves over DoH and succeeds while Node's `getaddrinfo` does not.

## The Node half

`test:node` runs `src/**/*.node.test.ts` through `vitest.node.config.ts`. It
spawns no browser: `onnxruntime-node` runs the same weights, and the suites mirror
their browser counterparts' fixtures and assertions, so the same property is
measured on both backends.

It covers **eight of the fourteen engines plus the embedding worker**: `vad`,
`embeddings`, `kokoro`, `whisper` (the Kokoro → Whisper round trip),
`background-removal`, `moondream`, `attention-guard` (its CLIP stage), and — since
the runtime seam landed — `flowmdm` and `laya`. A warm run is 10 files / 47 tests
in about 26 s on the CPU provider (the tenth file tests the harness's own disk
cache).

The rule for inclusion is whether the engine's **model stage is reachable from
Node**: either it is a `@huggingface/transformers`/`kokoro-js` graph, or the engine
factors its model code into a browser-free module (`attention-guard/engine/vision.ts`
and `laya/model.ts`, which their workers call too). Nothing is re-implemented in a
test file.

The four ONNX-native engines are what that second half used to stop at, because
`@proj-airi/onnx-runner` pins `onnxruntime-web` and a browser install must never
carry a native addon. The Node half is therefore a **package of its own**,
`@proj-airi/onnx-runner-node`: it mirrors `InferenceSession`, `Tensor` and
`configureOrt()` over `onnxruntime-node`, translates the browser's word for
acceleration (`webgpu`, `wasm`) into whatever the host configured, and asks the
host for a URL's bytes so a warm disk cache answers instead of the network. It is
separate rather than a subpath because `onnxruntime-node` ships platform binaries
and its pin has to be reviewable on its own — a subpath would still be installed
alongside the browser package. `vitest.node.config.ts` is the binding that says
"run this lane on that package" — a build-time choice, like the alias each app
carries so a plugin can serve its own worker — and the engines still import `@proj-airi/onnx-runner`
without learning which package answered. `moss` and `pocket-tts` remain
browser-only because their blocker is not the runtime: their models live behind
OPFS and a vendored loader, not behind `InferenceSession`.

That half exists for the cases where a browser is the wrong tool: CI without a
Chromium download, a machine where a GPU run is minutes of waiting, and a
regression worth seeing in seconds rather than after a two-minute launch.

What it cannot cover is everything above the model. The engine clients spawn web
workers and depend on `navigator.gpu`, Cache Storage and OPFS, and a Node run would
have caught neither the `RawImage` patch defect nor the integrated-GPU selection
defect. Six engines stay browser-only, for one of three reasons:

- **Model store is not the runtime** — `moss` and `pocket-tts` keep their weights
  in OPFS behind a vendored loader and a streamed bundle. A Node port would mean a
  filesystem store seam in the engine, which is a production refactor rather than
  a test addition. (`laya` and `flowmdm` used to be in this group; the runtime
  seam plus a browser-free model stage moved both out.)
- **No CPU-capable weights** — `blip`'s tagger repositories ship no quantised
  export, which is why its browser suite is GPU-only.
- **No browser-free runtime** — `web-llm` and `web-rwkv` are WebGPU runtimes, and
  `needle`'s probes are rule-derived with no model numerics to measure.

### GPU mode

`AIRI_E2E_GPU=1` asks the Node lane for the GPU too. The only GPU provider the
Node binding has on Windows is **DirectML**, and DirectML takes a DXGI adapter
index — the default is the *integrated* adapter on a hybrid machine, the same one
Chromium picks unless told otherwise. So the lane names the adapter explicitly:

```powershell
# Dedicated adapter (the default for the variable is 1).
$env:AIRI_E2E_GPU='1'; pnpm -F @proj-airi/inference-e2e test:node
# A machine whose enumeration differs, or a single-GPU box:
$env:AIRI_E2E_GPU='1'; $env:AIRI_E2E_DML_DEVICE_ID='0'; pnpm -F @proj-airi/inference-e2e test:node
```

Measured on the reference laptop (RTX 2070 + Intel Xe), MODNet at 512², three
runs each after warm-up:

| provider | per run |
|---|---:|
| `cpu` | 733 ms |
| DirectML, adapter 0 (integrated) | 401 ms |
| DirectML, adapter 1 (discrete) | 28 ms |

Whole-lane effect: **87 s → 62 s**, and the entire gain is `moondream`
(54 s → 25 s). The small graphs get *slower* on DirectML because session setup
costs more than the CPU run: `vad` 0.2 s → 0.9 s, `background-removal` 1.3 s →
1.5 s, `embeddings` 1.2 s → 2.0 s. GPU mode is therefore for parity-checking the
graph on a second provider and for the big model, not a blanket speed-up; CPU
stays the default.

Three suites stay on the CPU provider even in GPU mode, each for a measured
reason: `kokoro` and `attention-guard` load through APIs that expose no
`session_options`, so they cannot name the discrete adapter and would silently
land on the integrated one; `whisper`'s q4 merged decoder produces an empty token
sequence on DirectML (the same bytes transcribe correctly on CPU), so pinning the
provider keeps it measuring the graph the browser ships.

The weights come from the same `model-cache/` tree the browser router fills. In
Node there is no request to intercept, so `./src/support/disk-model-cache.ts`
installs the directory as transformers' own cache (`env.customCache`), keyed by
the same full `https://huggingface.co/.../resolve/main/...` URL: one tree for both
modes, and a miss is still downloaded once, streamed to a `.part` file and kept.
It lives with the harness rather than in the SDK: the SDK says what a model store
*is*, a host does the transferring.

## The artifacts

`artifacts/` (gitignored) holds what the models actually produced on the last run,
one directory per suite. An assertion can say "2.5 s of audio, peak 0.4" and still
pass against something that sounds like a modem, so the suites hand their output to
`src/support/artifacts.ts`, which encodes it in the page and has the `saveArtifact`
command write it in Node:

```
artifacts/kokoro/hello-sentence.wav               # the model's own bytes
artifacts/kokoro/hello-sentence-waveform.png      # the same samples, drawn
artifacts/background-removal/subject-alpha.png    # the matte, as grayscale
artifacts/background-removal/subject-rgba.png     # the pixels the caller receives
artifacts/whisper/transcript.txt                  # expected vs. heard
artifacts/blip/tags.txt  artifacts/moondream/answer.txt  artifacts/laya/decision.json
```

Audio and images are preserved twice on purpose: the WAV is the artifact, the
waveform is the part a reader can judge without a player; the RGBA is what a caller
gets, the alpha is what the model wrote. Each run overwrites its own artifact, so
the directory always describes the latest run rather than accumulating near-copies.

## Why the suites look the way they do

- **Storage is cleared per file** (`src/support/browser-setup.ts`). Cache Storage
  and OPFS are per-origin and outlive a test file, and an ephemeral Chromium
  profile only gets a couple of gigabytes; without the reset, a later engine fails
  with "Quota exceeded" caused entirely by the runner.
- **Skips carry a reason, defects are pinned.** A suite that cannot run says why
  in its name. The two suites that still skip need a WebGPU adapter (`web-llm`,
  `web-rwkv`) and say so; `blip` does not skip — without an adapter it runs a
  smaller suite that asserts the tagger *refuses* to load with a message naming
  WebGPU, which is the behaviour a GPU-less user actually meets. A known defect is
  written as `it.fails`, so it starts failing the moment it is fixed — the one left
  is Whisper's merged decoder on the WASM execution provider.
- **Caching is an optimisation, not a precondition.** A throwaway Playwright
  profile refuses any single Cache Storage entry above ~200 MB: 414 MB answers
  "Unexpected internal error" at a 2.9 GB quota, as a blob or a stream, and even a
  persistent profile only accepts it as a *streamed* put. The vitest provider has
  no persistent-context path — it launches with `launch()`, which rejects
  `--user-data-dir` — so `laya` (414 MB in one entry) builds its session from the
  bytes it just downloaded when the cache refuses them. That costs one localhost
  read per run instead of making the suite unrunnable, and it is the same
  fallback a browser with a restricted storage backend gets.
- **Assertions are about what the model produced**, not about a call returning.
  FlowMDM's suite reads the worker's own "session initialized" log line, because
  its fallback path returns correctly-shaped noise; the Whisper suite synthesises
  its own audio with Kokoro and requires words to survive the round trip.

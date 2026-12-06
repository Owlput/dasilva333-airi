# @proj-airi/inference-e2e

Real-browser end-to-end tests for the local inference engines: a real Chromium, a
real worker, a real model, and one suite per engine (all fourteen).

This package is deliberately **not** in the root `vitest.config.ts` project list.
It launches a browser and downloads gigabytes of weights, so it runs on purpose.

```bash
# CPU mode — no GPU adapter, so every engine takes its real WASM path.
# This is the mode CI can run and the mode a machine without a usable GPU gets.
pnpm -F @proj-airi/inference-e2e test

# GPU mode — full Chromium with a real adapter, for the engines with no CPU path
# (web-llm, web-rwkv) and for the suites that need one (blip, whisper's round trip).
AIRI_E2E_GPU=1 pnpm -F @proj-airi/inference-e2e test

# One-time browser install.
pnpm -F @proj-airi/inference-e2e exec playwright install chromium
```

Each suite names the mode it needs and prints why it skipped if it did.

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

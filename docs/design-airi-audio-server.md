# Systems Design Document: AIRI Audio Server Architecture & Chatterbox Lineage

## 1. Executive Summary

This document serves as the canonical architectural hub for **AIRI Audio Server** ([`dasilva333/airi-audio-server`](https://github.com/dasilva333/airi-audio-server)), recording its historical lineage from the original Chatterbox TTS integration, the transition to high-performance C++ inference via `audio.cpp`, the deprecation of legacy server-side presets/profiles in favor of AIRI's unified **Audio Studio** (`virtual-audio-studio`), and the exact code paths across the AIRI application.

---

## 2. History & Technical Lineage

### Phase 1: The Chatterbox Python Sidecar (`chatterbox-tts-airi`)
- **Origin**: AIRI originally integrated with a dedicated local Python server based on `devnen/Chatterbox-TTS-Server` specifically designed for the Chatterbox speech model.
- **The `/capabilities` Protocol**: To allow character cards to understand what emotional cues and expressive tokens the TTS model supported, a custom `/capabilities` (or `/chatterbox/capabilities`) endpoint was engineered. It exposed `expressionTags` (e.g. `[whisper]`, `[sigh]`, `[gasp]`, `<|emotion:happy|>`). AIRI's Card Editor and prompt builders ingested these tags to teach LLM personas to emit inline acting markers during character turns.
- **Server-Side Presets & Profiles**: At the time, the Python server persisted virtual voice combinations (`presets.json`) and text rewriting/emoticon replacement rules (`profiles.json`). AIRI built an extensive 1,130-line management studio in `packages/stage-pages/src/pages/settings/providers/speech/chatterbox.vue` to perform CRUD on these endpoints.

### Phase 2: Model Expansion & Name Misnomer
- **OmniVoice & Higgs**: As zero-shot cloning models emerged, OmniVoice and later Higgs Audio v3 were added to the server sidecar. Because the server core was built for audio synthesis, adding additional models was straightforward.
- **The Misnomer**: As noted in [`docs/proposal-higgs-audio-v3-tts-integration.md`](./proposal-higgs-audio-v3-tts-integration.md#L219), calling a multi-model speech server `chatterbox` had become an obvious misnomer as the upstream Chatterbox project matured and went dormant.

### Phase 3: The C++ Breakthrough & `audio.cpp`
- **Zero-Python C++ Engine**: When `audio.cpp` (by `@0xShug0`) arrived, running quantized GGUF neural audio models natively in C++ with CUDA/Metal acceleration eliminated Python runtime overhead, PyTorch dependency bloat, and CUDA VRAM fragmentation.
- **Birth of `airi-audio-server`**: The author created [`dasilva333/airi-audio-server`](https://github.com/dasilva333/airi-audio-server), a lightweight, zero-Python Node.js microservice serving `audio.cpp` C++ binaries (`audiocpp_server.exe` / `audiocpp_cli.exe`) with:
  1. Standard **OpenAI API compatibility** (`POST /v1/audio/speech`, `GET /v1/models`).
  2. **Real-time Server-Sent Events (SSE) Incremental Audio Streaming** (`stream_format: "sse"`), dropping Time-To-First-Token (TTFT) to ~230ms.
  3. **Native Parakeet TDT ASR** (`POST /v1/audio/transcriptions`) on CUDA GPU for Speech-to-Text reference transcription.
  4. **Dynamic Voice Discovery** (`GET /v1/voices`), indexing zero-shot cloned voice WAVs dropped into `voices/`.
  5. **1-to-1 Capabilities Compatibility** (`GET /v1/capabilities`), providing paralinguistic expression tags directly to AIRI.
  6. **1-Click Verified Model Auto-Downloader** (`setup.js` / `install.bat`) for HuggingFace GGUFs.

### Phase 4: Modernization & Dead-Weight Removal in AIRI
- **Audio Studio Generalization**: AIRI developed [`docs/feat-audio-studio.md`](./feat-audio-studio.md) (`virtual-audio-studio`), centralizing Voice Profiles, Universal Speech Transformers (UST), pitch, speed, EQ, and emoticon/regex replacements into an engine-agnostic virtual provider layer.
- **Deprecating Legacy CRUD**: The legacy `/chatterbox/presets` and `/chatterbox/profiles` server endpoints are no longer implemented in modern C++ engines. The former `airi-audio-server.vue` page has since been removed: the provider renders through the generic `ProviderSettingsPage` and declares only standard provider metadata and hooks.

### Phase 5: First-Class Voice Management, Zero-Shot Reference Text Alignment, and Sidecar Lifecycle
- **The Missing Voice Management Domain**: While synthesis was deeply integrated, voice curation remained crude: users had to manually drop files into the server's `voices/` folder on disk.
- **The Critical Importance of Reference Text**: In zero-shot neural voice cloning (OmniVoice, Fish Audio, Higgs), the model uses acoustic cross-attention between the reference waveform and the reference transcript. If the transcript is missing, incorrect, or mismatched, synthesis quality severely degrades or collapses into acoustic noise.
- **Curated Transcripts vs. Automatic ASR**: While `airi-audio-server` embeds local ASR (Citrinet/Parakeet), users must be able to input, verify, and correct the exact reference text (e.g. for difficult sentences, foreign accents, or environments where local ASR is unconfigured).
- **Format Flexibility**: Server ingestion accepts `.wav`, `.mp3`, `.ogg`, `.m4a`, and `.flac`, normalizing them through FFmpeg to 24kHz mono PCM WAV.
- **Sidecar Lifecycle Management (removed 2026-12-27)**: AIRI no longer spawns, supervises, or stops the server. The audio server is its own package and the user starts it manually; AIRI is only an HTTP client. `useProcessSpawner`, `ProcessLifecycleCard`, and the Electron `execute-shell-command` IPC have been deleted.

---

## 3. Server Architecture & API Contracts

### Network Default
- **Default Base URL**: `http://127.0.0.1:8095/v1/`
- **Health Check Probe**: `GET http://127.0.0.1:8095/health`

### Supported Models
| # | Model Name | VRAM | Key Features |
|---|---|---|---|
| 1 | **OmniVoice Q8_0** *(Default)* | ~1.12 GB | Zero-Shot Voice Cloning, Paralinguistic Expression Tags, 0.28 RTF |
| 2 | **Higgs Audio v3 TTS Q8_0** | ~4.80 GB | 46 Native Paralinguistic Tags (`<emotion:...>`) |
| 3 | **Fish Audio S2 Pro Q8_0** | ~6.31 GB | Dual-AR Fast Streaming Synthesis, Zero-Shot Voice Cloning |
| 4 | **Chatterbox TTS Q8_0** | ~2.10 GB | High-Fidelity Expressive Speech Synthesis |
| 5 | **MOSS TTS Local v1.5 Q8_0** | ~7.50 GB | Large Scale Multilingual Neural Speech Model |

### API Endpoints

#### 1. `GET /health`
Returns 200 OK server health status.

#### 2. `GET /v1/models`
Returns OpenAI-compatible model catalog:
```json
{
  "object": "list",
  "data": [
    { "id": "omnivoice-tts", "object": "model", "owned_by": "airi" },
    { "id": "higgs-audio-tts", "object": "model", "owned_by": "airi" },
    { "id": "fish-audio-tts", "object": "model", "owned_by": "airi" },
    { "id": "citrinet-asr", "object": "model", "owned_by": "airi" }
  ]
}
```

#### 3. `GET /v1/voices` (Enriched Voice Catalog)
Returns all discovered voices along with transcript readiness:
```json
{
  "voices": [
    {
      "id": "anna",
      "voice_id": "anna",
      "name": "Anna",
      "type": "cloned",
      "has_transcript": true,
      "reference_text": "Hello, this is a sample reference audio recording.",
      "preview_url": "/v1/voices/anna/audio",
      "languages": [{ "code": "en", "title": "English" }]
    },
    {
      "id": "raw-speaker",
      "voice_id": "raw-speaker",
      "name": "Raw Speaker",
      "type": "cloned",
      "has_transcript": false,
      "reference_text": "",
      "preview_url": null,
      "languages": [{ "code": "en", "title": "English" }]
    }
  ]
}
```

#### 4. `POST /v1/voices` & `POST /v1/audio/voices` (Voice Ingestion & Registration)
Accepts `multipart/form-data`:
- `file`: Audio file (`.wav`, `.mp3`, `.ogg`, `.m4a`, `.flac`)
- `voice_id` or `name`: Identifier string for the voice
- `reference_text` or `transcript` *(Optional)*: Exact text spoken in the audio clip

**Ingestion Pipeline**:
1. Normalizes audio to 24kHz mono PCM WAV via FFmpeg.
2. If `reference_text` is supplied: sanitizes and directly writes `voices/${voiceId}.txt` and updates `vocabulary.json` (bypassing ASR).
3. If `reference_text` is omitted: calls local ASR engine (`Citrinet`/`Parakeet`) to auto-transcribe. If ASR succeeds, writes `.txt`. If ASR fails, registers voice with `has_transcript: false`.
4. Returns:
   ```json
   {
     "status": "registered",
     "voice_id": "custom-voice",
     "has_transcript": true,
     "transcript": "Exact spoken text.",
     "file": "voices/custom-voice.wav"
   }
   ```

#### 5. `PUT /v1/voices/:voiceId/transcript` (Transcript Curation)
Updates or corrects the reference text for an existing voice without re-uploading audio:
- Request: `{ "reference_text": "Corrected transcript of the audio." }`
- Updates `voices/${voiceId}.txt` and `vocabulary.json`.
- Returns `{ "status": "updated", "voice_id": "custom-voice", "has_transcript": true, "transcript": "..." }`.

#### 6. `DELETE /v1/voices/:voiceId` (Voice Removal)
Safely moves `${voiceId}.wav` and `${voiceId}.txt` to `voices/archive/${voiceId}_<timestamp>.*` and deletes from `vocabulary.json`. Returns `{ "status": "archived", "voice_id": "..." }`.

#### 7. `GET /v1/capabilities`
Returns speech capabilities manifest:
```json
{
  "voices": ["anna", "raw-speaker"],
  "speech": {
    "supportsPresets": false,
    "supportsExpressionTags": true,
    "supportsMannerisms": false,
    "supportsVoiceCloning": true,
    "supportsVoiceUpload": true,
    "supportsReferenceText": true,
    "allowedAudioFormats": [".wav", ".mp3", ".ogg", ".m4a", ".flac"],
    "expressionTags": [
      { "tag": "[whisper]", "category": "style", "description": "Soft whisper" },
      { "tag": "[sigh]", "category": "emotion", "description": "Sighing expression" }
    ]
  }
}
```

#### 8. `POST /v1/audio/speech`
Standard OpenAI speech payload `{ model, input, voice, speed, stream_format }`.
- Streaming mode: `{ stream_format: "sse" }` emitting base64-encoded, self-contained WAV chunks (`pcmToWav`).

#### 9. `POST /v1/audio/transcriptions`
OpenAI-compatible transcription endpoint using Parakeet TDT / Citrinet ASR.

---

## 4. UI Architecture & Surface Integration

### 1. Generic Provider Settings
- The provider has **no dedicated page**. `/settings/providers/speech/airi-audio-server` resolves through the same `[providerId].vue` route as every other provider and renders `ProviderSettingsPage`.
- Identity, description, icon, the `apiKey` / `baseUrl` / `speed` fields, model browser, speech playground, and validation alerts come from the provider definition and the generic SDK.
- `extraMethods.listModels`, `listVoices`, `getSpeechCapabilities`, and `validators` are the only HTTP integration points. Speech expression tags are exposed through the generic `getSpeechCapabilities` hook and consumed by the existing acting UI.
- The former voice-curation studio (upload, transcript editing, delete, preview) is gone with the dedicated page. Onboarding still offers the generic `voiceClone` dropzone.

### 2. Onboarding V3 Integration (`step-speech.vue`)
- When `airi-audio-server` is selected in Onboarding V3, the 1-row inline voice clone dropzone routes directly to `POST /v1/voices`.
- Provides an inline transcript expansion if the user wants to supply or review the prompt transcript during first run.

### 3. Manual Process Lifecycle
- **Decoupled Architecture**: `airi-audio-server` remains an independent microservice, run on the local machine or a remote GPU rig across the local network (e.g. Windows PC with RTX 4090). AIRI performs no process management and persists no spawn commands.
- **Manual Start**: the user launches the server (`npx airi-audio-server` or the server package's own entrypoint) before opening the provider settings or synthesising speech.
- **Provider Classification**: because AIRI only sends HTTP requests and runs no local inference infrastructure for this provider, the definition lives in `plugins/provider-online` even when the server runs on localhost.

---

## 5. Code Map & Key Citations

| Surface | File Path | Purpose |
|---|---|---|
| **Provider Definition** | [`plugins/provider-online/src/providers/airi-audio-server/index.ts`](../plugins/provider-online/src/providers/airi-audio-server/index.ts) | HTTP-only provider: fields, model/voice listing, `getSpeechCapabilities` (`/v1/capabilities`), streaming path, validators, `voiceClone: { viaServer: true }`. Includes helpers for the legacy `chatterbox` alias's local endpoint. |
| **Generic Settings UI** | [`packages/inference-sdk/src/provider-settings/provider-settings-page.vue`](../packages/inference-sdk/src/provider-settings/provider-settings-page.vue) | Shared page used by the generic `speech/[providerId].vue` route. No audio-server-specific page exists. |
| **Speech Capabilities Hook** | [`packages/stage-ui/src/stores/providers/converters.ts`](../packages/stage-ui/src/stores/providers/converters.ts) | Maps `extraMethods.getSpeechCapabilities` from the provider definition into `ProviderMetadata.capabilities.getSpeechCapabilities`. |
| **Speech Pipeline** | [`packages/stage-ui/src/stores/modules/speech.ts`](../packages/stage-ui/src/stores/modules/speech.ts) | `transformTextForSpeech` exempts `airi-audio-server` (and `chatterbox`) from aggressive bracket stripping so control tags pass unhindered to the server. |
| **Streaming Engine** | [`packages/stage-ui/src/components/scenes/ControlStripHost.vue`](../packages/stage-ui/src/components/scenes/ControlStripHost.vue) | `resolveStreamingSpeechEndpoint` identifies `airi-audio-server` for low-latency incremental SSE streaming playback. |
| **Onboarding V3** | [`packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-speech.vue`](../packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-speech.vue) | 1-row inline voice clone dropzone hooks into `POST /v1/voices` when `airi-audio-server` is active. |
| **i18n Locales** | [`packages/i18n/src/locales/en/settings.yaml`](../packages/i18n/src/locales/en/settings.yaml) | Translations under `settings.pages.providers.provider.airi-audio-server`. Managed with `scripts/yaml-manager.js`. |

---

## 6. Related Specifications

- [`docs/feat-audio-studio.md`](./feat-audio-studio.md) — Specification for VoiceProfiles and Universal Speech Transformers (UST).
- [`docs/proposal-higgs-audio-v3-tts-integration.md`](./proposal-higgs-audio-v3-tts-integration.md) — Higgs Audio v3 integration and early rebrand proposal.
- [`docs/design-acting-tab-and-chatterbox.md`](./design-acting-tab-and-chatterbox.md) — Original systems design document for acting tab and paralinguistic tag mapping.
- [`docs/design-openai-compatible-tts.md`](./design-openai-compatible-tts.md) — Generic OpenAI-compatible speech endpoint contracts.

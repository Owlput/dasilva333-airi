# RFC 0009 — Multimodal Media Input

| Field      | Value |
| :--- | :--- |
| Status     | Draft, for review |
| Scope      | Normative behaviour for image, audio and video input: capture, preparation, transcription and delivery to a model |
| Companions | [RFC 0002](./0002-model-driver-contract.md) (contract style and ownership), [RFC 0008](./0008-cognition-ports.md) (capability names instead of providers) |

MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are normative.

## 1. Summary

Multimodal media input consists of four activities: **capture**, **prepare**, **transcribe** and **deliver**. Capture acquires media from a file or a live source. Preparation produces a stated target without changing the original. Transcription produces text from audio evidence, picture evidence, or both. Delivery selects and formats media for a model's declared capability.

These activities may be composed into a graph. Any compatible source may feed a graph, and any graph that accepts what a source provides may consume it. A host performs the work in the caller's process or in a separate process. A caller may consume an ordered stream or only completed results. Only outputs the caller declares leave the host.

## 2. Scope

**In scope**

- Image, audio and video input from files, cameras, microphones and screens.
- Audio resampling and channel conversion; image orientation, resizing and metadata handling; video frame selection and audio extraction.
- Recorded and live transcription from audio, from a video's moving picture, or from both evidence streams.
- Delivery to model capabilities, including fitting media to accepted limits and explicitly permitted substitution.
- Swapping a media input source or a transformation graph independently of the other.
- Graphs, live streams, results-only output, same-process and separate-process hosts, and transfer between a caller and a host.
- Ownership, coverage, loss reporting, failure and release.

**Out of scope**

- Permission dialogs, device pickers, previews and conversation composition.
- Provider registry, credentials, model discovery, routing, retry and conversation transport.
- Voice-activity detection, turn detection, auto-send and duplicate-turn prevention.
- Persistence, upload queues, cloud sync and retention policy.
- Universal decoding and transcoding.
- Scene-boundary detection, highlight selection, summarization beyond the requested picture transcription, automatic choice of important frames and speech segmentation.
- Generated media and model output.
- Executable code supplied by a graph's caller.
- Graphs spanning several hosts.
- Capture that continues after its controlling caller disappears.
- A universal model-message shape and full-duplex model sessions.

## 3. Terms

| Term | Meaning |
| :--- | :--- |
| **Media value** | Image, audio or video content together with its kind, format, timing and size. |
| **Original** | An imported file or a retained capture. It is never changed. |
| **Derivation** | A media value produced from exactly one parent. It records its origin and what was done to it. |
| **Capture session** | One live use of a microphone, camera or screen, with its tracks and resources. |
| **Audio evidence** | Sound from an audio input or from a video's audio track. |
| **Picture evidence** | The visible content and motion of a video, whether recorded or live. |
| **Transcript** | Text, available timing, coverage and attribution produced from audio evidence, picture evidence, or both. It is not a media value. |
| **Media host** | The execution context that holds sources and performs activities. It may be the caller's own process or a separate process. |
| **Controller** | The caller that asks a host to start, observe or stop work. |
| **Source** | A file, microphone, camera, screen, video audio track or moving picture that supplies media to a graph. |
| **Graph** | An arrangement of host-offered sources, transformations and outputs. |
| **Run** | One execution of a capture or graph, with its resources and outcome. |
| **Stream** | An ordered succession of useful values delivered before the work is complete. |
| **Result** | A completed value that is not later revised. |

## 4. Rules

- The original MUST remain unchanged. Every derivation MUST identify its parent and its transformation.
- Time MUST refer to the original source. Audio and video from one capture share a clock with measured start offsets. A change of rate, channel layout or sampling MUST NOT reset time.
- A provider MUST accept media only through a declared capability. Filenames, media labels and another provider's prior success are not declarations.
- Sources and graphs MUST be independently replaceable. The host MUST accept any source that supplies what a graph input declares, and any graph that accepts what a source provides. Swapping either MUST require only a new run and no change to the other.
- A caller MUST see only the outputs it names. An intermediate value MUST NOT leave a host except through an output the caller names.
- Capture, preparation, transcription and upload MUST occur only as requested. A missing transcript MUST be reported; delivery MUST NOT start transcription to obtain one.
- A transcript MUST identify whether each part comes from audio evidence, picture evidence or both. Spoken words, visible content and their combination MUST remain distinguishable.
- The host MUST own sources, audio connections and decoders used by a run. It MUST release them when the run stops, fails, reaches a limit or loses its controller.
- A result MUST report its actual coverage. An omitted range, clipped sample, unsupported format or interruption MUST NOT be represented as a complete result.
- Execution placement MUST NOT change time, coverage, ownership, error meaning or the accepted form. It may change only the transport and which outputs cross.
- A waiting consumer MUST cause the source to wait, a declared loss, or failure. It MUST NOT cause unbounded backlog or undeclared loss.

## 5. Hosts and execution

The contract MUST support a media host in the caller's process and a media host in a separate process. Placement MUST NOT change observable behaviour. An application MAY place the host anywhere it can access the required source and permission.

A controller MAY be in the same host or another process. It MUST NOT receive a device track, audio connection or other live object owned by the host. It may request a preview or media stream as a declared output; that output is media data with format and source time, not access to the device.

The host MUST apply its own permission policy. A controller MUST NOT grant itself a device, widen what a source exposes or use a reference owned by another host. A graph MUST run wholly in one host. Moving a media value to another host MUST be an explicit transfer, not a graph connection.

A controller MUST be able to observe whether a run finished, failed or was stopped. Loss of a remote controller's connection MUST stop the run and release its resources. No capture may outlive its controller.

## 6. Graphs, streams and results

### 6.1 Composition

A caller MAY request one activity or a graph of activities the host offers. A graph MUST state its sources, connections, settings and named outputs. The caller MUST NOT supply executable code in place of these declarations. The contract MUST accept custom transformations offered by the host under the same declarations as built-in transformations. The caller MAY select them; installing or authoring them is outside this contract.

Before opening a source or requesting permission, the host MUST validate that every activity exists at its stated version, inputs and outputs are compatible, required settings are present, the graph has no feedback loop and at least one output is named. A graph with a cycle MUST be rejected. Repetition MUST occur inside a transformation, not as graph feedback.

A graph MUST execute in one host. An in-process caller MAY submit it directly. A remote caller MUST be able to submit the same graph description and receive its named outputs.

### 6.2 Swapping sources and graphs

Every graph input MUST declare whether it accepts audio evidence, picture evidence or both, and whether it accepts recorded input, live input or either. It MAY declare size, format or duration limits. A source MUST declare the evidence it provides, whether that input is recorded or live, and any limits. A graph input MUST NOT require a particular device, file or source identity.

The host MUST accept any source that meets a graph input's declarations, including a file, microphone, camera, screen, a video audio track or a video moving picture. The caller MUST be able to pair any graph with any compatible source, and any compatible source with any graph that accepts what it provides. Settings that describe where media comes from MUST stay with the source; settings that describe work on it MUST stay with the graph.

A graph or source change MUST require a new run. A Preparing, Running or Finishing run MUST keep its source bindings and graph fixed. A live output MUST NOT change its origin within one run. A replacement run MUST use a retained media value or a newly opened source. The contract MUST NOT require a finished run's live source to remain open.

For an unchanged graph, a changed source MUST be accepted under the graph's declared limits, and the graph's declared conversions apply; a source outside them MUST fail before the run executes. For an unchanged retained media source, a changed graph MUST be able to use that source without a new capture. A live source MUST be captured again for the replacement run.

### 6.3 Streams and results

An output MUST be either a stream or a result.

A stream MUST carry useful values as they become available: audio chunks, video frames, prepared images, provisional text or other declared values. It MUST be ordered and carry source time. A value MUST be usable before the stream ends. The stream's end MUST NOT by itself mean that the run succeeded. Replacement of an earlier provisional value MUST be marked as provisional.

A result MUST be complete for the activity that produced it and MUST NOT be rewritten afterward. An activity MAY emit one or several independent results. Delivery of a result MUST NOT by itself mean that the whole run succeeded; the run outcome MUST be reported separately.

Only named outputs MAY leave the host. A graph with no stream output MUST emit only its declared results. If a caller also wants an intermediate value, it MUST name that value as another output and subscribe separately.

### 6.4 Pressure, end and failure

The host MUST bound waiting between activities and outputs. For finite sources, earlier activities MUST wait by default; nothing is dropped. For a live stream, the request or output MUST declare one overflow policy: pause where the source supports pausing, drop the oldest unread value, drop the newest unread value, or fail the run. Lost source time MUST be reported as omitted coverage. A slow consumer MUST NOT cause unbounded memory. A results-only graph remains subject to the same capacity and overflow declarations for its activities.

A run MUST end as completed, failed or stopped. Failure MUST identify the failed activity and its reason. Results delivered before failure MUST remain valid and attributable. Failure MUST NOT appear as an empty transcript, an empty image or an empty audio value.

Stopping MUST be harmless when repeated. Stopping a run MUST end its sources, abandon unfinished work and release its resources. Cancelling one output MUST detach only that consumer. A source shared with another named output MUST continue until no output uses it. Loss of the controlling caller MUST cause the same release as an explicit stop.

## 7. Capture

A source MUST be a file, microphone, camera or screen. The application chooses the source and the user gesture that allows it; the host grants or refuses it. The caller MUST receive the settings actually granted and the tracks actually present. A requested rate, size or track MUST NOT be reported as present when the host did not supply it.

A screen source that provides no audio MUST produce a video-only session. The host MUST NOT substitute a microphone. When a requested track combination cannot be satisfied and can be known before opening, capture MUST fail before it opens. The session MUST report absent audio.

One capture MAY contain audio and video. The capture MUST record the measured start offset of its tracks. A caller MAY ask for one or more forms to be retained. Retention MUST begin when capture opens. A capture opened only for preview or live use MUST retain nothing unless requested.

A preview MUST NOT own the camera, microphone or screen. A preview consumer MAY attach and detach but MUST NOT end the tracks directly. A session MUST end as stopped, limit reached, device lost or failed. Reaching a limit MUST leave already retained values valid and MUST report their coverage. Closing twice MUST be harmless.

## 8. Preparation

### 8.1 General

Preparation MUST take one media value and one stated target and return a new value. It MUST NOT capture, transcribe, upload or save. Its report MUST give the actual format, dimensions or sample rate, channels, sample or frame count, source times and every omission or clipping.

Unreadable data MUST fail preparation. A lossy or rate-changing target MUST derive from the closest lossless parent available in the same lineage, not from another degraded form. A target is a request, not a guarantee. An unmet target MUST fail or report exactly what it did not cover.

### 8.2 Audio

Prepared audio MUST report its actual sample count, sample rate and channel layout. Audio already at the requested rate MUST NOT be converted. A rate change MUST use antialiasing and preserve duration within sample-boundary rounding. Every sample or chunk MUST be related to source time.

A channel change MUST be explicit. Reducing several channels MUST be a stated mixing step. Successive chunks MUST be converted continuously; a chunked conversion MUST agree with converting the same audio in one pass. Encoding MUST record the rate and sample count actually used.

Clipping MUST be measured and reported at the target limits. Gain normalization, noise reduction and silence removal MUST NOT occur unless explicitly requested as transformations.

### 8.3 Image

Image preparation MUST apply display orientation before resizing. Bounding the longest edge MUST preserve proportions. Enlargement MUST occur only when requested. By default, prepared images MUST omit location and capture-time metadata; retaining it MUST be explicit.

An image with unreadable pixels, including blocked or placeholder content, MUST fail preparation.

### 8.4 Video

Frames and audio MUST be independent outputs. Frames MUST be selected at repeatable source times for the same input and target. Each frame MUST be an image value carrying its source time. Selecting frames MUST NOT imply audio extraction or transcription. Transcription MAY use the video's picture directly; selecting frames MUST NOT decide whether the picture is transcribed. Extracting audio MUST NOT re-encode or sample the video.

Frame selection MUST NOT produce a lower-frame-rate video. Native video MAY be delivered when the target accepts it. Otherwise video MUST be represented by selected frames and, if requested, a separate extracted audio value. A frame limit MUST report requested positions, obtained positions and omitted positions. Each frame MUST represent one moment, not an interval. The position rule MUST be recorded. Splitting work into chunks MUST NOT reset positions to zero.

Audio extraction MUST use decoders available to the host. An unsupported container or codec MUST fail. Trimming, speeding and arbitrary excerpt selection MUST be separate explicit requests.

## 9. Transcription

Each transcription request MUST name exactly one of these evidence selections: audio evidence only, picture evidence only, or both. Audio evidence MUST be an audio input or a video's audio track. Picture evidence MUST be a video's visible content and motion. A transcription of audio MUST report spoken words and MUST NOT present visible content as heard speech. A transcription of picture MUST describe what is visible and how it moves; when it gives timing, that timing MUST refer to the source. It MUST NOT present inferred vision as spoken words. A transcription using both MUST keep each part's evidence distinct.

Every part of a transcript MUST identify whether it derives from audio evidence, picture evidence or both. A caller MUST be able to request audio, picture or both from a video that has both. A request for both MUST be supported as one transcription. Separate audio and picture transcripts MUST be obtainable by separate requests.

Transcription MUST run through a named transcriber and model chosen by the caller from the host's configured options. The host MUST execute it. The transcriber MUST declare whether it accepts audio evidence, picture evidence or both, and whether it accepts each as recorded or live. This contract MUST NOT select providers, retry another provider or otherwise change the chosen transcriber. Provider differences in wording or time reference MUST NOT change what a final part claims.

The contract MUST support recorded and live transcription from audio, from picture and from both. A transcriber that cannot accept the requested evidence, or that cannot accept it live, MUST fail that request. The host MUST NOT silently buffer and cut a live stream to make it fit a transcriber without live support. The contract MUST NOT detect speech, split at silence or choose turn boundaries.

A final part MUST be committed: it MUST NOT be rewritten or removed. Provisional text MUST be replaceable and MUST apply to the currently active span. A transcript MUST report its coverage, timing where available, language where known, its evidence and the transcriber and model that produced it. Coverage MUST be stated separately for each evidence stream used. Picture coverage MUST identify the times actually observed; sampled moments MUST NOT claim unobserved intervals. Missing timing MUST remain missing. A caller requiring complete coverage MUST fail the run when any required evidence is incomplete.

Cancellation MUST stop only the transcription. It MUST NOT stop the capture or another output using the same audio or picture. Provisional text MUST be discarded; final parts already delivered MUST remain valid. A transcript MUST be separate from its audio and picture sources, and those sources MUST be retained. A later transcription MUST produce a new transcript with its own attribution.

## 10. Delivery to a model

A provider integration MUST declare the media kinds and formats a model accepts and its size, duration, frame and pixel limits. It MUST declare whether it accepts a reference or requires content inline. A file's declared type or another provider's prior acceptance MUST NOT establish support.

A caller MUST state the parts it wants and whether substitution is permitted. Delivery MUST produce a plan stating what will be sent for each part, the form it takes, and every limit that causes conversion, omission or substitution.

Delivery MUST keep three outcomes distinct: native acceptance; fitting to a declared limit by resizing, resampling or frame selection; and substituting a different kind of evidence. Fitting MUST occur only when requested and MUST report its coverage and loss. Substitution, such as sending a transcript where audio was requested or frames where video was requested, MUST occur only when permitted. The plan MUST name every substitution and the evidence behind any substituted text. Text derived only from audio MUST NOT substitute for picture evidence. Text derived only from picture MUST NOT substitute for audio evidence. Text derived from both MUST NOT substitute for either unless the caller permits that combination.

A plan MUST NOT prepare or transcribe by itself. A required transcript MUST already exist or the plan MUST state that it is missing. If no route fits the caller's policy, the plan MUST report that no route exists. Audio MUST NOT become an empty transcript. Video MUST NOT become one arbitrary frame. A duration limit MUST NOT be met by sampling a few frames of a longer clip. Trimming, speeding and excerpting MUST each be separate requested outcomes.

The form sent to a model MUST belong to that provider and MUST be produced only at dispatch. Stored media and conversation history MUST keep the media's meaning, not a provider-specific message part.

## 11. Ownership and retention

The media-input contract MUST NOT persist anything. A host MUST hold live resources only for the lifetime of their run and references to retained media only while its owning caller holds them.

The caller that holds an original MUST own its derivations and transcripts. It MUST release them with the record that owns the original. A transcript or derivation MUST NOT be treated as a replacement for the original.

## 12. States and outcomes

A host has no single global run state. Each capture session and graph run has its own state, and several may be active together. Waiting for a consumer or for data is ordinary running behaviour; it is not a separate run state. There is no paused state.

### 12.1 Capture session

| State | What is true | Next |
| :--- | :--- | :--- |
| Starting | The source is being authorized and opened. No track, setting or retained result is promised yet. | Open, or ended as failed. |
| Open | At least one requested source is live. The actual tracks and settings are known, and retention and preview are active. | Ending. |
| Ending | No new source work begins. Retained output is finalized and resources are released. | Ended. |
| Ended | All sources and resources are released. No further value or state change occurs. The outcome is stopped, limit reached, device lost or failed. | None. |

A session MUST enter Open only after all sources it promises are open. Refusal, an unsatisfiable requested combination or a failure to open MUST end it from Starting as failed. Releasing a limit, losing the last usable source or a caller request MUST enter Ending. The outcome carries the reason. A stop request during Starting MUST release anything already acquired and end as stopped. Ended is final; another capture is a new session.

### 12.2 Graph run

| State | What is true | Next |
| :--- | :--- | :--- |
| Preparing | The graph is being checked and its required sources opened. No output has been delivered. | Running, or ended as failed. |
| Running | Sources are open and activities are working. Declared streams and results may be delivered. | Finishing. |
| Finishing | New work has stopped. Outputs are being closed, resources released and the outcome recorded. | Ended. |
| Ended | All outputs are closed and resources released. The outcome is completed, failed or stopped. No further value or state change occurs. | None. |

The host MUST validate the graph before asking for permission or opening a source. A validation failure MUST end the run from Preparing as failed. A run MUST enter Running only after its required sources are open. Source bindings and the graph MUST remain fixed from Preparing through Ended. Natural completion of all activities, a failure, a stop request or loss of the controller MUST enter Finishing.

On natural completion, already-produced stream values and results MUST be delivered before their outputs close. On stop or failure, unread stream values MAY be discarded; results already delivered MUST remain valid and provisional text MUST be discarded. A failed run's outcome MUST identify what failed. Stopping an already ending run MUST NOT change its chosen outcome. Ended is final; resuming work requires a new run.

### 12.3 Outputs and transcript parts

A stream begins when its consumer subscribes. It stays open while it delivers ordered values and gaps. It MUST close at the latest as the run enters Ended, when the consumer detaches, or when the host ends that output for a declared failure. Its closure states the reason; closure alone MUST NOT mean that the run completed.

A result exists first as not yet produced. Once produced it MUST remain unchanged; if the run ends without producing it, it MUST be reported unavailable with the run's reason. A named result MUST NOT appear by another route.

A transcript part exists as provisional or committed. Provisional text MAY be replaced. Commitment is final. On stop, failure or cancellation, provisional text MUST be discarded. Committed parts already delivered MUST remain valid. A complete transcript MUST be a result; an unfinished transcript MUST NOT be presented as one.

### 12.4 Controller connection

While a controller is connected it MAY start work and subscribe to outputs. Connection loss MUST enter Finishing for every run it controls that is Preparing or Running, with outcome stopped. A run already in Finishing keeps its chosen outcome. Reconnection MUST NOT resume those runs. A new run needs a new request and a new grant of access to its sources.

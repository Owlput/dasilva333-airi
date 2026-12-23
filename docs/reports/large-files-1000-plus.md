# Large files — 1,000+ line refactor backlog

Snapshot: 2026-12-23 at commit `124ea00ac`.

## Method

- Counted tracked text files from `git ls-files`.
- Counted lines split on CRLF/LF; a final trailing newline is not an extra line.
- Skipped binary files (files containing NUL bytes).
- Threshold: **1,000 lines or more**.
- The complete list is in [`large-files-1000-plus.csv`](./large-files-1000-plus.csv).

**239 large files found: 79 source files, 8 tests, 4 generated/vendored files, and 138 data/assets.**

Generated/vendored files are listed in the CSV but are not refactor candidates. Data, assets, and docs are recorded for context; only source and test files are prioritized for refactoring.

## Refactor candidates

| Lines | File | Kind |
|---:|---|---|
| 5745 | `docs/cloud-relay-worker.js` | source |
| 3977 | `packages/nan0-runtime/src/kernel/Nan0Kernel.ts` | source |
| 3875 | `packages/stage-ui/src/stores/sync-engine.ts` | source |
| 3268 | `packages/stage-ui/src/components/scenarios/layout/ControlStrip.vue` | source |
| 3060 | `apps/stage-tamagotchi/src/renderer/components/chat/chat_arcade.vue` | source |
| 2666 | `packages/stage-ui/src/stores/display-models.ts` | source |
| 2572 | `packages/stage-ui/src/stores/modules/discord.ts` | source |
| 2526 | `packages/stage-ui/src/stores/chat.ts` | source |
| 2347 | `packages/stage-pages/src/pages/settings/airi-card/components/tabs/CardCreationTabProactivity.vue` | source |
| 2289 | `packages/stage-pages/src/pages/settings/airi-card/guided.vue` | source |
| 2253 | `packages/stage-ui-live2d/src/components/scenes/live2d/Model.vue` | source |
| 2251 | `apps/stage-tamagotchi/src/renderer/pages/chat.vue` | source |
| 2231 | `packages/stage-ui/src/components/scenarios/acting/EmotionCalibrationStudio.vue` | source |
| 2195 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-persona.vue` | source |
| 2192 | `packages/stage-ui/src/components/scenarios/settings/model-settings/ModelCustomizer.vue` | source |
| 2138 | `packages/stage-pages/src/pages/settings/airi-card/components/CardEditorForm.vue` | source |
| 2106 | `packages/stage-pages/src/pages/devtools/orbital-navigation.vue` | source |
| 2102 | `packages/stage-ui/src/components/scenarios/dialogs/model-selector/model-selector.vue` | source |
| 2097 | `packages/stage-pages/src/pages/settings/airi-card/components/tabs/CardCreationTabActing.vue` | source |
| 1970 | `packages/stage-ui/src/components/scenes/ControlStripHost.vue` | source |
| 1935 | `apps/stage-tamagotchi/src/main/index.ts` | source |
| 1889 | `packages/stage-ui/src/components/modules/MessagingDiscord.vue` | source |
| 1877 | `apps/stage-tamagotchi/src/renderer/components/InteractiveArea.vue` | source |
| 1876 | `plugins/inference-onnxruntime/src/flowmdm/constants.ts` | source |
| 1807 | `apps/stage-mate/unity-src/Assets/StageMate/MateSidecar.cs` | source |
| 1781 | `packages/nan0-runtime/src/relationship/RelationshipMemory.ts` | source |
| 1721 | `packages/stage-ui/src/stores/chat/session-store.ts` | source |
| 1685 | `packages/stage-pages/src/pages/settings/providers/free-hub/index.vue` | source |
| 1666 | `scripts/tests/onboarding-ui-harness/run.mts` | test |
| 1633 | `packages/stage-ui/src/stores/modules/airi-card.ts` | source |
| 1617 | `packages/stage-pages/src/pages/settings/providers/speech/airi-audio-server.vue` | source |
| 1607 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-speech.vue` | source |
| 1577 | `packages/stage-ui/src/components/scenarios/settings/model-settings/vrm-vhack/HackerPanel.vue` | source |
| 1564 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-consciousness.vue` | source |
| 1561 | `scripts/expression-classifier-audit.ts` | source |
| 1553 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/quick-start.vue` | source |
| 1546 | `packages/stage-ui/src/composables/use-data-maintenance.ts` | source |
| 1516 | `packages/nan0-runtime/src/types.ts` | source |
| 1482 | `packages/stage-ui/src/stores/memory-lifetime.ts` | source |
| 1469 | `packages/model-driver-live2d/src/panels/Live2DHackPanel.vue` | source |
| 1466 | `scripts/live2d-cleanroom/build_workbench.py` | source |
| 1460 | `packages/stage-pages/src/pages/settings/airi-card/components/CardDetailDialog.vue` | source |
| 1427 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-thinking.vue` | source |
| 1420 | `apps/stage-tamagotchi/src/renderer/pages/customizer.vue` | source |
| 1384 | `packages/stage-ui/src/constants/settings-catalog.ts` | source |
| 1343 | `packages/platform/tests/sdk-e2e/sdks-on-platform.e2e.test.ts` | test |
| 1315 | `apps/stage-tamagotchi/src/renderer/components/chat/chat_rehearsal.vue` | source |
| 1304 | `packages/stage-ui/src/libs/character/expression-noise-gate.ts` | source |
| 1280 | `packages/stage-ui-spine/src/components/scenes/spine/Model.vue` | source |
| 1271 | `packages/nan0-runtime/src/thought/Nan0ThoughtEngine.ts` | source |
| 1265 | `packages/stage-pages/src/pages/settings/airi-card/components/CardExportDialog.vue` | source |
| 1242 | `packages/storage-sdk/src/host.ts` | source |
| 1239 | `packages/model-driver-live2d/src/live2d/view.ts` | source |
| 1237 | `apps/stage-pocket/ios/App/App/NativeAI/CoreLLMKit/Sources/CoreMLBackend/CoreMLChainV2.swift` | source |
| 1232 | `packages/stage-pages/src/pages/settings/airi-card/components/tabs/acting/ActingSubTabPacingPlayground.vue` | source |
| 1223 | `packages/stage-pages/src/pages/settings/airi-card/index.vue` | source |
| 1196 | `packages/stage-pages/src/pages/knowledge-graph/components/ChronologicalTimelineView.vue` | source |
| 1187 | `apps/stage-tamagotchi/src/main/services/airi/discord/index.ts` | source |
| 1183 | `packages/nan0-runtime/src/temporal/Nan0TemporalEventGenerator.ts` | source |
| 1178 | `apps/stage-tamagotchi/src/renderer/components/chat/chat_music.vue` | source |
| 1177 | `packages/stage-ui/src/libs/pacing/turn-pacing-coordinator.test.ts` | test |
| 1164 | `apps/stage-tamagotchi/src/renderer/pages/settings/modules/mcp.vue` | source |
| 1163 | `packages/plugin-protocol/src/types/events.ts` | source |
| 1156 | `packages/storage-sdk/src/host.test.ts` | test |
| 1155 | `packages/stage-pages/src/pages/settings/airi-card/components/ConceptBuilderModal.vue` | source |
| 1151 | `trials/plugin-platform/conformance.test.mjs` | test |
| 1146 | `packages/stage-ui/src/stores/modules/artistry-autonomous.ts` | source |
| 1143 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-hearing.vue` | source |
| 1139 | `packages/nan0-runtime/src/relationship/RelationshipMemory.test.ts` | test |
| 1137 | `scripts/tests/rwkv-harness/experiments/nan0-pragmatic-benchmark-runner.py` | test |
| 1133 | `apps/stage-mate/unity-src/Patches/AvatarHandlers/AvatarWindowHandler.cs` | source |
| 1133 | `packages/stage-ui/src/stores/proactivity.ts` | source |
| 1125 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v2/steps/step-2-consciousness.vue` | source |
| 1120 | `packages/platform/src/instance.ts` | source |
| 1104 | `packages/stage-ui-live2d/src/composables/live2d/head-tethered-caption.ts` | source |
| 1095 | `packages/inference-sdk/src/provider-settings/selective-sync-panel.vue` | source |
| 1082 | `packages/stage-pages/src/pages/settings/data/index.vue` | source |
| 1075 | `packages/stage-ui/src/stores/modules/live-session.ts` | source |
| 1073 | `packages/stage-ui-three/src/components/Model/VRMModel.vue` | source |
| 1066 | `packages/stage-pages/src/pages/settings/modules/hearing.vue` | source |
| 1063 | `apps/stage-pocket/ios/App/App/NativeAI/CoreLLMKit/Sources/CoreMLBackend/ChunkedSpeculativeChain.swift` | source |
| 1059 | `apps/stage-tamagotchi/src/renderer/pages/index.vue` | source |
| 1042 | `docs/prototypes/onboarding_v3_flow_prototype.html` | source |
| 1032 | `packages/stage-pages/src/pages/settings/modules/components/GlobalFacultiesMatrix.vue` | source |
| 1030 | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/steps/step-vision.vue` | source |
| 1014 | `packages/stage-ui-mmd/src/components/scenes/MMD.vue` | source |
| 1012 | `scripts/tests/rwkv-harness/experiments/needle-nan0-intent-cleanroom.py` | test |

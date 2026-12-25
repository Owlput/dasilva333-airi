# Legacy stage-model removal

As of 2026-12-25 the host-owned stage-model resolver, positioning store, and display-model catalog are removed. A card's model identity is now its driver binding at `extensions.airi.avatar`; the model-driver host mounts it through `MountHost`. Drivers own model discovery, bytes, capabilities, and per-model panels.

`extensions.airi.modules.displayModelId` still exists in old card data and in the schema/binding helpers as frozen legacy/revert provenance. It is not a current selection or mount input: production host code no longer writes it, and a legacy-only card has no bindable model until a driver binding is saved.

## Removed

- **Stage resolver and host positioning.** `packages/stage-ui/src/stores/settings/stage-model.ts` no longer has the resolver queue, selection watcher, blob-URL lifecycle, MMD texture preload state, VRM-to-Stage-Mate transfer, reload reason, selected-model metadata, or renderer-kind union. Its remaining state is the gunslinger stance and the `settings/stage/view-controls-enabled` pointer/click-through flag. `stores/settings/positioning.ts`, `stageModelSelected`, and host offset/scale/focus/center/reset wiring are gone from web, Pocket, Electron, `RendererStage`, and `ControlStripHost`.
- **Display-model catalog.** `packages/stage-ui/src/stores/display-models.ts` and its tests are deleted. The store barrel export, sync-engine model manifest/download/reconcile pipeline, model pruning, model import/delete maintenance, remote model counts, and model entries in selective sync are removed. Drivers now own catalogs and model bytes; the host no longer mirrors their capability lists.
- **Control Strip and avatar surfaces.** The wardrobe, avatar, motion, and all-emotions popovers are removed from the Control Strip. `CharacterAvatar` now resolves only the card selfie or the name initial; legacy catalog icons/colors and display-model-id props are gone.
- **Onboarding.** Onboarding v3's vessel step is a driver picker. Its draft stores an `AvatarBinding`, and the finale mounts a real `MountHost` preview from the compiled card payload with readiness and failure states; it no longer reads legacy display-model metadata or shows a static catalog thumbnail. The deprecated v2 vessel step is deleted, and v2 no longer writes legacy model metadata or counts display models in cloud stats.
- **Card and generation surfaces.** Card editor/library model-catalog lookup, the image tag extractor modal, model-preview caption extraction, concept-fold model writes, model packaging in card export, and the related model metadata UI are removed. `FieldAiGeneratorModal` still generates prompt text from card context; it no longer captions a model preview.
- **Autonomous/TTS selection writes.** Concept activation, manual artistry sync, and actor-token activation no longer write `modules.displayModelId`. The Electron idle cycle only uses the card's explicit `acting.idleAnimations` pool.

## Remaining holes

These gaps are intentional consequences of the removal, not silently replaced behavior:

1. **Host capability lists are empty.** `useActingCapabilities` supplies no model emotion, motion, idle-animation, or format options. The Control Strip autonomous cue list and Rehearsal Room's rig-expression lookup are empty, and `useIdleAnimations.getAvailableModelMotions()` always returns `[]`. The Auto-Voice model-motion suggestion UI therefore has no host-sourced motions. Drivers still own their capability APIs and panels; the host has not built new reflection surfaces for these pickers.
2. **Model asset import/export and maintenance are not migrated.** The Data settings ZIP import warns and skips model resources, card ZIP export omits model binaries and the legacy model README fields, and the old model upload/delete/prune controls are gone. There is no replacement host flow for importing, deleting, or packaging a driver-owned model through those card/data dialogs.
3. **Legacy bytes and keys can be orphaned.** Older devices may retain localforage display-model records, MMD texture companions, `local:display-models/metadata-cache`, `local:sync-metadata/remote-catalog-cache`, deleted-model tombstones, `settings/stage/model`, `settings/positioning/models`, and remote `assets/models/*`. No current host code reads, writes, syncs, or cleans them up.
4. **Preview-derived metadata is unavailable.** The modal that captioned a model preview and the model-preview branch in the field AI generator are removed. Avatars without a card selfie fall back to the character's initial.
5. **Per-actor legacy model selection is gone.** `visual_assets[].manifestation.modelId` and `modules.displayModelId` no longer drive stage model selection or Director/actor activation. Rehearsal Room now derives its sole model entry from the card binding. A card has one avatar binding; choosing another model requires rebinding the card.
6. **Stage-Mate VRM binary sync remains broken (accepted).** The old resolver was its only caller. No driver-import hook currently pushes a newly imported VRM into Stage-Mate's cache; an integrated sync is still needed if that cache must update automatically.
7. **Reload diagnostics are gone (accepted regression).** The loading UI no longer reports the trigger/reason; it shows loading state only.

The frozen legacy renderer packages and legacy settings islands listed in `docs/rosetta-stone.md` remain detached code, not fallbacks for this cutover.

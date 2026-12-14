# Driver plugins are not wired for served discovery — 2026-12-14 findings

Prompt: owner observed `dev:web` → `/api/plugins` returns `{"plugins":[]}`; "driver plugin not wired
up for discovery". Verified: **correct, and by design — three independent locks.**

## Verified state (checked against source, this session)

1. **Companion manifests are electron-only identity carriers.** All four `packages/model-driver-*/
   airi_plugin_manifest.json` ship `sdkKeys: ["model-drivers"]` + `entrypoints: { electron:
   "dist/manager.js" }` — no `web`/`default`. Their own description: "Bundled plugin record: the
   plugin manifest carries identity only — the declaration half never crosses a wire."
   (`resolveEntrypointPath(m, 'web')` → null → a folder in the tree would list then fault at load,
   §5.1.)
2. **Server tree unset.** `apps/server` reads `env.PLUGINS_ROOT` (optional, apps/server/src/libs/
   env.ts:16); not in `.env`. Unset = honest empty listing (tested behavior, plugins.test.ts).
   The root `plugins/` dir is the WRONG tree to point at: its four companions are bridge plugins
   (`sdkKeys: context`/`home-automation`, no entrypoints).
3. **Plan §7.3 rules third-party drivers mechanically out of scope**
   (docs/design-plugin-sdk-handover.md:332-338): mount specifiers must be build-time loader rows;
   a disk-installed driver "could never pass adapter.ts:365 (no row for the specifier)".

Nuance: first-party drivers served with EXISTING loader rows could function — same-id twin faults
("driver already contributed" — §8.2-adjacent hook law, asserted by handover-e2e lifecycle suite);
different-id twin mounts (manager answers `VRM_MOUNT_SPECIFIER`, dev-host row exists). Bundled
drivers already surface in devtools discovery as `bundled:` records — the served half is what's empty.

## Options (decision pending)

- **A. Dev demo, zero interface touch (freeze-legal):** add `src/plugin-entry.ts` per driver +
  self-contained browser bundle build; `"web": "entry.mjs"` in companions; assemble script →
  `.cache/plugins-served/`; `PLUGINS_ROOT` in apps/server/.env.local (owner's file — do not edit
  without being asked). Shows driver records as first-sight disabled in the page; document the
  twin-fault behavior or it reads as a bug.
- **B. Real served-driver feature (GATED — needs driver SDK unfreeze):** artifact-relative entry
  specifiers (`entry: { mount: './mount/entry.mjs', ... }`), host loaders resolve artifact-origin
  specifiers against the plugin URL (relative-chunk-over-HTTP already proven in the providers
  lane). Retires §7.3. Belongs in docs/design-driver-intake.md territory (intake + supplier-aware
  resolution = same unfreeze gate). Recommend folding B into that design rather than pre-building
  artifacts for an interface not yet final.
- **C. Accept + record:** drivers = bundled-only; add the "companions are intentionally
  web-unserveable" sentence where a reader would look (rosetta drivers row / companion manifest
  descriptions). C is the minimum to close today's confusion.

My lean: C now, B when the intake unfreeze happens (as its driver-supply appendix), A only if the
owner wants to demo discovery in a browser this week.

## Cross-links

- docs/design-driver-intake.md (intake design; B lands with it)
- docs/design-plugin-sdk-handover.md §7.1–§7.4 (current hook laws), P5 row (served route)
- packages/handover-e2e: providers-served + platform-lifecycle suites = the behavior fixture any
  of A/B must keep green (51 tests).
- scratch/agents/v24-legacy-detach-plan.md — freeze rules governing all of this.

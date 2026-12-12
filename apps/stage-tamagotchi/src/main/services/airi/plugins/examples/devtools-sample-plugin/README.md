# Devtools Sample Plugin

This sample plugin is for validating plugin host behavior in the **Plugin Host Inspector** page.

## Files

- `airi_plugin_manifest.json`: the canonical manifest (§4.3, §8.1)
- `entry.mjs`: the ESM entrypoint — a `ProviderPlugin` namespace under the `providers` SDK key (§5.1, §6.1)

## How to use

1. Open `/devtools/plugin-host` in Stage Tamagotchi.
2. Note the `registry.root` path from the page.
3. Copy **this whole folder** into that `registry.root` directory (discovery
   scans folders that contain `airi_plugin_manifest.json`).
4. In Plugin Host Inspector:
   - click `Refresh` (this re-scans; no restart needed, §5.3)
   - find `devtools-sample-plugin` (address `ai.moeru.devtools-sample-plugin`)
   - click `Enable`
   - click `Load`
5. Confirm:
   - the record's state becomes `loaded` (the entry's bytes executed, §5.2)
   - its `providers` SDK status shows `unfulfilled-SDK` on THIS page

`unfulfilled-SDK` here is the **correct shape**, not a fault. The main process
registers no `providers` hook (handover plan §6.2): the provider destination —
catalogue, credentials, engines — is the renderer, so only the renderer's mirror
of this record can report `handed-off`.

`Reload` re-runs the platform half with reason `reload` (§8.3, hot: no bytes
re-fetched); `Reimport` additionally busts the module cache so `entry.mjs`
executes again. It does not mutate app state; it is safe for lifecycle verification.

Since P2, disk records are also **relayed** to the renderer's platform (handover
plan §6.2): this Inspector reflects the canonical main instance, where the record
still shows `unfulfilled-SDK` because main registers no `providers` hook — that is
correct, not a fault. The renderer mirrors this record, imports the same bytes
through the `airi-plugin://` allowlist, and hands off there. To watch the full
chain, enable the record here, open the renderer devtools console, and confirm
`[devtools-sample-plugin] providers hand-off installed` — the entry's own `install`
log, executed inside the renderer after the relay hand-off. If you add real
`providers` entries to `entry.mjs`, the Settings provider catalogue picks them up
(with their credential forms) without any app-code change.

`Reload` on this page re-runs the main platform's half only (§8.3). The renderer
mirror reloads with its own window; there is no cross-instance reload yet.

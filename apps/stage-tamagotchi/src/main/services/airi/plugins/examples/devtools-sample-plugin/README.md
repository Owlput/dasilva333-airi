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
   - its `providers` SDK status shows `unfulfilled-SDK`

That `unfulfilled-SDK` is the **expected P1 state**, not a fault. The main
process no longer registers a `providers` hook (handover plan §6.2): the
provider destination — catalogue, credentials, engines — is the renderer. The
renderer installs its own **bundled** provider plugins now, but a disk plugin
in the user folder has no relay to that renderer platform until **P2**, so its
`providers` declaration simply goes unfulfilled here and its `install` does not
run. It still proves discovery, enablement, byte loading, and reload/reimport.

`Reload` re-runs the platform half with reason `reload` (§8.3, hot: no bytes
re-fetched); `Reimport` additionally busts the module cache so `entry.mjs`
executes again. It does not mutate app state; it is safe for lifecycle verification.

## When P2 lands

P2 relays on-disk provider plugins to the renderer platform, which does register
a `providers` hook. At that point this same sample should show `handed-off` and
log `[devtools-sample-plugin] providers hand-off installed` in the renderer
console — the `install` callback proves the hand-off reached the destination.

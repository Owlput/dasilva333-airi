# Devtools Sample Plugin

This sample plugin is for validating plugin host behavior in the **Plugin Host Inspector** page.

## Files

- `airi_plugin_manifest.json`: the canonical manifest (§4.3, §8.1)
- `entry.mjs`: the ESM entrypoint (`providers` SDK key, §5.1)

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
   - the record's state becomes `loaded`
   - its `providers` SDK status shows `handed-off`
   - `[devtools-sample-plugin] providers` appears in the main-process log

`Reload` re-runs the platform half with reason `reload` (§8.3, hot: no bytes
re-fetched); `Reimport` additionally busts the module cache so `entry.mjs`
executes again. It does not mutate app state; it is safe for lifecycle verification.

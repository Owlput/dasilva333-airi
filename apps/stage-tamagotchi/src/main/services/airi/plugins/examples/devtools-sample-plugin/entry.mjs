function nowIso() {
  return new Date().toISOString()
}

// `providers` is vocabulary between this plugin and the app's SDK hook (§8.2):
// the hook hands over `{ listProviders }`, backed by the renderer's provider
// catalogue. Nothing here is an app-defined lifecycle export — the plugin
// module simply executes at load (§5.2) and the hook reads its exports.
export function setupProviders(api) {
  console.info('[devtools-sample-plugin] providers hand-off', { at: nowIso() })
  void api.listProviders().then((providers) => {
    console.info('[devtools-sample-plugin] providers', {
      count: providers.length,
      names: providers.map(provider => provider.name),
    })
  })
}

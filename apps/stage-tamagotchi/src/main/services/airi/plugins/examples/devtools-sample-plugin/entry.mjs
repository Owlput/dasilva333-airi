// A plugin declaring the `providers` SDK key default-exports a ProviderPlugin
// object with `apiVersion`, `id`, `providers`, and optional sync `install`.
// The renderer inference host interprets it. No bare-specifier imports: disk
// plugins ship a closed relative graph, and this fixture needs none.
export default {
  apiVersion: 1,
  id: 'devtools-sample-plugin',
  // Contributes no catalogue entries: a sample copied into the user folder must
  // never fake user-visible providers. `install` proves the hand-off ran.
  providers: [],
  install: () => {
    console.info('[devtools-sample-plugin] providers hand-off installed', {
      at: new Date().toISOString(),
    })
  },
}

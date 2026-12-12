function nowIso() {
  return new Date().toISOString()
}

// The destination contract (handover plan §6.1): a plugin that declares the
// `providers` SDK key default-exports a ProviderPlugin — a plain object with
// `apiVersion`, `id`, `providers`, and an optional synchronous `install`.
// The renderer's inference host interprets it; the core only carries the
// namespace (§8.2). No bare-specifier imports: on-disk plugins ship a closed
// relative graph, and this fixture needs none (§5.3).
export default {
  apiVersion: 1,
  id: 'devtools-sample-plugin',
  // Contributes no catalogue entries: a sample copied into the user folder must
  // never fake user-visible providers. `install` proves the hand-off ran.
  providers: [],
  install: () => {
    console.info('[devtools-sample-plugin] providers hand-off installed', { at: nowIso() })
  },
}

# Provider settings UI harness

End-to-end check that the provider settings surfaces work in a browser: the real
route pages, the real store, the real provider catalogue, a real local model.

## Run

```bash
node_modules/.bin/tsx scripts/tests/provider-ui-harness/run.mts [scenario…]
```

Scenarios: `form`, `chat`, `speech`, `cache`. No argument runs all four.

| Variable | Effect |
| :--- | :--- |
| `HARNESS_ONLY=<ids>` | Narrow the `form` sweep to those provider ids. |
| `HARNESS_VERBOSE=1` | Log every page console message and every failed request. |

Output: `tmp/provider-ui-e2e/summary.json`, plus a screenshot per interactive
scenario in the same directory. Exit code is non-zero if any check fails.

### Why it is not a Vitest suite

It drives a browser and a dev server, so it spawns processes. Vitest's browser mode
also spawns its own runner and re-creates the page per file, which is the opposite of
what a sweep over 166 providers wants. `packages/inference-e2e` is the reference for
the browser-mode approach when the thing under test is an engine rather than a page.

## What is real, and what is mocked

Real:

- `packages/stage-pages/src/pages/settings/providers/<category>/[providerId].vue`,
  mounted through a router at the same path the app serves it from.
- `@proj-airi/stage-ui`'s `ProviderSettingsPage` and everything it draws.
- `useProvidersStore` on real `localStorage`, and `listProviders()` of both provider
  packages as the catalogue.
- The locale YAML, through the real vue-i18n instance.
- The model weights: `speech` loads the Kokoro ONNX files from
  `packages/inference-e2e/model-cache` and synthesises in the page's own worker.

Mocked — the host, and only the host:

- There is no app shell, no onboarding, no Electron main process and no router beyond
  the eight provider categories plus the cache page the `cache` scenario mounts.
- The network is closed except for loopback. The `chat` scenario's vendor is a local
  OpenAI-compatible server started by `run.mts`, so it runs offline and deterministically.

## Scenarios

- **`form`** — navigates every provider's page and checks, for each declared field,
  that a control is drawn with a label that resolves to real copy. Three failures are
  named separately because they have three causes: `untranslated` (the key has no
  copy, so the raw key is drawn), `not drawn` (no label on the page at all), and a
  control count below the field count.
- **`chat`** — types a base URL and an API key into `openai-compatible`, refreshes the
  model browser, and checks that the local server's model reached the store and is
  offered in the select. Reads the persisted options back out of the store.
- **`speech`** — opens `kokoro-local`, waits for the voice list, and asks the
  playground to synthesise a line. The assertion is the playground's own output: an
  `<audio>` with a blob source and a decoded duration. It then refreshes the page's
  own cache section and checks the quantization it just loaded reads `Cached` while
  the others read `Not downloaded` — the provider reporting its own cache state.
- **`cache`** — mounts `ModelCacheManager` on its own. Checks one row per registered
  store, a link to every provider each scope declares, and that a scope no provider
  claims (`needle`) asks before it deletes, with a way to keep it.

## Adding a scenario

Scenarios are plain functions in `run.mts` that take the `Host` (and the local model
server) and call `check(scenario, name, ok, detail)`. `openProviderPage(host, {
providerId, category, seed })` mounts any provider; `seed` pre-writes persisted
options when the scenario is about a surface other than the credential form.
`window.__harness` exposes the catalogue, the persisted options, the store's model
list and the collected console output — see `src/host/harness.ts`.

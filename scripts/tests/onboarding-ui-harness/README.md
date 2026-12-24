# Onboarding UI harness

End-to-end check that the canonical first-run wizard works in a browser: the real panel,
the real steps, the real stores, the real provider catalogue — a full walk from Welcome to
the Finale's atomic card commit, plus the edges around it (a draft a previous run left
half finished, older drafts, providers this build no longer ships, back, reload, pruning,
phone width, leaving early, the 60-second cockpit).

## Run

```bash
node_modules/.bin/tsx scripts/tests/onboarding-ui-harness/run.mts [scenario…]
```

Scenarios: `tour`, `quickstart`, `partial`, `cockpit-partial`, `legacy`, `stale`, `resume`,
`prune`, `narrow`, `abandon`. No argument runs all ten.

| Variable | Effect |
| :--- | :--- |
| `HARNESS_VERBOSE=1` | Log every page console message and every failed request. |

Captures freeze CSS animations, so a screenshot is the chapter rather than a frame of its
enter transition — an early run photographed the phone-width cards mid-fade as blank space.

Output: `tmp/onboarding-ui-e2e/summary.json`, plus one screenshot per step
(`00-welcome.png` … `17-finale.png`) and one per edge (`quickstart-cockpit.png`,
`partial-finale.png`, `stale-speech.png`, `stale-artistry.png`, `narrow-welcome.png`,
`narrow-triage.png`, `abandon-welcome.png`). Exit code is non-zero if any check fails. Each
scenario gets its own browser context, so a card one scenario commits is not in the next
scenario's store.

### Why it is not a Vitest suite

It drives a browser and a dev server, so it spawns processes — the same reason
`scripts/tests/provider-ui-harness/` is a script rather than a suite. Vitest's browser
mode would also re-create the page per file and let each file test one step, which is the
opposite of a walkthrough: the walk is the assertion.

## What is real, and what is mocked

Real:

- `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/onboarding-v3.vue`
  and every step under `steps/`, mounted as shipped.
- The stores the steps write: `useOnboardingV3Draft`, `useAiriCardStore`,
  `useChatSessionStore`, `useDisplayModelsStore`, `useProvidersStore`, on real
  `localStorage` and IndexedDB.
- The provider catalogue: `listProviders()` of both provider packages, plus the local
  engines' own cache registrations. The artistry step reads the drivers the renderer glob
  discovers, not a list the harness supplies.
- The locale YAML, through the real vue-i18n instance.

Mocked — the host, and only the host:

- There is no app shell, no stage, no Electron main process and no router. The panel emits
  `close` / `skip` / `finish`; the host records them instead of navigating.
- The network is closed except loopback, so a step that needs a third-party origin shows
  what it does without one. Blocked URLs are reported in the summary, not asserted: they
  are card artwork and one provider model list.

## Coverage matrix

**Run order.** Every scenario is independent: it opens its own context (fresh storage, its
own network block) and one failure stops that scenario, not the run. No argument runs all
ten, in this order — total **113 checks, 25 screenshots** (tour 23, quickstart 7, partial 20,
cockpit-partial 9, legacy 15, stale 15, resume 8, prune 4, narrow 7, abandon 5).

| Order | Scenario | Opens on | Reaches | Leaves by |
| ---: | :--- | :--- | :--- | :--- |
| 1 | `tour` | Welcome | all 18 chapters, Finale | Launch → `finish` + card |
| 2 | `quickstart` | Welcome | the 60-second cockpit | cockpit Launch → `finish` + card |
| 3 | `partial` | **a stored draft** | Profile → Consciousness → Finale | Launch → `finish` + card |
| 4 | `cockpit-partial` | **the same stored draft** | the cockpit | cockpit Launch → `finish` + card |
| 5 | `legacy` | **four older stored drafts** | Welcome, Triage | reload, once per shape |
| 6 | `stale` | **a draft naming absent providers** | Consciousness → Speech → Artistry → Finale | Launch → `finish` + card |
| 7 | `resume` | Welcome | Profile → Consciousness, then reload | Back, then a page reload |
| 8 | `prune` | Welcome | Experience, then Persona | Continue onto a pruned journey |
| 9 | `narrow` | Welcome at 390×844 | Triage | — (viewport only) |
| 10 | `abandon` | Welcome | — | header close, then Setup Later |

The draft scenarios write `onboarding/v3-draft` and reload the page, so the panel mounts
over storage exactly the way a second launch does — nothing is poked into a live store. The
brain they seed comes from the catalogue the host exposes, so the fixture names no vendor.

### 1. `tour` — chapter by chapter, in execution order

The interaction is always the control a user would press, named by the panel's own
translation. Each row is one `check` (`<chapter> hands over to <next>`), and its screenshot
is `NN-<chapter>.png`.

| # | Chapter | What the tour does | What must be true |
| ---: | :--- | :--- | :--- |
| 0 | Welcome | reads both paths, clicks Guided Setup | hero title, Quick Start and Guided Setup drawn |
| 1 | Account | Continue | chapter drawn; hands over to Remote Host |
| 2 | Remote Host | Continue | chapter drawn (this build is the browser presenter) |
| 3 | Appearance | Continue | chapter drawn; Continue is the only way forward |
| 4 | Experience | asserts the `casual` journey is **exactly** the 15 chapters, clicks The Swiss Army Companion, waits | journey becomes **exactly** the 18 chapters |
| 5 | User Profile | types `Rin` into the labelled field, Continue | `draft.userName === 'Rin'` |
| 6 | Consciousness | asserts Skip is offered, Skip → Skip Anyway | `draft.llmProvider` is **empty** (no preselection) |
| 7 | Soul & Persona | clicks its CTA (`Lock In …` / `Next: …`) | `draft.personaCardId` set |
| 8 | Hearing | asserts Continue is disabled, clicks Setup Later | nothing was heard, so nothing unlocks |
| 9 | Speech | asserts the draft, Continue | `draft.ttsProvider` is **empty** |
| 10 | Thinking | Continue; if the filler prompt appears, Generate On-Demand Later | nothing is spent without consent |
| 11 | Emotions | Continue | chapter drawn; Continue hands over to Vision |
| 12 | Vision | Continue | chapter drawn; Continue hands over to Proactivity |
| 13 | Proactivity | Continue (its own hard-coded CTA) | the chapter is in the widened journey |
| 14 | Artistry | asserts the off switch and the draft, Continue | `None (Disabled)` drawn, `draft.artistryProvider` **empty**, no "is installed in this build" |
| 15 | Memory | Continue | chapter drawn; Continue hands over to Tools |
| 16 | Tools | Continue | chapter drawn; Continue hands over to Finale |
| 17 | Finale | asserts no session yet, clicks Launch AIRI Stage, waits for `finish` | exactly one card, a ≥2-message Turn 0 session, one draft (`swiss-army`/`Rin`), a manifest that names neither an unchosen brain nor an unchosen voice, no uncaught error |

### 2. The scenarios around the tour — what each one adds

| Scenario | Walks | Asserts |
| :--- | :--- | :--- |
| `quickstart` | Welcome → Quick Start → cockpit Launch | the cockpit replaces the wizard, hides the stepper, offers a way back; its Launch emits `finish` and commits **one** card — a blank brain, ear or voice must not stop that commit |
| `partial` | a stored draft → Profile → Consciousness → Finale → Launch | the journey is the one the **stored module bundle** resolves to (vision and tools off, 16 chapters), not the archetype's preset; the profile draws the stored `Rin`; leaving the brain chapter keeps the provider the draft named and `draft-model`; the finale reports `No voice (Not configured)` and `Not configured` for the ear and the artistry provider rather than inventing one; the commit keeps the stored brain, binds the missing voice to silence (`speech-noop`, no model), and seeds Turn 0 |
| `cockpit-partial` | the same stored draft → Quick Start → cockpit Launch | the cockpit opens on the stored name (`Rin`), companion (`Nova`) and model (`draft-model`) instead of starting over, completes, and commits the stored brain with silence for the unvoiced speech |
| `legacy` | four stored drafts, reloaded between them | a draft with **only** a name keeps it, takes the default archetype's bundle (15 chapters) and the preset persona; a pre-split draft's retired `performer` archetype resolves to `swiss-army`, its old `sensory` flag becomes `screen` + `proactivity`, and the journey gains Proactivity; it still walks (Welcome → Account); a non-preset vessel survives the rewrite and a removed preset id is cleared |
| `stale` | a stored draft naming `ghost-mind`, `ghost-voice`, `ghost-art` → Consciousness → Speech → Artistry → Finale → Launch | the panel mounts and draws every chapter, keeps the stored ids through their steps, the speech chapter treats an unshipped engine as "no voices" rather than an error, the artistry step says `No artistry provider named "ghost-art" is installed in this build`, the matrix shows `ghost-model (ghost-mind)`, and the commit binds the missing voice to silence while carrying the missing mind as named |
| `resume` | Welcome → Experience → Swiss Army → Profile (`Rin`) → Consciousness → **Back** → **reload** → Profile | Back re-draws the name from the draft; the reload restarts at Welcome but keeps the draft (`Rin`, `swiss-army`); Profile draws the stored name |
| `prune` | Welcome → Experience → Swiss Army → turn Hearing and Voice off → Persona | the journey is the 18 chapters, then loses both, the persona CTA becomes `Next: Thinking`, and Continue lands on Thinking (navigation reads the journey, not indices) |
| `narrow` | Welcome → Triage at 390×844 | Welcome and Triage fit the width (`scrollWidth - clientWidth = 0`), the path cards stack and paint, the workspace is the scroll container, and the footer comes into view when it scrolls |
| `abandon` | Welcome | the header close emits `close` and commits nothing; Setup Later asks first, then emits `skip` + `close` |

## Adding a scenario

Scenarios are functions in `run.mts` that take the `Host` and call
`check(scenario, name, ok, detail)`. `openPanel(host, { viewport })` opens a context, closes
its network and waits for the panel; it returns the page plus a `Panel` API whose methods
run inside the page — the handle is a set of calls, not a snapshot, because functions do
not survive the Playwright bridge. `advanceTo(page, copy, step)` walks to a step without
asserting the chapters in between; a `Leg` in `LEGS` is what the tour asserts chapter by
chapter (`id`, the copy it must draw via `titleKey` or `title`, and an `act`).
`chooseSwissArmy(page, copy)` is the one archetype the edge scenarios need. `seedDraft(page,
draft)` writes `onboarding/v3-draft` and reloads for the scenarios that start from storage;
`finalePillar(page, id)` reads one readiness row.

## What the panel owes the harness

Three small seams, each useful to a host as well:

- `defineExpose({ activeSteps, currentStepId })` on `onboarding-v3.vue`, so a host reads the
  journey the panel resolved instead of re-deriving the pruning rules.
- `data-onboarding-step` / `data-onboarding-mode` on its root element, so the DOM says which
  chapter is drawn.
- `data-finale-pillar` on each Finale readiness row, so a test reads the row the draft
  produced (`Consciousness`, `Speech`, …) instead of searching the page for a substring.

## Known findings the walkthrough surfaced

Fixed while writing this harness (each one is now a check):

- The profile name field had a `<label>` with no `for`/`id`, so the field was unaddressable
  by its own label. It now has both.
- The artistry step passed an empty provider id to `ArtistryDriverSettings`, which drew
  `No artistry provider named "" is installed in this build` on a first run. An unchosen
  provider is not a missing one; the settings panel now renders only for a named driver.
- The persona CTA hard-coded `Next: Hearing (STT)` and `Lock In … & Continue to Hearing`.
  With hearing pruned it promised a chapter the journey did not contain; it now names the
  next chapter the module bundle still offers.
- The 60-second cockpit threw `ProviderNotConfiguredError('mind' | 'hearing' | 'speech')`
  on a blank draft, was caught, and still reported completion — so a fresh fast path
  finished with **no companion card at all**, while the guided path commits the same blank
  draft happily. A capability with nothing chosen now commits and lets the stage report it
  when used, which is the doctrine both paths share.
- `speechStore.loadVoicesForProvider` dereferenced `getProviderMetadata` (which answers
  `null as any` for an id this build does not ship), so opening the Speech chapter on a
  stale draft produced `Cannot read properties of null (reading 'validators')`. A provider
  the build lacks now has no voices, and the `stale` scenario asserts the chapter asks
  without logging an error.
- The Finale's manifest pill named a brain (`gpt-4o`) and a voice (`af_bella`) the user had
  never chosen, so a first run that skipped the brain and picked no voice still read as if
  both were configured — the same invented default the steps had already stopped using. It
  now prints `Not configured` / `No voice`, and both the tour and `partial` assert it fits
  the draft.

Still open, reported rather than fixed:

- The Finale's readiness badge says `Ready` (or `Art Engine Ready`, `Memory Active`) for a
  faculty whose provider is empty or whose quadrants are all off: `Not configured · Mic
  Active`, `No voice (Not configured)`, `Not configured · Director Active`, `0 Active:`, and
  even `ghost-model (ghost-mind)`. The subtitle is honest, the badge is not; the matrix has
  no "not configured" state to fall back to.
- A missing voice is downgraded to silence at commit (`isSpeechUnbound`), but a missing mind
  is committed exactly as the draft named it — `stale` runs with `ghost-mind` and asserts
  the card carries it, because there is no equivalent "no brain" guard in
  `compileCardPayload`. The two capabilities therefore answer partial data differently.
- `commitStarterCompanion` saves a voice profile when `modules.speech` is on, without the
  `isSpeechUnbound` check the card compilation uses — so a stale `ttsProvider` leaves the
  live speech store pointing at a profile that wraps a provider this build does not ship,
  while the compiled card says silence. Read from `useStarterCardCommit.ts`; the harness
  does not expose the speech store to assert it.
- `onboarding.steps.triage.cloud.*.howItWorks` (all ten locales) contains
  `(@proj-airi/stage-edge)`. vue-i18n parses `@` as the start of a linked message, so
  translating that key logs `Message compilation error: Invalid linked format` and yields no
  text. The triage step does not currently draw those strings, which is why nobody has seen
  it. The literal should be escaped as `(@{'@'}proj-airi/stage-edge)`.
- `step-finale.vue` emits `finish` twice: `emit('finish')` and `props.onFinish()`, both
  wired to the same parent handler. Harmless for a parent that hides the panel on the first
  event, but a host that commits on `finish` will do it twice.
- `step-experience.vue`'s advanced module drawer and archetype cards are clickable `div`s,
  not buttons, so they are unreachable by keyboard and invisible to a role-based query. The
  harness clicks their text, which is what a user clicks with a mouse.
- The module drawer's labels (`Voice Input (Hearing)`, `Neural Voice`, …) are literals in the
  step rather than translation keys, so those nine toggles are English in every locale.
- The finale mounts a Live2D renderer that needs the Cubism runtime. The harness supplies the
  same stub the app's HTML shell does, so that view draws its frame and logs a model-load
  error; that error is expected here and is reported as a console message, not counted as a
  failure. The vessel chapter is skipped because this host has no driver picker.

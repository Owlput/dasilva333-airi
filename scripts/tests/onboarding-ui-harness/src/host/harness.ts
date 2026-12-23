/**
 * The test's handle on the host as data: the draft the steps write, the card and chat
 * session the finale commits, and every complaint the page made while it drew.
 *
 * Nothing here reaches into a component's internals: each accessor reads the same store
 * the shipped app reads, so a step that stops writing is a failed check rather than a
 * silently smaller draft.
 */
import type { OnboardingV3DraftState } from '@proj-airi/stage-ui/components/scenarios/dialogs/onboarding/v3/stores/useOnboardingV3Draft'

import { errorMessageFrom } from '@moeru/std'

/** Where the page's own complaints are collected. */
export interface HarnessLog {
  errors: string[]
  consoleErrors: string[]
  warnings: string[]
}

/** One row of the journey, as the panel resolved it for this draft. */
export interface HarnessStep {
  id: string
  label: string
}

/** One binding a compiled card carries, such as its brain or its voice. */
export interface HarnessBinding {
  provider: string
  model: string
}

export interface HarnessCard {
  id: string
  name: string
  /** The mind the card was compiled with; empty when the run left the brain blank. */
  brain: HarnessBinding
  /** The speech binding; a run with no voice commits silence, which is still a provider. */
  voice: HarnessBinding
}

/** One provider this build ships, as the catalogue sees it. */
export interface HarnessProvider {
  id: string
  name: string
  category: string
  /** `local` runs on this device; a cloud one answers over the network. */
  deployment: string
  /** Whether the provider wants credentials before it can answer. */
  requiresCredentials: boolean
}

export interface HarnessSession {
  id: string
  title: string
  messages: number
}

export interface HarnessApi {
  ready: boolean
  /** Every step the panel is offering, in order, after dynamic pruning. */
  steps: () => HarnessStep[]
  /** The step the panel is showing; mirrors its own `data-onboarding-step`. */
  currentStep: () => string
  /** The transient draft, deep-copied so a test cannot mutate what it is reading. */
  draft: () => Partial<OnboardingV3DraftState>
  /** The character cards the app's card store holds. */
  cards: () => HarnessCard[]
  /** Every provider the catalogue declares, so a test can seed a draft without naming one. */
  providers: () => HarnessProvider[]
  /** The chat session the finale committed Turn 0 into, when it did. */
  session: () => HarnessSession | null
  /** `close`, `skip` and `finish` as the host app would have received them. */
  events: string[]
  /** The translator the panel uses, so a test can name the text it expects. */
  translate: (key: string) => string
  /** Whether a key has copy, which decides if a step is identifiable by it. */
  has: (key: string) => boolean
  /** i18n keys that resolved to nothing while the panel rendered. */
  missingKeys: string[]
  /** Uncaught errors and unhandled rejections. */
  errors: string[]
  /** Messages the page logged at error level, Vue's and vue-i18n's included. */
  consoleErrors: string[]
  /** Console warnings, Vue's own included. */
  warnings: string[]
}

/**
 * Keep console output rather than only printing it: missing i18n keys, unresolved
 * components and failed requests surface here first.
 *
 * Console errors are kept apart from uncaught ones: a component that logs and carries on
 * is a different failure from one that throws out of the render.
 */
export function captureConsole(log: HarnessLog): void {
  for (const level of ['warn', 'error'] as const) {
    // Replace the console being captured.
    // eslint-disable-next-line no-console
    const original = console[level].bind(console)
    // eslint-disable-next-line no-console
    console[level] = (...args: unknown[]) => {
      const line = args.map(arg => typeof arg === 'string'
        ? arg
        : (errorMessageFrom(arg) ?? (String(arg)))).join(' ')
      ;(level === 'warn'
        ? log.warnings
        : log.consoleErrors).push(line)
      original(...args)
    }
  }

  window.addEventListener('error', event => log.errors.push(String(event.message)))
  window.addEventListener('unhandledrejection', event => log.errors.push(String(event.reason)))
}

export function createHarness(options: {
  log: HarnessLog
  /** The array the host pushes `close` / `skip` / `finish` into. */
  events: string[]
  translate: (key: string) => string
  has: (key: string) => boolean
  steps: () => HarnessStep[]
  currentStep: () => string
  draft: () => Partial<OnboardingV3DraftState>
  cards: () => HarnessCard[]
  providers: () => HarnessProvider[]
  session: () => HarnessSession | null
}): HarnessApi {
  const { log, events, translate, has, steps, currentStep, draft, cards, providers, session } = options

  return {
    ready: false,
    steps,
    currentStep,
    // Structured clones through JSON: a pinia proxy is not serialisable across the
    // Playwright bridge, and a test must not hold a live handle on the draft.
    draft: () => JSON.parse(JSON.stringify(draft())),
    cards,
    providers,
    session,
    events,
    translate,
    has,
    /**
     * Every key vue-i18n announced it could not find. Read from its warnings rather than
     * its `missing` hook, which misses keys under an existing parent.
     */
    get missingKeys() {
      return log.warnings
        .map(line => /Not found '([^']+)' key/.exec(line)?.[1])
        .filter((key): key is string => Boolean(key))
    },
    errors: log.errors,
    consoleErrors: log.consoleErrors,
    warnings: log.warnings,
  }
}

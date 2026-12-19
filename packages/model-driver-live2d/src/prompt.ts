/**
 * The model prompt: what this driver tells the model about the avatar it is driving (D5, D-10, §10.4).
 *
 * **The driver owns this.** It generates the text from the model's own catalogue, mints the version, stores the
 * pair and publishes it; AIRI keeps only the current copy and the card's portable snapshot, and hands an
 * arbitrated pair back through `prompt.onResolution`. A prompt-capable driver MUST publish at least once per
 * model **and profile** after activation — an empty publication is a value, *no* publication is a fault — which
 * is why `publishAllLive2DPrompts` runs at activation and after every import.
 *
 * Text and tokens are one atomic pair under one `version`, never two writes: AIRI extracts cues with the tokens,
 * so a stale pair makes the model play what the prompt no longer describes (D5).
 *
 * The tokens are the driver's own vocabulary in the exact form AIRI's marker parser resolves:
 * `<|ACT:emotion="happy"|>` and `<|ACT:motion="Idle#0"|>`. A token list that names something the model does not
 * have would be a prompt the user can read but the avatar cannot perform, so both generation and authoring go
 * through the catalogue and drop anything it does not know.
 */
import type {
  HostServices,
  HostStorageInterface,
  ModelId,
  ModelProfileId,
  ModelPromptPublication,
} from '@proj-airi/stage-renderer-sdk'

import type { StoredLive2DModel } from './storage'

import { modelNote } from './annotations'
import { LIVE2D_DRIVER_ID } from './manifest'
import { expressionTokenName, modelProfileKey, motionDisplayName, motionTokenName, readModelRecord } from './storage'

/** One stored publication, in the driver's own namespace. The host's copy is separate on purpose (D26). */
export interface StoredLive2DPrompt {
  text: string
  tokens: string[]
  /** Monotonic per `(model, profile)`; minted here, never by the host (except an arbitration). */
  version: number
  publishedAt: number
}

/**
 * `model.{modelId}.profile.{profileId}.prompt` — the driver's own copy of the pair it published.
 *
 * Built from the storage module's profile key rather than spelling the layout again: one module owns the layout, and
 * a prompt that drifted out of its model's namespace would survive `removeModelRecord`'s subtree sweep.
 */
const promptKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelProfileKey(modelId, profileId)}.prompt`

export async function readStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<StoredLive2DPrompt | undefined> {
  return storage.get<StoredLive2DPrompt>(promptKey(modelId, profileId))
}

export async function writeStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredLive2DPrompt,
): Promise<void> {
  await storage.set(promptKey(modelId, profileId), prompt)
}

/** Drop one stored prompt, for a profile that is going away. A model removal takes the whole subtree with it. */
export async function removeStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<void> {
  await storage.remove(promptKey(modelId, profileId))
}

/** The token for one expression, in the form AIRI's parser resolves. The name is the published one: an alias when the Studio set one, the key otherwise. */
export function expressionToken(name: string): string {
  return `<|ACT:emotion="${name}"|>`
}

/** The token for one motion. The default name is this driver's own `group#index`. */
export function motionToken(name: string): string {
  return `<|ACT:motion="${name}"|>`
}

/** Every token this model accepts, expressions first, then motions. */
export function promptTokens(record: StoredLive2DModel): string[] {
  return [
    ...record.expressions.map(expression => expressionToken(expressionTokenName(expression))),
    ...record.motions.map(motion => motionToken(motionTokenName(motion))),
  ]
}

/** The `: note` tail one vocabulary line carries: the prompt-facing note, falling back to the human note. */
function vocabularyNote(entry: { promptNote?: string, description?: string }): string {
  const note = modelNote(entry)
  return note
    ? `: ${note}`
    : ''
}

/**
 * The generated prompt for one model.
 *
 * Deliberately a description of *this* model, not of ACT in general: the generic instruction ("start every reply
 * with an ACT token") is the character's acting prompt, which AIRI composes. Repeating it here would give the
 * model the same rule twice and let the two copies drift.
 */
export function buildLive2DPrompt(record: StoredLive2DModel): { text: string, tokens: string[] } {
  const lines: string[] = [
    `## Live2D avatar: ${record.name}`,
    '',
    'This character is rendered as a Live2D model. Use the tokens below to change its expression or play a motion;',
    'the name inside a token must be copied exactly, and a token for a name that is not listed does nothing.',
    '',
    '### Expressions',
  ]

  if (record.expressions.length > 0) {
    lines.push('Cue one of these to change the face:', '')
    for (const expression of record.expressions)
      lines.push(`- ${expression.label} — \`${expressionToken(expressionTokenName(expression))}\`${vocabularyNote(expression)}`)
  }
  else {
    lines.push('This model ships no expressions, so emotion is carried by the text and the voice alone.')
  }

  lines.push('', '### Motions')
  if (record.motions.length > 0) {
    lines.push('Cue one of these to move the body:', '')
    for (const motion of record.motions)
      lines.push(`- ${motionDisplayName(motion)} — \`${motionToken(motionTokenName(motion))}\`${vocabularyNote(motion)}`)
  }
  else {
    lines.push('This model ships no motions; it holds its idle pose.')
  }

  if (record.hitAreas.length > 0) {
    lines.push('', '### Touchable regions', 'The user can touch these, so react when they do:', '')
    for (const area of record.hitAreas)
      lines.push(`- ${area}`)
  }

  return {
    text: lines.join('\n'),
    tokens: promptTokens(record),
  }
}

// NOTICE: no capture group here. Vite's browser transform in this workspace rewrites this literal without
// its capture group (making `match[1]` undefined), so the pair list is sliced out of `match[0]` instead.
const ACT_TOKEN = /<\|ACT:[^|]*\|>/g
const ACT_PAIR = /([A-Z]+)\s*=\s*"([^"]*)"/gi

/** What an authored text will publish, and what in it names nothing this model has. */
export interface AuthoredPromptInspection {
  /** The tokens this model can perform, canonical and de-duplicated, in first-use order. */
  tokens: string[]
  /** Names the text cues that this model does not have, as the text wrote them, de-duplicated. */
  unknown: Array<{ kind: string, key: string }>
}

/**
 * Inspect an authored text against the catalogue.
 *
 * The token list is what publication will send, so the panel can show the pair before it is saved rather than after;
 * the unknown list is what the model would silently ignore, which is the one thing a text box full of hand-written
 * tokens cannot tell a user. Parameterised forms (`emotion="happy",intensity="0.8"`) reduce to the canonical token so
 * the list stays stable, and an unknown *pair* is reported where a wholly unknown token would hide a known partner.
 */
export function inspectAuthoredPrompt(text: string, record: StoredLive2DModel): AuthoredPromptInspection {
  // Both spellings resolve — the raw key (what existed before any alias) and the published alias — and both
  // reduce to the canonical token the alias form. `unknown` still reports the name the text actually used.
  const expressions = new Map<string, string>()
  for (const expression of record.expressions) {
    const token = expressionToken(expressionTokenName(expression))
    expressions.set(expression.key, token)
    if (expression.callName)
      expressions.set(expression.callName, token)
  }
  const motions = new Map<string, string>()
  for (const motion of record.motions) {
    const token = motionToken(motionTokenName(motion))
    motions.set(motion.key, token)
    if (motion.callName)
      motions.set(motion.callName, token)
  }
  const tokens: string[] = []
  const unknown: Array<{ kind: string, key: string }> = []
  const seen = new Set<string>()

  for (const match of text.matchAll(ACT_TOKEN)) {
    const body = match[0].slice('<|ACT:'.length, -'|>'.length)
    for (const pair of body.matchAll(ACT_PAIR)) {
      const [, rawKind, key] = pair
      const kind = rawKind.toLowerCase()
      // Only a cue is a name to look up. `intensity="0.8"` and `duration="1.5"` are parameters of the cue beside them,
      // and reporting them as unknown would put a warning on every correctly parameterised token.
      if (kind !== 'emotion' && kind !== 'motion')
        continue
      const token = kind === 'emotion'
        ? expressions.get(key)
        : kind === 'motion'
          ? motions.get(key)
          : undefined
      if (token) {
        if (!tokens.includes(token))
          tokens.push(token)
        continue
      }
      const name = `${kind}:${key}`
      if (!seen.has(name)) {
        seen.add(name)
        unknown.push({ kind, key })
      }
    }
  }

  return { tokens, unknown }
}

/**
 * The tokens an authored text actually uses, narrowed to what this model can perform.
 *
 * Authoring is a text box, so the token list has to come from the text: a token the user wrote but the model cannot
 * perform is dropped rather than published, because publication is what AIRI trusts when it extracts cues.
 */
export function authoredTokens(text: string, record: StoredLive2DModel): string[] {
  return inspectAuthoredPrompt(text, record).tokens
}

function publicationFor(
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredLive2DPrompt,
): ModelPromptPublication {
  return {
    modelDriverId: LIVE2D_DRIVER_ID,
    modelId,
    profileId,
    text: prompt.text,
    tokens: [...prompt.tokens],
    version: prompt.version,
    publishedAt: prompt.publishedAt,
  }
}

/**
 * Publish one model's prompt for one profile, generating the first copy when the driver has none.
 *
 * Publishing the stored pair unchanged is the normal case — activation republishes, it does not re-author — and a
 * repeat is harmless: the host discards a publication that is not strictly newer and answers `stale`.
 */
export async function publishLive2DPrompt(options: {
  services: HostServices
  record: StoredLive2DModel
  profileId: ModelProfileId
  /** Rebuild the text from the catalogue even when a copy is already stored (catalogue changed). */
  regenerate?: boolean
}): Promise<StoredLive2DPrompt> {
  const { services, record, profileId } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)

  let prompt: StoredLive2DPrompt
  if (!stored || options.regenerate) {
    const generated = buildLive2DPrompt(record)
    const unchanged = stored && stored.text === generated.text
      && stored.tokens.length === generated.tokens.length
      && stored.tokens.every((token, index) => token === generated.tokens[index])
    prompt = unchanged
      ? stored
      : {
          ...generated,
          version: (stored?.version ?? 0) + 1,
          publishedAt: Date.now(),
        }
  }
  else {
    prompt = stored
  }

  if (prompt !== stored)
    await writeStoredPrompt(services.storage, record.modelId, profileId, prompt)
  services.prompt.publish(publicationFor(record.modelId, profileId, prompt))
  return prompt
}

/**
 * Publish every model's prompt for every profile it has.
 *
 * This is what makes "a prompt-capable driver has published at least once per model and profile" true after
 * activation, and what closes the gap after an import — including for a model imported while nothing is mounted.
 */
export async function publishAllLive2DPrompts(
  services: HostServices,
  records: StoredLive2DModel[],
): Promise<void> {
  for (const record of records) {
    for (const profile of record.profiles)
      await publishLive2DPrompt({ services, record, profileId: profile.profileId })
  }
}

/**
 * Publish a prompt for every profile of the models an import just committed.
 *
 * At commit rather than at the next activation, because a viewer may already be open on the model and the panel
 * would otherwise report a fault for a model the user just imported. Both import paths call this — the provider's
 * `probe` and the `./import` entry the host panel loads — so which surface the user imported from cannot change
 * whether the model is spoken about.
 */
export async function publishPromptsForCommittedModels(services: HostServices, modelIds: ModelId[]): Promise<void> {
  for (const modelId of modelIds) {
    const record = await readModelRecord(services.storage, modelId)
    if (record)
      await publishAllLive2DPrompts(services, [record])
  }
}

/**
 * Save an authored prompt and publish it as the next version.
 *
 * The version is `stored + 1` in the driver's own history; that is what keeps an authored copy newer than the one
 * AIRI holds without the host having to mint anything (it mints only after an arbitration, D26).
 */
export async function saveAuthoredPrompt(options: {
  services: HostServices
  record: StoredLive2DModel
  profileId: ModelProfileId
  text: string
}): Promise<StoredLive2DPrompt> {
  const { services, record, profileId, text } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)
  const prompt: StoredLive2DPrompt = {
    text,
    tokens: authoredTokens(text, record),
    version: (stored?.version ?? 0) + 1,
    publishedAt: Date.now(),
  }
  await writeStoredPrompt(services.storage, record.modelId, profileId, prompt)
  services.prompt.publish(publicationFor(record.modelId, profileId, prompt))
  return prompt
}

/**
 * Record the pair the host arbitrated (D26).
 *
 * Written as-is, including the host's version, so the driver's next publication is strictly newer than the copy
 * AIRI now holds instead of being discarded as stale. It is **not** republished: the host already stored it.
 */
export async function publishResolvedPrompt(options: {
  services: HostServices
  modelId: ModelId
  profileId: ModelProfileId
  text: string
  tokens: string[]
  /** The card copy's version: the user-chosen publication must supersede both copies of the conflict. */
  conflictVersion: number
}): Promise<StoredLive2DPrompt> {
  const stored = await readStoredPrompt(options.services.storage, options.modelId, options.profileId)
  const prompt: StoredLive2DPrompt = {
    text: options.text,
    tokens: [...options.tokens],
    version: Math.max(stored?.version ?? 0, options.conflictVersion) + 1,
    publishedAt: Date.now(),
  }
  await writeStoredPrompt(options.services.storage, options.modelId, options.profileId, prompt)
  options.services.prompt.publish(publicationFor(options.modelId, options.profileId, prompt))
  return prompt
}

export async function recordPromptResolution(
  storage: HostStorageInterface,
  publication: ModelPromptPublication,
): Promise<void> {
  await writeStoredPrompt(storage, publication.modelId, publication.profileId, {
    text: publication.text,
    tokens: [...publication.tokens],
    version: publication.version,
    publishedAt: publication.publishedAt,
  })
}

/**
 * The model prompt: what this driver tells the model about the avatar it is driving (D5, D-10, §10.4).
 *
 * **The driver owns this.** It generates the text from the model's own catalogue, mints the version, stores the
 * pair and publishes it; AIRI keeps only the current copy and the card's portable snapshot, and hands an
 * arbitrated pair back through `prompt.onResolution`. A prompt-capable driver MUST publish at least once per
 * model **and profile** after activation — an empty publication is a value, *no* publication is a fault — which
 * is why `publishAllVRMPrompts` runs at activation and after every import.
 *
 * Text and tokens are one atomic pair under one `version`, never two writes. The token forms are the live2d
 * driver's, deliberately: `<|ACT:emotion="happy"|>` / `<|ACT:motion="Idle#0"|>` is one language for every
 * driver, and the emotion/motion split maps onto VRM's expressions/animations.
 */
import type {
  HostServices,
  HostStorageInterface,
  ModelId,
  ModelProfileId,
  ModelPromptPublication,
} from '@proj-airi/stage-renderer-sdk'

import type { StoredVRM, StoredVRMA } from './storage'

import { animationTokenName, expressionTokenName, modelNote, vrmaDisplayName, vrmaTokenName } from './annotations'
import { VRM_DRIVER_ID } from './manifest'
import { modelProfileKey, readModelRecord } from './storage'

/** The host ports prompt reconciliation reads and writes. */
type PromptHostServices = Pick<HostServices, 'storage' | 'prompt'>

/** One stored publication, in the driver's own namespace. The host's copy is separate on purpose (D26). */
export interface StoredVRMPrompt {
  text: string
  tokens: string[]
  /** Monotonic per `(model, profile)`; minted here, never by the host (except an arbitration). */
  version: number
  publishedAt: number
}

/**
 * `model.{modelId}.profile.{profileId}.prompt` — the driver's own copy of the pair it published.
 *
 * Built from the storage module's profile key rather than spelling the layout again: one module owns the layout,
 * and a prompt that drifted out of its model's namespace would survive `removeModelRecord`'s subtree sweep.
 */
const promptKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelProfileKey(modelId, profileId)}.prompt`

export async function readStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<StoredVRMPrompt | undefined> {
  return storage.get<StoredVRMPrompt>(promptKey(modelId, profileId))
}

export async function writeStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredVRMPrompt,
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

/** The token for one expression, in the form AIRI's parser resolves. */
export function expressionToken(key: string): string {
  return `<|ACT:emotion="${key}"|>`
}

/** The token for one animation (clip label or custom VRMA name). */
export function motionToken(key: string): string {
  return `<|ACT:motion="${key}"|>`
}

/**
 * Every animation a token can name: the built-in clips first, then the model's custom VRMAs.
 *
 * `key` is the name the token will quote — the Studio alias when the item has one — and resolution maps it back
 * to the clip's `clip#N` or the VRMA's registration name (`./annotations`), so a rename republishes without
 * breaking the file's own names. `label` is display; `note` is what the prompt line teaches.
 */
export function promptAnimations(record: StoredVRM, custom: StoredVRMA[] = []): Array<{ key: string, label: string, note?: string }> {
  return [
    ...record.animations.map(animation => ({
      key: animationTokenName(animation),
      label: animation.label,
      note: modelNote(animation),
    })),
    ...custom.map(vrma => ({
      key: vrmaTokenName(vrma),
      label: vrmaDisplayName(vrma),
      note: modelNote(vrma),
    })),
  ]
}

/** Every token this model accepts, expressions first, then animations. */
export function promptTokens(record: StoredVRM, custom: StoredVRMA[] = []): string[] {
  return [
    ...record.expressions.map(expression => expressionToken(expressionTokenName(expression))),
    ...promptAnimations(record, custom).map(animation => motionToken(animation.key)),
  ]
}

/**
 * The generated prompt for one model.
 *
 * A description of *this* model, not of ACT in general: the generic "start every reply with an ACT token" rule
 * is the character's acting prompt that AIRI composes, and repeating it here lets two copies drift.
 */
/** The `: note` tail a catalogue line carries, or nothing when the user wrote no note. */
function noteTail(entry: { promptNote?: string, description?: string }): string {
  const note = modelNote(entry)
  return note === undefined
    ? ''
    : `: ${note}`
}

export function buildVRMPrompt(record: StoredVRM, custom: StoredVRMA[] = []): { text: string, tokens: string[] } {
  const animations = promptAnimations(record, custom)
  const lines: string[] = [
    `## VRM avatar: ${record.name}`,
    '',
    'This character is rendered as a VRM model. Use the tokens below to change its expression or play an animation;',
    'the name inside a token must be copied exactly, and a token for a name that is not listed does nothing.',
    '',
    '### Expressions',
  ]

  if (record.expressions.length > 0) {
    lines.push('Cue one of these to change the face:', '')
    for (const expression of record.expressions)
      lines.push(`- ${expression.label} — \`${expressionToken(expressionTokenName(expression))}\`${noteTail(expression)}`)
  }
  else {
    lines.push('This model ships no expressions, so emotion is carried by the text and the voice alone.')
  }

  lines.push('', '### Animations')
  if (animations.length > 0) {
    lines.push('Cue one of these to move the body:', '')
    for (const animation of animations) {
      lines.push(`- ${animation.label} — \`${motionToken(animation.key)}\`${animation.note === undefined
        ? ''
        : `: ${animation.note}`}`)
    }
  }
  else {
    lines.push('This model ships no animations; it holds its idle pose.')
  }

  const toggleable = record.meshes.length
  if (toggleable > 0) {
    lines.push(
      '',
      '### Wardrobe',
      `This model has ${toggleable} toggleable meshes (clothes, accessories); the appearance panel controls them and they are part of a profile.`,
    )
  }

  return {
    text: lines.join('\n'),
    tokens: promptTokens(record, custom),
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
 * Inspect an authored text against the catalogue (P3-D41).
 *
 * The token list is what publication will send, so the panel can show the pair before it is saved; the unknown
 * list is what the model would silently ignore. Parameterised forms reduce to the canonical token so the list
 * stays stable; an unknown *pair* is reported where a wholly unknown token would hide a known partner.
 */
export function inspectAuthoredPrompt(text: string, record: StoredVRM, custom: StoredVRMA[] = []): AuthoredPromptInspection {
  // Every accepted spelling maps to the canonical published token: keys and file names stay accepted beside a
  // Studio alias, and an alias never produces a second token spelling (P3-D41 keeps the list canonical).
  const expressions = new Map<string, string>()
  for (const expression of record.expressions) {
    const token = expressionToken(expressionTokenName(expression))
    expressions.set(expression.key, token)
    if (expression.callName !== undefined)
      expressions.set(expression.callName, token)
  }
  const motions = new Map<string, string>()
  for (const animation of record.animations) {
    const token = motionToken(animationTokenName(animation))
    for (const name of [animation.key, animation.label, animation.callName]) {
      if (name !== undefined && !motions.has(name))
        motions.set(name, token)
    }
  }
  for (const vrma of custom) {
    const token = motionToken(vrmaTokenName(vrma))
    for (const name of [vrma.name, vrma.callName]) {
      if (name !== undefined && !motions.has(name))
        motions.set(name, token)
    }
  }
  const tokens: string[] = []
  const unknown: Array<{ kind: string, key: string }> = []
  const seen = new Set<string>()

  for (const match of text.matchAll(ACT_TOKEN)) {
    const body = match[0].slice('<|ACT:'.length, -'|>'.length)
    for (const pair of body.matchAll(ACT_PAIR)) {
      const [, rawKind, key] = pair
      const kind = rawKind.toLowerCase()
      // Only a cue is a name to look up; `intensity="0.8"` is a parameter of the cue beside it.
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

/** The tokens an authored text actually uses, narrowed to what this model can perform. */
export function authoredTokens(text: string, record: StoredVRM, custom: StoredVRMA[] = []): string[] {
  return inspectAuthoredPrompt(text, record, custom).tokens
}

function publicationFor(
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredVRMPrompt,
): ModelPromptPublication {
  return {
    modelDriverId: VRM_DRIVER_ID,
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
 * Publishing the stored pair unchanged is the normal case — activation republishes, it does not re-author — and
 * a repeat is harmless: the host discards a publication that is not strictly newer. `regenerate` (the catalogue
 * changed, e.g. a custom VRMA was added) rebuilds and bumps only when the text or tokens really differ.
 */
export async function publishVRMPrompt(options: {
  services: PromptHostServices
  record: StoredVRM
  profileId: ModelProfileId
  custom?: StoredVRMA[]
  /** Rebuild the text from the catalogue even when a copy is already stored (catalogue changed). */
  regenerate?: boolean
}): Promise<StoredVRMPrompt> {
  const { services, record, profileId } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)

  let prompt: StoredVRMPrompt
  if (!stored || options.regenerate) {
    const generated = buildVRMPrompt(record, options.custom)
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
 * Publish every model's prompt for every profile it has (D-10's activation obligation).
 *
 * Custom VRMA records are read per model so a commit from either import path is spoken about immediately.
 */
export async function publishAllVRMPrompts(
  services: PromptHostServices,
  records: StoredVRM[],
  customFor?: (modelId: ModelId) => Promise<StoredVRMA[]>,
): Promise<void> {
  for (const record of records) {
    const custom = customFor
      ? await customFor(record.modelId)
      : []
    for (const profile of record.profiles) {
      await publishVRMPrompt({
        services,
        record,
        profileId: profile.profileId,
        custom,
      })
    }
  }
}

/** Publish a prompt for every profile of the models an import just committed. */
export async function publishPromptsForCommittedModels(
  services: PromptHostServices,
  modelIds: ModelId[],
  customFor?: (modelId: ModelId) => Promise<StoredVRMA[]>,
): Promise<void> {
  for (const modelId of modelIds) {
    const record = await readModelRecord(services.storage, modelId)
    if (record)
      await publishAllVRMPrompts(services, [record], customFor)
  }
}

/**
 * Save an authored prompt and publish it as the next version.
 *
 * The version is `stored + 1` in the driver's own history; that is what keeps an authored copy newer than the
 * one AIRI holds without the host minting anything (it mints only after an arbitration, D26).
 */
export async function saveAuthoredPrompt(options: {
  services: PromptHostServices
  record: StoredVRM
  profileId: ModelProfileId
  text: string
  custom?: StoredVRMA[]
}): Promise<StoredVRMPrompt> {
  const { services, record, profileId, text } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)
  const prompt: StoredVRMPrompt = {
    text,
    tokens: authoredTokens(text, record, options.custom),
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
  services: PromptHostServices
  modelId: ModelId
  profileId: ModelProfileId
  text: string
  tokens: string[]
  /** The card copy's version: the user-chosen publication must supersede both copies of the conflict. */
  conflictVersion: number
}): Promise<StoredVRMPrompt> {
  const stored = await readStoredPrompt(options.services.storage, options.modelId, options.profileId)
  const prompt: StoredVRMPrompt = {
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

/**
 * The model prompt: what this driver tells the model about the avatar it is driving (D5, D-10, §10.4).
 *
 * **The driver owns this.** The token forms are the live2d/VRM/MMD drivers' — one language, four drivers. For
 * Spine the expression side names **AIRI emotion keys** (`happy` → the mapped animation, fuzzy-resolved) and
 * the motion side names **skeleton animation names** — there are no separate motion files, the archive *is*
 * the motion library, which also means `custom` VMD-style unions have no analogue here. A prompt-capable
 * driver must publish at least once per model and profile after activation, which is why
 * `publishAllSpinePrompts` runs at activation and after every import.
 */
import type {
  HostServices,
  HostStorageInterface,
  ModelId,
  ModelProfileId,
  ModelPromptPublication,
} from '@proj-airi/stage-renderer-sdk'

import type { StoredSpine } from './storage'

import { animationDisplayLabel, animationNote, emotionDisplayLabel, emotionNote, modelNote, publishedAnimationName, publishedEmotionName } from './annotations'
import { SPINE_DRIVER_ID } from './manifest'
import { EMOTION_KEYS } from './spine/animations'
import { modelProfileKey, readModelRecord } from './storage'

/** One stored publication, in the driver's own namespace. The host's copy is separate on purpose (D26). */
export interface StoredSpinePrompt {
  text: string
  tokens: string[]
  /** Monotonic per `(model, profile)`; minted here, never by the host (except an arbitration). */
  version: number
  publishedAt: number
}

/**
 * `model.{modelId}.profile.{profileId}.prompt` — built from the storage module's profile key so a prompt
 * that drifted out of its model's namespace could never survive `removeModelRecord`'s subtree sweep.
 */
const promptKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelProfileKey(modelId, profileId)}.prompt`

export async function readStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<StoredSpinePrompt | undefined> {
  return storage.get<StoredSpinePrompt>(promptKey(modelId, profileId))
}

export async function writeStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredSpinePrompt,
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

/** The token for one expression (an AIRI emotion key, mapped to an animation at play time). */
export function expressionToken(key: string): string {
  return `<|ACT:emotion="${key}"|>`
}

/** The token for one animation on this skeleton. */
export function motionToken(key: string): string {
  return `<|ACT:motion="${key}"|>`
}

/** Human labels for the nine emotions in a generated prompt; a Studio label overrides one, this is the fallback. */
export const EMOTION_LABELS: Record<string, string> = {
  happy: 'happy (beats, smiles)',
  sad: 'sad (droops)',
  angry: 'angry',
  think: 'thinking',
  surprised: 'surprised',
  awkward: 'awkward / embarrassed',
  question: 'questioning',
  curious: 'curious',
  neutral: 'neutral (returns to idle)',
}

export function emotionLabel(key: string): string {
  return EMOTION_LABELS[key] ?? key
}

/**
 * Every animation this model can play, from the last load's cached catalogue, published under its annotated
 * name (`./annotations`): `key` is what the token quotes, `label` what the line shows, `note` what it teaches.
 */
export function promptAnimations(record: StoredSpine): Array<{ key: string, label: string, note?: string }> {
  return record.animations.map(animation => ({
    key: publishedAnimationName(record, animation.name),
    label: animationDisplayLabel(record, animation.name),
    note: modelNote(animationNote(record, animation.name)),
  }))
}

/** Every token this model accepts, expressions first, then animations. */
export function promptTokens(record: StoredSpine): string[] {
  return [
    ...record.resolvedEmotions.map(emotion => expressionToken(publishedEmotionName(record, emotion))),
    ...promptAnimations(record).map(animation => motionToken(animation.key)),
  ]
}

/**
 * The generated prompt for one model.
 *
 * A description of *this* model, not of ACT in general — the generic acting rule belongs to the character's
 * acting prompt the host composes, and repeating it here lets two copies drift.
 */
export function buildSpinePrompt(record: StoredSpine): { text: string, tokens: string[] } {
  const animations = promptAnimations(record)
  const lines: string[] = [
    `## Spine avatar: ${record.name}`,
    '',
    'This character is rendered as a Spine (spine-webgl) model. Use the tokens below to change its expression',
    'or play an animation; the name inside a token must be copied exactly, and a token for a name that is not',
    'listed does nothing.',
    '',
    '### Expressions',
  ]

  if (record.resolvedEmotions.length > 0) {
    lines.push('Cue one of these to play the matching emotion animation over the idle:', '')
    for (const emotion of record.resolvedEmotions)
      lines.push(`- ${emotionDisplayLabel(record, emotion, emotionLabel(emotion))} — \`${expressionToken(publishedEmotionName(record, emotion))}\`${noteTail(modelNote(emotionNote(record, emotion)))}`)
  }
  else {
    lines.push('This model has not been loaded yet, so its animations have not been read; emotions will be applied once it loads.')
  }

  lines.push('', '### Animations')
  if (animations.length > 0) {
    lines.push('Cue one of these to move the body (they loop until the idle returns):', '')
    for (const animation of animations)
      lines.push(`- ${animation.label} — \`${motionToken(animation.key)}\`${noteTail(animation.note)}`)
  }
  else {
    lines.push('This model has no discovered animations yet; it holds its idle pose until it has been mounted once.')
  }

  const wardrobe: string[] = []
  if (record.variants.length > 1)
    wardrobe.push(`outfits (${record.variants.map(variant => variant.name).join(', ')})`)
  if (record.skins.length > 0)
    wardrobe.push(`skins (${record.skins.join(', ')})`)
  lines.push(
    '',
    '### Wardrobe',
    wardrobe.length > 0
      ? `This model exposes ${wardrobe.join(' and ')}; the appearance panel controls them and they are part of a profile.`
      : 'This model is a single look; the appearance panel controls its placement and idle only.',
  )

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
 * Inspect an authored text against the catalogue (P3-D41).
 *
 * All nine emotion keys count as known whether or not this model carries the animation: the emotion→animation
 * projection always exists, and a missing animation is a silent no-op at play time, exactly like live2d's
 * unknown key. Animation names count as known motions, and as expressions too when they are emotion hits.
 */
export function inspectAuthoredPrompt(text: string, record: StoredSpine): AuthoredPromptInspection {
  // Every accepted spelling maps to the canonical published token: skeleton names and emotion keys answer first,
  // Studio aliases reduce to the name they annotate, and nothing is guessed (P3-D41 keeps the list canonical).
  const emotionNames = new Map<string, string>()
  for (const emotion of EMOTION_KEYS)
    emotionNames.set(emotion, expressionToken(publishedEmotionName(record, emotion)))
  for (const note of Object.values(record.emotionNotes ?? {})) {
    if (note?.callName !== undefined)
      emotionNames.set(note.callName, expressionToken(note.callName))
  }
  const animationNames = new Map<string, string>()
  for (const animation of record.animations) {
    const token = motionToken(publishedAnimationName(record, animation.name))
    animationNames.set(animation.name, token)
  }
  for (const note of Object.values(record.animationNotes ?? {})) {
    if (note?.callName !== undefined)
      animationNames.set(note.callName, motionToken(note.callName))
  }
  // A motion token naming an emotion is legal today; the published spelling is the emotion's alias when it has one.
  for (const emotion of EMOTION_KEYS)
    animationNames.set(emotion, motionToken(publishedEmotionName(record, emotion)))
  for (const note of Object.values(record.emotionNotes ?? {})) {
    if (note?.callName !== undefined)
      animationNames.set(note.callName, motionToken(note.callName))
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
        ? emotionNames.get(key) ?? (record.animations.some(animation => animation.name === key)
          ? expressionToken(key)
          : undefined)
        : animationNames.get(key)
      if (token !== undefined) {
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
 */
export function authoredTokens(text: string, record: StoredSpine): string[] {
  return inspectAuthoredPrompt(text, record).tokens
}

function publicationFor(
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredSpinePrompt,
): ModelPromptPublication {
  return {
    modelDriverId: SPINE_DRIVER_ID,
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
 * Publishing the stored pair unchanged is the normal case — activation republishes, it does not re-author —
 * and a repeat is harmless: the host discards a publication that is not strictly newer. `regenerate` (the
 * catalogue changed after a load) rebuilds and bumps only when the text or tokens really differ.
 */
export async function publishSpinePrompt(options: {
  services: HostServices
  record: StoredSpine
  profileId: ModelProfileId
  /** Rebuild the text from the catalogue even when a copy is already stored (catalogue changed). */
  regenerate?: boolean
}): Promise<StoredSpinePrompt> {
  const { services, record, profileId } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)

  let prompt: StoredSpinePrompt
  if (!stored || options.regenerate) {
    const generated = buildSpinePrompt(record)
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
 */
export async function publishAllSpinePrompts(
  services: HostServices,
  records: StoredSpine[],
): Promise<void> {
  for (const record of records) {
    for (const profile of record.profiles)
      await publishSpinePrompt({ services, record, profileId: profile.profileId })
  }
}

/** Publish a prompt for every profile of the models an import just committed. */
export async function publishPromptsForCommittedModels(
  services: HostServices,
  modelIds: ModelId[],
): Promise<void> {
  for (const modelId of modelIds) {
    const record = await readModelRecord(services.storage, modelId)
    if (record)
      await publishAllSpinePrompts(services, [record])
  }
}

/**
 * Save an authored prompt and publish it as the next version.
 *
 * The version is `stored + 1` in the driver's own history; that is what keeps an authored copy newer than the
 * one AIRI holds without the host minting anything (it mints only after an arbitration, D26).
 */
export async function saveAuthoredPrompt(options: {
  services: HostServices
  record: StoredSpine
  profileId: ModelProfileId
  text: string
}): Promise<StoredSpinePrompt> {
  const { services, record, profileId, text } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)
  const prompt: StoredSpinePrompt = {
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
 * Written as-is, including the host's version, so the driver's next publication is strictly newer than the
 * copy AIRI now holds instead of being discarded as stale. It is **not** republished: the host already stored it.
 */
export async function publishResolvedPrompt(options: {
  services: HostServices
  modelId: ModelId
  profileId: ModelProfileId
  text: string
  tokens: string[]
  /** The card copy's version: the user-chosen publication must supersede both copies of the conflict. */
  conflictVersion: number
}): Promise<StoredSpinePrompt> {
  const stored = await readStoredPrompt(options.services.storage, options.modelId, options.profileId)
  const prompt: StoredSpinePrompt = {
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
/** The `: note` tail a catalogue line carries, or nothing when the user wrote no note. */
function noteTail(note: string | undefined): string {
  return note === undefined
    ? ''
    : `: ${note}`
}

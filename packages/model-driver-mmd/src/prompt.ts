/**
 * The model prompt: what this driver tells the model about the avatar it is driving (D5, D-10, §10.4).
 *
 * **The driver owns this.** It generates the text from the model's own catalogue, mints the version, stores the
 * pair and publishes it; AIRI keeps only the current copy and the card's portable snapshot, and hands an
 * arbitrated pair back through `prompt.onResolution`. A prompt-capable driver MUST publish at least once per
 * model **and profile** after activation — an empty publication is a value, *no* publication is a fault — which
 * is why `publishAllMMDPrompts` runs at activation and after every import.
 *
 * Text and tokens are one atomic pair under one `version`, never two writes. The token forms are the live2d and
 * VRM drivers', deliberately: `<|ACT:emotion="happy"|>` / `<|ACT:motion="wave.vmd"|>` is one language for every
 * driver. For MMD the expression side names **logical morph slots** (stable across rigs — that stability is the
 * entire point of the slot layer, and why a prompt must not name raw JP morph spellings that a wardrobe swap
 * would break) and the motion side names registered VMD clips.
 */
import type {
  HostServices,
  HostStorageInterface,
  ModelId,
  ModelProfileId,
  ModelPromptPublication,
} from '@proj-airi/stage-renderer-sdk'

import type { StoredMMD, StoredMMDMotionRecord } from './storage'

import { modelNote, motionNote, publishedMotionName, publishedSlotName, slotNote } from './annotations'
import { MMD_DRIVER_ID } from './manifest'
import { EMOTION_NAMES } from './mmd/slots'
import { modelProfileKey, readModelRecord } from './storage'

/** The host ports prompt reconciliation reads and writes. */
type PromptHostServices = Pick<HostServices, 'storage' | 'prompt'>

/** One stored publication, in the driver's own namespace. The host's copy is separate on purpose (D26). */
export interface StoredMMDPrompt {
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
): Promise<StoredMMDPrompt | undefined> {
  return storage.get<StoredMMDPrompt>(promptKey(modelId, profileId))
}

export async function writeStoredPrompt(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredMMDPrompt,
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

/** The token for one animation (a registered VMD clip). */
export function motionToken(key: string): string {
  return `<|ACT:motion="${key}"|>`
}

/**
 * The human label for a logical slot in a generated prompt.
 *
 * The vowels keep their canonical spellings because a prompt written to a model that only ships `あ`-style morphs
 * should still read naturally, and the slot *name* remains what the token carries.
 */
export const SLOT_LABELS: Record<string, string> = {
  vowelA: 'mouth “a” (あ)',
  vowelI: 'mouth “i” (い)',
  vowelU: 'mouth “u” (う)',
  vowelE: 'mouth “e” (え)',
  vowelO: 'mouth “o” (お)',
  blink: 'blink',
  blinkLeft: 'wink (left)',
  blinkRight: 'wink (right)',
  smile: 'smile',
  anger: 'anger',
  sad: 'sad',
  surprise: 'surprise',
  troubled: 'troubled',
  serious: 'serious',
}

export function slotLabel(slot: string): string {
  return SLOT_LABELS[slot] ?? slot
}

/**
 * Every motion a token can name: this model's imported VMDs (the format carries no embedded clips).
 *
 * Two views of one thing — the fresh `motion.{id}` scan the panels pass, and the record's cached `motions`
 * list — unioned by name so a caller that only has the record (a later-session prompt for an unmounted
 * model) still speaks every motion the row advertises.
 */
export function promptMotions(record: StoredMMD, custom: StoredMMDMotionRecord[] = []): Array<{ key: string, label: string, note?: string }> {
  const entries = custom.map(motion => ({
    key: publishedMotionName(record, motion.name),
    label: motionNote(record, motion.name)?.label ?? `${motion.name} (custom)`,
    note: modelNote(motionNote(record, motion.name)),
  }))
  // Deduplicate on the *name*, not the published spelling: an alias must not smuggle a duplicate row in.
  const seen = new Set(custom.map(motion => motion.name))
  for (const motion of record.motions ?? []) {
    if (seen.has(motion.label))
      continue
    seen.add(motion.label)
    entries.push({
      key: publishedMotionName(record, motion.label),
      label: motionNote(record, motion.label)?.label ?? `${motion.label} (custom)`,
      note: modelNote(motionNote(record, motion.label)),
    })
  }
  return entries
}

/** Every token this model accepts, expressions first, then motions. */
export function promptTokens(record: StoredMMD, custom: StoredMMDMotionRecord[] = []): string[] {
  return [
    ...record.resolvedSlots.map(slot => expressionToken(publishedSlotName(record, slot))),
    ...promptMotions(record, custom).map(motion => motionToken(motion.key)),
  ]
}

/**
 * The generated prompt for one model.
 *
 * A description of *this* model, not of ACT in general: the generic "start every reply with an ACT token" rule
 * is the character's acting prompt that AIRI composes, and repeating it here lets two copies drift.
 */
export function buildMMDPrompt(record: StoredMMD, custom: StoredMMDMotionRecord[] = []): { text: string, tokens: string[] } {
  const motions = promptMotions(record, custom)
  const lines: string[] = [
    `## MMD avatar: ${record.name}`,
    '',
    'This character is rendered as an MMD (PMX/PMD) model. Use the tokens below to change its expression or play',
    'a motion; the name inside a token must be copied exactly, and a token for a name that is not listed does nothing.',
    '',
    '### Expressions',
  ]

  if (record.resolvedSlots.length > 0) {
    lines.push('Cue one of these to move the face:', '')
    for (const slot of record.resolvedSlots) {
      const note = slotNote(record, slot)
      lines.push(`- ${note?.label ?? slotLabel(slot)} — \`${expressionToken(publishedSlotName(record, slot))}\`${noteTail(modelNote(note))}`)
    }
  }
  else {
    lines.push('This model has not been loaded yet, so its face has not been read; emotions will be applied once it loads.')
  }

  lines.push('', '### Motions')
  if (motions.length > 0) {
    lines.push('Cue one of these to move the body:', '')
    for (const motion of motions)
      lines.push(`- ${motion.label} — \`${motionToken(motion.key)}\`${noteTail(motion.note)}`)
  }
  else {
    lines.push('This model has no imported motions; it holds its idle pose until VMD files are added in the motion panel.')
  }

  lines.push(
    '',
    '### Wardrobe',
    'This model exposes per-material opacity and morph overrides; the appearance panel controls them and they are part of a profile.',
  )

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
 *
 * Emotion names the renderer also resolves against `EMOTION_MORPHS` (happy/sad/…) count as known even when the
 * slot list has not been discovered yet — the projection exists whether or not this model's face has been read.
 */
export function inspectAuthoredPrompt(text: string, record: StoredMMD, custom: StoredMMDMotionRecord[] = []): AuthoredPromptInspection {
  // The renderer accepts slots, emotion names and raw morph names (mmd/expressions.ts precedence), so all
  // three count as known here, each mapping to the canonical published token: the slot's alias when the
  // Studio gave it one, the raw name for a projection that has no slot of its own yet.
  const expressionNames = new Map<string, string>()
  for (const name of [
    ...EMOTION_NAMES,
    ...record.morphs.map(morph => morph.name),
  ])
    expressionNames.set(name, expressionToken(name))
  for (const slot of record.resolvedSlots)
    expressionNames.set(slot, expressionToken(publishedSlotName(record, slot)))
  for (const note of Object.values(record.slotNotes ?? {})) {
    if (note?.callName !== undefined)
      expressionNames.set(note.callName, expressionToken(note.callName))
  }
  // Every accepted motion spelling: both catalogue views' names, and the aliases that stand in for them.
  const motionNames = new Map<string, string>()
  for (const name of [
    ...custom.map(motion => motion.name),
    ...(record.motions ?? []).map(motion => motion.label),
  ])
    motionNames.set(name, motionToken(publishedMotionName(record, name)))
  for (const note of Object.values(record.motionNotes ?? {})) {
    if (note?.callName !== undefined)
      motionNames.set(note.callName, motionToken(note.callName))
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
      const token = kind === 'motion'
        ? motionNames.get(key)
        : expressionNames.get(key)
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
export function authoredTokens(text: string, record: StoredMMD, custom: StoredMMDMotionRecord[] = []): string[] {
  return inspectAuthoredPrompt(text, record, custom).tokens
}

function publicationFor(
  modelId: ModelId,
  profileId: ModelProfileId,
  prompt: StoredMMDPrompt,
): ModelPromptPublication {
  return {
    modelDriverId: MMD_DRIVER_ID,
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
 * changed, e.g. a custom VMD was added) rebuilds and bumps only when the text or tokens really differ.
 */
export async function publishMMDPrompt(options: {
  services: PromptHostServices
  record: StoredMMD
  profileId: ModelProfileId
  custom?: StoredMMDMotionRecord[]
  /** Rebuild the text from the catalogue even when a copy is already stored (catalogue changed). */
  regenerate?: boolean
}): Promise<StoredMMDPrompt> {
  const { services, record, profileId } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)

  let prompt: StoredMMDPrompt
  if (!stored || options.regenerate) {
    const generated = buildMMDPrompt(record, options.custom)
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
 * Custom VMD records are read per model so a commit from either import path is spoken about immediately.
 */
export async function publishAllMMDPrompts(
  services: PromptHostServices,
  records: StoredMMD[],
  customFor?: (modelId: ModelId) => Promise<StoredMMDMotionRecord[]>,
): Promise<void> {
  for (const record of records) {
    const custom = customFor
      ? await customFor(record.modelId)
      : []
    for (const profile of record.profiles) {
      await publishMMDPrompt({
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
  customFor?: (modelId: ModelId) => Promise<StoredMMDMotionRecord[]>,
): Promise<void> {
  for (const modelId of modelIds) {
    const record = await readModelRecord(services.storage, modelId)
    if (record)
      await publishAllMMDPrompts(services, [record], customFor)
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
  record: StoredMMD
  profileId: ModelProfileId
  text: string
  custom?: StoredMMDMotionRecord[]
}): Promise<StoredMMDPrompt> {
  const { services, record, profileId, text } = options
  const stored = await readStoredPrompt(services.storage, record.modelId, profileId)
  const prompt: StoredMMDPrompt = {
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
}): Promise<StoredMMDPrompt> {
  const stored = await readStoredPrompt(options.services.storage, options.modelId, options.profileId)
  const prompt: StoredMMDPrompt = {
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

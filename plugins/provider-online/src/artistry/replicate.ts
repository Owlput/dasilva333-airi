import type { ArtistryDriverDeclaration, ArtistryJobInput, ArtistryJobSettings, ArtistrySettlement } from '@proj-airi/stage-shared'

const API = 'https://api.replicate.com/v1'
const DEFAULT_MODEL = 'black-forest-labs/flux-schnell'
const DEFAULT_ASPECT_RATIO = '16:9'
const DEFAULT_STEPS = 4
const MAX_PROMPT_CHARS = 2000

function stringSetting(settings: ArtistryJobSettings, key: string): string {
  const value = settings[key]
  return typeof value === 'string' ? value.trim() : ''
}

function numberSetting(settings: ArtistryJobSettings, key: string, fallback: number): number {
  const value = settings[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function truncatePrompt(prompt: string): string {
  return prompt.length <= MAX_PROMPT_CHARS ? prompt : `${prompt.slice(0, MAX_PROMPT_CHARS)}...`
}

/**
 * Fill `{{PROMPT}}` / `{{IMAGE}}` wherever they appear in the user's parameter blob.
 * Community models describe their inputs this way, and the placeholders are the contract
 * between a preset the user saved and the prompt the app has now.
 */
function fillPlaceholders(value: unknown, prompt: string, image: string): unknown {
  if (typeof value === 'string') {
    let result = value
    if (result.includes('{{IMAGE}}')) {
      // A file input wants a data URL, and the caller may already have sent one.
      const dataUrl = image.startsWith('data:') ? image : `data:image/jpeg;base64,${image}`
      result = result.replace(/\{\{IMAGE\}\}/g, dataUrl)
    }
    if (result.includes('{{PROMPT}}'))
      result = result.replace(/\{\{PROMPT\}\}/g, truncatePrompt(prompt))
    return result
  }
  if (Array.isArray(value))
    return value.map(item => fillPlaceholders(item, prompt, image))
  if (typeof value === 'object' && value !== null) {
    const filled: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value))
      filled[key] = fillPlaceholders(nested, prompt, image)
    return filled
  }
  return value
}

/** Build the model input, honouring the user's parameters over the driver's defaults. */
function buildInput(input: ArtistryJobInput, settings: ArtistryJobSettings): Record<string, unknown> {
  const overrides = { ...(input.options ?? {}) }
  const image = input.image ?? ''
  // Keys the driver consumes itself never reach the vendor as model inputs.
  delete overrides.image
  delete overrides.internalJobId
  delete overrides.remixId
  delete overrides.template

  const usesPromptPlaceholder = JSON.stringify(overrides).includes('{{PROMPT}}')

  const merged: Record<string, unknown> = {
    go_fast: true,
    aspect_ratio: stringSetting(settings, 'aspectRatio') || DEFAULT_ASPECT_RATIO,
    output_format: 'png',
    output_quality: 80,
    num_inference_steps: numberSetting(settings, 'inferenceSteps', DEFAULT_STEPS),
    ...overrides,
  }

  if (input.prompt && !usesPromptPlaceholder)
    merged.prompt = input.prompt

  const filled = fillPlaceholders(merged, input.prompt, image) as Record<string, unknown>

  // The top-level prompt is only truncated when the vendor was not given a placeholder.
  if (typeof filled.prompt === 'string' && !usesPromptPlaceholder)
    filled.prompt = truncatePrompt(filled.prompt)

  return filled
}

/** `owner/name:version` addresses a commit; `owner/name` addresses a published model. */
function predictUrl(model: string): string {
  const [name, version] = model.split(':')
  if (version)
    return `${API}/predictions`
  return `${API}/models/${name}/predictions`
}

function submitBody(model: string, input: Record<string, unknown>): Record<string, unknown> {
  const [, version] = model.split(':')
  return version ? { version, input } : { input }
}

function settleOf(payload: unknown): ArtistrySettlement {
  const record = payload as { status?: string, error?: unknown, logs?: string }
  const status = record?.status ?? ''

  if (status === 'succeeded')
    return { state: 'succeeded' }
  if (status === 'failed' || status === 'canceled') {
    const message = typeof record.error === 'string' ? record.error : 'The provider reported a failed prediction.'
    return { state: 'failed', error: message }
  }

  const label = status === 'starting' ? 'Queued' : 'Rendering'
  return { state: 'running', actionLabel: label }
}

function outputUrl(payload: unknown): string | undefined {
  const output = (payload as { output?: unknown })?.output
  const first = Array.isArray(output) ? output[0] : output

  if (typeof first === 'string')
    return first.startsWith('http') ? first : undefined
  if (first && typeof first === 'object') {
    const url = (first as { url?: unknown }).url
    if (typeof url === 'string')
      return url
    // Newer answers hand back a file object whose `url()` must be called.
    if (typeof url === 'function')
      return (url as () => { href: string })().href
  }
  return undefined
}

/**
 * Replicate queues a prediction and answers with it later, so the driver declares the
 * `poll` shape. It talks to the public HTTP API directly: an SDK would be one more
 * vendor-specific import in app code for no capability the API does not have.
 */
const declaration: ArtistryDriverDeclaration = {
  name: 'Replicate.ai (Cloud)',
  description: 'Hosted models billed per image. Needs an API token.',
  icon: 'i-solar:cloud-bold-duotone',
  fields: [
    {
      key: 'apiKey',
      label: 'API Token',
      control: 'password',
      required: true,
      description: 'From the vendor dashboard. Stored locally, never sent anywhere else.',
    },
    {
      key: 'model',
      label: 'Model',
      placeholder: DEFAULT_MODEL,
      description: 'Blank uses the model this driver ships with.',
    },
    {
      key: 'aspectRatio',
      label: 'Aspect Ratio',
      control: 'select',
      default: DEFAULT_ASPECT_RATIO,
      options: ['1:1', '16:9', '9:16', '4:3', '3:4'].map(value => ({ value, label: value })),
    },
    { key: 'inferenceSteps', label: 'Inference Steps', control: 'number', default: DEFAULT_STEPS },
  ],
  job: {
    submit(input, settings) {
      const apiKey = stringSetting(settings, 'apiKey')
      if (!apiKey)
        throw new Error('An API token is required for this provider.')

      const model = input.model?.trim() || stringSetting(settings, 'model') || DEFAULT_MODEL
      const prediction = buildInput(input, settings)

      return [{
        url: predictUrl(model),
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Prefer: 'wait',
        },
        body: submitBody(model, prediction),
      }]
    },
    jobId(payload) {
      const id = (payload as { id?: unknown })?.id
      return typeof id === 'string' ? id : undefined
    },
    poll(jobId, _input, settings) {
      return {
        url: `${API}/predictions/${jobId}`,
        headers: { Authorization: `Bearer ${stringSetting(settings, 'apiKey')}` },
      }
    },
    settle: settleOf,
    artifact(payload) {
      const url = outputUrl(payload)
      return url ? { url } : undefined
    },
  },
}

export default declaration

import type { ArtistryDriverDeclaration, ArtistryJobInput, ArtistryJobSettings, ArtistryModelOption, ArtistrySettlement } from '@proj-airi/stage-shared'

const API = 'https://api.replicate.com/v1'
const DEFAULT_MODEL = 'black-forest-labs/flux-schnell'
const DEFAULT_ASPECT_RATIO = '16:9'
const DEFAULT_STEPS = 4
const MAX_PROMPT_CHARS = 2000

function stringSetting(settings: ArtistryJobSettings, key: string): string {
  const value = settings[key]
  return typeof value === 'string'
    ? value.trim()
    : ''
}

function numberSetting(settings: ArtistryJobSettings, key: string, fallback: number): number {
  const value = settings[key]
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback
}

function truncatePrompt(prompt: string): string {
  return prompt.length <= MAX_PROMPT_CHARS
    ? prompt
    : `${prompt.slice(0, MAX_PROMPT_CHARS)}...`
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
      const dataUrl = image.startsWith('data:')
        ? image
        : `data:image/jpeg;base64,${image}`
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
  const overrides = { ...input.options }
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
  return version
    ? { version, input }
    : { input }
}

function settleOf(payload: unknown): ArtistrySettlement {
  const record = payload as { status?: string, error?: unknown, logs?: string }
  const status = record?.status ?? ''

  if (status === 'succeeded')
    return { state: 'succeeded' }
  if (status === 'failed' || status === 'canceled') {
    const message = typeof record.error === 'string'
      ? record.error
      : 'The provider reported a failed prediction.'
    return { state: 'failed', error: message }
  }

  const label = status === 'starting'
    ? 'Queued'
    : 'Rendering'
  return { state: 'running', actionLabel: label }
}

function outputUrl(payload: unknown): string | undefined {
  const output = (payload as { output?: unknown })?.output
  const first = Array.isArray(output)
    ? output[0]
    : output

  if (typeof first === 'string') {
    return first.startsWith('http')
      ? first
      : undefined
  }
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
 * The models this driver knows, with the options each one wants.
 *
 * NOTICE: these tables used to live in `@proj-airi/stage-shared`, where every consumer of
 * the shared package learned a vendor's model names. They are the vendor's own fact, so
 * they ship in the vendor's module and reach the app through `listArtistryDrivers()`.
 */
const creationModels: ArtistryModelOption[] = [
  {
    id: 'prunaai/p-image',
    name: 'p-image',
    price: '$1 / 200 imgs',
    promptPrefix: 'A high-quality anime-style illustration with professional shading, vibrant colors, hand-drawn aesthetic, highly detailed,',
    options: {
      aspect_ratio: '16:9',
    },
  },
  {
    id: 'prunaai/z-image-turbo',
    name: 'z-turbo',
    price: '$1 / 200 imgs',
    promptPrefix: 'A highly detailed anime illustration, crisp lines, vibrant color palette, professional digital art style, nicely shaded,',
    options: {
      width: 1024,
      height: 768,
      output_format: 'jpg',
      guidance_scale: 0,
      output_quality: 80,
      num_inference_steps: 8,
    },
  },
  {
    id: 'black-forest-labs/flux-schnell',
    name: 'flux-schnell',
    price: '$1 / 333 imgs',
    promptPrefix: 'A stunning, high-definition anime scene, professional cel-shading, vibrant atmosphere, hand-drawn quality,',
    options: {
      go_fast: true,
      num_outputs: 1,
      aspect_ratio: '1:1',
      output_format: 'webp',
      output_quality: 80,
    },
  },
  {
    id: 'prunaai/z-image-turbo-lora:197b2db2015aa366d2bc61a941758adf4c31ac66b18573f5c66dc388ab081ca2',
    name: 'z-turbo-lora',
    price: '$1 / 217 imgs',
    promptPrefix: 'A beautifully rendered anime illustration in a classic hand-drawn style, rich textures, vibrant colors, masterpiece quality,',
    options: {
      width: 1024,
      height: 1024,
      lora_scales: [1],
      lora_weights: ['https://huggingface.co/renderartist/Technically-Color-Z-Image-Turbo/resolve/main/Technically_Color_Z_Image_Turbo_v1_renderartist_2000.safetensors'],
      output_format: 'jpg',
      guidance_scale: 0,
      output_quality: 80,
      num_inference_steps: 8,
    },
  },
  {
    id: 'aisha-ai-official/wai-nsfw-illustrious-v11:c1d5b02687df6081c7953c74bcc527858702e8c153c9382012ccc3906752d3ec',
    name: 'wai-ilx',
    price: '$1 / 151 imgs',
    promptPrefix: 'high quality, masterpiece, hirez, absurdres, anime style, highly detailed, vibrant colors, aesthetic,',
    options: {
      vae: 'default',
      seed: -1,
      model: 'WAI-NSFW-illustrious-SDXL-v11',
      steps: 30,
      width: 1024,
      height: 1024,
      cfg_scale: 7,
      clip_skip: 2,
      pag_scale: 3,
      scheduler: 'Euler a',
      batch_size: 1,
      negative_prompt: 'nsfw, naked',
      guidance_rescale: 0.5,
      prepend_preprompt: true,
    },
  },
  {
    id: 'aisha-ai-official/anillustrious-v4:80441e2c32a55f2fcf9b77fa0a74c6c86ad7deac51eed722b9faedb253265cb4',
    name: 'anillustrious',
    price: '$1 / 188 imgs',
    promptPrefix: 'high quality, masterpiece, hirez, absurdres, anime style, detailed background, atmospheric, beautifully shaded,',
    options: {
      vae: 'default',
      seed: -1,
      model: 'Anillustrious-v4',
      steps: 30,
      width: 1024,
      height: 1024,
      refiner: false,
      upscale: 'Original',
      cfg_scale: 7,
      clip_skip: 2,
      pag_scale: 0,
      scheduler: 'Euler a beta',
      adetailer_face: false,
      adetailer_hand: false,
      refiner_prompt: '',
      negative_prompt: 'nsfw, naked',
      adetailer_person: false,
      guidance_rescale: 1,
      refiner_strength: 0.8,
      prepend_preprompt: true,
      prompt_conjunction: true,
      adetailer_face_prompt: '',
      adetailer_hand_prompt: '',
      adetailer_person_prompt: '',
      negative_prompt_conjunction: false,
      adetailer_face_negative_prompt: '',
      adetailer_hand_negative_prompt: '',
      adetailer_person_negative_prompt: '',
    },
  },
]

/** The models that take a source image; the texture editors offer exactly these. */
const editModels: ArtistryModelOption[] = [
  {
    edits: true,
    id: 'prunaai/p-image-edit',
    name: 'P-Image-Edit (Texture Swapper)',
    price: 'Turbo',
    promptPrefix: 'The woman\'s dress is changed to black',
    options: {
      turbo: true,
      images: [
        { value: '{{IMAGE}}' },
      ],
      aspect_ratio: '1:1',
    },
  },
]

const models: ArtistryModelOption[] = [
  ...creationModels,
  ...editModels,
]

/**
 * Replicate queues a prediction and answers with it later, so the driver declares the
 * `poll` shape. It talks to the public HTTP API directly: an SDK would be one more
 * vendor-specific import in app code for no capability the API does not have.
 */
const declaration: ArtistryDriverDeclaration = {
  name: 'Replicate.ai (Cloud)',
  description: 'Hosted models billed per image. Needs an API token.',
  icon: 'i-solar:cloud-bold-duotone',
  models,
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
    {
      key: 'inferenceSteps',
      label: 'Inference Steps',
      control: 'number',
      default: DEFAULT_STEPS,
    },
  ],
  job: {
    submit(input, settings) {
      const apiKey = stringSetting(settings, 'apiKey')
      if (!apiKey)
        throw new Error('An API token is required for this provider.')

      const model = input.model?.trim() || stringSetting(settings, 'model') || DEFAULT_MODEL
      const prediction = buildInput(input, settings)

      return [
        {
          url: predictUrl(model),
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Prefer: 'wait',
          },
          body: submitBody(model, prediction),
        },
      ]
    },
    jobId(payload) {
      const id = (payload as { id?: unknown })?.id
      return typeof id === 'string'
        ? id
        : undefined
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
      return url
        ? { url }
        : undefined
    },
  },
}

export default declaration

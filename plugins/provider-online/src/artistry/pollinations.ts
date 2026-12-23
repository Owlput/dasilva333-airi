import type { ArtistryDriverDeclaration, ArtistryJobInput, ArtistryJobSettings, ArtistryModelOption } from '@proj-airi/stage-shared'

const DEFAULT_WIDTH = 1024
const DEFAULT_HEIGHT = 1024
const MODELS_URL = 'https://gen.pollinations.ai/models'

/**
 * The images this vendor renders for free, kept with the vendor rather than in a shared
 * package: a model list is the vendor's to change, and nobody else reads it by name.
 */
const MODELS: ArtistryModelOption[] = [
  { id: '', name: 'Free Router (Pollinations Auto)', description: 'Fastest available free cluster node' },
  {
    id: 'flux',
    name: 'FLUX.1 Schnell',
    description: 'Fast, high-quality images at a tiny cost',
    price: '0.002 pollen',
  },
  {
    id: 'gptimage-large',
    name: 'GPT Image 1.5',
    description: 'High-fidelity image generation with fine detail',
    price: '0.000024 pollen',
  },
  {
    id: 'nanobanana-pro',
    name: 'Nano Banana Pro',
    description: 'Studio-quality images up to 4K with reasoning',
    price: '0.00012 pollen',
  },
  {
    id: 'seedream-pro',
    name: 'Seedream 4.5',
    description: 'Premium photorealism for lifelike scenes and portraits',
    price: '0.04 pollen',
  },
  {
    id: 'kontext',
    name: 'FLUX.1 Kontext Pro',
    description: 'Edits an existing image from plain instructions',
    price: '0.03 pollen',
  },
  {
    id: 'MarcosFRG/sdxl-lightning',
    name: 'SDXL Lightning',
    description: 'Ultra-fast distilled text-to-image in 1-8 steps',
    price: '0.0014 pollen',
  },
  {
    id: 'MarcosFRG/flux-2-klein-4b',
    name: 'FLUX.2 Klein 4B',
    description: 'Sub-second text-to-image transformer',
    price: '0.0025 pollen',
  },
]

function numberSetting(settings: ArtistryJobSettings, key: string, fallback: number): number {
  const value = settings[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback
}

function stringSetting(settings: ArtistryJobSettings, key: string): string {
  const value = settings[key]
  return typeof value === 'string'
    ? value.trim()
    : ''
}

function buildImageUrl(input: ArtistryJobInput, settings: ArtistryJobSettings): string {
  const width = input.width || numberSetting(settings, 'width', DEFAULT_WIDTH)
  const height = input.height || numberSetting(settings, 'height', DEFAULT_HEIGHT)
  const seed = typeof input.options?.seed === 'number'
    ? input.options.seed
    : Math.floor(Math.random() * 1_000_000)
  const model = input.model?.trim() || stringSetting(settings, 'model')
  const modelParam = model
    ? `&model=${encodeURIComponent(model)}`
    : ''

  return `https://image.pollinations.ai/prompt/${encodeURIComponent(input.prompt)}`
    + `?width=${width}&height=${height}&seed=${seed}${modelParam}&nologo=true`
}

/** The vendor answers the request itself, so there is no job to follow. */
const declaration: ArtistryDriverDeclaration = {
  name: 'Pollinations AI (Free / Zero-Config)',
  description: 'Free image generation with an optional key for higher tiers.',
  icon: 'i-solar:gallery-round-bold-duotone',
  fields: [
    {
      key: 'apiKey',
      label: 'API Key',
      control: 'password',
      description: 'Optional. Higher tiers accept a token issued by the vendor.',
    },
    {
      key: 'width',
      label: 'Width',
      control: 'number',
      default: DEFAULT_WIDTH,
    },
    {
      key: 'height',
      label: 'Height',
      control: 'number',
      default: DEFAULT_HEIGHT,
    },
  ],
  models: MODELS,
  async listModels(settings) {
    const apiKey = stringSetting(settings, 'apiKey')
    const response = await fetch(MODELS_URL, {
      headers: apiKey
        ? { Authorization: `Bearer ${apiKey}` }
        : undefined,
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok)
      throw new Error(`${response.status} ${response.statusText}`)

    const payload = await response.json()
    if (!Array.isArray(payload))
      return MODELS

    const imageModels = (payload as Array<{
      name?: string
      title?: string
      description?: string
      category?: string
      output_modalities?: string[]
      pricing?: { completionImageTokens?: number }
    }>)
      .filter(model => model.category === 'image' || model.output_modalities?.includes('image'))
      .map(model => ({
        id: String(model.name ?? ''),
        name: String(model.title ?? model.name ?? ''),
        description: model.description,
        price: model.pricing?.completionImageTokens
          ? `${model.pricing.completionImageTokens} pollen`
          : undefined,
      }))

    return imageModels.length > 0
      ? imageModels
      : MODELS
  },
  job: {
    kind: 'direct',
    submit(input, settings) {
      const apiKey = stringSetting(settings, 'apiKey')
      return [
        {
          url: buildImageUrl(input, settings),
          headers: apiKey
            ? { Authorization: `Bearer ${apiKey}` }
            : undefined,
        },
      ]
    },
  },
}

export default declaration

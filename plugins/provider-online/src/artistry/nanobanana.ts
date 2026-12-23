import type { ArtistryDriverDeclaration, ArtistryJobInput, ArtistryJobSettings } from '@proj-airi/stage-shared'

const MODEL_PLACEHOLDER = 'gemini-3.1-flash-image-preview'
const RESOLUTIONS = ['1K', '2K', '4K']

function stringSetting(settings: ArtistryJobSettings, key: string): string {
  const value = settings[key]
  return typeof value === 'string'
    ? value.trim()
    : ''
}

function resolutionOf(input: ArtistryJobInput, settings: ArtistryJobSettings): string {
  const requested = typeof input.options?.resolution === 'string'
    ? input.options.resolution
    : ''
  const configured = stringSetting(settings, 'resolution')
  // Only an image size the vendor documents is usable; anything else keeps its default.
  return RESOLUTIONS.includes(requested)
    ? requested
    : RESOLUTIONS.includes(configured)
      ? configured
      : '1K'
}

/** The vendor strips the `data:` prefix itself, so either form is accepted. */
function imageBytes(image: string): string {
  const separator = image.indexOf('base64,')
  return separator >= 0
    ? image.slice(separator + 'base64,'.length)
    : image
}

/**
 * Google's image model answers one `generateContent` call with the picture inline, so the
 * driver declares the `inline` job shape: no queue, no polling, one round trip.
 */
const declaration: ArtistryDriverDeclaration = {
  name: 'Nano Banana (Google AI Studio)',
  description: 'Google image generation with an API key from AI Studio.',
  icon: 'i-solar:camera-bold-duotone',
  fields: [
    {
      key: 'apiKey',
      label: 'API Key',
      control: 'password',
      required: true,
      description: 'Issued by Google AI Studio.',
    },
    {
      key: 'model',
      label: 'Model',
      placeholder: MODEL_PLACEHOLDER,
      description: 'Blank uses the image model this driver ships with.',
    },
    {
      key: 'resolution',
      label: 'Resolution',
      control: 'select',
      default: '1K',
      options: RESOLUTIONS.map(value => ({ value, label: value })),
    },
  ],
  job: {
    kind: 'inline',
    submit(input, settings) {
      const apiKey = stringSetting(settings, 'apiKey')
      if (!apiKey)
        throw new Error('An API key is required for this provider.')

      const model = input.model?.trim() || stringSetting(settings, 'model') || MODEL_PLACEHOLDER
      const parts: Array<Record<string, unknown>> = [
        { text: input.prompt },
      ]

      if (input.image) {
        parts.push({
          inline_data: {
            mime_type: 'image/jpeg',
            data: imageBytes(input.image),
          },
        })
      }

      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: {
          contents: [
            { parts },
          ],
          generationConfig: {
            imageConfig: {
              aspectRatio: '1:1',
              imageSize: resolutionOf(input, settings),
            },
          },
        },
      }
    },
    artifact(payload) {
      const parts = (payload as {
        candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>
      } | null)?.candidates?.[0]?.content?.parts
      const first = Array.isArray(parts)
        ? parts.find(part => typeof part?.inlineData?.data === 'string')
        : undefined
      const data = first?.inlineData?.data
      return typeof data === 'string'
        ? { base64: data }
        : undefined
    },
  },
}

export default declaration

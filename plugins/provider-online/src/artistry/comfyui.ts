import type {
  ArtistryArtifact,
  ArtistryDriverDeclaration,
  ArtistryHttpRequest,
  ArtistryJobInput,
  ArtistryJobSettings,
  ArtistrySettlement,
} from '@proj-airi/stage-shared'

interface WorkflowTemplate {
  id: string
  name: string
  workflow: Record<string, unknown>
  exposedFields: Record<string, string[]>
}

interface ComfyWorkflowNode {
  _meta?: { title?: string }
  inputs: Record<string, unknown>
}

interface ComfyImage {
  filename?: string
  subfolder?: string
  type?: string
}

interface ComfyHistoryEntry {
  outputs?: Record<string, { images?: ComfyImage[] }>
}

const DEFAULT_SERVER_URL = 'http://localhost:8188'
const POLL_INTERVAL_MS = 5000
/** Node inputs the prompt text may land in, most specific first. */
const PROMPT_FIELDS = [
  'text',
  'value',
  'prompt',
  'string',
  'positive',
]
const RESERVED_OPTION_KEYS = [
  'template',
  'internalJobId',
  'remixId',
  'options',
  'image',
]

function stringSetting(settings: ArtistryJobSettings, key: string): string {
  const value = settings[key]
  return typeof value === 'string'
    ? value.trim()
    : ''
}

function serverUrl(settings: ArtistryJobSettings): string {
  return (stringSetting(settings, 'serverUrl') || DEFAULT_SERVER_URL).replace(/\/+$/, '')
}

function savedWorkflows(settings: ArtistryJobSettings): WorkflowTemplate[] {
  const value = settings.workflows
  return Array.isArray(value)
    ? value as WorkflowTemplate[]
    : []
}

/** Deep clone: a stored template is shared, and every job mutates its own copy. */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}

function replacePlaceholders(value: unknown, replacements: Record<string, string>): unknown {
  if (typeof value === 'string') {
    let result = value
    for (const [placeholder, replacement] of Object.entries(replacements)) {
      const escaped = placeholder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      result = result.replace(new RegExp(escaped, 'g'), replacement)
    }
    return result
  }
  if (Array.isArray(value))
    return value.map(item => replacePlaceholders(item, replacements))
  if (value !== null && typeof value === 'object') {
    const mapped: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value))
      mapped[key] = replacePlaceholders(nested, replacements)
    return mapped
  }
  return value
}

/**
 * Fill the saved graph with this request: the prompt into the template's first sensible
 * exposed text field, then any per-node overrides the user supplied, then a fresh seed.
 * Mirrors the import format the ecosystem uses (`_meta.title` names the node).
 */
function applyOverrides(
  template: WorkflowTemplate,
  input: ArtistryJobInput,
): Record<string, ComfyWorkflowNode> {
  const graph = clone(template.workflow) as Record<string, ComfyWorkflowNode>
  const overrides: Record<string, Record<string, unknown>> = {}
  const options = (input.options ?? {}) as Record<string, unknown>
  const usesPromptPlaceholder = JSON.stringify(options).includes('{{PROMPT}}')

  if (input.prompt && !usesPromptPlaceholder) {
    for (const [nodeTitle, fields] of Object.entries(template.exposedFields)) {
      if (fields.length === 0)
        continue
      const target = fields.find(field => PROMPT_FIELDS.includes(field.toLowerCase())) ?? fields[0]
      overrides[nodeTitle] = { [target]: input.prompt }
      // Only the primary prompt target receives the text.
      break
    }
  }

  for (const [key, value] of Object.entries(options)) {
    if (RESERVED_OPTION_KEYS.includes(key))
      continue
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      overrides[key] = {
        ...(overrides[key] ?? {}),
        ...(value as Record<string, unknown>),
      }
    }
  }

  for (const node of Object.values(graph)) {
    const title = node?._meta?.title
    const nodeOverrides = title ? overrides[title] : undefined
    if (!nodeOverrides)
      continue
    for (const [field, value] of Object.entries(nodeOverrides)) {
      // Only exposed fields may be written: the import decides what the app may touch.
      if (template.exposedFields[title!]?.includes(field))
        node.inputs[field] = value
    }
  }

  // A seed left exposed is meant to vary per run.
  for (const [nodeTitle, fields] of Object.entries(template.exposedFields)) {
    if (!fields.includes('seed') || overrides[nodeTitle]?.seed)
      continue
    for (const node of Object.values(graph)) {
      if (node?._meta?.title === nodeTitle) {
        node.inputs.seed = Math.floor(Math.random() * 1e15)
        break
      }
    }
  }

  return graph
}

function base64Bytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/^data:image\/\w+;base64,/, '')
  const binary = atob(cleaned)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index)
  return bytes
}

function findTemplate(input: ArtistryJobInput, settings: ArtistryJobSettings): WorkflowTemplate | undefined {
  const templates = savedWorkflows(settings)
  const requested = (typeof input.options?.template === 'string'
    ? input.options.template
    : '')
  || input.model
  || stringSetting(settings, 'activeWorkflow')
  return templates.find(template => template.id === requested)
}

/** The first image any node produced, as an address the node server will serve. */
function imageOf(payload: unknown, jobId: string, settings: ArtistryJobSettings): ArtistryArtifact | undefined {
  const history = (payload as Record<string, ComfyHistoryEntry> | null)?.[jobId]
  const outputs = history?.outputs
  if (!outputs)
    return undefined

  for (const nodeOutput of Object.values(outputs)) {
    const image = nodeOutput?.images?.[0]
    if (!image?.filename)
      continue
    return {
      url: `${serverUrl(settings)}/view?filename=${encodeURIComponent(image.filename)}`
        + `&subfolder=${encodeURIComponent(image.subfolder ?? '')}`
        + `&type=${encodeURIComponent(image.type ?? 'output')}`,
    }
  }
  return undefined
}

/**
 * A local node graph server: it accepts a queued graph and reports the render as history.
 * The driver declares the `poll` shape and uploads a source image first when the graph
 * carries an `{{IMAGE}}` slot.
 */
const declaration: ArtistryDriverDeclaration = {
  name: 'ComfyUI (Local)',
  description: 'Your own node graph server. Runs locally, no account needed.',
  icon: 'i-solar:server-square-bold-duotone',
  workflows: true,
  modelLabel: 'Workflow',
  fields: [
    {
      key: 'serverUrl',
      label: 'Server URL',
      placeholder: DEFAULT_SERVER_URL,
      description: 'Where the node server answers, including its port.',
    },
  ],
  job: {
    kind: 'poll',
    pollIntervalMs: POLL_INTERVAL_MS,
    submit(input, settings) {
      const base = serverUrl(settings)
      const template = findTemplate(input, settings)
      if (!template)
        throw new Error('No workflow is imported for this provider. Import one in its settings first.')

      const options = (input.options ?? {}) as Record<string, unknown>
      const graph = applyOverrides(template, input)
      const hasImageSlot = JSON.stringify(options).includes('{{IMAGE}}')
        || JSON.stringify(template.workflow ?? {}).includes('{{IMAGE}}')

      const requests: ArtistryHttpRequest[] = []
      const replacements: Record<string, string> = { '{{PROMPT}}': input.prompt ?? '' }

      if (hasImageSlot && input.image) {
        // The uploaded name is chosen here so the graph can reference it before the
        // upload has happened; the runner sends this request first.
        const fileName = `airi_${Date.now()}.png`
        replacements['{{IMAGE}}'] = fileName

        const form = new FormData()
        const bytes = base64Bytes(input.image)
        // NOTICE: `Blob` wants an `ArrayBuffer`-backed view under the DOM lib types, so the
        // upload copies its bytes rather than casting the view.
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        form.append('image', new Blob([copy], { type: 'image/png' }), fileName)
        form.append('overwrite', 'true')

        requests.push({ url: `${base}/upload/image`, method: 'POST', body: form })
      }

      const resolved = replacePlaceholders(graph, replacements)
      requests.push({
        url: `${base}/prompt`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { prompt: resolved },
      })

      return requests
    },
    jobId(payload) {
      const id = (payload as { prompt_id?: unknown })?.prompt_id
      return typeof id === 'string'
        ? id
        : undefined
    },
    poll(jobId, _input, settings) {
      return { url: `${serverUrl(settings)}/history/${jobId}` }
    },
    settle(payload, jobId): ArtistrySettlement {
      const history = (payload as Record<string, ComfyHistoryEntry> | null)?.[jobId]
      if (!history)
        return { state: 'running', actionLabel: 'Generating' }

      const outputs = history.outputs
      const hasImages = outputs
        && Object.values(outputs).some(nodeOutput => (nodeOutput?.images?.length ?? 0) > 0)

      if (hasImages)
        return { state: 'succeeded' }
      if (outputs && Object.keys(outputs).length > 0)
        return { state: 'failed', error: 'The workflow finished without producing an image.' }
      // History can appear a beat before the outputs land; the timeout is the backstop.
      return { state: 'running', actionLabel: 'Collecting output' }
    },
    artifact: imageOf,
  },
}

export default declaration

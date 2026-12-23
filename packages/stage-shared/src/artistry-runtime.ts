import { errorMessageFrom } from '@moeru/std'
/**
 * The artistry driver contract, and the one runner that executes it.
 *
 * A vendor that can render a picture ships a module that *declares* how to ask it: what
 * settings it needs, which HTTP calls submit a job, how to poll it, and how to read the
 * finished picture out of the answer. Nothing outside that module decides which vendor is
 * called — the renderer and the Electron main process both run the same declaration
 * through `runArtistryJob`, so a browser path and a headless path cannot drift apart.
 *
 * Driver modules are data plus `fetch`, with no Electron, DOM or Vue imports, because the
 * same file is bundled into the renderer *and* into the main process.
 */

/** One image request, as a driver sees it. */
export interface ArtistryJobInput {
  prompt: string
  negativePrompt?: string
  width?: number
  height?: number
  model?: string
  /**
   * Free-form options the caller carried (card settings, a preset). The driver that reads
   * them owns the shape; the contract deliberately says nothing about it.
   */
  options?: Record<string, unknown>
  /** Source image as a data URL, for a driver that edits rather than creates. */
  image?: string
}

/** Values the user entered for a driver's declared `fields`. */
export type ArtistryJobSettings = Record<string, unknown>

/** One HTTP call the host must make on the driver's behalf. */
export interface ArtistryHttpRequest {
  url: string
  method?: 'GET' | 'POST' | 'PUT'
  headers?: Record<string, string>
  /** A string is sent verbatim; an object or `FormData` as the request body. */
  body?: string | Record<string, unknown> | FormData
}

export type ArtistryJobState = 'running' | 'succeeded' | 'failed'

/** What one poll answer says about the job. */
export interface ArtistrySettlement {
  state: ArtistryJobState
  progress?: number
  /** Human-readable stage for the widget, e.g. "Sampling". */
  actionLabel?: string
  error?: string
}

/** The finished picture: an address to download, or the bytes themselves. */
export interface ArtistryArtifact {
  url?: string
  /** Base64 without a `data:` prefix. */
  base64?: string
}

/** A model the vendor offers for images. */
export interface ArtistryModelOption {
  id: string
  name: string
  description?: string
  price?: string
  /**
   * Prompt the model is tuned for. A card editor offers it as a prefix, so the fact lives
   * with the model rather than in a list of vendors the editor would otherwise carry.
   */
  promptPrefix?: string
  /** Options this model wants by default, in the shape its own driver reads. */
  options?: Record<string, unknown>
  /** This model edits a supplied image rather than only creating one. */
  edits?: boolean
}

/**
 * How a vendor's picture is requested and picked up.
 *
 * Three shapes, because three things genuinely differ: a vendor that renders on demand
 * answers the request with the picture, one that queues work answers with a job to
 * follow, and one that renders inline answers with the picture inside a JSON body.
 * Spelling them as one shape with members half of them leave unused is how a contract
 * starts lying.
 */
export type ArtistryJobDeclaration = ArtistryPolledJob | ArtistryDirectImageJob | ArtistryInlineImageJob

interface ArtistryJobBase {
  /**
   * The calls that start the work, in order; the last answer is the one that matters.
   * A driver that uploads a source image or exchanges a token first lists those here.
   */
  submit: (
    input: ArtistryJobInput,
    settings: ArtistryJobSettings,
  ) => ArtistryHttpRequest[] | ArtistryHttpRequest | Promise<ArtistryHttpRequest[] | ArtistryHttpRequest>
}

/** The submit answer *is* the picture; nothing to follow. */
export interface ArtistryDirectImageJob extends ArtistryJobBase {
  kind: 'direct'
}

/** The submit answer carries the picture inside its JSON body; nothing to follow. */
export interface ArtistryInlineImageJob extends ArtistryJobBase {
  kind: 'inline'
  /** Read the finished picture out of the submit answer. */
  artifact: (payload: unknown) => ArtistryArtifact | undefined
}

/** The submit answer names a job the host polls until it settles. */
export interface ArtistryPolledJob extends ArtistryJobBase {
  kind?: 'poll'
  /** Read the job id out of the submit response. */
  jobId: (payload: unknown) => string | undefined
  /** One poll attempt. Called until `settle` stops answering `running`. */
  poll: (jobId: string, input: ArtistryJobInput, settings: ArtistryJobSettings) => ArtistryHttpRequest
  /** `jobId` and `settings` are passed back because vendors key or address their answer by them. */
  settle: (payload: unknown, jobId: string, settings: ArtistryJobSettings) => ArtistrySettlement
  /** The picture carried by a settled payload. Absent while `settle` says running. */
  artifact?: (payload: unknown, jobId: string, settings: ArtistryJobSettings) => ArtistryArtifact | undefined
  /** How often this vendor tolerates being asked. Defaults to the host's cadence. */
  pollIntervalMs?: number
}

/** A settings control the artistry page can render without knowing the vendor. */
export type ArtistrySettingControl = 'text' | 'password' | 'number' | 'select' | 'switch'

/** One setting a driver needs before it can render. */
export interface ArtistrySettingField {
  key: string
  label: string
  control?: ArtistrySettingControl
  description?: string
  placeholder?: string
  /** The provider cannot run until this has a value; the page shows it as required. */
  required?: boolean
  options?: Array<{ value: string, label: string }>
  default?: string | number | boolean
}

/** A vendor's artistry driver, as its module exports it. */
export interface ArtistryDriverDeclaration {
  /** Display name, owned by the vendor module. */
  name: string
  description?: string
  icon?: string
  /** Settings this driver needs; the page renders exactly these. */
  fields?: ArtistrySettingField[]
  /** What this driver calls the thing a resident picks: "Model" unless it says otherwise. */
  modelLabel?: string
  /**
   * The vendor renders from an imported graph (a local node server's exported workflow).
   * The page offers its library editor when a driver says so, and stores the library in
   * the driver's own settings.
   */
  workflows?: boolean
  /** The model list, when the vendor publishes it rather than serving it. */
  models?: ArtistryModelOption[]
  /** Ask the vendor for its current list. Absent means `models` is all there is. */
  listModels?: (settings: ArtistryJobSettings) => Promise<ArtistryModelOption[]>
  job: ArtistryJobDeclaration
}

export interface ArtistryJobHooks {
  signal?: AbortSignal
  /** Called on every settlement, so a widget can show progress. */
  onSettlement?: (settlement: ArtistrySettlement) => void
  /** Wait between polls. Defaults to one second. */
  pollIntervalMs?: number
  /** Give up after this long. Defaults to ten minutes. */
  timeoutMs?: number
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

export interface ArtistryJobResult {
  ok: boolean
  artifact?: ArtistryArtifact
  error?: string
}

const DEFAULT_POLL_INTERVAL_MS = 1000
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000

function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Base64 without `Buffer`: this module runs in the renderer *and* in the Electron main
 * process, so the one encoding available in both is `btoa`. Chunked because spreading a
 * multi-megabyte image into `String.fromCharCode` would overflow the argument limit.
 */
function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunk)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  return btoa(binary)
}

function isJsonResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type') ?? ''
  return contentType.includes('json')
}

async function readResponse(response: Response): Promise<unknown> {
  if (isJsonResponse(response))
    return await response.json()
  const text = await response.text()
  try {
    return JSON.parse(text)
  }
  catch {
    return text
  }
}

async function executeRequest(
  request: ArtistryHttpRequest,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<unknown> {
  const headers: Record<string, string> = { ...request.headers }
  let body: BodyInit | undefined

  if (request.body !== undefined) {
    if (typeof request.body === 'string' || request.body instanceof FormData) {
      body = request.body
    }
    else {
      headers['Content-Type'] ??= 'application/json'
      body = JSON.stringify(request.body)
    }
  }

  const response = await fetchImpl(request.url, {
    method: request.method ?? (body ? 'POST' : 'GET'),
    headers,
    body,
    signal,
  })

  if (!response.ok) {
    // The vendor's error text is the only actionable thing the user can be shown.
    const detail = await response.text().catch(() => '')
    throw new Error(detail
      ? `${response.status} ${response.statusText}: ${detail.slice(0, 300)}`
      : `${response.status} ${response.statusText}`)
  }

  return await readResponse(response)
}

async function readImage(
  request: ArtistryHttpRequest,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<ArtistryArtifact> {
  const response = await fetchImpl(request.url, {
    method: request.method ?? 'GET',
    headers: request.headers,
    signal,
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(detail
      ? `${response.status} ${response.statusText}: ${detail.slice(0, 300)}`
      : `${response.status} ${response.statusText}`)
  }

  return {
    url: request.url,
    base64: bytesToBase64(new Uint8Array(await response.arrayBuffer())),
  }
}

function toRequestList(
  requests: ArtistryHttpRequest[] | ArtistryHttpRequest,
): ArtistryHttpRequest[] {
  return Array.isArray(requests)
    ? requests
    : [requests]
}

/**
 * Run one declared job to completion.
 *
 * Answers `{ ok: false, error }` instead of throwing, because every caller surfaces the
 * message to the user and none of them has a reason to distinguish transport failures.
 */
export async function runArtistryJob(
  declaration: ArtistryJobDeclaration,
  input: ArtistryJobInput,
  settings: ArtistryJobSettings = {},
  hooks: ArtistryJobHooks = {},
): Promise<ArtistryJobResult> {
  const fetchImpl = hooks.fetch ?? fetch
  const sleep = hooks.sleep ?? defaultSleep
  const timeoutMs = hooks.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const startedAt = Date.now()

  try {
    const submitRequests = toRequestList(await declaration.submit(input, settings))

    if (declaration.kind === 'direct') {
      const request = submitRequests.at(-1)
      if (!request)
        return { ok: false, error: 'The driver declared no request to run.' }

      hooks.onSettlement?.({ state: 'running', progress: 40, actionLabel: 'Rendering' })
      const artifact = await readImage(request, fetchImpl, hooks.signal)
      hooks.onSettlement?.({ state: 'succeeded', progress: 100 })
      return { ok: true, artifact }
    }

    // Every submit call runs, in order: a driver uploads its source image or exchanges a
    // token here, and only the last answer describes the job.
    let submitPayload: unknown
    for (const request of submitRequests)
      submitPayload = await executeRequest(request, fetchImpl, hooks.signal)

    if (declaration.kind === 'inline') {
      const artifact = declaration.artifact(submitPayload)
      if (!artifact)
        return { ok: false, error: 'The provider finished without returning an image.' }
      hooks.onSettlement?.({ state: 'succeeded', progress: 100 })
      return { ok: true, artifact }
    }

    const jobId = declaration.jobId(submitPayload)
    if (!jobId)
      return { ok: false, error: 'The provider did not return a job to track.' }

    let settlement: ArtistrySettlement = { state: 'running', progress: 10, actionLabel: 'Queued' }
    hooks.onSettlement?.(settlement)

    while (settlement.state === 'running') {
      if (hooks.signal?.aborted)
        return { ok: false, error: 'Cancelled.' }

      if (Date.now() - startedAt > timeoutMs)
        return { ok: false, error: `Generation timed out after ${Math.round(timeoutMs / 1000)}s.` }

      const pollPayload = await executeRequest(
        declaration.poll(jobId, input, settings),
        fetchImpl,
        hooks.signal,
      )
      settlement = declaration.settle(pollPayload, jobId, settings)
      hooks.onSettlement?.(settlement)

      if (settlement.state === 'succeeded') {
        const artifact = declaration.artifact?.(pollPayload, jobId, settings)
        if (!artifact)
          return { ok: false, error: 'The provider finished without returning an image.' }
        return { ok: true, artifact }
      }

      if (settlement.state === 'running')
        await sleep(declaration.pollIntervalMs ?? hooks.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
    }

    return { ok: false, error: settlement.error ?? 'Generation failed.' }
  }
  catch (error) {
    if (hooks.signal?.aborted)
      return { ok: false, error: 'Cancelled.' }
    return {
      ok: false,
      error: errorMessageFrom(error) ?? (String(error)),
    }
  }
}

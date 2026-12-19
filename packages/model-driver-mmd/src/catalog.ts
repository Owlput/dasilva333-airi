/**
 * The MMD driver's downloadable-model catalog.
 *
 * Two rows from the MMDAgent-EX avatars, both licensed CC BY 4.0: CG-CA "Gene" (the light-weight version) and
 * CG-CA "Uka", a more anime-styled, animal-eared character closer to AIRI's stage look. The driver is the only
 * consumer of this shape — the picker lists the rows, streams their files, and hands the resulting archive to
 * the SAME `requestImport` path a locally picked zip takes (D-11). Nothing about committing changes: identity is
 * still `Adapter.mintModelId` and the bytes still land in `model.{modelId}.bytes` only after the import panel
 * confirms.
 *
 * // NOTICE: the sample is not one file. The repository zip is 75 MB and carries the full-size textures, both
 * PMX and PMD models and 40 VMD motions — too much for a sample row, and GitHub's codeload host does not send
 * `Access-Control-Allow-Origin: *` anyway. Each row therefore names its files and `downloadModel` fetches them
 * from `raw.githubusercontent.com` (which does) and packs one archive in the browser. The commit in the URL is
 * pinned so a row cannot silently become different bytes.
 *
 * The light PMX references `light/*.png`; the normal Gene PMX references `tex/*.png` and is not part of this
 * row. `README.md` is included on purpose: it carries the CC BY 4.0 statement, the required credit line and the
 * usage guidelines that travel with the model.
 *
 * Uka's PMX references nine texture pages (`hair.png` in the repository is not one of them); its `README.md`
 * carries the CC BY 4.0 statement and credit too. The model is 77 MB unzipped because those pages are large,
 * so the row is honest about the download size rather than shipping lower-resolution copies.
 */
import JSZip from 'jszip'

/** One file contributed to the archive, under the path it will have inside it. */
export interface DownloadableModelFile {
  /** Archive-relative path; also the name the import probe and loader read. */
  path: string
  url: string
}

/** One model the picker offers to download: enough to fetch it and hand it over, nothing else. */
export interface DownloadableModel {
  /** Stable key for per-row download state; not an AIRI model id and never persisted as one. */
  id: string
  /** The catalog row's display name. The imported record's own name comes from the PMX, not from here. */
  name: string
  /** The name handed to the import flow; the probe keys its format reading on it. */
  fileName: string
  /** Approximate downloaded size: the row label and the progress denominator. Never an integrity check. */
  byteSize: number
  /** The creator line shown beside the row (the attribution the license requires). */
  credit: string
  license: {
    label: string
    url: string
  }
  /** The files that become the archive; the light PMX, its twelve texture pages and the licence text. */
  files: readonly DownloadableModelFile[]
}

const GENE_SOURCE = 'https://raw.githubusercontent.com/mmdagent-ex/gene/c7eace43dffaccff6ad0597433ef85fa57c91e03'
const UKA_SOURCE = 'https://raw.githubusercontent.com/mmdagent-ex/uka/659f0d1a740fec68bb2817dc9c694a35e7a15f12'

/** The twelve texture pages `Gene_light.pmx` references, all under `light/`. */
const GENE_LIGHT_TEXTURES = [
  'arm',
  'bottoms',
  'extra',
  'eye',
  'eye2',
  'eye_msk',
  'eye_red',
  'face',
  'hair2',
  'iraira',
  'pale',
  'top',
] as const

export const MMD_MODEL_GENE_LIGHT: DownloadableModel = {
  id: 'gene-light',
  name: 'Gene (Light)',
  fileName: 'gene-light.zip',
  // Uncompressed bytes of the fourteen files: measured when this row was added.
  byteSize: 6_813_769,
  credit: 'CG-CA Gene © 2023 Nagoya Institute of Technology, Moonshot R&D Goal 1 Avatar Symbiotic Society',
  license: {
    label: 'CC BY 4.0 — attribution and usage terms',
    url: 'https://github.com/mmdagent-ex/gene/blob/c7eace43dffaccff6ad0597433ef85fa57c91e03/README.md#license',
  },
  files: [
    { path: 'Gene_light.pmx', url: `${GENE_SOURCE}/Gene_light.pmx` },
    ...GENE_LIGHT_TEXTURES.map(texture => ({
      path: `light/${texture}.png`,
      url: `${GENE_SOURCE}/light/${texture}.png`,
    })),
    // The licence, the required credit and the usage guidelines travel with the model.
    { path: 'README.md', url: `${GENE_SOURCE}/README.md` },
  ],
}

/** The nine texture pages `MS_Uka.pmx` references. `hair.png` exists in the repository but is unused. */
const UKA_TEXTURES = [
  'FP',
  'acce',
  'body',
  'btm',
  'eye',
  'face',
  'hair_s01',
  'iraira',
  'top',
] as const

export const MMD_MODEL_UKA: DownloadableModel = {
  id: 'uka',
  name: 'Uka',
  fileName: 'uka.zip',
  // Uncompressed bytes of the twelve files: measured when this row was added.
  byteSize: 76_862_149,
  credit: 'CG-CA Uka © 2023–2024 Nagoya Institute of Technology, Moonshot R&D Goal 1 Avatar Symbiotic Society',
  license: {
    label: 'CC BY 4.0 — attribution and usage terms',
    url: 'https://github.com/mmdagent-ex/uka/blob/659f0d1a740fec68bb2817dc9c694a35e7a15f12/README.md#license',
  },
  files: [
    { path: 'MS_Uka.pmx', url: `${UKA_SOURCE}/MS_Uka.pmx` },
    ...UKA_TEXTURES.map(texture => ({
      path: `tex/${texture}.png`,
      url: `${UKA_SOURCE}/tex/${texture}.png`,
    })),
    { path: 'README.md', url: `${UKA_SOURCE}/README.md` },
  ],
}

export const MMD_DOWNLOADABLE_MODELS: readonly DownloadableModel[] = [
  MMD_MODEL_GENE_LIGHT,
  MMD_MODEL_UKA,
]

export interface ModelDownloadProgress {
  received: number
  /** The catalog's total, or the bytes received so far when the sources run larger than the estimate. */
  total: number
}

export interface ModelDownloadOptions {
  onProgress?: (progress: ModelDownloadProgress) => void
  signal?: AbortSignal
}

/**
 * Fetch every file of one catalog row and pack the archive that `requestImport` takes.
 *
 * The whole archive is held in memory because the import flow speaks in files, not streams; this sample is under
 * seven megabytes. Progress is best-effort and cumulative across the files: a source without a reliable length
 * still counts downloaded bytes against the catalog's estimate.
 */
export async function downloadModel(model: DownloadableModel, options: ModelDownloadOptions = {}): Promise<File> {
  const zip = new JSZip()
  let received = 0

  for (const file of model.files) {
    const response = await fetch(file.url, { signal: options.signal })
    if (!response.ok)
      throw new Error(`Download failed: HTTP ${response.status} for ${file.path}`)
    if (!response.body)
      throw new Error(`Download failed: the response for ${file.path} carried no body`)

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0

    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value)
        continue
      chunks.push(value)
      size += value.byteLength
      received += value.byteLength
      options.onProgress?.({
        received,
        total: Math.max(model.byteSize, received),
      })
    }

    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    zip.file(file.path, bytes)
  }

  // `arraybuffer` then a fresh view: JSZip's `uint8array` is typed over `ArrayBufferLike`, which is not a BlobPart.
  const archive = new Uint8Array(await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }))
  return new File([archive], model.fileName, { type: 'application/zip' })
}

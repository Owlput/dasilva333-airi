/**
 * The Spine driver's downloadable-model catalog.
 *
 * Two rows, both official Esoteric Software samples exported for Spine 4.2: the technical Spineboy rig and
 * Celestial Circus, a single anime-style winged character closer to AIRI's stage look. The driver is the only consumer of
 * this shape — the picker lists the rows, streams their files, and hands the resulting archive to the SAME
 * `requestImport` path a locally picked zip takes (D-11). Nothing about committing changes: identity is still
 * `Adapter.mintModelId` and the bytes still land in `model.{modelId}.bytes` only after the import panel confirms.
 *
 * // NOTICE: the samples are not one file each. The official zips at esotericsoftware.com send no
 * `Access-Control-Allow-Origin`, so a renderer `fetch` cannot read it; the same export on
 * `raw.githubusercontent.com` does send `*`. Each row therefore names its files, and `downloadModel` fetches
 * them and packs one archive in the browser. The commit in the URL is pinned so a catalog row cannot silently
 * become a different skeleton (the 4.2 branch keeps moving).
 *
 * // NOTICE: `license.txt` is part of both archives on purpose — the images may be redistributed only with that
 * license file, and may not be used commercially. Each row carries the licence link and copyright so the picker
 * can show them beside the download.
 *
 * The official Spineboy 4.2 zip would also import, but the probe answers `spineboy-ess` and three variants all
 * named `export` (the atlases fall back to the first skeleton in the directory). This subset is the Pro skeleton
 * with its PMA atlas, one variant, and no ambiguity.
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
  /** The catalog row's display name. The imported record's own name comes from the skeleton, not from here. */
  name: string
  /** The name handed to the import flow; the probe keys its format reading on it. */
  fileName: string
  /** Approximate downloaded size: the row label and the progress denominator. Never an integrity check. */
  byteSize: number
  /** The creator line shown beside the row (the sample's own redistribution terms). */
  credit: string
  license: {
    label: string
    url: string
  }
  /** The files that become the archive; at least a skeleton, an atlas, a texture page and the license. */
  files: readonly DownloadableModelFile[]
}

const SPINE_RUNTIMES_SOURCE = 'https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/0cc0803ea7003a51a1939b87262c8bedb4986494'
const SPINEBOY_SOURCE = `${SPINE_RUNTIMES_SOURCE}/examples/spineboy`
const CELESTIAL_CIRCUS_SOURCE = `${SPINE_RUNTIMES_SOURCE}/examples/celestial-circus`

export const SPINE_MODEL_SPINEBOY: DownloadableModel = {
  id: 'spineboy-4-2',
  name: 'Spineboy (4.2)',
  fileName: 'spineboy-4.2.zip',
  // Decoded bytes of the four files: measured when this row was added.
  byteSize: 311_332,
  credit: 'Spineboy © 2013 Esoteric Software LLC',
  license: {
    label: 'Spine Runtimes sample license (non-commercial images)',
    url: `${SPINEBOY_SOURCE}/license.txt`,
  },
  files: [
    { path: 'spineboy-pro.skel', url: `${SPINEBOY_SOURCE}/export/spineboy-pro.skel` },
    { path: 'spineboy-pma.atlas', url: `${SPINEBOY_SOURCE}/export/spineboy-pma.atlas` },
    { path: 'spineboy-pma.png', url: `${SPINEBOY_SOURCE}/export/spineboy-pma.png` },
    // The images may be redistributed only with this file — keep it inside the archive.
    { path: 'license.txt', url: `${SPINEBOY_SOURCE}/license.txt` },
  ],
}

export const SPINE_MODEL_CELESTIAL_CIRCUS: DownloadableModel = {
  id: 'celestial-circus-4-2',
  name: 'Celestial Circus (4.2)',
  fileName: 'celestial-circus-4.2.zip',
  // Decoded bytes of the four files: measured when this row was added.
  byteSize: 874_148,
  credit: 'Celestial Circus © 2023–2024 Esoteric Software',
  license: {
    label: 'Spine Runtimes sample license (non-commercial images)',
    url: `${CELESTIAL_CIRCUS_SOURCE}/license.txt`,
  },
  files: [
    { path: 'celestial-circus-pro.skel', url: `${CELESTIAL_CIRCUS_SOURCE}/export/celestial-circus-pro.skel` },
    { path: 'celestial-circus-pma.atlas', url: `${CELESTIAL_CIRCUS_SOURCE}/export/celestial-circus-pma.atlas` },
    { path: 'celestial-circus-pma.png', url: `${CELESTIAL_CIRCUS_SOURCE}/export/celestial-circus-pma.png` },
    { path: 'license.txt', url: `${CELESTIAL_CIRCUS_SOURCE}/license.txt` },
  ],
}

export const SPINE_DOWNLOADABLE_MODELS: readonly DownloadableModel[] = [
  SPINE_MODEL_SPINEBOY,
  SPINE_MODEL_CELESTIAL_CIRCUS,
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
 * The whole archive is held in memory because the import flow speaks in files, not streams; a sample is a few
 * megabytes. Progress is best-effort and cumulative across the files: a source without a reliable length still
 * counts downloaded bytes against the catalog's estimate.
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

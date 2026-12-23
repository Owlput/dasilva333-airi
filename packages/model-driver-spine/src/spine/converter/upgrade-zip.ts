import type JSZip from 'jszip'

import { detectSpineVersionFromBinary, detectSpineVersionFromJson } from '../version'
import { convertSpineSkeleton } from './converter'

export interface SpineZipUpgrade {
  bytes: Uint8Array
  detectedVersion: string
  skeletonPath: string
  targetVersion: string
}

/** The first skeleton entry the legacy host importer would have selected. */
function findSkeletonPath(zip: JSZip): string | undefined {
  const paths = Object.keys(zip.files)

  for (const path of paths) {
    if (!zip.files[path].dir && path.toLowerCase().endsWith('.skel'))
      return path
  }

  for (const path of paths) {
    if (zip.files[path].dir)
      continue

    const lower = path.toLowerCase()
    if (lower.endsWith('.json')
      && !lower.endsWith('manifest.json')
      && !lower.endsWith('package.json')
      && !lower.endsWith('model.json')
      && !lower.endsWith('model0.json')
      && !lower.endsWith('model1.json')) {
      return path
    }
  }

  return undefined
}

/**
 * Upgrades a Spine 3.x ZIP to the 4.1 runtime format.
 *
 * The import probe owns the model format: the version decides which Spine runtime can parse the skeleton,
 * so the conversion happens before the driver stores the archive.
 */
export async function upgradeLegacySpineZip(
  bytes: Uint8Array,
  targetVersion = '4.1.20',
): Promise<SpineZipUpgrade | undefined> {
  const { default: JSZip } = await import('jszip')
  const zipInstance = await JSZip.loadAsync(bytes)
  const skeletonPath = findSkeletonPath(zipInstance)
  if (!skeletonPath)
    return undefined

  const skeletonEntry = zipInstance.file(skeletonPath)
  if (!skeletonEntry)
    return undefined

  const skeletonFormat = skeletonPath.toLowerCase().endsWith('.skel') ? 'binary' : 'json'
  const version = skeletonFormat === 'binary'
    ? detectSpineVersionFromBinary(await skeletonEntry.async('uint8array'))
    : detectSpineVersionFromJson(await skeletonEntry.async('text'))
  if (!version?.startsWith('3.'))
    return undefined

  const inputBytes = await skeletonEntry.async('uint8array')
  const filename = skeletonPath.split(/[\\/]/).pop() ?? 'skeleton'
  const convertedBytes = await convertSpineSkeleton(inputBytes, filename, targetVersion)

  if (skeletonFormat === 'binary') {
    zipInstance.file(skeletonPath, convertedBytes)
  }
  else {
    const newSkeletonPath = skeletonPath.replace(/\.json$/i, '.skel')
    zipInstance.remove(skeletonPath)
    zipInstance.file(newSkeletonPath, convertedBytes)
  }

  return {
    bytes: await zipInstance.generateAsync({ type: 'uint8array' }),
    detectedVersion: version,
    skeletonPath,
    targetVersion,
  }
}

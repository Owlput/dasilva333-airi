import type { ModelSettings, ZipReader } from 'pixi-live2d-display/cubism4'

import { FileLoader, Live2DFactory, ZipLoader } from 'pixi-live2d-display/cubism4'

import { live2dEncodeFilenamesMiddleware } from './live2d-uri-encode-filenames'
import { OPFSCacheV2 } from './opfs-loader'

const zipLoaderIndex = Live2DFactory.live2DModelMiddlewares.indexOf(ZipLoader.factory)

if (Live2DFactory.live2DModelMiddlewares.includes(OPFSCacheV2.checkMiddlewareV2)) {
  // Middlewares already registered.
}
else if (zipLoaderIndex !== -1) {
  // Insert Check before ZipLoader
  Live2DFactory.live2DModelMiddlewares.splice(zipLoaderIndex, 0, OPFSCacheV2.checkMiddlewareV2)
  // Insert Save after ZipLoader
  Live2DFactory.live2DModelMiddlewares.splice(zipLoaderIndex + 2, 0, OPFSCacheV2.saveMiddlewareV2)
}
else {
  console.warn('[OPFS] ZipLoader not found in middlewares, caching disabled')
}

// A middleware to URI-encode possible filenames in settings to handle filenames with UTF-8 characters.
if (!Live2DFactory.live2DModelMiddlewares.includes(live2dEncodeFilenamesMiddleware)) {
  // Insert before FileLoader
  const insertBefore = Live2DFactory.live2DModelMiddlewares.indexOf(FileLoader.factory)
  if (insertBefore >= 0) {
    Live2DFactory.live2DModelMiddlewares.splice(insertBefore, 0, live2dEncodeFilenamesMiddleware)
  }
}

// Monkeypatch ZipLoader.unzip to sanitize manifest settings in-memory before pixi-live2d-display parses them,
// preventing WebGL initialization crashes (TypeError: Parameter 'url' must be a string) on custom/non-standard triggers.
type SanitizableModelSettings = ModelSettings & {
  motions?: Record<string, unknown[]>
  expressions?: unknown[]
}

function hasFileReference(value: unknown): boolean {
  if (typeof value !== 'object' || value === null)
    return false
  const reference = value as { file?: unknown, File?: unknown }
  return (typeof reference.file === 'string' && reference.file.trim() !== '')
    || (typeof reference.File === 'string' && reference.File.trim() !== '')
}

const originalUnzip = ZipLoader.unzip
ZipLoader.unzip = function (reader: ZipReader, settings: ModelSettings) {
  if (settings) {
    const sanitizableSettings = settings as SanitizableModelSettings
    // Sanitize motions
    if (sanitizableSettings.motions && typeof sanitizableSettings.motions === 'object') {
      for (const [groupName, motions] of Object.entries(sanitizableSettings.motions)) {
        if (Array.isArray(motions)) {
          sanitizableSettings.motions[groupName] = motions.filter(hasFileReference)
        }
      }
    }
    // Sanitize expressions
    if (sanitizableSettings.expressions && Array.isArray(sanitizableSettings.expressions)) {
      sanitizableSettings.expressions = sanitizableSettings.expressions.filter(hasFileReference)
    }
  }
  return originalUnzip.call(this, reader, settings)
}

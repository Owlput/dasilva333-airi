import type { Live2DFactoryContext, Middleware } from 'pixi-live2d-display/cubism4'

interface Live2DFileReference {
  file?: string
  File?: string
}

interface SanitizableModelSettings {
  moc?: string
  physics?: string
  url?: string
  textures?: unknown[]
  motions?: Record<string, unknown>
  expressions?: unknown
  [key: string]: unknown
}

function tryEncode(obj: object | null | undefined, prop: string | number) {
  if (!obj)
    return
  const record = obj as Record<string | number, unknown>
  const value = record[prop]
  if (typeof value === 'string' && value) {
    record[prop] = encodeURI(value)
  }
}

// A middleware to URI-encode possible filenames in settings to handle filenames with UTF-8 characters.
export const live2dEncodeFilenamesMiddleware: Middleware<Live2DFactoryContext> = (context, next) => {
  if (typeof context.source !== 'object' || !context.source)
    return next()

  // Be skeptical
  const settings = context.source.settings as SanitizableModelSettings | null | undefined
  if (!settings)
    return next()

  // In-memory sanitization of motions to prevent WebGL/ZipLoader URL resolution crashes on custom scripting entries
  // Keeps array length identical, but deletes the empty property so the loader skips it without shifting indices
  if (settings.motions && typeof settings.motions === 'object') {
    for (const motions of Object.values(settings.motions)) {
      if (Array.isArray(motions)) {
        for (const motion of motions) {
          if (motion && typeof motion === 'object') {
            const reference = motion as Live2DFileReference
            if (typeof reference.file === 'string' && reference.file.trim() === '') {
              delete reference.file
            }
            if (typeof reference.File === 'string' && reference.File.trim() === '') {
              delete reference.File
            }
          }
        }
      }
    }
  }

  // In-memory sanitization of expressions without shifting indices
  if (settings.expressions && Array.isArray(settings.expressions)) {
    for (const expression of settings.expressions) {
      if (expression && typeof expression === 'object') {
        const reference = expression as Live2DFileReference
        if (typeof reference.file === 'string' && reference.file.trim() === '') {
          delete reference.file
        }
        if (typeof reference.File === 'string' && reference.File.trim() === '') {
          delete reference.File
        }
      }
    }
  }

  tryEncode(settings, 'moc')
  if (Array.isArray(settings.textures)) {
    for (let i = 0; i < settings.textures.length; i++) {
      tryEncode(settings.textures, i)
    }
  }
  tryEncode(settings, 'physics')
  tryEncode(settings, 'url')

  return next()
}

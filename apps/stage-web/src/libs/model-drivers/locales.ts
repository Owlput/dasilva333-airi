/**
 * The locale records the installed drivers bring with them (P3-D23, web twin).
 *
 * Identical in role to desktop's `renderer/libs/model-drivers/locales.ts`: a driver owns the strings its own
 * UI shows, ships them namespaced (`model-drivers.live2d.*`), and the app merges them verbatim — `modules/i18n.ts`
 * needs no per-driver path. The `./locales` entries are message data only by construction, so importing this
 * module at boot pulls in no renderer code.
 */
import live2d from '@proj-airi/model-driver-live2d/locales'
import mmd from '@proj-airi/model-driver-mmd/locales'
import spine from '@proj-airi/model-driver-spine/locales'
import vrm from '@proj-airi/model-driver-vrm/locales'

/** Every installed driver's bundle, merged into this window's i18n before the app is mounted. */
export const installedDriverLocales = [
  live2d,
  vrm,
  mmd,
  spine,
]

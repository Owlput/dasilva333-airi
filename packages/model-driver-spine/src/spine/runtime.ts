import * as spine43 from '@esotericsoftware/spine-webgl'
/**
 * The four spine-webgl runtimes, selected per skeleton.
 *
 * Same static-import map the legacy loader used (`utils/spine-runtime.ts`), extended with the 4.3 bucket:
 * the alias packages (`@esotericsoftware/spine-webgl` = 4.3, `-4-2`, `-4-0`, `-4-1`) are all bundled — a
 * Spine 4.0 skeleton CANNOT be parsed by a 4.2 runtime, so there is no lazy-loading the right one after the
 * fact; the version is only known once the bytes are in hand. Types are taken from the 4.3 namespace and the
 * older three are cast to it: their public shapes differ in members that arrived later (`Physics`), and
 * every such member is presence-checked at the call site, never assumed.
 *
 * **Browser-only module** — it opens WebGL the moment the runtime initializes textures. Nothing DOM-free
 * may import it; only `spine/view.ts` does.
 */
import * as spine40 from '@esotericsoftware/spine-webgl-4-0'
import * as spine41 from '@esotericsoftware/spine-webgl-4-1'
import * as spine42 from '@esotericsoftware/spine-webgl-4-2'

import { SUPPORTED_SPINE_VERSIONS } from './version'

/** The 4.3 namespace is the declared shape; the older runtimes are cast to it (see header). */
export type SpineRuntime = typeof spine43

// The older packages share the 4.3 API for the members this driver uses; only
// their type identities differ, so narrow each module once at this boundary.
const spine40Runtime: unknown = spine40
const spine41Runtime: unknown = spine41
const spine42Runtime: unknown = spine42

const RUNTIMES: Record<string, SpineRuntime> = {
  '4.0': spine40Runtime as SpineRuntime,
  '4.1': spine41Runtime as SpineRuntime,
  '4.2': spine42Runtime as SpineRuntime,
  '4.3': spine43,
}

export const SPINE_RUNTIME_VERSIONS = SUPPORTED_SPINE_VERSIONS

/** A detected `major.minor` this driver can render at all. */
export function isRenderableSpineVersion(version: string): boolean {
  return Object.hasOwn(RUNTIMES, version)
}

/**
 * Pick the runtime for a version, defaulting the way the legacy mount did (undetectable → 4.2).
 *
 * NOTICE: the flag set here is the legacy rule verbatim (`spine-runtime.ts:32-34`): Spine's GLTexture
 * pre-multiplies on unpack unless told not to; the atlas was packed straight-alpha whenever `pma:false`, and
 * double-premultiplication visibly darkens every edge. Removal condition: the runtime stops guessing.
 */
export function loadSpineRuntime(version: string): SpineRuntime {
  // The undetectable fallback stays the 4.2 runtime (the legacy rule), not the newest one: an
  // unknown-version skeleton was always rendered by the 4.2 bucket before 4.3 existed.
  const runtime = RUNTIMES[version] ?? RUNTIMES['4.2']
  const glTexture = runtime.GLTexture as { DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL?: boolean }
  glTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true
  return runtime
}

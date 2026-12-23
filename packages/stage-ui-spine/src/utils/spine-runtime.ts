import type { Physics, Skeleton } from '@esotericsoftware/spine-webgl'

import type { SpineVersion } from './spine-version'

/**
 * Lazily loads the spine-webgl runtime for the given Spine version.
 *
 * Use when:
 * - The skeleton version has been detected and we need the matching runtime
 *   to parse and render the model correctly.
 *
 * Expects:
 * - A valid SpineVersion ('4.0', '4.1', or '4.2').
 *
 * Returns:
 * - The full spine-webgl module namespace for that version.
 */
export async function loadSpineRuntime(version: SpineVersion): Promise<typeof import('@esotericsoftware/spine-webgl')> {
  let runtime: unknown
  switch (version) {
    case '4.0':
      runtime = await import('@esotericsoftware/spine-webgl-4-0')
      break
    case '4.1':
      runtime = await import('@esotericsoftware/spine-webgl-4-1')
      break
    case '4.2':
      runtime = await import('@esotericsoftware/spine-webgl')
      break
    default:
      throw new Error(`Spine version ${version} is not supported yet.`)
  }

  // All three runtime packages expose the API this loader consumes.
  const spineRuntime = runtime as typeof import('@esotericsoftware/spine-webgl')
  spineRuntime.GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true

  return spineRuntime
}

/**
 * Apply the physics mode supported by the selected Spine runtime.
 *
 * Spine 4.2 introduced the physics argument and 4.0/4.1 still use the no-argument overload.
 */
export function updateSkeletonWorldTransform(
  skeleton: Skeleton,
  runtime: typeof import('@esotericsoftware/spine-webgl'),
  mode: 'none' | 'update',
): void {
  const physics: Partial<Record<'none' | 'update', Physics>> | undefined = runtime.Physics
  const physicsMode = physics?.[mode]
  if (physicsMode !== undefined) {
    skeleton.updateWorldTransform(physicsMode)
    return
  }

  const update = skeleton.updateWorldTransform as (physics?: Physics) => void
  update()
}

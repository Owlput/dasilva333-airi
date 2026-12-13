/**
 * Ammo.js bootstrap — ported from `packages/stage-ui-mmd/src/utils/ammo.ts`, kept here so the MMD driver owns
 * its physics runtime instead of importing a sibling render package (the driver-only-code rule of §6.1).
 *
 * Why a global: `MMDPhysics` (a straight port of three's example) reads `Ammo.btVector3`, `Ammo.btRigidBody`
 * etc. off the global scope rather than taking the runtime as a constructor argument, so the resolved module
 * must be published on `globalThis` before any physics world is constructed.
 *
 * Why lazy: the Ammo WASM plus its JS glue is ~1 MB+; the dynamic import keeps it out of the main bundle
 * until an MMD model actually mounts. The promise is memoized — concurrent callers and re-mounts share one
 * instantiation, and every MMDView in the window (two mounts of one model are legal) waits on the same global.
 */
import type Ammo from 'ammojs-typed'

export type AmmoLib = typeof Ammo

interface AmmoGlobal {
  Ammo?: AmmoLib
}

let ammoReady: Promise<AmmoLib> | undefined

export function ensureAmmo(): Promise<AmmoLib> {
  if (ammoReady)
    return ammoReady

  ammoReady = import('ammojs-typed')
    .then(module => module.default())
    .then((lib) => {
      // NOTICE:
      // MMDPhysics resolves Bullet classes from the ambient global `Ammo`.
      // Root cause: three-stdlib/animation/MMDPhysics.js does `typeof Ammo` and
      // `new Ammo.btVector3(...)` against the global scope.
      // Source: node_modules/three-stdlib/animation/MMDPhysics.js (lines 14, 98+).
      // Removal condition: three-stdlib accepts an injected Ammo instance.
      ;(globalThis as AmmoGlobal).Ammo = lib
      return lib
    })

  return ammoReady
}

/** Whether the Ammo runtime has already been published on the global scope. */
export function isAmmoReady(): boolean {
  return Boolean((globalThis as AmmoGlobal).Ammo)
}

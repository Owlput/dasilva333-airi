/**
 * The VRM view: one Three.js scene, one model, per instance (D-1).
 *
 * This is the piece the whole driver exists to own. The legacy renderer reaches the same results through a
 * Pinia singleton and `window.vrm` (`packages/stage-ui-three`); this class does it with none of that — every
 * construction makes a new `WebGLRenderer`, scene, camera and VRM instance, so five mounts on five surfaces are
 * five independent views, and two mounts of one model (the spike's D-1b case) never share state.
 *
 * The load sequence mirrors the legacy `composables/vrm/core.ts` deliberately, because every step there earned
 * its place: zeroing expression weights kills the "megazord" models that ship non-zero defaults; registering
 * "lost" morph targets as expressions is what makes a hand-rigged face controllable; disabling frustum culling
 * stops accessories vanishing at the frame edge; the lookAt quaternion proxy is what lets a VRMA drive the
 * head; the facing-direction preset is what makes the model face the camera at all. The bounds pass skips
 * spring-bone colliders for the same reason the legacy loader does.
 *
 * The per-frame order is the legacy one (`VRMModel.vue`'s loop): mixer → `vrm.update` (springs, lookAt) → blink
 * → emote hold → `expressionManager.update`. Lip-sync is absent on purpose: speech frames are deferred at the
 * plugin level (plan §6.3 status), exactly as for live2d.
 */
import type { VRM, VRMExpressionManager } from '@pixiv/three-vrm'
import type { VRMAnimation } from '@pixiv/three-vrm-animation'
import type { AnimationAction, AnimationClip, Mesh, Object3D } from 'three'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'

import type { VRMProfileBody } from '../profile'
import type { VRMViewSettings } from '../settings'

import { errorMessageFrom } from '@moeru/std'
import { VRMExpression, VRMExpressionMorphTargetBind, VRMLoaderPlugin } from '@pixiv/three-vrm'
import { createVRMAnimationClip, VRMAnimationLoaderPlugin, VRMLookAtQuaternionProxy } from '@pixiv/three-vrm-animation'
import {
  AmbientLight,
  AnimationMixer,
  Box3,
  Clock,
  DirectionalLight,
  Group,
  LoopOnce,
  LoopRepeat,
  Object3D as Object3DCls,
  PerspectiveCamera,
  Quaternion,
  Vector3,
  WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

import { computeFraming } from '../profile'

export interface VRMViewCallbacks {
  onReady?: () => void
  onFirstFrame?: () => void
  onError?: (message: string) => void
}

export type VRMGazeModeName = 'none' | 'pointer' | 'camera' | 'target'

const DEFAULT_EXPRESSION_HOLD_MS = 2500
const BLINK_DURATION_S = 0.18
const BLINK_INTERVAL_MIN_S = 1
const BLINK_INTERVAL_MAX_S = 6
// The legacy loader frames a third of the model height into a 40° vertical fov; see composables/vrm/core.ts.
const CAMERA_FOV = 40
/** The look-at lives in a plain wrapper so the profile's pivot stays first-class state; see `frameCamera`. */
const CAMERA_NEAR = 0.05
const CAMERA_FAR = 100

/**
 * A fresh GLTFLoader per view rather than the legacy module singleton: the singleton exists because a fatal
 * parse once poisoned its caches and someone had to `reset` it; a per-instance view simply discards the loader
 * with the view, so there is nothing to poison and nothing to share.
 */
function createLoader(): GLTFLoader {
  const loader = new GLTFLoader()
  loader.crossOrigin = 'anonymous'
  loader.register(parser => new VRMLoaderPlugin(parser))
  loader.register(parser => new VRMAnimationLoaderPlugin(parser))
  return loader
}

export class VRMView {
  readonly renderer: WebGLRenderer
  readonly root: Group
  readonly camera: PerspectiveCamera
  private readonly sceneLights: Group
  private readonly clock = new Clock()
  private readonly element: HTMLElement
  private readonly callbacks: VRMViewCallbacks

  vrm: VRM | undefined
  modelGroup: Group | undefined
  /** Head-anchored pivot and overall size of the loaded model, from the legacy-shaped bounds pass. */
  metrics: { center: Vector3, size: Vector3 } | undefined
  clips: Map<string, AnimationClip> = new Map()

  private mixer: AnimationMixer | undefined
  private activeAction: AnimationAction | undefined
  private pendingFinish: { action: AnimationAction, resolve: (finished: boolean) => void } | undefined
  private disposed = false
  private raf = 0
  private paused = false
  private visible = true
  private frameInterval = 0
  private frameAccumulator = 0
  private firstFrameSent = false

  /** One held expression: weight 0..1 and the seconds left before it fades (Infinity = held until replaced). */
  private emotes = new Map<string, { weight: number, remaining: number }>()
  private speechMouthOpen: number | undefined

  private blinkTime = Math.random() * BLINK_INTERVAL_MAX_S
  private blinkPhase = 0

  private gazeOverride: VRMGazeModeName | undefined
  private pointerTarget: Vector3 | undefined
  private pointerObject: Object3D | undefined
  private cameraObject: Object3D | undefined
  private forwardObject: Object3D | undefined

  settings: VRMViewSettings = { maxFps: 0, autoBlink: true, mouseTracking: true }

  constructor(element: HTMLElement, callbacks: VRMViewCallbacks = {}) {
    this.element = element
    this.callbacks = callbacks

    this.renderer = new WebGLRenderer({
      antialias: true,
      alpha: true,
      // Capture rides on the ack (D-13), and a readback of a default (post-present) buffer is empty; VRM
      // scenes are small enough that preserving the buffer costs less than re-rendering off-schedule.
      preserveDrawingBuffer: true,
    })
    this.renderer.setPixelRatio(Math.min(2, globalThis.window?.devicePixelRatio ?? 1))
    this.renderer.setClearAlpha(0)
    element.append(this.renderer.domElement)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.renderer.domElement.style.display = 'block'

    this.camera = new PerspectiveCamera(CAMERA_FOV, 1, CAMERA_NEAR, CAMERA_FAR)
    this.sceneLights = new Group()
    this.sceneLights.add(new AmbientLight(0xFFFFFF, 1.4))
    const key = new DirectionalLight(0xFFFFFF, 1.8)
    key.position.set(0.6, 1.4, 0.9)
    const fill = new DirectionalLight(0xFFFFFF, 0.7)
    fill.position.set(-0.9, 0.6, -0.5)
    this.sceneLights.add(key, fill)

    // The scene IS a Group so the model group, lights and any helper share one ownership tree per view.
    this.root = new Group()
    this.root.add(this.sceneLights)

    this.resize()
    this.startLoop()
    callbacks.onReady?.()
  }

  /** The scene handed to `renderer.render`. */
  get scene(): Group {
    return this.root
  }

  // --------------------------------------------------------------------------- load

  async load(bytes: Uint8Array): Promise<{ ok: boolean, message?: string }> {
    if (this.disposed)
      return { ok: false, message: 'The view is disposed' }
    this.unloadModel()
    try {
      // `slice()` detaches: the caller's storage-backed array must stay reusable even if the parser claims it.
      const buffer = bytes.slice().buffer
      const gltf: GLTF = await createLoader().parseAsync(buffer, '')
      const vrm = (gltf as { userData?: { vrm?: VRM } }).userData?.vrm
      if (!vrm) {
        this.callbacks.onError?.('The file is a glTF without a VRM extension')
        return { ok: false, message: 'not-vrm' }
      }

      // The load sequence from legacy core.ts, step by step (see the header comment for why each earns its place).
      if (vrm.expressionManager) {
        for (const name of Object.keys(vrm.expressionManager.expressionMap))
          vrm.expressionManager.setValue(name, 0)
        vrm.expressionManager.update()
      }
      registerUnmappedExpressions(vrm)
      vrm.scene.traverse((object: Object3D) => {
        object.frustumCulled = false
      })
      if (vrm.lookAt) {
        const proxy = new VRMLookAtQuaternionProxy(vrm.lookAt)
        proxy.name = 'lookAtQuaternionProxy'
        // The proxy lives in the scene graph alone: `vrm.update` reaches it through `lookAt`'s own reference,
        // so no field on the view needs to retain it (and retaining it would just shadow dispose's clear).
        vrm.scene.add(proxy)
      }

      const group = new Group()
      group.name = 'VRMGroup'
      group.add(vrm.scene)
      const facing = vrm.lookAt?.faceFront ?? new Vector3(0, 0, 1)
      const turn = new Quaternion().setFromUnitVectors(facing.clone().normalize(), new Vector3(0, 0, -1))
      group.quaternion.premultiply(turn)
      group.updateMatrixWorld(true)
      vrm.springBoneManager?.reset()

      this.vrm = vrm
      this.modelGroup = group
      this.root.add(group)
      this.metrics = computeMetrics(vrm.scene)
      this.clips = collectClips(gltf)
      this.mixer = new AnimationMixer(vrm.scene)
      this.gazeOverride = undefined
      this.pointerTarget = undefined
      this.firstFrameSent = false

      // The body may have arrived before the model (a profile cue to an unmounted preview); re-apply now.
      this.applyBody(this.body)
      return { ok: true }
    }
    catch (error) {
      const message = errorMessageFrom(error) ?? (String(error))
      this.callbacks.onError?.(message)
      return { ok: false, message }
    }
  }

  /** Compile one custom VRMA against the loaded rig and register it under its name. */
  async addVrma(name: string, bytes: Uint8Array): Promise<boolean> {
    if (!this.vrm)
      return false
    try {
      const buffer = bytes.slice().buffer
      const gltf = await createLoader().parseAsync(buffer, '') as { userData?: { vrmAnimations?: VRMAnimation[] } }
      const animation = gltf.userData?.vrmAnimations?.[0]
      if (!animation)
        return false
      const clip = createVRMAnimationClip(animation, this.vrm)
      if (!clip)
        return false
      clip.name = name
      this.clips.set(name, clip)
      return true
    }
    catch {
      return false
    }
  }

  unloadModel(): void {
    this.settleFinish(false)
    this.mixer?.stopAllAction()
    this.mixer = undefined
    if (this.modelGroup) {
      this.root.remove(this.modelGroup)
      disposeObject(this.modelGroup)
      this.modelGroup = undefined
    }
    this.vrm = undefined
    this.metrics = undefined
    this.clips = new Map()
    this.activeAction = undefined
    this.emotes.clear()
    this.appliedMeshes.clear()
    this.blinkPhase = 0
  }

  // --------------------------------------------------------------------------- expressions

  /**
   * Hold one expression at an intensity. `holdMs` is the fade-out schedule (undefined = the driver default);
   * `0` means hold until the next expression or a reset.
   *
   * Unknown names answer `false` — the cue layer turns that into `unknown-key`. Standard presets resolve even
   * on files that list no custom groups (three-vrm registers the preset table itself).
   */
  applyExpression(key: string, intensity: number, holdMs: number | undefined): boolean {
    const manager = this.vrm?.expressionManager
    if (!manager)
      return false
    const name = resolveExpressionName(manager, key)
    if (!name)
      return false

    // Replacing the face: any other held expression is zeroed now rather than faded, because two held
    // emotions layered on one face is not a transition, it is a bug.
    for (const held of [
      ...this.emotes.keys(),
    ]) {
      if (held === name)
        continue
      const resolved = resolveExpressionName(manager, held)
      if (resolved)
        manager.setValue(resolved, 0)
      this.emotes.delete(held)
    }

    const hold = holdMs === undefined
      ? DEFAULT_EXPRESSION_HOLD_MS
      : Math.max(0, holdMs)
    this.emotes.set(name, {
      weight: Math.min(1, Math.max(0, intensity)),
      remaining: hold > 0
        ? hold / 1000
        : Number.POSITIVE_INFINITY,
    })
    return true
  }

  /** Apply an observed speech frame's mouth value; never a cue. */
  setSpeechMouthOpen(value: number | undefined): void {
    this.speechMouthOpen = value
  }

  stopAll(): void {
    const manager = this.vrm?.expressionManager
    for (const held of [
      ...this.emotes.keys(),
    ]) {
      const resolved = manager
        ? resolveExpressionName(manager, held)
        : undefined
      if (resolved)
        manager?.setValue(resolved, 0)
    }
    this.emotes.clear()
    this.settleFinish(false)
    this.activeAction?.stop()
    this.activeAction = undefined
  }

  /** `RESET(EXPRESSION)`: every held transient goes back to the rest face, which keeps holding. */
  clearExpressions(): void {
    const manager = this.vrm?.expressionManager
    for (const held of [
      ...this.emotes.keys(),
    ]) {
      if (held !== this.restExpression)
        manager?.setValue(held, 0)
      this.emotes.delete(held)
    }
  }

  /** `RESET(MOTION)`: stop the current clip; its caller learns the animation did not finish. */
  stopMotion(): void {
    this.settleFinish(false)
    this.activeAction?.stop()
    this.activeAction = undefined
  }

  /** Element-source `leave`: stop steering the head until the pointer returns. */
  releasePointer(): void {
    this.pointerTarget = undefined
  }

  // --------------------------------------------------------------------------- motion

  /**
   * Play one animation by catalogue label. `repeat` loops forever; otherwise the promise answers `true` when
   * the clip ran to its end and `false` when the key was unrecognized or a newer motion replaced it.
   */
  playMotion(key: string, repeat: boolean): Promise<boolean> {
    const clip = this.resolveClip(key)
    if (!clip || !this.mixer)
      return Promise.resolve(false)

    // A replaced motion never "finished"; its caller learns that now, not when its action eventually ticks out.
    this.settleFinish(false)

    const action = this.mixer.clipAction(clip)
    action.reset()
    // The loop modes are three's exported constants, not the legacy numeric guesses: `2` collides with
    // nothing in `AnimationActionLoopStyles`, and `2131` predates the r140 renumbering.
    action.setLoop(repeat ? LoopRepeat : LoopOnce, 1)
    action.clampWhenFinished = !repeat
    if (this.activeAction && this.activeAction !== action)
      action.crossFadeFrom(this.activeAction, 0.25, false)
    action.play()
    this.activeAction = action

    if (repeat)
      return Promise.resolve(true)

    return new Promise((resolve) => {
      this.pendingFinish = { action, resolve }
    })
  }

  private settleFinish(finished: boolean): void {
    const pending = this.pendingFinish
    if (!pending)
      return
    this.pendingFinish = undefined
    pending.resolve(finished)
  }

  private resolveClip(key: string): AnimationClip | undefined {
    const direct = this.clips.get(key)
    if (direct)
      return direct
    const lower = key.toLowerCase()
    for (const [label, clip] of this.clips) {
      if (label.toLowerCase() === lower)
        return clip
    }
    return undefined
  }

  // --------------------------------------------------------------------------- profile / framing

  applyBody(body: VRMProfileBody): void {
    this.body = body
    if (this.vrm) {
      // Switching profiles must unhide what the previous one hid: a body only names the meshes it cares
      // about, so the view remembers the names it wrote and restores any the new body drops.
      const next = body.meshVisibility ?? {}
      for (const name of this.appliedMeshes) {
        if (next[name] === undefined) {
          const node = findNamedNode(this.vrm.scene, name)
          if (node)
            node.visible = true
        }
      }
      for (const [name, visible] of Object.entries(next)) {
        const node = findNamedNode(this.vrm.scene, name)
        if (node)
          node.visible = visible
      }
      this.appliedMeshes = new Set(Object.keys(next))
    }
    if (this.vrm && this.metrics)
      this.frameCamera()
    if (this.vrm?.expressionManager) {
      const rest = body.expression
        ? resolveExpressionName(this.vrm.expressionManager, body.expression)
        : undefined
      this.restExpression = rest
      // The rest face needs no hold entry — `updateEmotes` paints it every frame when nothing transient is on
      // top — but an empty `expression` genuinely means "no rest face", so clear any face still held.
      if (!rest)
        this.emotes.clear()
    }
  }

  private body: VRMProfileBody = {}
  /** The mesh names the last applied body wrote; see the restore pass in `applyBody`. */
  private appliedMeshes = new Set<string>()
  /** The profile's resting expression, resolved against this rig once per body application. */
  private restExpression: string | undefined

  /** Re-aim the camera from the profile body and the model metrics; the pure maths lives in `computeFraming`. */
  frameCamera(): void {
    const metrics = this.metrics
    if (!metrics || !this.modelGroup)
      return
    const framing = computeFraming({
      height: metrics.size.y,
      pivot: { x: metrics.center.x, y: metrics.center.y, z: metrics.center.z },
      body: this.body,
    })
    this.modelGroup.rotation.y = framing.rotationY
    this.camera.position.set(
      framing.lookAt.x,
      framing.lookAt.y,
      framing.lookAt.z + framing.distance,
    )
    this.camera.lookAt(framing.lookAt.x, framing.lookAt.y, framing.lookAt.z)
    this.camera.updateMatrixWorld(true)
  }

  setSettings(settings: VRMViewSettings): void {
    this.settings = settings
    this.frameInterval = settings.maxFps > 0
      ? 1 / settings.maxFps
      : 0
  }

  // --------------------------------------------------------------------------- gaze

  /**
   * Aim the head. `pointer` follows the host pointer stream; `camera` keeps the face aimed at the viewer;
   * `none` parks it forward; `target` pins the head to one projected point. Absent an override the effective
   * mode follows `settings.mouseTracking` (pointer when on, camera when off) — the cue always wins, which is
   * what "GazeCue overrides the pointer" (plan §6.4) means in one line.
   */
  setGaze(mode: VRMGazeModeName | string, point?: { x: number, y: number }): boolean {
    if (mode !== 'none' && mode !== 'pointer' && mode !== 'camera' && mode !== 'target')
      return false
    if (mode === 'target') {
      if (!point)
        return false
      const projected = this.projectPoint(point)
      if (!projected)
        return false
      this.pointerTarget = projected
    }
    this.gazeOverride = mode
    return true
  }

  /** Clear the cue override so the effective mode falls back to `settings.mouseTracking` again. */
  clearGazeOverride(): void {
    this.gazeOverride = undefined
  }

  /**
   * Project a CSS-space point onto the vertical plane through the pivot, camera-facing; the legacy head-follow
   * used the same rough depth (z at the pivot) rather than a raycast against the skin.
   */
  private projectPoint(position: { x: number, y: number }): Vector3 | undefined {
    if (!this.metrics)
      return undefined
    const rect = this.element.getBoundingClientRect()
    const width = Math.max(1, rect.width)
    const height = Math.max(1, rect.height)
    const distance = this.camera.position.distanceTo(this.metrics.center)
    const halfHeight = Math.tan((CAMERA_FOV / 2) * Math.PI / 180) * distance
    const ndcX = (position.x / width) * 2 - 1
    const ndcY = 1 - (position.y / height) * 2
    const projected = this.pointerTarget ?? new Vector3()
    projected.set(
      this.metrics.center.x + ndcX * halfHeight * (width / height),
      this.metrics.center.y + ndcY * halfHeight,
      this.metrics.center.z,
    )
    return projected
  }

  applyPointer(position: { x: number, y: number }): void {
    // A `target` gaze holds a fixed point; the stream only steers `pointer` (and a platform-cursor switch is the
    // caller's, P3-D31).
    if (this.effectiveGaze() !== 'pointer')
      return
    this.pointerTarget = this.projectPoint(position)
  }

  private effectiveGaze(): VRMGazeModeName {
    return this.gazeOverride ?? (this.settings.mouseTracking ? 'pointer' : 'camera')
  }

  private holder(current: Object3D | undefined, position: Vector3): Object3D {
    const object = current ?? new Object3DCls()
    object.position.copy(position)
    object.updateMatrixWorld(true)
    return object
  }

  // --------------------------------------------------------------------------- capture / hit

  capture(): { dataUrl: string, width: number, height: number } | undefined {
    if (!this.vrm || this.disposed)
      return undefined
    this.resize()
    this.renderer.render(this.root, this.camera)
    try {
      return {
        dataUrl: this.renderer.domElement.toDataURL('image/png'),
        width: this.renderer.domElement.width,
        height: this.renderer.domElement.height,
      }
    }
    catch {
      return undefined
    }
  }

  /** Whether the model's screen-projected box covers a point (CSS px, relative to the mount element). */
  occupiesPoint(point: { x: number, y: number }): boolean {
    const box = this.modelScreenBox()
    if (!box)
      return false
    return point.x >= box.x && point.x <= box.x + box.width
      && point.y >= box.y && point.y <= box.y + box.height
  }

  private modelScreenBox(): { x: number, y: number, width: number, height: number } | undefined {
    const vrm = this.vrm
    if (!vrm || !this.modelGroup)
      return undefined
    this.modelGroup.updateMatrixWorld(true)
    const box = new Box3().setFromObject(vrm.scene)
    const rect = this.element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1)
      return undefined
    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    const corner = new Vector3()
    for (let i = 0; i < 8; i++) {
      corner.set(
        i & 1
          ? box.max.x
          : box.min.x,
        i & 2
          ? box.max.y
          : box.min.y,
        i & 4
          ? box.max.z
          : box.min.z,
      )
      corner.project(this.camera)
      minX = Math.min(minX, corner.x)
      maxX = Math.max(maxX, corner.x)
      minY = Math.min(minY, corner.y)
      maxY = Math.max(maxY, corner.y)
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY))
      return undefined
    return {
      x: ((minX + 1) / 2) * rect.width,
      y: ((1 - maxY) / 2) * rect.height,
      width: ((maxX - minX) / 2) * rect.width,
      height: ((maxY - minY) / 2) * rect.height,
    }
  }

  // --------------------------------------------------------------------------- lifecycle

  setPaused(paused: boolean): void {
    this.paused = paused
    if (!paused)
      this.clock.getDelta() // drop the accumulated idle delta so the springs do not jump on resume
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    this.renderer.domElement.style.visibility = visible ? 'visible' : 'hidden'
  }

  resize(): void {
    const rect = this.element.getBoundingClientRect()
    const width = Math.max(1, Math.round(rect.width))
    const height = Math.max(1, Math.round(rect.height))
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(width, height, false)
  }

  dispose(): void {
    if (this.disposed)
      return
    this.disposed = true
    globalThis.cancelAnimationFrame(this.raf)
    this.unloadModel()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  // --------------------------------------------------------------------------- loop

  private startLoop(): void {
    const tick = () => {
      this.raf = globalThis.requestAnimationFrame(tick)
      if (this.disposed || this.paused || !this.visible)
        return
      const delta = this.clock.getDelta()
      this.frameAccumulator += delta
      if (this.frameInterval > 0 && this.frameAccumulator < this.frameInterval)
        return
      const step = this.frameAccumulator
      this.frameAccumulator = 0
      this.update(step)
      this.renderer.render(this.root, this.camera)
      if (!this.firstFrameSent && this.vrm) {
        this.firstFrameSent = true
        this.callbacks.onFirstFrame?.()
      }
    }
    this.raf = globalThis.requestAnimationFrame(tick)
  }

  private update(delta: number): void {
    const vrm = this.vrm
    if (!vrm)
      return
    this.mixer?.update(delta)
    // The mixer's finished event belongs to the action that ran out, not to the one being replaced.
    if (this.pendingFinish && !this.pendingFinish.action.isRunning()) {
      const pending = this.pendingFinish
      this.pendingFinish = undefined
      pending.resolve(true)
    }
    vrm.update(delta)
    this.updateGaze(vrm, delta)
    this.updateBlink(vrm, delta)
    this.updateEmotes(delta)
    this.updateSpeechMouth()
    vrm.expressionManager?.update()
  }

  private updateSpeechMouth(): void {
    if (this.speechMouthOpen === undefined)
      return
    const mouthOpen = Math.max(0, Math.min(1, this.speechMouthOpen))
    this.vrm?.expressionManager?.setValue('aa', mouthOpen * 0.75)
  }

  private updateEmotes(delta: number): void {
    const manager = this.vrm?.expressionManager
    if (!manager)
      return
    // The rest face (P3-D39's rule, VRM-shaped): the profile's expression is what the face returns to when no
    // transient is held — zeroing it while an emote is on top, because two blended expressions is not a face.
    if (this.restExpression) {
      manager.setValue(this.restExpression, this.emotes.size > 0
        ? 0
        : 1)
    }
    for (const [name, emote] of [...this.emotes]) {
      if (Number.isFinite(emote.remaining)) {
        emote.remaining -= delta
        if (emote.remaining <= 0)
          emote.weight = Math.max(0, emote.weight - delta * 2.5)
      }
      if (emote.weight <= 0.001) {
        manager.setValue(name, 0)
        this.emotes.delete(name)
        continue
      }
      manager.setValue(name, emote.weight)
    }
  }

  private updateBlink(vrm: VRM, delta: number): void {
    const manager = vrm.expressionManager
    if (!this.settings.autoBlink || !manager?.getExpression('blink'))
      return
    if (this.blinkPhase > 0) {
      this.blinkPhase += delta
      const half = BLINK_DURATION_S / 2
      const weight = this.blinkPhase < half
        ? this.blinkPhase / half
        : Math.max(0, 1 - (this.blinkPhase - half) / half)
      manager.setValue('blink', weight)
      if (this.blinkPhase >= BLINK_DURATION_S) {
        this.blinkPhase = 0
        this.blinkTime = BLINK_INTERVAL_MIN_S + Math.random() * (BLINK_INTERVAL_MAX_S - BLINK_INTERVAL_MIN_S)
      }
      return
    }
    this.blinkTime -= delta
    if (this.blinkTime <= 0)
      this.blinkPhase = 0.0001
  }

  private updateGaze(vrm: VRM, _delta: number): void {
    if (!vrm.lookAt || !this.metrics)
      return
    const mode = this.effectiveGaze()
    // `target` differs from `pointer` only in who moves the point: the stream stops steering it (see
    // `applyPointer`), while the head tracks the pinned projection the same way.
    if ((mode === 'pointer' || mode === 'target') && this.pointerTarget) {
      this.pointerObject = this.holder(this.pointerObject, this.pointerTarget)
      vrm.lookAt.target = this.pointerObject
      return
    }
    if (mode === 'camera') {
      this.cameraObject = this.holder(this.cameraObject, this.camera.position)
      vrm.lookAt.target = this.cameraObject
      return
    }
    // 'none': park the target one unit forward of the pivot so the face settles straight at the viewer.
    const forward = this.forwardObject ?? new Object3DCls()
    forward.position.set(this.metrics.center.x, this.metrics.center.y, this.metrics.center.z + 1)
    forward.updateMatrixWorld(true)
    this.forwardObject = forward
    vrm.lookAt.target = forward
  }
}

// --------------------------------------------------------------------------- helpers

/** Case-insensitive expression resolution against what the manager actually has (the legacy rule). */
export function resolveExpressionName(manager: VRMExpressionManager, key: string): string | undefined {
  if (manager.getExpression(key))
    return key
  const lower = key.toLowerCase()
  return Object.keys(manager.expressionMap).find(name => name.toLowerCase() === lower)
}

function findNamedNode(root: Object3D, name: string): Object3D | undefined {
  let found: Object3D | undefined
  root.traverse((object) => {
    if (!found && object.name === name)
      found = object
  })
  return found
}

/** The legacy UNLOCK pattern: morph targets no expression names become real expressions. */
function registerUnmappedExpressions(vrm: VRM): void {
  const manager = vrm.expressionManager
  if (!manager)
    return
  const existing = new Set(Object.keys(manager.expressionMap))
  vrm.scene.traverse((object: Object3D) => {
    const mesh = object as Mesh
    if (!mesh.isMesh || !mesh.morphTargetDictionary)
      return
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) {
      if (existing.has(name))
        continue
      existing.add(name)
      const expression = new VRMExpression(name)
      expression.addBind(new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index,
        weight: 1,
      }))
      manager.registerExpression(expression)
    }
  })
}

function computeMetrics(scene: Object3D): { center: Vector3, size: Vector3 } {
  const box = new Box3()
  const childBox = new Box3()
  scene.updateMatrixWorld(true)
  scene.traverse((object) => {
    const mesh = object as Mesh
    if (!mesh.isMesh || !object.visible || !mesh.geometry)
      return
    if (mesh.name.startsWith('VRMC_springBone_collider'))
      return
    if (!mesh.geometry.boundingBox)
      mesh.geometry.computeBoundingBox()
    childBox.copy(mesh.geometry.boundingBox ?? new Box3())
    childBox.applyMatrix4(mesh.matrixWorld)
    box.union(childBox)
  })
  const size = box.getSize(new Vector3())
  const center = box.getCenter(new Vector3())
  // The legacy pivot rule: aim at the head, not the centroid. The box centre plus a fifth of the height
  // approximates the neck for a standing VRM whose arms hang wide; accessories above the head pull the
  // box, so this is a compromise, like the legacy fallback branch.
  center.y = (box.max.y + box.min.y) / 2 + size.y * 0.12
  return { center, size }
}

function collectClips(gltf: GLTF): Map<string, AnimationClip> {
  const clips = new Map<string, AnimationClip>()
  for (const [index, clip] of (gltf.animations ?? []).entries()) {
    if (clip.name)
      clips.set(clip.name, clip)
    clips.set(`clip#${index}`, clip)
  }
  return clips
}

function disposeObject(root: Object3D): void {
  root.traverse((object) => {
    const mesh = object as Mesh
    if (!mesh.isMesh)
      return
    mesh.geometry?.dispose()
    const materials = mesh.material
    if (Array.isArray(materials))
      materials.forEach(material => material.dispose())
    else if (materials)
      materials.dispose()
  })
}

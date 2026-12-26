import type {
  AnimationAction,
  AnimationClip,
  AnimationMixer,
  Color,
  Object3D,
  SkinnedMesh,
  Texture,
  Mesh as ThreeMesh,
} from 'three'

import type { MMDProfileBody } from '../profile'
import type { MMDViewSettings } from '../settings'
/**
 * The MMD view: one Three.js scene, one PMX/PMD mesh, per instance (D-1).
 *
 * This class is deliberately thin: every decision worth testing lives in the pure modules it drives
 * (`paths`, `expressions`, `camera-fit`, `gaze`, `blink`, `motion`, `slots`), and what remains is WebGL/DOM
 * plumbing — renderer, helper, loader, RAF. The legacy renderer reaches the same results through a Pinia
 * singleton and window globals (`packages/stage-ui-mmd`); here, two mounts of one model never share state.
 *
 * Load and loop sequences mirror the legacy code deliberately, because every step earned its place: the
 * ZIP→blob-URL texture resolve with the basename modifier (see paths.ts NOTICE), the r184 material fix-up
 * (sRGB retag + albedo self-glow replacing MMDPhysics-era grey ambient bake), `NoToneMapping` (filmic
 * desaturates toon colors), Ammo published globally before the helper adds the mesh, and the every-frame
 * order — helper first, then AIRI's writes, because the grant solver and VMD keyframes both write bones and
 * morphs and must not get the last word (MMD.vue:427-456).
 */
import type { MorphSlot } from './slots'

import JSZip from 'jszip'

import {
  AmbientLight,
  AnimationClip as AnimationClipCtor,
  Box3,
  Clock,
  DirectionalLight,
  Euler,
  Group,
  LoadingManager,
  LoopOnce,
  LoopRepeat,
  Mesh as MeshCls,
  NoToneMapping,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three'
import { MMDAnimationHelper, MMDLoader } from 'three-stdlib'

import { computeTransform, normalizeProfileBody } from '../profile'
import { DEFAULT_VIEW_SETTINGS } from '../settings'
import { ensureAmmo } from './ammo'
import { advanceBlink, initialBlinkState } from './blink'
import { computeCameraFit, ndcHitsBounds, projectBoundsToNdc } from './camera-fit'
import { blendInfluence, expressionTargets, restTargets } from './expressions'
import { advanceSaccade, dampGaze, desiredGaze, EYE_LIMITS, gazeEuler, HEAD_LIMITS, resolveGazeBones } from './gaze'
import { clipDurationMs, clipPlayability, CROSSFADE_SECONDS, motionPlayDecision, PLACEHOLDER_CLIP_DURATION, PLACEHOLDER_CLIP_NAME } from './motion'
import { buildArchiveUrlMap, isZipBytes, pickModelPath, resolveArchiveUrl, withModelExtension } from './paths'
import { resolveSlots } from './slots'

const SPEECH_VOWEL_SLOTS: Record<string, MorphSlot> = {
  A: 'vowelA',
  I: 'vowelI',
  U: 'vowelU',
  E: 'vowelE',
  O: 'vowelO',
}

export interface MMDViewCallbacks {
  onReady?: () => void
  onFirstFrame?: () => void
  onError?: (message: string) => void
}

export type MMDViewGazeMode = 'none' | 'pointer' | 'camera' | 'target'

interface BoneDriver {
  bone: Object3D
  rest: Quaternion
}

const scratchEuler = new Euler()
const scratchQuat = new Quaternion()

function applyBoneRotation(target: BoneDriver, yaw: number, pitch: number): void {
  scratchEuler.set(pitch, yaw, 0, 'XYZ')
  scratchQuat.setFromEuler(scratchEuler)
  target.bone.quaternion.copy(target.rest).multiply(scratchQuat)
}

interface MMDColorMaterial {
  map?: Texture | null
  emissive?: Color
  emissiveMap?: Texture | null
  emissiveIntensity?: number
  color?: Color
  needsUpdate: boolean
}

export class MMDView {
  readonly renderer: WebGLRenderer
  readonly scene: Scene
  /** Profile-transform group; the mesh is attached under it. */
  readonly root: Group
  readonly camera: PerspectiveCamera

  private mesh: SkinnedMesh | undefined
  private helper: MMDAnimationHelper | undefined
  private mixer: AnimationMixer | undefined
  private loader: MMDLoader | undefined
  private blobUrls: string[] = []

  private settings: MMDViewSettings = { ...DEFAULT_VIEW_SETTINGS }
  private body: MMDProfileBody = {}
  private slotsByName = new Map<string, MorphSlot>()
  private nameBySlot = new Map<MorphSlot, string>()
  private rawMorphs = new Set<string>()

  private registry = new Map<string, AnimationClip>()
  private durations = new Map<string, number>()
  private idleAction: AnimationAction | undefined
  private currentAction: AnimationAction | undefined
  private pendingSettle = new Map<AnimationAction, (value: boolean) => void>()

  // Expression cross-fade state; targets and blending are pure (see expressions.ts).
  private transition = 1
  private blendDuration = 0.6
  private startWeights = new Map<string, number>()
  private targetWeights = new Map<string, number>()
  private resetTimer: ReturnType<typeof setTimeout> | undefined
  private restingExpression: string | undefined
  private speechMouthOpen: number | undefined
  private speechViseme: string | undefined
  private speechMouthMorph: string | undefined

  private blink = initialBlinkState()
  private gaze: { mode: MMDViewGazeMode, pointer: { x: number, y: number } | undefined, target: { x: number, y: number }, current: { x: number, y: number }, saccade: { x: number, y: number }, nextSaccadeInMs: number } = {
    mode: 'pointer',
    pointer: undefined,
    target: { x: 0, y: 0 },
    current: { x: 0, y: 0 },
    saccade: { x: 0, y: 0 },
    nextSaccadeInMs: 0,
  }

  private eyeBones: BoneDriver[] = []
  private headBone: BoneDriver | undefined

  private readonly ambient: AmbientLight
  private readonly key: DirectionalLight
  private readonly clock = new Clock()
  private readonly bounds = new Box3()
  private boundsDirty = true
  private raf = 0
  private lastFrameAt = 0
  private paused = false
  private disposed = false
  private firstFrameSent = false
  private lastLoaded: { bytes: Uint8Array, hint?: 'zip' | 'pmx' | 'pmd' } | undefined

  constructor(
    private readonly element: HTMLElement,
    private readonly callbacks: MMDViewCallbacks = {},
  ) {
    this.renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true })
    // NOTICE: `NoToneMapping` is a correctness fix, not an optimization — ACES/filmic curves desaturate the
    // flat, high-key toon shading MMD materials author (source: MMD.vue:354-359 and its comment).
    this.renderer.toneMapping = NoToneMapping
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.settings.renderScale)
    this.element.appendChild(this.renderer.domElement)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.renderer.domElement.style.display = 'block'

    this.scene = new Scene()
    this.root = new Group()
    this.scene.add(this.root)

    // Fixed rig at the legacy defaults (stores/mmd.ts:235-246: #FFFFFF ambient 1.32; warm #4a3413
    // directional 9.06 from (0,1,3) toward (0,1,0)). Light knobs join only when the render panel ships them.
    this.ambient = new AmbientLight(0xFFFFFF, 1.32)
    this.scene.add(this.ambient)
    this.key = new DirectionalLight(0x4A3413, 9.06)
    this.key.position.set(0, 1, 3)
    this.key.target.position.set(0, 1, 0)
    this.scene.add(this.key)
    this.scene.add(this.key.target)

    this.camera = new PerspectiveCamera(DEFAULT_VIEW_SETTINGS.cameraFov, 1, 0.05, 2000)
    this.camera.position.set(0, 1, 3)

    this.resize()
    this.tick = this.tick.bind(this)
    this.raf = requestAnimationFrame(this.tick)
  }

  // --------------------------------------------------------------------------- lifecycle

  /** Load one archive (or bare model file) from bytes; a re-Load releases the previous model first. */
  async load(bytes: Uint8Array, hint?: 'zip' | 'pmx' | 'pmd'): Promise<void> {
    this.lastLoaded = { bytes, hint }
    this.releaseModel()

    const urls = new Map<string, string>()
    let modelBlobUrl = ''
    let modelFormat: 'pmx' | 'pmd' = hint === 'pmd'
      ? 'pmd'
      : 'pmx'

    if (isZipBytes(bytes)) {
      const zip = await JSZip.loadAsync(bytes)
      const entries = Object.keys(zip.files).filter(path => !zip.files[path].dir)
      const picked = pickModelPath(entries)
      if (!picked)
        throw new Error('The stored archive carries no .pmx/.pmd model file')
      modelFormat = picked.format
      for (const path of entries) {
        const content = await zip.files[path].async('uint8array')
        const url = URL.createObjectURL(new Blob([content as BlobPart]))
        this.blobUrls.push(url)
        urls.set(path, url)
        if (path === picked.modelPath)
          modelBlobUrl = url
      }
    }
    else {
      modelFormat = hint === 'pmd'
        ? 'pmd'
        : 'pmx'
      modelBlobUrl = URL.createObjectURL(new Blob([bytes as BlobPart]))
      this.blobUrls.push(modelBlobUrl)
    }
    const urlMap = buildArchiveUrlMap([...urls].map(([path, url]) => ({ path, url })))

    const manager = new LoadingManager()
    manager.setURLModifier(requested => resolveArchiveUrl(requested, modelBlobUrl, modelFormat, urlMap))
    this.loader = new MMDLoader(manager)

    const mesh = await new Promise<SkinnedMesh>((resolve, reject) => {
      this.loader!.load(
        withModelExtension(modelBlobUrl, modelFormat),
        object => resolve(object as SkinnedMesh),
        undefined,
        reject,
      )
    })

    // Accessory meshes keep stale bounds and pop at the frame edge; draw them always (VRM precedent).
    mesh.frustumCulled = false
    this.fixMaterials(mesh)
    this.root.add(mesh)
    this.mesh = mesh

    this.rawMorphs = new Set(Object.keys(mesh.morphTargetDictionary ?? {}))
    this.indexSlots()
    this.bindGazeBones(mesh)

    // Physics cannot be attached after the fact, so the Ammo world is ready before the helper adds the mesh;
    // three-stdlib reads Ammo from the global (see ammo.ts NOTICE).
    await ensureAmmo()
    const helper = new MMDAnimationHelper({ afterglow: 2.0, resetPhysicsOnLoop: false })
    // NOTICE: resetPhysicsOnLoop stays false — a reset() every loop snaps rigid bodies back to the bind pose,
    // visibly flinging hair and skirts (animation-manager.ts:41-47).
    // The track-less placeholder keeps a mixer alive for action playback; a zero-duration clip would fire
    // `loop` every frame (animation-manager.ts:87-91).
    const placeholder = new AnimationClipCtor(PLACEHOLDER_CLIP_NAME, PLACEHOLDER_CLIP_DURATION, [])
    helper.add(mesh, { animation: placeholder, physics: true })
    helper.enable('physics', this.settings.physicsEnabled)
    helper.enable('ik', this.settings.ikEnabled)
    helper.enable('grant', this.settings.grantEnabled)
    this.helper = helper
    this.mixer = helper.objects.get(mesh)?.mixer
    this.setGravity(this.settings.physicsGravity)

    this.applyProfile(this.body)
    this.frameCamera()
    this.callbacks.onReady?.()
  }

  /** Re-load the bytes the last `load` received (a settings rebuild needs none of that; an error recovery does). */
  async reload(): Promise<void> {
    if (!this.lastLoaded)
      return
    await this.load(this.lastLoaded.bytes, this.lastLoaded.hint)
  }

  setPaused(paused: boolean): void {
    this.paused = paused
  }

  dispose(): void {
    if (this.disposed)
      return
    this.disposed = true
    cancelAnimationFrame(this.raf)
    clearTimeout(this.resetTimer)
    this.releaseModel()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }

  // --------------------------------------------------------------------------- materials

  /**
   * Correct MMD materials for three r184 and give them the anime glow — legacy `fixupMMDMaterials` with one
   * difference: the glow amount is the live `settings.albedoGlow` knob.
   *
   * Color maps are retagged sRGB (the format predates the colorSpace migration and decodes them linear);
   * data maps (normal/gradient/sphere) stay linear. MMDLoader bakes a flat grey emissive that washes the
   * model out — replaced by the material's own color at glow intensity, so skin glows skin-colored
   * (`utils/mmd-loader.ts:74-133`).
   */
  private fixMaterials(mesh: ThreeMesh | SkinnedMesh): void {
    const glow = this.settings.albedoGlow
    mesh.traverse((object) => {
      if (!(object instanceof MeshCls))
        return
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material]
      for (const material of materials) {
        const mapped = material as MMDColorMaterial
        if (mapped.map)
          mapped.map.colorSpace = SRGBColorSpace
        if (mapped.emissive) {
          if (mapped.map && mapped.color) {
            mapped.emissiveMap = mapped.map
            mapped.emissive.copy(mapped.color)
          }
          else {
            mapped.emissiveMap = null
            mapped.emissive.setScalar(0)
          }
          if (typeof mapped.emissiveIntensity === 'number')
            mapped.emissiveIntensity = glow
        }
        if (mapped.emissiveMap)
          mapped.emissiveMap.colorSpace = SRGBColorSpace
        material.needsUpdate = true
      }
    })
  }

  setAlbedoGlow(value: number): void {
    this.settings = { ...this.settings, albedoGlow: value }
    if (this.mesh)
      this.fixMaterials(this.mesh)
  }

  // --------------------------------------------------------------------------- settings

  applySettings(next: MMDViewSettings): void {
    const previous = this.settings
    this.settings = next
    if (next.cameraFov !== previous.cameraFov) {
      this.camera.fov = next.cameraFov
      this.camera.updateProjectionMatrix()
      this.frameCamera()
    }
    if (next.renderScale !== previous.renderScale) {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * next.renderScale)
      this.resize()
    }
    if (next.albedoGlow !== previous.albedoGlow && this.mesh)
      this.fixMaterials(this.mesh)
    if (this.helper) {
      if (next.physicsEnabled !== previous.physicsEnabled)
        this.helper.enable('physics', next.physicsEnabled)
      if (next.ikEnabled !== previous.ikEnabled)
        this.helper.enable('ik', next.ikEnabled)
      if (next.grantEnabled !== previous.grantEnabled)
        this.helper.enable('grant', next.grantEnabled)
      if (next.physicsGravity !== previous.physicsGravity)
        this.setGravity(next.physicsGravity)
    }
  }

  private setGravity(magnitude: number): void {
    const physics = this.mesh
      ? this.helper?.objects.get(this.mesh)?.physics
      : undefined
    physics?.setGravity?.(new Vector3(0, -magnitude, 0))
  }

  // --------------------------------------------------------------------------- profile

  applyProfile(body: unknown): void {
    this.body = normalizeProfileBody(body)
    const transform = computeTransform(this.body)
    this.root.scale.setScalar(transform.scale)
    this.root.position.set(transform.offsetX, transform.offsetY, 0)
    this.root.rotation.set(0, transform.rotationY, 0)
    this.indexSlots()
    this.applyMaterialOpacity()
    this.restingExpression = this.body.expression
    this.boundsDirty = true
    this.frameCamera()
    if (this.body.idleMotion)
      this.setIdleMotion(this.body.idleMotion)
  }

  private applyMaterialOpacity(): void {
    if (!this.mesh)
      return
    const overrides = this.body.materialOpacity ?? {}
    this.mesh.traverse((object) => {
      if (!(object instanceof MeshCls))
        return
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material]
      for (const material of materials) {
        // NOTICE: cache the authored `transparent` once: restoring opacity to 1 must not force-disable
        // transparency on a material the rig authored as such (MMD.vue:333-350).
        const cached = material.userData.__origTransparent as boolean | undefined
        const original = typeof cached === 'boolean'
          ? cached
          : (material.userData.__origTransparent = material.transparent ?? false)
        const opacity = overrides[material.name] ?? 1
        material.opacity = opacity
        material.transparent = original || opacity < 1
        material.needsUpdate = true
      }
    })
  }

  // --------------------------------------------------------------------------- morphs / expression

  private indexSlots(): void {
    this.slotsByName.clear()
    this.nameBySlot.clear()
    for (const { slot, name } of resolveSlots(this.rawMorphs, this.body.morphOverrides ?? {})) {
      this.slotsByName.set(name, slot)
      this.nameBySlot.set(slot, name)
    }
  }

  private influence(name: string): number {
    const index = this.mesh?.morphTargetDictionary?.[name]
    const influences = this.mesh?.morphTargetInfluences
    return index === undefined || !influences
      ? 0
      : influences[index] ?? 0
  }

  private setInfluence(name: string, weight: number): void {
    const index = this.mesh?.morphTargetDictionary?.[name]
    const influences = this.mesh?.morphTargetInfluences
    // Read the array live every frame: three may re-assign it during updateMorphTargets, and a cached
    // reference would write to a detached array (legacy morph.ts:85-90 NOTICE).
    if (index === undefined || !influences)
      return
    influences[index] = weight
  }

  /**
   * Cue one expression: emotion name, resolved slot, or raw morph (see expressions.ts for the precedence).
   * Returns false when the model cannot draw it — the cue layer turns that into `unknown-key`.
   */
  emote(key: string, options: { intensity?: number, holdMs?: number } = {}): boolean {
    const resolved = expressionTargets(key, {
      nameBySlot: this.nameBySlot,
      rawMorphs: this.rawMorphs,
      intensity: options.intensity,
    })
    if (!resolved)
      return false
    this.beginTransition(resolved.duration, resolved.weights)
    this.scheduleReset(options.holdMs)
    return true
  }

  /** Return to the profile's resting face; clears any scheduled reset. */
  rest(): void {
    clearTimeout(this.resetTimer)
    this.resetTimer = undefined
    this.beginTransition(0.4, restTargets(this.restingExpression, { nameBySlot: this.nameBySlot, rawMorphs: this.rawMorphs }))
  }

  private beginTransition(duration: number, targets: Map<string, number>): void {
    this.startWeights.clear()
    for (const name of targets.keys())
      this.startWeights.set(name, this.influence(name))
    this.targetWeights = targets
    this.blendDuration = Math.max(0.05, duration)
    this.transition = 0
  }

  private scheduleReset(holdMs?: number): void {
    clearTimeout(this.resetTimer)
    this.resetTimer = undefined
    if (holdMs === undefined)
      return
    this.resetTimer = setTimeout(() => {
      this.resetTimer = undefined
      this.rest()
    }, Math.max(120, holdMs))
  }

  private updateExpression(delta: number): void {
    if (this.transition >= 1)
      return
    this.transition = Math.min(1, this.transition + delta / this.blendDuration)
    for (const [name, target] of this.targetWeights)
      this.setInfluence(name, blendInfluence(this.startWeights.get(name) ?? 0, target, this.transition))
  }

  /** Apply an observed speech frame's mouth shape; never a cue. */
  setSpeechMouthOpen(value: number | undefined, viseme?: string): void {
    this.speechMouthOpen = value
    this.speechViseme = viseme
  }

  private updateSpeechMouth(): void {
    if (this.speechMouthOpen === undefined)
      return
    const slot = (this.speechViseme && SPEECH_VOWEL_SLOTS[this.speechViseme.toUpperCase()]) || 'vowelA'
    const name = this.nameBySlot.get(slot) ?? this.nameBySlot.get('vowelA')
    if (this.speechMouthMorph && this.speechMouthMorph !== name)
      this.setInfluence(this.speechMouthMorph, 0)
    this.speechMouthMorph = name
    if (!name)
      return
    const mouthOpen = Math.max(0, Math.min(1, this.speechMouthOpen))
    this.setInfluence(name, mouthOpen * 0.7)
  }

  // --------------------------------------------------------------------------- motions

  /** Register a VMD from bytes; rejects with a readable reason when the file is not a model motion. */
  async addMotion(name: string, vmdBytes: Uint8Array): Promise<{ durationMs: number }> {
    if (!this.loader || !this.mesh)
      throw new Error('A motion needs a loaded mesh first')
    const url = URL.createObjectURL(new Blob([vmdBytes as BlobPart]))
    try {
      const clip = await new Promise<AnimationClip>((resolve, reject) => {
        this.loader!.loadAnimation(url, this.mesh!, result => resolve(result as AnimationClip), undefined, reject)
      })
      const check = clipPlayability(clip)
      if (!check.playable)
        throw new Error(check.reason)
      clip.name = name
      this.registry.set(name, clip)
      const durationMs = clipDurationMs(clip)
      this.durations.set(name, durationMs)
      return { durationMs }
    }
    finally {
      URL.revokeObjectURL(url)
    }
  }

  removeMotion(name: string): void {
    this.registry.delete(name)
    this.durations.delete(name)
  }

  motionNames(): string[] {
    return [
      ...this.registry.keys(),
    ]
  }

  motionDurationMs(name: string): number | undefined {
    return this.durations.get(name)
  }

  /**
   * Play a registered motion. `handled` is false when the name is unknown (the cue layer answers
   * `unknown-key`); `finished` resolves true on natural completion of a one-shot, false when replaced or
   * released — looping motions never complete on their own, matching the legacy no-echo behavior.
   */
  playMotion(name: string, repeat: boolean): { handled: boolean, finished: Promise<boolean> } {
    const decision = motionPlayDecision(this.registry.has(name), repeat)
    if (!decision.registered || !this.mixer) {
      return {
        handled: false,
        finished: Promise.resolve(false),
      }
    }

    const clip = this.registry.get(name)!
    const action = this.mixer.clipAction(clip)
    this.settleReplaced(action)
    action.reset()
    action.setLoop(repeat ? LoopRepeat : LoopOnce, repeat ? Infinity : 1)
    action.clampWhenFinished = !repeat
    action.setEffectiveWeight(1)
    action.fadeIn(CROSSFADE_SECONDS).play()
    this.currentAction = action

    if (!decision.reportsFinish) {
      // Looping (or the mixer-less edge the decision covers): no completion is ever reported.
      return {
        handled: true,
        finished: Promise.resolve(false),
      }
    }
    const finished = new Promise<boolean>((resolve) => {
      this.pendingSettle.set(action, resolve)
    })
    const mixer = this.mixer
    const handler = (event: { action?: AnimationAction }) => {
      if (event.action !== action)
        return
      mixer.removeEventListener('finished', handler)
      // The promise's resolver lives in `pendingSettle` for the whole flight (a replacement settles it false),
      // so the completion path settles through the map rather than a captured `resolve`.
      const settle = this.pendingSettle.get(action)
      this.pendingSettle.delete(action)
      settle?.(true)
      // One-shots revert to idle on completion (animation-manager.ts:62-73).
      this.playIdleInternal()
    }
    mixer.addEventListener('finished', handler)
    return { handled: true, finished }
  }

  stopMotion(): void {
    this.settleAll(false)
    this.playIdleInternal()
  }

  /** Make a registered motion the persistent looping base (the profile idle; animation-manager.ts:210-234). */
  setIdleMotion(name: string): boolean {
    const clip = this.registry.get(name)
    if (!clip || !this.mixer)
      return false
    const action = this.mixer.clipAction(clip)
    action.reset()
    action.setLoop(LoopRepeat, Infinity)
    action.clampWhenFinished = false
    action.setEffectiveWeight(1)
    action.fadeIn(CROSSFADE_SECONDS).play()
    const previous = this.idleAction
    this.idleAction = action
    if (this.currentAction && this.currentAction !== action)
      this.settleReplaced(action)
    else if (previous && previous !== action)
      previous.fadeOut(CROSSFADE_SECONDS)
    this.currentAction = action
    return true
  }

  /** Fade the replaced action out and resolve its pending finish as false. */
  private settleReplaced(incoming: AnimationAction): void {
    const previous = this.currentAction
    if (!previous || previous === incoming)
      return
    previous.fadeOut(CROSSFADE_SECONDS)
    const settle = this.pendingSettle.get(previous)
    if (settle) {
      this.pendingSettle.delete(previous)
      settle(false)
    }
  }

  private settleAll(value: boolean): void {
    for (const settle of this.pendingSettle.values())
      settle(value)
    this.pendingSettle.clear()
  }

  private playIdleInternal(): void {
    if (!this.mixer)
      return
    if (!this.idleAction) {
      // No idle registered (placeholder only): fade the current motion out so bones relax to rest rather
      // than clamp on the last frame (animation-manager.ts:124-130).
      this.currentAction?.fadeOut(CROSSFADE_SECONDS)
      this.currentAction = undefined
      return
    }
    if (this.currentAction && this.currentAction !== this.idleAction)
      this.currentAction.fadeOut(CROSSFADE_SECONDS)
    // Restore LoopRepeat: a one-shot may have reused the same action with LoopOnce.
    this.idleAction.reset().setLoop(LoopRepeat, Infinity).setEffectiveWeight(1).fadeIn(CROSSFADE_SECONDS).play()
    this.currentAction = this.idleAction
  }

  // --------------------------------------------------------------------------- gaze

  private bindGazeBones(mesh: SkinnedMesh): void {
    const byName = new Map(mesh.skeleton.bones.map(bone => [bone.name, bone]))
    const resolved = resolveGazeBones(byName.keys())
    this.eyeBones = resolved.eyes.flatMap((name) => {
      const bone = byName.get(name)
      return bone
        ? [
            {
              bone,
              rest: bone.quaternion.clone(),
            },
          ]
        : []
    })
    // Rotating 両目 after the helper is too late — the grant solver already ran inside helper.update(); the
    // eye bones themselves are what the eyeballs are skinned to (legacy gaze.ts:47-58).
    const head = resolved.head
      ? byName.get(resolved.head)
      : undefined
    this.headBone = head
      ? {
          bone: head,
          rest: head.quaternion.clone(),
        }
      : undefined
  }

  /**
   * Point the gaze. `pointer` follows the host stream, `camera` looks dead ahead, `target` aims at a
   * normalized point, `none` releases. False when the rig has no eye bones (cue: `unsupported-cue`).
   */
  setGaze(mode: MMDViewGazeMode, point?: { x: number, y: number }): boolean {
    if (this.eyeBones.length === 0 && mode !== 'none')
      return false
    this.gaze.mode = mode
    if (mode === 'target' && point)
      this.gaze.target = point
    return true
  }

  /** The host's normalized pointer stream ([-1,1] both axes); consumed only in `pointer` mode. */
  setPointer(offset: { x: number, y: number } | undefined): void {
    this.gaze.pointer = offset
  }

  applyPointer(point: { x: number, y: number }): void {
    this.setPointer(point)
  }

  releasePointer(): void {
    this.setPointer(undefined)
  }

  /** Hand gaze control back to the pointer stream (the reset(GAZE) verb). */
  clearGazeOverride(): void {
    this.gaze.mode = 'pointer'
    this.gaze.target = { x: 0, y: 0 }
  }

  private updateGaze(delta: number): void {
    if (this.eyeBones.length === 0)
      return
    if (this.gaze.mode === 'pointer' && !this.settings.mouseTracking) {
      const step = advanceSaccade(this.gaze.saccade, this.gaze.nextSaccadeInMs, delta * 1000)
      this.gaze.saccade = step.saccade
      this.gaze.nextSaccadeInMs = step.nextInMs
    }
    const wanted = desiredGaze({
      mode: this.gaze.mode,
      pointer: this.gaze.pointer,
      target: this.gaze.target,
      mouseTracking: this.settings.mouseTracking,
      saccade: this.gaze.saccade,
    })
    this.gaze.current = dampGaze(this.gaze.current, wanted, delta)
    const eyes = gazeEuler(this.gaze.current, EYE_LIMITS)
    for (const eye of this.eyeBones)
      applyBoneRotation(eye, eyes.yaw, eyes.pitch)
    if (this.headBone) {
      const head = gazeEuler(this.gaze.current, HEAD_LIMITS)
      applyBoneRotation(this.headBone, head.yaw, head.pitch)
    }
  }

  // --------------------------------------------------------------------------- frame

  resize(): void {
    const width = this.element.clientWidth || 1
    const height = this.element.clientHeight || 1
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.frameCamera()
  }

  /** Fit the whole model, both axes, ×1.2 margin (camera-fit.ts ports the legacy rule; bounds include the profile transform). */
  private frameCamera(): void {
    if (!this.mesh)
      return
    if (this.boundsDirty) {
      this.root.updateMatrixWorld(true)
      this.bounds.setFromObject(this.root)
      this.boundsDirty = false
    }
    if (this.bounds.isEmpty())
      return
    const size = this.bounds.getSize(new Vector3())
    const center = this.bounds.getCenter(new Vector3())
    const fit = computeCameraFit({
      size,
      center,
      fovDeg: this.camera.fov,
      aspect: this.camera.aspect,
    })
    this.camera.position.set(fit.x, fit.y, fit.z)
    this.camera.near = fit.near
    this.camera.far = fit.far
    this.camera.lookAt(center)
    this.camera.updateProjectionMatrix()
  }

  private tick(): void {
    if (this.disposed)
      return
    this.raf = requestAnimationFrame(this.tick)
    if (this.paused || this.hidden || document.hidden)
      return

    const now = performance.now()
    if (this.settings.maxFps > 0 && now - this.lastFrameAt < 1000 / this.settings.maxFps)
      return
    this.lastFrameAt = now

    const delta = Math.min(this.clock.getDelta(), 0.1)
    // Order matters: AIRI writes morphs, blink and gaze AFTER the helper stepped animation/IK/grant/physics,
    // so they win over VMD keyframes and grant pulls (legacy loop, MMD.vue:427-456).
    this.helper?.update(delta)
    this.updateExpression(delta)
    this.updateSpeechMouth()
    this.updateBlink(delta)
    this.updateGaze(delta)
    this.renderer.render(this.scene, this.camera)
    if (!this.firstFrameSent) {
      this.firstFrameSent = true
      this.callbacks.onFirstFrame?.()
    }
  }

  private updateBlink(delta: number): void {
    const blinkName = this.nameBySlot.get('blink')
    if (!blinkName)
      return
    const step = advanceBlink(this.blink, delta, this.settings.autoBlink)
    this.blink = step.state
    // Written after the expression update and after helper.update: a VMD keyframe on まばたき must not
    // out-shout the automatic blink, and disabling auto-blink relaxes to 0 on the same frame.
    this.setInfluence(blinkName, step.weight)
  }

  // --------------------------------------------------------------------------- queries / capture

  describeExpressions(): { rawMorphs: string[], slots: Array<{ slot: string, name: string }> } {
    return {
      rawMorphs: [...this.rawMorphs],
      slots: [
        ...this.nameBySlot.entries(),
      ].map(([slot, name]) => ({ slot, name })),
    }
  }

  listMaterials(): Array<{ name: string, opacity: number }> {
    const seen = new Map<string, number>()
    this.mesh?.traverse((object) => {
      if (!(object instanceof MeshCls))
        return
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material]
      for (const material of materials)
        seen.set(material.name || '(unnamed)', material.opacity)
    })
    return [
      ...seen.entries(),
    ].map(([name, opacity]) => ({ name, opacity }))
  }

  boneNames(): string[] {
    return this.mesh
      ? this.mesh.skeleton.bones.map(bone => bone.name)
      : []
  }

  hasEyeBones(): boolean {
    return this.eyeBones.length > 0
  }

  capture(): { dataUrl: string, width: number, height: number } | null {
    // preserveDrawingBuffer (constructor) is what makes this legal without a re-render
    // (https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toDataURL).
    try {
      const canvas = this.renderer.domElement
      return {
        dataUrl: canvas.toDataURL('image/png'),
        width: canvas.width,
        height: canvas.height,
      }
    }
    catch {
      return null
    }
  }

  /** Hidden renderers keep their state and skip the draw; the mount decides visibility, the view honors it. */
  setVisible(visible: boolean): void {
    this.hidden = !visible
    this.renderer.domElement.style.visibility = visible ? 'visible' : 'hidden'
  }

  private hidden = false

  /** Normalized-viewport bbox test against the projected model bounds (occupiesPoint, cheap twin of a raycast). */
  occupiesPoint(point: { x: number, y: number }): boolean {
    if (!this.mesh || this.bounds.isEmpty())
      return false
    const v = new Vector3()
    const projected = projectBoundsToNdc(
      p => v.set(p.x, p.y, p.z).project(this.camera),
      this.bounds.min,
      this.bounds.max,
    )
    return projected !== undefined && ndcHitsBounds(point, projected)
  }

  state(): { loaded: boolean, motionNames: string[], slotNames: string[] } {
    return {
      loaded: this.mesh !== undefined,
      motionNames: this.motionNames(),
      slotNames: [
        ...this.nameBySlot.keys(),
      ],
    }
  }

  private releaseModel(): void {
    clearTimeout(this.resetTimer)
    this.resetTimer = undefined
    this.settleAll(false)
    if (this.helper && this.mesh) {
      try {
        this.helper.remove(this.mesh)
      }
      catch {
        // A helper that never got the mesh (load failed mid-way) has nothing to remove.
      }
    }
    this.helper = undefined
    this.mixer = undefined
    this.idleAction = undefined
    this.currentAction = undefined
    if (this.mesh) {
      this.root.remove(this.mesh)
      disposeObject(this.mesh)
      this.mesh = undefined
    }
    for (const url of this.blobUrls) {
      try {
        URL.revokeObjectURL(url)
      }
      catch {}
    }
    this.blobUrls = []
    this.registry.clear()
    this.durations.clear()
    this.slotsByName.clear()
    this.nameBySlot.clear()
    this.rawMorphs = new Set()
    this.eyeBones = []
    this.headBone = undefined
    this.blink = initialBlinkState()
    this.firstFrameSent = false
    this.bounds.makeEmpty()
    this.boundsDirty = true
  }
}

function disposeObject(root: Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof MeshCls))
      return
    object.geometry?.dispose()
    const materials = object.material
    if (Array.isArray(materials))
      materials.forEach(material => material.dispose())
    else if (materials)
      materials.dispose()
  })
}

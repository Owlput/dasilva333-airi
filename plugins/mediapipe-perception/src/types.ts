import type { FilesetResolver } from '@mediapipe/tasks-vision'
import type { PoseFaceObservation, PoseHandObservation, PoseLandmark, PoseObservation } from '@proj-airi/inference-sdk/provider-contract'

export type VisionTaskModule = typeof import('@mediapipe/tasks-vision')

// Indirect export from @mediapipe/tasks-vision
export type VisionTaskWasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>

export type Landmark2D = PoseLandmark
export type Landmark3D = PoseLandmark
export type PoseState = PoseObservation
export type HandState = PoseHandObservation
export type FaceState = PoseFaceObservation

export interface PerceptionPartial {
  pose?: PoseState
  hands?: HandState[]
  face?: FaceState
}

export type MocapJob = 'pose' | 'hands' | 'face'

export interface MocapConfig {
  enabled: Record<MocapJob, boolean>
  hz: Record<MocapJob, number>
  maxPeople: 1
}

export interface FrameSource {
  getFrame: () => TexImageSource
}

export interface MocapBackend {
  init: (config: MocapConfig) => Promise<void>
  isBusy: () => boolean
  run: (frame: TexImageSource, jobs: MocapJob[], nowMs: number) => Promise<PerceptionPartial>
  close?: () => void
}

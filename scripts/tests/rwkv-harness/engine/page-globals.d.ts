import type { RenderOutcome, RenderSpec } from './canvas-renderer'
import type { MakeStateResult, RwkvGenerationResult, StateDeltaMeasurement } from './rwkv-session'

export interface RwkvMakeStateInput {
  name: string
  texts: string[]
  appendTo?: string
}

export interface RwkvBootResult {
  ok: boolean
  error?: string
  numTensors: number
  numEmb: number
  numVocab: number
  stateLen: number
}

declare global {
  interface Window {
    __renderReady?: boolean
    __RWkvNextRender: RenderSpec
    __renderSketch?: (spec: RenderSpec) => Promise<RenderOutcome>
    __RWkvBootResult?: RwkvBootResult
    __RWkvNextGen: object
    __rwkvGenerate?: (options: object) => Promise<RwkvGenerationResult>
    __rwkvGenerateRaw?: (options: object) => Promise<RwkvGenerationResult>
    __rwkvGenerateCode?: (options: object) => Promise<RwkvGenerationResult>
    __RWkvNextMakeState: RwkvMakeStateInput
    __rwkvMakeState?: (spec: RwkvMakeStateInput) => Promise<MakeStateResult>
    __rwkvResetState?: () => void
    __RWkvNextTurns: string[]
    __rwkvStateDelta?: (turns: string[]) => Promise<StateDeltaMeasurement[]>
  }
}

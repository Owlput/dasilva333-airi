/**
 * Structural shapes for data read from Live2D manifests/expressions and for the
 * Cubism core model fields that pixi-live2d-display's public typings omit.
 *
 * These are deliberately narrow: they describe the fields this package consumes
 * instead of falling back to `any` at the parser boundary.
 */

export interface Live2DExpressionParameter {
  Id?: string
  id?: string
  Value?: number
  value?: number
  Blend?: string
  blend?: string
}

export interface Live2DExpressionData {
  Type?: string
  type?: string
  Parameters?: Live2DExpressionParameter[]
  parameters?: Live2DExpressionParameter[]
}

export interface Live2DExpressionFile {
  name: string
  fileName: string
  data: Live2DExpressionData
}

export interface Live2DParameterInfo {
  Id?: string
  id?: string
  Name?: string
  name?: string
  GroupId?: string
  groupId?: string
}

export interface Live2DParameterGroup {
  Id?: string
  id?: string
  Name?: string
  name?: string
}

export interface Live2DCdiData {
  Parameters?: Live2DParameterInfo[]
  parameters?: Live2DParameterInfo[]
  ParameterGroups?: Live2DParameterGroup[]
  parameterGroups?: Live2DParameterGroup[]
}

export interface Live2DFileReferenceExpression {
  Name?: string
  name?: string
  File?: string
  file?: string
}

export interface Live2DFileReferences {
  Expressions?: Array<Live2DFileReferenceExpression | string>
  expressions?: Array<Live2DFileReferenceExpression | string>
  DisplayInfo?: string
  Cdi?: string
}

export interface Live2DRawModelJson {
  FileReferences?: Live2DFileReferences
  fileReferences?: Live2DFileReferences
}

export interface Live2DModelSettingsData {
  json?: Live2DRawModelJson
  _cdiData?: Live2DCdiData | null
  _expFiles?: Live2DExpressionFile[]
}

/** Drawable buffers the renderer exposes beyond the public Cubism typings. */
export interface Live2DDrawables {
  multiplyColors?: Float32Array
  screenColors?: Float32Array
  opacities?: Float32Array
}

/**
 * The subset of `Cubism4InternalModel['coreModel']` used by the renderer, plus the
 * underscore-prefixed parameter arrays the runtime keeps in sync for debugging.
 */
export interface Live2DCoreModel {
  getParameterCount: () => number
  getParameterId?: (index: number) => string
  getParameterDefaultValue: (index: number) => number
  getParameterValueByIndex: (index: number) => number
  getParameterValueById: (id: string) => number
  setParameterValueByIndex: (index: number, value: number, weight?: number) => void
  setParameterValueById: (id: string, value: number, weight?: number) => void
  saveParameters: () => void
  getDrawableIndex: (id: string) => number
  getModel: () => { drawables: Live2DDrawables }
}

/**
 * Underscore-prefixed CubismModel fields are private in the shipped typings but
 * present at runtime. Keep their access behind this one boundary instead of
 * widening `Live2DCoreModel` (a class with private members is not structurally
 * assignable to an interface that redeclares them).
 */
export interface Live2DCoreModelInternals {
  _parameterIds?: string[]
  _parameterValues?: ArrayLike<number>
  _model?: { _parameterIds?: string[] }
}

export function getLive2DCoreModelInternals(coreModel: object): Live2DCoreModelInternals {
  return coreModel as Live2DCoreModelInternals
}

/** Read a thrown value's message without assuming it is an Error instance. */
export function getUnknownErrorMessage(cause: unknown): string {
  if (typeof cause === 'object' && cause !== null && 'message' in cause)
    return String(cause.message)
  return String(cause)
}

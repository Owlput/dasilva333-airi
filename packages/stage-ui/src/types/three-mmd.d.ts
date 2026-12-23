declare module '@moeru/three-mmd' {
  export type MMD = unknown
  export const buildAnimation: unknown
  export const VMDLoader: unknown
  export class MMDLoader {
    constructor(paths: string[], manager?: unknown)
    loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<unknown>
  }
}

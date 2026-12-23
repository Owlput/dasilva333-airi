declare module '@moeru/three-mmd' {
  export type MMD = unknown
  export const buildAnimation: unknown
  export const VMDLoader: unknown
  export class MMDLoader {
    constructor(manager?: unknown)
    load(
      url: string,
      onLoad: (mmd: unknown) => void,
      onProgress?: (event: ProgressEvent) => void,
      onError?: (event: ErrorEvent) => void
    ): void
    loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<unknown>
  }
}

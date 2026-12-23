// NOTICE: Workaround for tsdown build chunk hash mismatch in node_modules/@moeru/three-mmd.
// Since the package builds with randomized/hashed declaration filename (e.g. index-DzUC1QSk.d.ts)
// and lacks a stable index.d.ts, we provide fallback type definitions to avoid compile errors.
declare module '@moeru/three-mmd' {
  export type MMD = unknown
  export const buildAnimation: unknown
  export class VMDLoader {
    constructor(manager?: unknown)
    load(url: string, onLoad: (object: unknown) => void, onProgress?: unknown, onError?: unknown): void
    loadAsync(url: string, onProgress?: unknown): Promise<unknown>
  }
  export class MMDLoader {
    constructor(plugins?: unknown, manager?: unknown)
    load(url: string, onLoad: (mmd: unknown) => void, onProgress?: unknown, onError?: unknown): void
    loadAsync(url: string, onProgress?: unknown): Promise<unknown>
    loadAnimation(url: string, object: unknown, onLoad: (animation: unknown) => void, onProgress?: unknown, onError?: unknown): void
    loadAnimationAsync(url: string, object: unknown, onProgress?: unknown): Promise<unknown>
  }
}

/**
 * Runtime plugins are served from Electron's airi-plugin:// scheme in dev, while
 * the window itself is http://localhost. Chromium refuses to construct a Worker
 * from that cross-origin URL even though the scheme allows CORS fetches.
 *
 * A same-origin blob wrapper can import the real module URL instead. The
 * imported module keeps its airi-plugin:// import.meta.url, so its relative
 * wasm/chunk URLs continue to resolve against the plugin bundle.
 */

const ADAPTER_MARKER = Symbol.for('airi.runtime-worker.airi-plugin-adapter')

export function createRuntimeWorkerImportScript(url: string): string {
  return `import ${JSON.stringify(url)};`
}

export function isAiriPluginModuleWorker(url: string, options?: WorkerOptions): boolean {
  return options?.type === 'module' && url.startsWith('airi-plugin://')
}

export function installAiriPluginWorkerAdapter(): void {
  if (Reflect.get(globalThis, ADAPTER_MARKER))
    return
  Reflect.set(globalThis, ADAPTER_MARKER, true)

  const NativeWorker = globalThis.Worker
  globalThis.Worker = class extends NativeWorker {
    constructor(scriptURL: string | URL, options?: WorkerOptions) {
      const url = String(scriptURL)
      let blobUrl: string | undefined
      let nextURL: string | URL = scriptURL

      if (isAiriPluginModuleWorker(url, options)) {
        blobUrl = URL.createObjectURL(new Blob(
          [createRuntimeWorkerImportScript(url)],
          { type: 'text/javascript' },
        ))
        nextURL = blobUrl
      }

      super(nextURL, options)

      if (blobUrl) {
        // The worker fetches its wrapper script asynchronously; keep the blob
        // alive long enough for that fetch to complete.
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
      }
    }
  }
}

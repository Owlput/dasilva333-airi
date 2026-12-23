interface SpineSkeletonDataConverterFileSystem {
  writeFile: (path: string, data: Uint8Array) => void
  readFile: (path: string) => Uint8Array
  unlink: (path: string) => void
}

interface SpineSkeletonDataConverterModule {
  FS: SpineSkeletonDataConverterFileSystem
  callMain: (args: string[]) => void
}

interface SpineSkeletonDataConverterOptions {
  locateFile?: (path: string, scriptDirectory: string) => string
}

declare function initModule(options?: SpineSkeletonDataConverterOptions): Promise<SpineSkeletonDataConverterModule>

export default initModule

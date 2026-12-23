import type { ElectronWindow } from '@proj-airi/stage-shared'

interface ElectronShellApi {
  openExternal: (url: string) => Promise<void>
}

interface AiriElectronWindow extends ElectronWindow {
  electron: ElectronWindow['electron'] & {
    shell?: ElectronShellApi
  }
}

declare global {
  interface Window extends AiriElectronWindow {}
}

export {}

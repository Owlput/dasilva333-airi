export {}

declare global {
  interface Screen {
    readonly availLeft?: number
    readonly availTop?: number
  }

  interface Window {
    __jevDebug?: {
      snapshot: () => unknown
    }
    testMotion?: (token: string) => void
    webkitAudioContext?: typeof AudioContext
  }
}

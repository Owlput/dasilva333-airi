declare module 'splitpanes' {
  import type { DefineComponent } from 'vue'

  export interface SplitpanesProps {
    horizontal?: boolean
    pushOtherPanes?: boolean
    dblClickSplitter?: boolean
    firstSplitter?: boolean
  }

  export interface PaneProps {
    size?: number | string
    minSize?: number | string
    maxSize?: number | string
  }

  export const Splitpanes: DefineComponent<SplitpanesProps>
  export const Pane: DefineComponent<PaneProps>
}

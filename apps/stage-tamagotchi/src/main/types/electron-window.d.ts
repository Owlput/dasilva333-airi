import type { InferOutput } from 'valibot'

import type { ControlStripStatePayload } from '../../shared/eventa'
import type { globalAppConfigSchema } from '../configs/global'

type MainWindowConfig = NonNullable<InferOutput<typeof globalAppConfigSchema>['windows']>[number]

// Main-process state attached to BrowserWindow instances by the window managers.
declare global {
  namespace Electron {
    interface BrowserWindow {
      __airi_config?: MainWindowConfig
      __is_main_window?: boolean
      __created_at?: number
      __control_strip_state?: ControlStripStatePayload
      __is_programmatic_resize?: boolean
      __is_dating_sim_active?: boolean
    }
  }
}

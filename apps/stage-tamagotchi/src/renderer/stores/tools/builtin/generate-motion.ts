import type { Tool } from '@xsai/shared-chat'

import { errorMessageFrom } from '@moeru/std'
import { VRM_DRIVER_ID } from '@proj-airi/model-driver-vrm/manifest'
import { useDownload } from '@proj-airi/stage-ui/composables/download'
import { readCardBinding } from '@proj-airi/stage-ui/libs/model-drivers/binding'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { tool } from '@xsai/tool'
import { z } from 'zod'

import { modelDriverAdapter } from '../../../libs/model-drivers'

const generateMotionParams = z.object({
  id: z.string().describe('A unique snake_case identifier for this motion (e.g. \'jumping_jacks\', \'happy_wave\').'),
  prompt: z.string().describe('A descriptive prompt detailing the exact motion sequence, bones to move, speed, and emotions (e.g. \'jumping jacks motion with happy expressions\').'),
  overwrite: z.boolean().optional().describe('If true, replaces an existing motion with the same id. Defaults to false.'),
}).strict()

/**
 * Resolve the model driver bound to the character card currently active in the stage.
 */
function resolveActiveDriverId(): string | null {
  const cardStore = useAiriCardStore()
  const activeCard = cardStore.activeCard
  return activeCard ? readCardBinding(activeCard).binding?.driverId ?? null : null
}

async function executeGenerateMotion(params: { id: string, prompt: string, overwrite?: boolean }) {
  const cleanId = params.id.trim().replace(/\W/g, '_')
  const cleanPrompt = params.prompt.trim()

  if (!cleanId || !cleanPrompt)
    return 'Error: Both id and prompt parameters are required.'

  const driverId = resolveActiveDriverId()
  if (!driverId)
    return 'Error: The active character has no bound model driver.'
  if (driverId !== VRM_DRIVER_ID)
    return `Error: Active model driver "${driverId}" does not support generated VRMA motion. Only a VRM driver binding can use this tool.`

  // Ask the VRM driver for motion generation. Rewired (redesign v24): motion
  // catalogues belong to the driver (`model.{id}.vrma.*`), so the tool generates
  // a file for disk export; the user imports it via Settings → Model → the VRM
  // Motion panel, which publishes it into the acting vocabulary.
  try {
    const adapter = modelDriverAdapter()
    if (!adapter)
      return 'Error: This window has no model-driver host, so the VRM driver cannot generate motion.'

    // The driver reads its own `settings.motion` through the host services this
    // window's adapter carries for it; the host only hands the services over.
    const entry = await adapter.ensureEntry(VRM_DRIVER_ID)
    if (!entry.ok)
      return `Error: The VRM model driver is not available: ${entry.error.message}`
    const services = adapter.servicesFor(VRM_DRIVER_ID)
    if (!services)
      return 'Error: The VRM model driver has no running entry in this window.'
    if (!services.sdkLookup)
      return 'Error: This window has no SDK lookup for the VRM model driver.'

    const { generateMotion } = await import('@proj-airi/model-driver-vrm/motion')
    const motion = await generateMotion(cleanPrompt, { store: services, sdkLookup: services.sdkLookup })

    useDownload(new Blob([motion.buffer.buffer as ArrayBuffer], { type: 'model/gltf-binary' }), `${cleanId}.vrma`).download()

    return `Success: Motion '${cleanId}' was generated and downloaded as ${cleanId}.vrma. It is NOT on stage yet — the user must import the file in Settings → Model → Motion panel for the active VRM; until then '<|ACT:motion="${cleanId}"|>' names nothing.`
  }
  catch (err: unknown) {
    console.error('generate_motion failed:', err)
    return `Error: Failed to generate motion spec from prompt: ${errorMessageFrom(err) ?? (String(err))}`
  }
}

export async function generateMotionTools(): Promise<Tool[]> {
  return [await tool({
    name: 'generate_motion',
    description: 'Generates a custom character animation dynamically from a natural language motion description. Automatically detects the active character\'s model format (VRM, Live2D, MMD) and routes to the correct builder. Currently supports VRM humanoid models.',
    parameters: generateMotionParams,
    execute: params => executeGenerateMotion(params as { id: string, prompt: string, overwrite?: boolean }),
  })]
}

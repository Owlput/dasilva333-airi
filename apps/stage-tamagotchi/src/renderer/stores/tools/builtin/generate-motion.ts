import type { Tool } from '@xsai/shared-chat'

import { VRM_DRIVER_ID } from '@proj-airi/model-driver-vrm/manifest'
import { useDownload } from '@proj-airi/stage-ui/composables/download'
import { DisplayModelFormat, useDisplayModelsStore } from '@proj-airi/stage-ui/stores/display-models'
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
 * Resolve the DisplayModelFormat of the character card currently active in the stage.
 * Returns null if the active card has no display model assigned.
 */
async function resolveActiveModelFormat(): Promise<DisplayModelFormat | null> {
  const cardStore = useAiriCardStore()
  const displayModelsStore = useDisplayModelsStore()

  const activeCard = cardStore.activeCard
  if (!activeCard)
    return null

  const activeCardId = cardStore.activeCardId
  const displayModelId = cardStore.getCardDisplayModelId(activeCardId)
  if (!displayModelId)
    return null

  await displayModelsStore.loadDisplayModelsFromIndexedDB()
  const model = displayModelsStore.displayModels.find(m => m.id === displayModelId)
  return model?.format ?? null
}

async function executeGenerateMotion(params: { id: string, prompt: string, overwrite?: boolean }) {
  const cleanId = params.id.trim().replace(/\W/g, '_')
  const cleanPrompt = params.prompt.trim()

  if (!cleanId || !cleanPrompt)
    return 'Error: Both id and prompt parameters are required.'

  // --- Resolve model type and route to the right builder ---
  const format = await resolveActiveModelFormat()

  if (format === null) {
    return 'Error: No active character or display model is configured.'
  }

  // Stubs for formats not yet supported
  if (
    format === DisplayModelFormat.Live2dZip
    || format === DisplayModelFormat.Live2dDirectory
  ) {
    return 'Live2D motion generation is not yet supported. This feature is coming soon!'
  }

  if (
    format === DisplayModelFormat.PMXZip
    || format === DisplayModelFormat.PMXDirectory
    || format === DisplayModelFormat.PMD
  ) {
    return 'MMD/VMD motion generation is not yet supported. This feature is coming soon!'
  }

  if (format === DisplayModelFormat.SpineZip) {
    return 'Spine motion generation is not yet supported. This feature is coming soon!'
  }

  // VRM — use the VRMA builder pipeline
  if (format !== DisplayModelFormat.VRM) {
    return `Error: Active character model format "${format}" is unsupported for motion generation.`
  }

  // --- Ask the VRM driver: it reads its own engine choice and resolves the engine ---
  // Rewired (redesign v24): the custom-VRMA library was legacy renderer state. Motion catalogues are now
  // the driver's own (`model.{id}.vrma.*` in driver-VRM), and host code may not write driver storage, so
  // the tool generates the file and delivers it to disk instead of self-learning it; the user attaches it
  // through Settings → Model → the VRM Motion panel (its Import .vrma… control), which publishes it into
  // the acting vocabulary. The existence/overwrite check rode the dead library and is gone with it.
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

    const { generateMotion } = await import('@proj-airi/model-driver-vrm/motion')
    const motion = await generateMotion(cleanPrompt, { store: services })

    useDownload(new Blob([motion.buffer.buffer as ArrayBuffer], { type: 'model/gltf-binary' }), `${cleanId}.vrma`).download()

    return `Success: Motion '${cleanId}' was generated and downloaded as ${cleanId}.vrma. It is NOT on stage yet — the user must import the file in Settings → Model → Motion panel for the active VRM; until then '<|ACT:motion="${cleanId}"|>' names nothing.`
  }
  catch (err: any) {
    console.error('generate_motion failed:', err)
    return `Error: Failed to generate motion spec from prompt: ${err instanceof Error
      ? err.message
      : String(err)}`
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

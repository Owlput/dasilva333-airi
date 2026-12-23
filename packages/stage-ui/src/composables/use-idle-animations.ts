import type { AiriCard } from '../stores/modules/airi-card'

import { useDisplayModelsStore } from '../stores/display-models'

export function useIdleAnimations() {
  const displayModelsStore = useDisplayModelsStore()

  // Dynamic, format-aware animation resolver.
  // NOTICE (redesign v24): the VRM and MMD branches used detached-renderer stores.
  // Every format now reads the model's stored capability record; richer lists live
  // in the driver's own catalogue panels.
  function getAvailableModelMotions(modelId: string | undefined): string[] {
    if (!modelId || modelId === 'inherit')
      return []
    const model = displayModelsStore.displayModels.find(m => m.id === modelId)
    if (!model)
      return []

    const format = model.format.toLowerCase()

    if (format.includes('live2d') || format.includes('spine')) {
      const motions = model.motionCapabilities || []
      return motions
        .filter(m => m.usable)
        .map(m => m.rawKey.split('/').pop() || m.rawKey)
        .sort((a, b) => (a || '').localeCompare(b || ''))
    }

    return (model.motionCapabilities || []).filter(m => m.usable).map(m => m.rawKey)
  }

  // Active actor idleAnimations override resolver
  function resolveActiveIdleAnimations(card: AiriCard | null | undefined, activeModelId: string | undefined): string[] {
    if (!card)
      return []

    if (activeModelId && card.extensions?.airi?.visual_assets) {
      const matchedAsset = Object.values(card.extensions.airi.visual_assets).find(
        asset => asset?.manifestation?.modelId === activeModelId,
      )
      if (matchedAsset?.idleAnimations) {
        return matchedAsset.idleAnimations
      }
    }

    return card.extensions?.airi?.acting?.idleAnimations || []
  }

  return {
    getAvailableModelMotions,
    resolveActiveIdleAnimations,
  }
}

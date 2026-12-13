import { useDisplayModelsStore } from '../stores/display-models'

export function useIdleAnimations() {
  const displayModelsStore = useDisplayModelsStore()

  // Dynamic, format-aware animation options resolver.
  // NOTICE (redesign v24): the VRM branch used the legacy custom-vrm-animations library and the MMD branch the
  // legacy mmd store; both stores belong to the detached renderer. Every format now lists from the model's
  // stored capability record — the driver's own catalogue UI (panels) is where richer lists live.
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
  function resolveActiveIdleAnimations(card: any, activeModelId: string | undefined): string[] {
    if (!card)
      return []

    if (activeModelId && card.extensions?.airi?.visual_assets) {
      const matchedAsset = Object.values(card.extensions.airi.visual_assets).find(
        (asset: any) => asset?.manifestation?.modelId === activeModelId,
      )
      if (matchedAsset && (matchedAsset as any).idleAnimations) {
        return (matchedAsset as any).idleAnimations
      }
    }

    return card.extensions?.airi?.acting?.idleAnimations || []
  }

  return {
    getAvailableModelMotions,
    resolveActiveIdleAnimations,
  }
}

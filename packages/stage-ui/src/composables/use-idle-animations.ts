export function useIdleAnimations() {
  // Motion catalogues are driver-owned. The host no longer mirrors a model-format
  // capability list; only the card's durable acting.idleAnimations pool is read here.
  function getAvailableModelMotions(_modelId: string | undefined): string[] {
    return []
  }

  return {
    getAvailableModelMotions,
  }
}

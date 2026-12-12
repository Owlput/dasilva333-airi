/**
 * The Live2D Cubism runtime stub the app's HTML shell normally provides. The renderer
 * components the onboarding finale and vessel steps mount evaluate `pixi-live2d-display`,
 * which throws at import time without it, so this module is imported first in `main.ts`.
 */
const scope = globalThis as unknown as Record<string, unknown>

if (!scope.Live2DCubismCore)
  scope.Live2DCubismCore = {}

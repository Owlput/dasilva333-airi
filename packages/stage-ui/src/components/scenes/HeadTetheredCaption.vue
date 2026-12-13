<script setup lang="ts">
/**
 * Head-tethered caption plank (Live2D path).
 *
 * NOTICE (redesign v24): this component used to attach a PIXI plank to the head bone through
 * `attachLive2DHeadTetheredCaption` from the legacy Live2D renderer. That adapter lived entirely on the
 * detached renderer's internals (core model, PIXI app, head anchor census), and no equivalent attach
 * interface exists in the driver contract — expressions/captions are the driver's own to draw. The
 * driver-side equivalents are the Live2D in-model speech bubble and the VRM `CAPTION` cue overlay, so the
 * host keeps only this inert lifecycle shell: `RendererStageLegacy.vue` (frozen) still mounts it on the
 * no-adapter path, and the Settings toggle (`settings/captions/head-tethered/*`) governs the Canvas2D
 * plank for the other legacy formats. If a driver ever exposes a tethered-plank surface, the pacing logic
 * removed here (broadcast listener + sub-chunk pacer) belongs on top of that surface, not on stores.
 */
defineProps<{
  live2dSceneRef?: {
    live2dApp?: () => unknown
  } | null
  text?: string
}>()
</script>

<template>
  <span hidden aria-hidden="true" />
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { getLatestSelfie } from '../../libs/character-media-resolver'

const props = withDefaults(defineProps<{
  cardId: string
  name: string
  shape?: 'square' | 'rounded' | 'circle'
  sizeClass?: string
  avatarClass?: string
  showBadge?: boolean
  isActive?: boolean
}>(), {
  shape: 'circle',
  sizeClass: 'h-8 w-8',
  avatarClass: 'h-full w-full object-cover',
  showBadge: false,
  isActive: false,
})

// Avatars are card-owned media only: a latest selfie if one exists, otherwise the name initial.
const portrait = computed(() => getLatestSelfie(props.cardId))

// Unique initial letter color for fallback avatar
function cardInitialColor(name: string) {
  const hash = name.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0)
  const colors = [
    'bg-red-500/20 text-red-500 border border-red-500/25',
    'bg-orange-500/20 text-orange-500 border border-orange-500/25',
    'bg-amber-500/20 text-amber-500 border border-amber-500/25',
    'bg-yellow-500/20 text-yellow-500 border border-yellow-500/25',
    'bg-lime-500/20 text-lime-500 border border-lime-500/25',
    'bg-green-500/20 text-green-500 border border-green-500/25',
    'bg-emerald-500/20 text-emerald-500 border border-emerald-500/25',
    'bg-teal-500/20 text-teal-500 border border-teal-500/25',
    'bg-cyan-500/20 text-cyan-500 border border-cyan-500/25',
    'bg-sky-500/20 text-sky-500 border border-sky-500/25',
    'bg-blue-500/20 text-blue-500 border border-blue-500/25',
    'bg-indigo-500/20 text-indigo-500 border border-indigo-500/25',
    'bg-violet-500/20 text-violet-500 border border-violet-500/25',
    'bg-purple-500/20 text-purple-500 border border-purple-500/25',
    'bg-fuchsia-500/20 text-fuchsia-500 border border-fuchsia-500/25',
    'bg-pink-500/20 text-pink-500 border border-pink-500/25',
    'bg-rose-500/20 text-rose-500 border border-rose-500/25',
  ]
  return colors[hash % colors.length]
}
</script>

<template>
  <div
    :class="[
      'relative flex items-center justify-center select-none overflow-hidden shrink-0 transition-all duration-300',
      shape === 'circle' ? 'rounded-full' : shape === 'rounded' ? 'rounded-xl' : 'rounded-none',
      sizeClass,
      'bg-neutral-100 dark:bg-neutral-800/80',
    ]"
  >
    <img
      v-if="portrait"
      :src="portrait"
      :class="[avatarClass]"
      alt="Avatar"
    >
    <div
      v-else
      :class="['h-full w-full flex items-center justify-center font-bold uppercase', cardInitialColor(name)]"
    >
      {{ name.charAt(0) }}
    </div>

    <!-- Active Badge -->
    <div
      v-if="showBadge && isActive"
      class="absolute bottom-0.5 right-0.5 rounded-full bg-primary-500 p-0.5 text-white shadow-sm ring-1 ring-white/10"
    >
      <div i-solar:check-circle-bold-duotone class="text-[8px]" />
    </div>
  </div>
</template>

<script setup lang="ts" generic="T extends { id: string }">
import type { CSSProperties } from 'vue'

import { useElementSize } from '@vueuse/core'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

interface VisibleSlot {
  item: T
  offset: number
  key: string
}

const props = withDefaults(defineProps<{
  items: readonly T[]
  modelValue?: string | null
  /** Maximum number of items shown on each side of the active item. */
  maxHalfCount?: number
  /** Classes applied to each slot wrapper; callers usually set the vertical anchor here. */
  itemClass?: string | string[]
  emptyLabel?: string
  previousLabel?: string
  nextLabel?: string
  ariaLabel?: string
  dragThreshold?: number
}>(), {
  modelValue: null,
  maxHalfCount: 4,
  itemClass: 'bottom-8',
  emptyLabel: 'No items',
  previousLabel: 'Previous item',
  nextLabel: 'Next item',
  ariaLabel: 'Item carousel',
  dragThreshold: 35,
})

const emit = defineEmits<{
  (event: 'update:modelValue', id: string): void
  (event: 'select', item: T): void
}>()

const containerRef = ref<HTMLElement | null>(null)
const { width: containerWidth } = useElementSize(containerRef)

const currentIndex = ref(0)
const isDragging = ref(false)
const dragStartX = ref(0)
const dragDeltaX = ref(0)
const lastWheelTime = ref(0)

const effectiveWidth = computed(() => containerWidth.value > 0 ? containerWidth.value : 750)
const responsiveHalfCount = computed(() => {
  const width = effectiveWidth.value
  if (width < 500)
    return 1
  if (width < 800)
    return 2
  if (width < 1100)
    return 3
  return 4
})
const halfCount = computed(() => {
  const total = props.items.length
  if (total <= 1)
    return 0
  const availableHalf = Math.floor((total - 1) / 2)
  return Math.min(props.maxHalfCount, responsiveHalfCount.value, Math.max(1, availableHalf))
})
const stepX = computed(() => {
  const width = effectiveWidth.value
  const count = halfCount.value
  if (count <= 0)
    return 0
  const targetRatio = width < 500
    ? 0.44
    : width < 800
      ? 0.38
      : 0.32
  const ideal = (width * targetRatio) / count
  return Math.round(Math.max(110, Math.min(ideal, 200)))
})
const centerItem = computed<T | null>(() => props.items[currentIndex.value] ?? null)

function normalizeIndex(index: number, total: number): number {
  if (total <= 0)
    return 0
  return ((index % total) + total) % total
}

function syncFromProps(items: readonly T[], selectedId: string | null | undefined) {
  if (items.length === 0) {
    currentIndex.value = 0
    return
  }

  const selectedIndex = selectedId
    ? items.findIndex(item => item.id === selectedId)
    : -1
  if (selectedIndex >= 0) {
    currentIndex.value = selectedIndex
    return
  }

  currentIndex.value = 0
  const first = items[0]
  if (first) {
    emit('update:modelValue', first.id)
    emit('select', first)
  }
}

watch(
  [() => props.items, () => props.modelValue],
  ([items, selectedId]) => syncFromProps(items, selectedId),
  { immediate: true },
)

function activate(index: number) {
  const total = props.items.length
  if (total === 0)
    return
  currentIndex.value = normalizeIndex(index, total)
  const item = props.items[currentIndex.value]
  if (!item)
    return
  emit('update:modelValue', item.id)
  emit('select', item)
}

function step(offset: number) {
  if (props.items.length <= 1 || offset === 0)
    return
  activate(currentIndex.value + offset)
}

const visibleSlots = computed<VisibleSlot[]>(() => {
  const total = props.items.length
  if (total === 0)
    return []

  const count = halfCount.value
  const offsets: number[] = []
  for (let i = -count; i <= count; i++) {
    offsets.push(i)
  }

  return offsets.map((offset) => {
    const index = normalizeIndex(currentIndex.value + offset, total)
    const item = props.items[index]!
    return {
      item,
      offset,
      key: `${item.id}-${offset}`,
    }
  })
})

function getSlotStyle(offset: number): CSSProperties {
  const abs = Math.abs(offset)
  const x = offset * stepX.value + (isDragging.value ? dragDeltaX.value * 0.35 : 0)
  const scale = abs === 0
    ? 1.08
    : Math.max(0.55, 0.88 - (abs - 1) * 0.14)
  const opacity = abs === 0
    ? 1
    : Math.max(0.35, 0.78 - (abs - 1) * 0.20)

  return {
    transform: `translateX(calc(-50% + ${x}px)) scale(${scale})`,
    left: '50%',
    opacity,
    zIndex: 30 - abs * 5,
  }
}

function onPointerDown(event: PointerEvent) {
  if (props.items.length <= 1)
    return
  isDragging.value = true
  dragStartX.value = event.clientX
  dragDeltaX.value = 0
}

function onPointerMove(event: PointerEvent) {
  if (!isDragging.value)
    return
  dragDeltaX.value = event.clientX - dragStartX.value
}

function onPointerUp() {
  if (!isDragging.value)
    return
  isDragging.value = false
  if (dragDeltaX.value > props.dragThreshold)
    step(-1)
  else if (dragDeltaX.value < -props.dragThreshold)
    step(1)
  dragDeltaX.value = 0
}

function onWheel(event: WheelEvent) {
  if (props.items.length <= 1)
    return
  const now = Date.now()
  if (now - lastWheelTime.value < 220)
    return

  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (Math.abs(delta) > 18) {
    lastWheelTime.value = now
    step(delta > 0 ? 1 : -1)
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    step(-1)
  }
  else if (event.key === 'ArrowRight') {
    event.preventDefault()
    step(1)
  }
}

function onItemClick(item: T, offset: number) {
  if (offset !== 0) {
    step(offset)
    return
  }
  emit('select', item)
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <div
    ref="containerRef"
    class="relative w-full flex flex-col select-none justify-between overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
    tabindex="0"
    role="region"
    aria-roledescription="carousel"
    :aria-label="ariaLabel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @wheel.passive="onWheel"
  >
    <slot v-if="items.length === 0" name="empty">
      <div class="h-full flex items-center justify-center p-6 text-xs text-neutral-400">
        {{ emptyLabel }}
      </div>
    </slot>

    <div
      v-else
      class="relative h-full w-full flex flex-1 items-center justify-center overflow-visible"
    >
      <button
        v-if="items.length > 1"
        type="button"
        :aria-label="previousLabel"
        class="absolute left-2 top-1/2 z-35 flex cursor-pointer items-center justify-center border border-neutral-200/80 rounded-full bg-white/90 p-2 shadow-md backdrop-blur-md transition-all -translate-y-1/2 active:scale-95 hover:scale-110 dark:border-neutral-700/80 dark:bg-neutral-800/90 hover:bg-white dark:hover:bg-neutral-700"
        @click.stop="step(-1)"
      >
        <div class="i-solar:alt-arrow-left-bold text-sm text-neutral-700 dark:text-neutral-200" />
      </button>

      <button
        v-if="items.length > 1"
        type="button"
        :aria-label="nextLabel"
        class="absolute right-2 top-1/2 z-35 flex cursor-pointer items-center justify-center border border-neutral-200/80 rounded-full bg-white/90 p-2 shadow-md backdrop-blur-md transition-all -translate-y-1/2 active:scale-95 hover:scale-110 dark:border-neutral-700/80 dark:bg-neutral-800/90 hover:bg-white dark:hover:bg-neutral-700"
        @click.stop="step(1)"
      >
        <div class="i-solar:alt-arrow-right-bold text-sm text-neutral-700 dark:text-neutral-200" />
      </button>

      <div class="relative h-full w-full flex items-center justify-center">
        <div
          v-for="slot in visibleSlots"
          :key="slot.key"
          class="absolute flex flex-col cursor-pointer items-center ease-out"
          :class="[
            itemClass,
            isDragging ? 'transition-none' : 'transition-all duration-300',
          ]"
          :style="getSlotStyle(slot.offset)"
          @click.stop="onItemClick(slot.item, slot.offset)"
        >
          <slot
            name="item"
            :item="slot.item"
            :offset="slot.offset"
            :active="slot.offset === 0"
            :dragging="isDragging"
          />
        </div>
      </div>

      <slot name="caption" :item="centerItem" :index="currentIndex" />
    </div>
  </div>
</template>

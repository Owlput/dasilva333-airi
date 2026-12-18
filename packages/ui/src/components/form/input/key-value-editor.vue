<script setup lang="ts">
import { ref, watch } from 'vue'

import Button from '../../misc/button.vue'
import Input from './input.vue'

interface KeyValuePair {
  key: string
  value: string
}

const props = withDefaults(defineProps<{
  label?: string
  description?: string
  modelValue?: unknown
  keyPlaceholder?: string
  valuePlaceholder?: string
  removeLabel?: string
  addLabel?: string
}>(), {
  keyPlaceholder: 'Key',
  valuePlaceholder: 'Value',
  removeLabel: 'Remove',
  addLabel: 'Add entry',
})

const emit = defineEmits<{
  'update:modelValue': [value: Record<string, string>]
}>()

function toPairs(value: unknown): KeyValuePair[] {
  if (Array.isArray(value)) {
    return value.map(entry => ({
      key: String((entry as Partial<KeyValuePair>)?.key ?? ''),
      value: String((entry as Partial<KeyValuePair>)?.value ?? ''),
    }))
  }
  if (!value || typeof value !== 'object')
    return []
  return Object.entries(value as Record<string, unknown>).map(([key, entry]) => ({
    key,
    value: String(entry ?? ''),
  }))
}

function toRecord(pairs: KeyValuePair[]): Record<string, string> {
  return Object.fromEntries(
    pairs
      .filter(pair => pair.key.trim().length > 0)
      .map(pair => [pair.key, pair.value]),
  )
}

const pairs = ref<KeyValuePair[]>(toPairs(props.modelValue))

// The panel owns an emitted record, not the caller's object. Keep this editor in
// step when the active instance (or an uploaded draft) replaces that value, but
// compare only persisted pairs so a freshly added, still-blank row is not erased.
watch(() => props.modelValue, (value) => {
  const current = toPairs(toRecord(pairs.value))
  if (JSON.stringify(toPairs(value)) !== JSON.stringify(current))
    pairs.value = toPairs(value)
}, { deep: true })

function emitValue() {
  emit('update:modelValue', toRecord(pairs.value))
}

function addPair() {
  pairs.value.push({ key: '', value: '' })
}

function updatePair(index: number, side: 'key' | 'value', value: string | number | undefined) {
  pairs.value[index][side] = String(value ?? '')
  emitValue()
}

function removePair(index: number) {
  pairs.value.splice(index, 1)
  emitValue()
}
</script>

<template>
  <div :class="['flex', 'min-w-0', 'flex-col', 'gap-2']">
    <div>
      <div :class="['flex', 'items-center', 'gap-1', 'text-sm', 'font-medium']">
        {{ props.label }}
      </div>
      <div v-if="props.description" :class="['text-xs', 'text-neutral-500', 'dark:text-neutral-400']">
        {{ props.description }}
      </div>
    </div>

    <div v-if="pairs.length > 0" :class="['flex', 'flex-col', 'gap-2']">
      <div
        v-for="(pair, index) in pairs"
        :key="index"
        :class="['flex', 'items-center', 'gap-2']"
      >
        <Input
          :model-value="pair.key"
          :aria-label="`${props.label ?? 'Entry'} key ${index + 1}`"
          :placeholder="props.keyPlaceholder"
          @update:model-value="value => updatePair(index, 'key', value)"
        />
        <Input
          :model-value="pair.value"
          :aria-label="`${props.label ?? 'Entry'} value ${index + 1}`"
          :placeholder="props.valuePlaceholder"
          @update:model-value="value => updatePair(index, 'value', value)"
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          :label="props.removeLabel"
          :aria-label="`${props.removeLabel} ${props.label ?? 'entry'} ${index + 1}`"
          :title="props.removeLabel"
          @click="removePair(index)"
        />
      </div>
    </div>

    <div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        :label="props.addLabel"
        icon="i-solar:add-circle-bold-duotone"
        @click="addPair"
      />
    </div>
  </div>
</template>

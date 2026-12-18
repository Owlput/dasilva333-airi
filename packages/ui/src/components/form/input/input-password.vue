<script setup lang="ts">
import { computed, ref } from 'vue'

import Button from '../../misc/button.vue'
import Input from './input.vue'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  disabled?: boolean
  showLabel?: string
  hideLabel?: string
}>(), {
  disabled: false,
  showLabel: 'Show',
  hideLabel: 'Hide',
})

const value = defineModel<string>({ default: '' })
const revealed = ref(false)

const toggleLabel = computed(() => revealed.value ? props.hideLabel : props.showLabel)
</script>

<template>
  <div class="relative w-full flex items-center">
    <Input
      v-bind="$attrs"
      v-model="value"
      :type="revealed ? 'text' : 'password'"
      :disabled="props.disabled"
      class="pr-20"
    />
    <Button
      type="button"
      variant="ghost"
      size="sm"
      :disabled="props.disabled"
      :label="toggleLabel"
      :aria-label="toggleLabel"
      :title="toggleLabel"
      :class="['absolute', 'right-1', 'top-1/2', '-translate-y-1/2']"
      @click="revealed = !revealed"
    />
  </div>
</template>

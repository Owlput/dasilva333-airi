<script setup lang="ts">
const { variant = 'default' } = defineProps<{
  value: string
  variant?: 'default' | 'dotted' | 'active' | 'connector'
  codePoint?: boolean
  invisibleCodePoint?: boolean
}>()
</script>

<template>
  <div flex="~ col gap-1 justify-start items-center items-center">
    <div
      b="~ 2"
      :class="{
        'b-solid b-primary/50 bg-primary/10 w-10': variant === 'active',
        'b-dotted b-primary/20 w-10': variant === 'dotted',
        'b-dashed b-primary/20 w-10': variant === 'default',
        'b-transparent bg-transparent': variant === 'connector',
      }"
      h-10 rounded-lg text-lg
      flex="~ justify-center items-center"
      transition="~ all duration-150 ease-out"
    >
      {{ value }}
    </div>

    <div
      v-if="codePoint || invisibleCodePoint"
      text-xs text="primary" font-mono
      flex="~ col justify-center items-center"
      :class="{ invisible: invisibleCodePoint }"
    >
      <div v-for="char in value" :key="char">
        {{ char.codePointAt(0)?.toString(16).toUpperCase() }}
      </div>
    </div>
  </div>
</template>

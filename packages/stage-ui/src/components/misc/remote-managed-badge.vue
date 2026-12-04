<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>

<template>
  <span
    :class="[
      'inline-flex items-center gap-1',
      'rounded-full px-2 py-0.5',
      'bg-neutral-500/10 text-neutral-600 dark:text-neutral-300',
      'text-[11px] font-semibold whitespace-nowrap',
    ]"
  >
    <span class="i-solar:lock-keyhole-bold-duotone size-3" />
    {{ t('settings.remote.managed.badge') }}
  </span>
</template>

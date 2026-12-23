<script setup lang="ts">
import { Button } from '@proj-airi/ui'
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from 'reka-ui'

interface Props {
  title: string
  description: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: 'primary' | 'danger'
}

withDefaults(defineProps<Props>(), {
  confirmLabel: 'Confirm',
  cancelLabel: 'Cancel',
  variant: 'primary',
})

const emit = defineEmits<{
  (e: 'confirm'): void
}>()
const open = defineModel<boolean>({ default: false })

function handleConfirm() {
  open.value = false
  emit('confirm')
}
</script>

<template>
  <AlertDialogRoot :open="open" @update:open="open = $event">
    <AlertDialogPortal>
      <AlertDialogOverlay class="fixed inset-0 z-[10030] bg-black/50 data-[state=closed]:animate-fadeOut data-[state=open]:animate-fadeIn" />
      <AlertDialogContent
        class="fixed left-1/2 top-1/2 z-[10030] w-[min(28rem,calc(100vw-2rem))] border border-neutral-200 rounded-xl bg-white p-6 shadow-xl -translate-x-1/2 -translate-y-1/2 data-[state=closed]:animate-contentHide data-[state=open]:animate-contentShow dark:border-neutral-700 dark:bg-neutral-800"
      >
        <AlertDialogTitle class="mb-3 text-lg font-semibold">
          {{ title }}
        </AlertDialogTitle>
        <AlertDialogDescription class="mb-6 text-sm text-neutral-600 leading-relaxed dark:text-neutral-300">
          {{ description }}
        </AlertDialogDescription>

        <div class="flex flex-row justify-end gap-3">
          <AlertDialogCancel as-child>
            <Button variant="secondary" :label="cancelLabel" />
          </AlertDialogCancel>
          <AlertDialogAction as-child>
            <Button :variant="variant" :label="confirmLabel" @click="handleConfirm" />
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>

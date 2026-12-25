<script setup lang="ts">
defineProps<{
  title: string
  description: string
  icon?: string
  iconTemplate?: boolean
  to: string
  active?: boolean
}>()
</script>

<template>
  <RouterLink
    box="border"
    flex="~ row"
    bg="neutral-50 dark:neutral-900"
    border="2 neutral-100 solid dark:neutral-800/25 hover:primary-500/30 dark:hover:primary-400/30"
    drop-shadow="none active:[0px_0px_0px_rgba(220,220,220,0.25)] hover:[0px_4px_4px_rgba(220,220,220,0.4)] dark:hover:none"
    class="menu-icon-item"
    transition="all duration-400 ease-in-out"
    relative w-full items-center overflow-hidden rounded-lg p-5 text-left
    cursor="pointer"
    :class="[active ? 'bg-primary-500/5 border-primary-500/30' : '']"
    :to="to"
  >
    <div z-1 flex-1>
      <div class="flex flex-wrap items-center gap-2">
        <div
          text-lg font-normal
          class="menu-icon-item-title"
          transition="all duration-400 ease-in-out"
          :class="[active ? 'text-primary-600 dark:text-primary-400' : '']"
        >
          {{ title }}
        </div>
        <slot name="badge" />
      </div>
      <div
        text="sm neutral-500 dark:neutral-400"
        class="menu-icon-item-description"
        transition="all duration-400 ease-in-out"
      >
        <span>{{ description }}</span>
      </div>
    </div>
    <template v-if="typeof icon === 'string'">
      <div
        class="menu-icon-item-icon"
        transition="all duration-400 ease-in-out"
        absolute right-0 size-24
        translate-y-4
        text="neutral-400/50 dark:neutral-600/50"
        :class="[icon, active ? 'text-primary-500/40! scale-110' : '']"
      />
    </template>
    <template v-if="iconTemplate">
      <slot name="icon" />
    </template>

    <!-- Active Indicator Bar -->
    <div
      v-if="active"
      class="absolute right-0 top-0 h-full w-1 bg-primary-500 shadow-[0_0_8px_rgba(59,130,246,0.6)]"
    />
  </RouterLink>
</template>

<style scoped>
.menu-icon-item {
  position: relative;
  overflow: hidden;
}

.menu-icon-item::before {
  --at-apply: 'bg-gradient-to-r from-primary-500/0 to-primary-500/0 dark:from-primary-400/0 dark:to-primary-400/0';
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  width: 25%;
  height: 100%;
  mask-image: linear-gradient(120deg, white 30%, transparent 50%);
  opacity: 0;
  transition: all 0.4s ease-in-out;
}

.menu-icon-item:hover::before,
.menu-icon-item._hover::before {
  --at-apply: 'bg-gradient-to-r from-primary-500/20 via-primary-500/10 to-transparent dark:from-primary-400/20 dark:via-primary-400/10 dark:to-transparent';
  width: 85%;
  opacity: 1;
}

.menu-icon-item::after {
  --at-apply: 'bg-dotted-[neutral-200/60] hover:bg-dotted-[primary-300/50] dark:bg-dotted-[neutral-700/25] dark:hover:bg-dotted-[primary-200/20]';
  position: absolute;
  inset: 0;
  z-index: -2;
  width: 100%;
  height: 100%;
  background-size: 10px 10px;
  content: '';
  mask-image: linear-gradient(165deg, white 30%, transparent 50%);
  transition: all 0.4s ease-in-out;
}

.menu-icon-item-icon {
  opacity: 0.5;
}

.menu-icon-item:hover .menu-icon-item-title,
.menu-icon-item._hover .menu-icon-item-title {
  --at-apply: text-primary-600;
}

.menu-icon-item:hover .menu-icon-item-description,
.menu-icon-item._hover .menu-icon-item-description {
  --at-apply: text-primary-600;
  opacity: 0.8;
}

.menu-icon-item:hover .menu-icon-item-icon,
.menu-icon-item._hover .menu-icon-item-icon {
  --at-apply: text-primary-500;
  scale: 1.2;
}

@container style(--airi-color-scheme: dark) {
  .menu-icon-item:hover .menu-icon-item-title,
  .menu-icon-item._hover .menu-icon-item-title {
    --at-apply: text-primary-300;
  }
}

@container style(--airi-color-scheme: dark) {
  .menu-icon-item:hover .menu-icon-item-description,
  .menu-icon-item._hover .menu-icon-item-description {
    --at-apply: text-primary-300;
    opacity: 0.8;
  }
}

@container style(--airi-color-scheme: dark) {
  .menu-icon-item:hover .menu-icon-item-icon,
  .menu-icon-item._hover .menu-icon-item-icon {
    --at-apply: text-primary-400;
  }
}
</style>

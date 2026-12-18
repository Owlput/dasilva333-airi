<script setup lang="ts">
import type { ProviderFieldSpec } from '../provider-form'

import {
  Button,
  FieldCheckbox,
  FieldInput,
  FieldRange,
  FieldSelect,
  FieldTextArea,
  FieldWithEndcap,
  InputPassword,
  KeyValueEditor,
  SettingsPanel,
  StatusBadge,
} from '@proj-airi/ui'
import { computed } from 'vue'

/**
 * The generated provider settings panel.
 *
 * It owns the field-to-control mapping but no host state: the app passes the
 * declared fields, the active instance's values, and a translator, then persists
 * each `update:field`. That keeps the renderer usable by every host that already
 * consumes `ProviderFormFields`.
 */
const props = withDefaults(defineProps<{
  title: string
  description?: string
  icon?: string
  fields: Readonly<Record<string, ProviderFieldSpec>>
  values: Readonly<Record<string, unknown>>
  translate: (key: string) => string
  section?: 'basic' | 'advanced'
  consoleUrl?: string
  getApiKeyLabel?: string
}>(), {
  getApiKeyLabel: 'Get API Key',
  section: 'basic',
})

const emit = defineEmits<{
  'update:field': [key: string, value: unknown]
}>()

interface RenderField {
  key: string
  control: string
  label: string
  description?: string
  placeholder?: string
  options?: { label: string, value: string | number }[]
  min?: number
  max?: number
  step?: number
  /** The value the field takes when the provider has not set it. */
  defaultValue: unknown
}

function inSection(section: 'advanced' | undefined): boolean {
  return (section === 'advanced') === (props.section === 'advanced')
}

const renderedFields = computed<RenderField[]>(() =>
  Object.entries(props.fields)
    .filter(([, spec]) => !spec.hidden && inSection(spec.section))
    .map(([key, spec]) => ({
      key,
      control: spec.control,
      label: props.translate(spec.labelKey),
      description: spec.descriptionKey
        ? props.translate(spec.descriptionKey)
        : undefined,
      placeholder: spec.placeholderKey
        ? props.translate(spec.placeholderKey)
        : undefined,
      options: spec.options?.map(option => ({
        label: props.translate(option.labelKey),
        value: option.value,
      })),
      min: spec.min,
      max: spec.max,
      step: spec.step,
      defaultValue: spec.default,
    })),
)

const panelIcon = computed(() => props.icon
  ?? (props.section === 'advanced'
    ? 'i-solar:settings-bold-duotone'
    : 'i-solar:shield-keyhole-bold-duotone'))

const panelDescription = computed(() => props.description
  ?? (props.section === 'advanced'
    ? 'Advanced options declared for this provider.'
    : 'Credentials, endpoints, and options declared for this provider.'))

const gridClass = computed(() => renderedFields.value.length > 1
  ? ['grid', 'gap-4', 'md:grid-cols-2']
  : ['grid', 'gap-4'])

function readValue(field: RenderField): unknown {
  const stored = props.values[field.key]
  return stored === undefined
    ? field.defaultValue
    : stored
}

function writeValue(key: string, value: unknown): void {
  emit('update:field', key, value)
}

function isWideField(control: string): boolean {
  return control === 'key-values' || control === 'record' || control === 'textarea'
}

function fieldInputId(field: RenderField): string {
  return `provider-setting-${props.section}-${field.key}`
}
</script>

<template>
  <SettingsPanel
    :title="props.title"
    :description="panelDescription"
    :icon="panelIcon"
  >
    <template #badges>
      <StatusBadge tone="neutral">
        {{ renderedFields.length }} {{ renderedFields.length === 1 ? 'field' : 'fields' }}
      </StatusBadge>
      <slot name="badges" />
    </template>

    <template v-if="$slots.actions" #actions>
      <slot name="actions" />
    </template>

    <div
      v-if="renderedFields.length === 0"
      :class="['text-sm', 'text-neutral-500', 'dark:text-neutral-400']"
    >
      This section has no configurable fields.
    </div>

    <div v-else :class="gridClass">
      <div
        v-for="field in renderedFields"
        :key="field.key"
        :class="['min-w-0', isWideField(field.control) ? 'md:col-span-2' : '']"
      >
        <FieldSelect
          v-if="field.control === 'select'"
          :label="field.label"
          :description="field.description"
          :placeholder="field.placeholder"
          :options="field.options"
          :model-value="readValue(field) as string"
          @update:model-value="value => writeValue(field.key, value)"
        />

        <FieldCheckbox
          v-else-if="field.control === 'checkbox'"
          :label="field.label"
          :description="field.description"
          :model-value="Boolean(readValue(field))"
          @update:model-value="value => writeValue(field.key, value)"
        />

        <KeyValueEditor
          v-else-if="field.control === 'key-values' || field.control === 'record'"
          :label="field.label"
          :description="field.description"
          :model-value="readValue(field)"
          @update:model-value="value => writeValue(field.key, value)"
        />

        <FieldRange
          v-else-if="field.control === 'range'"
          :label="field.label"
          :description="field.description"
          :min="field.min"
          :max="field.max"
          :step="field.step"
          :default-value="typeof field.defaultValue === 'number' ? field.defaultValue : undefined"
          :model-value="Number(readValue(field) ?? 0)"
          @update:model-value="value => writeValue(field.key, value)"
        />

        <FieldTextArea
          v-else-if="field.control === 'textarea'"
          :label="field.label"
          :description="field.description"
          :placeholder="field.placeholder"
          :required="false"
          :model-value="String(readValue(field) ?? '')"
          @update:model-value="value => writeValue(field.key, value ?? '')"
        />

        <FieldWithEndcap
          v-else-if="field.control === 'password'"
          :description="field.description"
        >
          <template #label>
            <label :for="fieldInputId(field)">{{ field.label }}</label>
          </template>
          <template #endcap>
            <Button
              v-if="field.key === 'apiKey' && props.consoleUrl"
              as="a"
              :href="props.consoleUrl"
              target="_blank"
              rel="noopener noreferrer"
              variant="ghost"
              size="sm"
              :label="props.getApiKeyLabel"
              icon="i-solar:arrow-right-up-bold-duotone"
            />
          </template>
          <InputPassword
            :id="fieldInputId(field)"
            :model-value="String(readValue(field) ?? '')"
            :placeholder="field.placeholder"
            @update:model-value="value => writeValue(field.key, value ?? '')"
          />
        </FieldWithEndcap>

        <FieldInput
          v-else
          :label="field.label"
          :description="field.description"
          :placeholder="field.placeholder"
          :type="field.control === 'number' ? 'number' : 'text'"
          :model-value="readValue(field) as string"
          @update:model-value="value => writeValue(field.key, field.control === 'number' ? Number(value) : value)"
        />
      </div>
    </div>
  </SettingsPanel>
</template>

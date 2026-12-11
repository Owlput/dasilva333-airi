<script setup lang="ts">
import type { ProviderFieldSpec } from '@proj-airi/inference-sdk/provider-form'

import { FieldCheckbox, FieldInput, FieldKeyValues, FieldRange, FieldSelect } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useProvidersStore } from '../../../stores/providers'
import { getProviderDefinition } from '../../../stores/providers/catalog'

/**
 * A provider's config form, drawn from `definition.fields`.
 *
 * - one spec per config variable: its control and i18n label keys
 * - `section: 'advanced'` draws in the advanced slice; `hidden` draws nowhere
 * - usage: `<ProviderConfigFields :provider-id="..." :instance-id="..." />`
 */

const props = withDefaults(defineProps<{
  providerId: string
  instanceId: string
  section?: 'basic' | 'advanced'
}>(), {
  section: 'basic',
})

const { t } = useI18n()
const providersStore = useProvidersStore()

/** One control, as the provider declared it. */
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

const config = computed(() => providersStore.getProviderInstanceConfig(props.providerId, props.instanceId))

const fields = computed<RenderField[]>(() => {
  const definition = getProviderDefinition(props.providerId)
  if (!definition?.fields)
    return []

  return fromFields(definition.fields)
})

function inSection(section: 'advanced' | undefined): boolean {
  return (section === 'advanced') === (props.section === 'advanced')
}

/** One control per declared variable. */
function fromFields(declared: Record<string, ProviderFieldSpec>): RenderField[] {
  return Object.entries(declared)
    .filter(([, spec]) => !spec.hidden && inSection(spec.section))
    .map(([key, spec]) => ({
      key,
      control: spec.control,
      label: t(spec.labelKey),
      description: spec.descriptionKey ? t(spec.descriptionKey) : undefined,
      placeholder: spec.placeholderKey ? t(spec.placeholderKey) : undefined,
      options: spec.options?.map(option => ({ label: t(option.labelKey), value: option.value })),
      min: spec.min,
      max: spec.max,
      step: spec.step,
      defaultValue: spec.default,
    }))
}

function readValue(field: RenderField): unknown {
  const stored = config.value?.options?.[field.key]
  return stored === undefined ? field.defaultValue : stored
}

/**
 * Write straight into the active instance's options. An unset field shows its declared
 * default but is not persisted until edited.
 */
function writeValue(key: string, value: unknown): void {
  if (!config.value)
    return
  if (!config.value.options)
    config.value.options = {}
  config.value.options[key] = value
}

/**
 * A record field as the key/value editor's pairs: the store holds the record the
 * provider reads, while the editor works in pairs.
 */
function recordToPairs(value: unknown): { key: string, value: string }[] {
  if (Array.isArray(value))
    return value as { key: string, value: string }[]
  if (!value || typeof value !== 'object')
    return []
  return Object.entries(value as Record<string, string>).map(([key, entry]) => ({ key, value: entry }))
}

function pairsToRecord(value: { key: string, value: string }[]): Record<string, string> {
  return Object.fromEntries(value.filter(pair => pair.key).map(pair => [pair.key, pair.value]))
}
</script>

<template>
  <template v-for="field in fields" :key="field.key">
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

    <FieldKeyValues
      v-else-if="field.control === 'key-values' || field.control === 'record'"
      :label="field.label"
      :description="field.description"
      :model-value="recordToPairs(readValue(field))"
      @update:model-value="value => writeValue(field.key, pairsToRecord(value))"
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

    <FieldInput
      v-else
      :label="field.label"
      :description="field.description"
      :placeholder="field.placeholder"
      :type="field.control === 'password' ? 'password' : field.control === 'number' ? 'number' : 'text'"
      :model-value="readValue(field) as string"
      @update:model-value="value => writeValue(field.key, field.control === 'number' ? Number(value) : value)"
    />
  </template>
</template>

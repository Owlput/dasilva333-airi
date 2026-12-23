<script setup lang="ts">
import type { ArtistryDriverDeclaration, ArtistryJobSettings, ArtistryModelOption, ArtistrySettingField } from '@proj-airi/stage-shared'

import type { ArtistryProviderSettingsStore, ArtistryStore } from './host-types'

import { errorMessageFrom } from '@moeru/std'
import { Button, FieldInput, FieldSelect } from '@proj-airi/ui'
import { computed, ref, watch } from 'vue'

interface WorkflowTemplate {
  id: string
  name: string
  workflow: Record<string, unknown>
  exposedFields: Record<string, string[]>
}

interface ParsedNode {
  id: string
  title: string
  type: string
  inputs: Record<string, unknown>
}

interface WorkflowNode {
  inputs?: unknown
  _meta?: { title?: string }
  class_type?: string
}

const props = defineProps<{
  driverId: string
  /** Host-owned catalog lookup and settings stores. */
  getArtistryDriver: (driverId: string) => ArtistryDriverDeclaration | undefined
  artistryStore: ArtistryStore
  settingsStore: ArtistryProviderSettingsStore
}>()

const artistryStore = props.artistryStore
const settingsStore = props.settingsStore

const driver = computed(() => props.getArtistryDriver(props.driverId))

/** The values a form edits: the driver's saved settings, defaults already applied. */
const values = ref<ArtistryJobSettings>({})

const discoveredModels = ref<ArtistryModelOption[]>([])
const isLoadingModels = ref(false)
const modelError = ref('')

watch(
  () => props.driverId,
  (driverId) => {
    values.value = {
      ...settingsStore.get(driverId),
    }
    discoveredModels.value = driver.value?.models ?? []
    modelError.value = ''
  },
  { immediate: true },
)

// Every keystroke lands in the same record the driver reads; there is nothing to submit.
watch(
  values,
  (next) => {
    settingsStore.patch(props.driverId, next)
  },
  { deep: true },
)

const fields = computed<ArtistrySettingField[]>(() => driver.value?.fields ?? [])

const missingRequired = computed(() => fields.value
  .filter(field => field.required)
  .filter(field => !String(values.value[field.key] ?? '').trim())
  .map(field => field.label))

const isActive = computed(() => artistryStore.activeProvider === props.driverId)

function controlOf(field: ArtistrySettingField) {
  return field.control ?? 'text'
}

function setField(field: ArtistrySettingField, raw: string | boolean | undefined) {
  if (raw === undefined)
    return
  if (typeof raw === 'boolean') {
    values.value = { ...values.value, [field.key]: raw }
    return
  }
  if (controlOf(field) === 'number') {
    const parsed = Number(raw)
    values.value = {
      ...values.value,
      [field.key]: Number.isFinite(parsed) && raw !== ''
        ? parsed
        : undefined,
    }
    return
  }
  values.value = { ...values.value, [field.key]: raw }
}

// --- Models ---

const modelOptions = computed(() => discoveredModels.value.map(model => ({
  label: model.price
    ? `${model.name} (${model.price})`
    : model.name,
  value: model.id,
})))

const selectedModelDescription = computed(() => discoveredModels.value
  .find(model => model.id === artistryStore.activeModel)
  ?.description ?? '')

async function refreshModels() {
  const current = driver.value
  if (!current?.listModels)
    return

  isLoadingModels.value = true
  modelError.value = ''
  try {
    discoveredModels.value = await current.listModels(values.value)
  }
  catch (error) {
    modelError.value = `Could not read the model list (${errorMessageFrom(error) ?? (String(error))}). Showing what the provider ships with.`
    discoveredModels.value = current.models ?? []
  }
  finally {
    isLoadingModels.value = false
  }
}

// --- Imported workflow graphs ---

const workflows = computed<WorkflowTemplate[]>(() =>
  Array.isArray(values.value.workflows)
    ? values.value.workflows as WorkflowTemplate[]
    : [])

const activeWorkflow = computed(() => String(values.value.activeWorkflow ?? ''))

const pendingName = ref('')
const pendingGraph = ref<Record<string, unknown> | null>(null)
const pendingNodes = ref<ParsedNode[]>([])
const promptNodeId = ref('')
const promptProperty = ref('')
const imageNodeId = ref('')
const imageProperty = ref('')
const importError = ref('')

const nodeOptions = computed(() => pendingNodes.value.map(node => ({
  label: `${node.title} (${node.type})`,
  value: node.id,
})))

function propertyOptions(nodeId: string) {
  const node = pendingNodes.value.find(candidate => candidate.id === nodeId)
  if (!node)
    return []
  // A link is an array of [nodeId, slot]; only literal inputs may be written.
  return Object.keys(node.inputs)
    .filter(key => !Array.isArray(node.inputs[key]))
    .map(key => ({ label: `${key} = ${String(node.inputs[key]).slice(0, 40)}`, value: key }))
}

function resetDraft() {
  pendingName.value = ''
  pendingGraph.value = null
  pendingNodes.value = []
  promptNodeId.value = ''
  promptProperty.value = ''
  imageNodeId.value = ''
  imageProperty.value = ''
  importError.value = ''
}

async function onGraphChosen(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input?.files?.[0]
  if (!file)
    return

  resetDraft()
  try {
    const graph = JSON.parse(await file.text())
    pendingGraph.value = graph
    pendingName.value = file.name.replace(/\.json$/, '')

    pendingNodes.value = Object.entries(graph as Record<string, WorkflowNode>)
      .filter(([, node]) => node?.inputs && typeof node.inputs === 'object')
      .map(([id, node]) => ({
        id,
        title: node._meta?.title || node.class_type || `Node ${id}`,
        type: node.class_type || 'Unknown',
        inputs: node.inputs as Record<string, unknown>,
      }))
  }
  catch (error) {
    importError.value = `That file is not a workflow graph: ${errorMessageFrom(error) ?? (String(error))}`
  }
  finally {
    // Let the same file be chosen again after a mistake.
    input.value = ''
  }
}

// Prefer the node whose title or inputs look like the prompt, then whatever has text.
watch(promptNodeId, (nodeId) => {
  const options = propertyOptions(nodeId)
  const preferred = options.find(option => [
    'text',
    'value',
    'prompt',
    'string',
    'positive',
  ].includes(option.value.toLowerCase()))
  promptProperty.value = preferred?.value ?? options[0]?.value ?? ''
})

watch(imageNodeId, (nodeId) => {
  const options = propertyOptions(nodeId)
  const preferred = options.find(option => option.value.toLowerCase().includes('image'))
  imageProperty.value = preferred?.value ?? options[0]?.value ?? ''
})

function saveWorkflow() {
  if (!pendingGraph.value || !pendingName.value.trim()) {
    importError.value = 'Choose a graph file and give it a name first.'
    return
  }

  const exposedFields: Record<string, string[]> = {}
  const promptNode = pendingNodes.value.find(node => node.id === promptNodeId.value)
  if (promptNode && promptProperty.value)
    exposedFields[promptNode.title] = [promptProperty.value]

  const imageNode = pendingNodes.value.find(node => node.id === imageNodeId.value)
  if (imageNode && imageProperty.value) {
    exposedFields[imageNode.title] = [
      ...(exposedFields[imageNode.title] ?? []),
      imageProperty.value,
    ]
  }

  // A seed left at a fixed value would render the same picture every time.
  if (promptNode && 'seed' in promptNode.inputs && promptProperty.value !== 'seed') {
    exposedFields[promptNode.title] = [
      ...(exposedFields[promptNode.title] ?? []),
      'seed',
    ]
  }

  const template: WorkflowTemplate = {
    id: `wf_${Date.now()}`,
    name: pendingName.value.trim(),
    workflow: pendingGraph.value,
    exposedFields,
  }

  values.value = {
    ...values.value,
    workflows: [...workflows.value, template],
    activeWorkflow: template.id,
  }
  resetDraft()
}

function removeWorkflow(id: string) {
  const remaining = workflows.value.filter(workflow => workflow.id !== id)
  values.value = {
    ...values.value,
    workflows: remaining,
    activeWorkflow: activeWorkflow.value === id
      ? (remaining[0]?.id ?? '')
      : activeWorkflow.value,
  }
}

function resetProvider() {
  settingsStore.reset(props.driverId)
  values.value = {
    ...settingsStore.get(props.driverId),
  }
}
</script>

<template>
  <div v-if="!driver && props.driverId" :class="['rounded-xl border border-amber-500/30 bg-amber-500/8 p-5 text-sm text-amber-700 dark:text-amber-300']">
    No artistry provider named "{{ props.driverId }}" is installed in this build.
  </div>

  <div v-else-if="driver" :class="['flex flex-col gap-6']">
    <div :class="['flex items-start justify-between gap-4 border border-neutral-200 rounded-xl p-5 dark:border-neutral-800']">
      <div :class="['flex items-start gap-3']">
        <div :class="[driver.icon ?? 'i-solar:gallery-round-bold-duotone', 'text-3xl text-primary-500']" />
        <div>
          <h2 :class="['text-xl text-neutral-800 font-semibold dark:text-neutral-100']">
            {{ driver.name }}
          </h2>
          <p v-if="driver.description" :class="['text-sm text-neutral-500 dark:text-neutral-400']">
            {{ driver.description }}
          </p>
        </div>
      </div>

      <Button
        :disabled="isActive"
        @click="artistryStore.activeProvider = props.driverId"
      >
        {{ isActive ? 'In use' : 'Use for artistry' }}
      </Button>
    </div>

    <div
      v-if="missingRequired.length > 0"
      :class="['rounded-xl border border-amber-500/30 bg-amber-500/8 px-4 py-3 text-xs text-amber-700 dark:text-amber-300']"
    >
      Missing: {{ missingRequired.join(', ') }}. The provider cannot render until it is filled in.
    </div>

    <div v-if="fields.length > 0" :class="['flex flex-col gap-4']">
      <template v-for="field in fields" :key="field.key">
        <FieldSelect
          v-if="controlOf(field) === 'select'"
          :model-value="String(values[field.key] ?? '')"
          :label="field.label"
          :description="field.description"
          :options="field.options ?? []"
          @update:model-value="value => setField(field, value)"
        />

        <label
          v-else-if="controlOf(field) === 'switch'"
          :key="`${field.key}-switch`"
          :class="['flex items-center justify-between gap-4']"
        >
          <span>
            <span :class="['block text-sm text-neutral-700 font-medium dark:text-neutral-300']">{{ field.label }}</span>
            <span v-if="field.description" :class="['block text-xs text-neutral-500 dark:text-neutral-400']">{{ field.description }}</span>
          </span>
          <input
            type="checkbox"
            :checked="Boolean(values[field.key])"
            :class="['h-4 w-4']"
            @change="setField(field, ($event.target as HTMLInputElement).checked)"
          >
        </label>

        <FieldInput
          v-else
          :model-value="String(values[field.key] ?? '')"
          :label="field.required ? `${field.label} *` : field.label"
          :description="field.description"
          :placeholder="field.placeholder"
          :type="controlOf(field) === 'password' ? 'password' : controlOf(field) === 'number' ? 'number' : 'text'"
          @update:model-value="value => setField(field, value)"
        />
      </template>
    </div>

    <div v-if="driver.listModels || modelOptions.length > 0" :class="['flex flex-col gap-1.5 border-t border-neutral-100 pt-4 dark:border-neutral-800']">
      <div :class="['flex items-center justify-between']">
        <span :class="['text-sm text-neutral-700 font-medium dark:text-neutral-300']">Default model</span>
        <button
          v-if="driver.listModels"
          type="button"
          :class="['flex items-center gap-1 text-xs text-neutral-500 transition-colors hover:text-neutral-800 dark:hover:text-neutral-200']"
          :disabled="isLoadingModels"
          @click="refreshModels"
        >
          <div :class="['i-solar:refresh-bold-duotone text-sm', isLoadingModels ? 'animate-spin' : '']" />
          <span>{{ isLoadingModels ? 'Refreshing...' : 'Refresh catalog' }}</span>
        </button>
      </div>

      <FieldSelect
        v-model="artistryStore.activeModel"
        label=""
        :description="selectedModelDescription || 'Blank lets the provider choose.'"
        :options="[{ label: 'Provider default', value: '' }, ...modelOptions]"
      />

      <p v-if="modelError" :class="['text-xs text-amber-600 dark:text-amber-400']">
        {{ modelError }}
      </p>
    </div>

    <div v-if="driver.workflows" :class="['flex flex-col gap-3 border-t border-neutral-100 pt-4 dark:border-neutral-800']">
      <span :class="['text-sm text-neutral-700 font-medium dark:text-neutral-300']">Workflow library</span>
      <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        Import a graph exported by the node server. The provider fills the fields you choose here and nothing else.
      </p>

      <div v-if="workflows.length > 0" :class="['flex flex-col gap-2']">
        <div
          v-for="workflow in workflows"
          :key="workflow.id"
          :class="[
            'flex items-center justify-between gap-3 border rounded-lg px-3 py-2',
            activeWorkflow === workflow.id
              ? 'border-primary-400 bg-primary-500/8'
              : 'border-neutral-200 dark:border-neutral-700',
          ]"
        >
          <button
            type="button"
            :class="['flex flex-col items-start text-left']"
            @click="values = { ...values, activeWorkflow: workflow.id }"
          >
            <span :class="['text-sm text-neutral-800 font-medium dark:text-neutral-100']">{{ workflow.name }}</span>
            <span :class="['text-[11px] text-neutral-500 dark:text-neutral-400']">
              {{ Object.keys(workflow.workflow).length }} nodes · fills {{ Object.keys(workflow.exposedFields).join(', ') || 'nothing' }}
            </span>
          </button>
          <button
            type="button"
            :class="['text-xs text-red-500 transition-colors hover:text-red-600']"
            @click="removeWorkflow(workflow.id)"
          >
            Remove
          </button>
        </div>
      </div>
      <p v-else :class="['text-xs text-amber-600 dark:text-amber-400']">
        No workflow imported yet: this provider cannot render until one is added.
      </p>

      <div :class="['flex flex-col gap-3 border border-neutral-200 rounded-xl p-4 dark:border-neutral-800']">
        <FieldInput
          :model-value="pendingName"
          label="Name"
          placeholder="e.g. Character portrait"
          @update:model-value="value => pendingName = value ?? ''"
        />

        <label :class="['flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400']">
          <span>Graph file (the server's exported API format JSON)</span>
          <input type="file" accept="application/json,.json" :class="['text-xs']" @change="onGraphChosen">
        </label>

        <template v-if="pendingNodes.length > 0">
          <FieldSelect
            :model-value="promptNodeId"
            label="Prompt node"
            :options="nodeOptions"
            @update:model-value="value => promptNodeId = value ?? ''"
          />
          <FieldSelect
            v-if="promptNodeId"
            :model-value="promptProperty"
            label="Prompt field"
            :options="propertyOptions(promptNodeId)"
            @update:model-value="value => promptProperty = value ?? ''"
          />
          <FieldSelect
            :model-value="imageNodeId"
            label="Source image node (optional)"
            :options="[{ label: 'None — text to image', value: '' }, ...nodeOptions]"
            @update:model-value="value => imageNodeId = value ?? ''"
          />
          <FieldSelect
            v-if="imageNodeId"
            :model-value="imageProperty"
            label="Source image field"
            :options="propertyOptions(imageNodeId)"
            @update:model-value="value => imageProperty = value ?? ''"
          />
          <Button @click="saveWorkflow">
            Add workflow
          </Button>
        </template>

        <p v-if="importError" :class="['text-xs text-red-500']">
          {{ importError }}
        </p>
      </div>
    </div>

    <div :class="['flex justify-end border-t border-neutral-100 pt-4 dark:border-neutral-800']">
      <button
        type="button"
        :class="['text-xs text-neutral-500 transition-colors hover:text-neutral-800 dark:hover:text-neutral-200']"
        @click="resetProvider"
      >
        Reset this provider's settings
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import type {
  InferenceProviderManifest,
  ProviderConfigField,
  ProviderKind,
  ProviderProfileDescriptor,
  ProviderProfileId,
  ProviderSettingsDeclaration,
} from '@proj-airi/inference-sdk/provider-contract'
import type { ProfileIssue } from '@proj-airi/stage-ui/libs/inference'

import {
  activeProfileId,
  canStoreProfiles,
  listProfiles,
  listProviderManifests,
  mintProfileId,
  profileDeclaration,
  readProfile,
  removeProfile,
  saveProfile,
  setActiveProfile,
} from '@proj-airi/stage-ui/libs/inference'
import { Button, Checkbox, DoubleCheckButton, Input, Select } from '@proj-airi/ui'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

/** The taxonomy's reading order, and the order this page groups providers in. */
const KIND_ORDER: readonly ProviderKind[] = [
  'convert',
  'generate',
  'decide',
  'measure',
]

const KIND_ICONS: Record<ProviderKind, string> = {
  convert: 'i-solar:transfer-horizontal-bold-duotone',
  generate: 'i-solar:magic-stick-3-bold-duotone',
  decide: 'i-solar:branching-paths-up-bold-duotone',
  measure: 'i-solar:graph-bold-duotone',
}

type DraftValue = string | number | boolean | undefined

interface ProviderRow {
  manifest: InferenceProviderManifest
  declaration: ProviderSettingsDeclaration | undefined
  profiles: ProviderProfileDescriptor[]
  activeId: ProviderProfileId
  /** False when the provider declares a form but keeps no profiles behind it. */
  canStore: boolean
}

interface ProviderGroup {
  kind: ProviderKind
  title: string
  providers: ProviderRow[]
}

interface ProfileForm {
  providerId: string
  profileId: ProviderProfileId
  isNew: boolean
  displayName: string
  values: Record<string, DraftValue>
}

const { t, te } = useI18n()

function translated(key: string): string {
  return te(key)
    ? t(key)
    : key
}

const groups = ref<ProviderGroup[]>([])

const form = ref<ProfileForm | null>(null)
const issues = ref<ProfileIssue[]>([])
const pageIssues = ref<ProfileIssue[]>([])
const isSaving = ref(false)

const formFields = computed<readonly ProviderConfigField[]>(() => {
  const current = form.value
  return current
    ? (profileDeclaration(current.providerId)?.fields ?? [])
    : []
})

const formDisplayName = computed(() => form.value?.displayName ?? '')

const generalIssues = computed(() => {
  const declared = new Set(formFields.value.map(field => field.id))
  // An issue naming a field this declaration does not have has nowhere to go inline.
  return issues.value.filter(issue => !issue.field || !declared.has(issue.field))
})

let reloadToken = 0

/**
 * Re-read the providers and the bindings.
 *
 * Profiles belong to the providers now, so there is nothing local to subscribe to:
 * the page asks each one what it holds after the user changes it.
 */
async function reload() {
  // A save, a removal and a binding change can overlap an older load; only the latest
  // answer may replace what is on screen.
  const token = ++reloadToken
  const manifests = listProviderManifests()

  const loaded = await Promise.all(KIND_ORDER.map(async (kind) => {
    const providers = await Promise.all(
      manifests
        .filter(manifest => manifest.kind === kind)
        .map(async (manifest): Promise<ProviderRow> => {
          const declaration = profileDeclaration(manifest.id)
          return {
            manifest,
            declaration,
            profiles: await listProfiles(manifest.id),
            activeId: activeProfileId(manifest.id),
            canStore: declaration
              ? await canStoreProfiles(manifest.id)
              : false,
          }
        }),
    )

    return {
      kind,
      title: translated(`settings.pages.providers.inference.groups.${kind}`),
      providers,
    }
  }))

  if (token !== reloadToken)
    return
  groups.value = loaded.filter(group => group.providers.length > 0)
}

function initialValues(
  fields: ReadonlyArray<ProviderConfigField>,
  stored: Readonly<Record<string, unknown>> | undefined,
): Record<string, DraftValue> {
  const values: Record<string, DraftValue> = {}
  for (const field of fields) {
    const raw = stored?.[field.id] ?? field.default

    if (field.secret) {
      // A stored secret is never rendered back into its field.
      values[field.id] = ''
      continue
    }

    if (field.kind === 'boolean') {
      values[field.id] = raw === true
      continue
    }

    if (field.kind === 'number') {
      values[field.id] = typeof raw === 'number'
        ? raw
        : undefined
      continue
    }

    values[field.id] = typeof raw === 'string'
      ? raw
      : ''
  }
  return values
}

function openCreate(providerId: string) {
  const declaration = profileDeclaration(providerId)
  if (!declaration)
    return

  form.value = {
    providerId,
    profileId: mintProfileId(),
    isNew: true,
    displayName: '',
    values: initialValues(declaration.fields, undefined),
  }
  issues.value = []
  pageIssues.value = []
}

async function openEdit(providerId: string, profile: ProviderProfileDescriptor) {
  const declaration = profileDeclaration(providerId)
  if (!declaration)
    return

  const read = await readProfile(providerId, profile.id)
  if (!read.ok) {
    form.value = null
    pageIssues.value = issuesOf(read)
    return
  }

  form.value = {
    providerId,
    profileId: profile.id,
    isNew: false,
    displayName: profile.displayName ?? '',
    values: initialValues(declaration.fields, read.values),
  }
  issues.value = []
  pageIssues.value = []
}

function closeForm() {
  form.value = null
  issues.value = []
}

function setDraft(fieldId: string, value: unknown) {
  const current = form.value
  if (!current)
    return

  if (typeof value === 'number' || typeof value === 'boolean')
    current.values[fieldId] = value
  else if (value === undefined || value === null)
    current.values[fieldId] = undefined
  else
    current.values[fieldId] = String(value)

  issues.value = []
}

function setDisplayName(value: unknown) {
  if (form.value) {
    form.value.displayName = value === undefined || value === null
      ? ''
      : String(value)
  }
  issues.value = []
}

function textValue(fieldId: string): string {
  const value = form.value?.values[fieldId]
  return typeof value === 'string'
    ? value
    : ''
}

function numberValue(fieldId: string): number | undefined {
  const value = form.value?.values[fieldId]
  return typeof value === 'number'
    ? value
    : undefined
}

function booleanValue(fieldId: string): boolean {
  return form.value?.values[fieldId] === true
}

function secretPlaceholder(field: ProviderConfigField): string {
  return field.secret && form.value && !form.value.isNew
    ? t('settings.pages.providers.inference.secret_unchanged')
    : ''
}

function optionsFor(field: ProviderConfigField) {
  return (field.options ?? []).map(option => ({
    label: translated(option.label),
    value: option.value,
  }))
}

function issuesFor(fieldId: string): ProfileIssue[] {
  return issues.value.filter(issue => issue.field === fieldId)
}

function issuesOf(failure: { issues: ProfileIssue[], code: string, message: string }): ProfileIssue[] {
  return failure.issues.length > 0
    ? failure.issues
    : [
        { code: failure.code, message: failure.message },
      ]
}

function issueText(issue: ProfileIssue): string {
  return issue.message || t('settings.pages.providers.inference.issue_fallback')
}

function valuesForWrite(declaration: ProviderSettingsDeclaration): Record<string, unknown> {
  const current = form.value
  if (!current)
    return {}

  const values: Record<string, unknown> = {}
  for (const field of declaration.fields) {
    const value = current.values[field.id]
    // `readProfile` never returns a secret, so an empty box means "unchanged": leaving
    // the key out is how the provider is told to keep the value it already holds.
    if (value === undefined || value === '')
      continue
    values[field.id] = value
  }
  return values
}

async function save() {
  const current = form.value
  if (!current)
    return

  const declaration = profileDeclaration(current.providerId)
  if (!declaration)
    return

  isSaving.value = true
  try {
    const write = await saveProfile(
      current.providerId,
      current.profileId,
      valuesForWrite(declaration),
      current.displayName.trim(),
    )

    if (!write.ok) {
      issues.value = issuesOf(write)
      return
    }

    closeForm()
    pageIssues.value = []
    await reload()
  }
  finally {
    isSaving.value = false
  }
}

async function useProfile(providerId: string, id: ProviderProfileId) {
  setActiveProfile(providerId, id)
  await reload()
}

async function deleteProfile(providerId: string, id: ProviderProfileId) {
  const result = await removeProfile(providerId, id)
  if (!result.ok) {
    pageIssues.value = issuesOf(result)
    return
  }

  if (form.value?.profileId === id)
    closeForm()
  pageIssues.value = []
  await reload()
}

void reload()
</script>

<template>
  <div class="flex flex-col gap-6 pb-12">
    <header class="flex flex-col gap-1">
      <h2 class="text-lg text-neutral-700 font-semibold md:text-2xl dark:text-neutral-200">
        {{ t('settings.pages.providers.inference.title') }}
      </h2>
      <p class="max-w-3xl text-xs text-neutral-500 leading-relaxed sm:text-sm dark:text-neutral-400">
        {{ t('settings.pages.providers.inference.description') }}
      </p>
    </header>

    <div
      v-if="pageIssues.length"
      :class="[
        'flex flex-col gap-1 rounded-xl border p-3',
        'border-red-500/30 bg-red-500/10',
      ]"
    >
      <p
        v-for="(issue, index) in pageIssues"
        :key="`${issue.code}-${index}`"
        class="text-xs text-red-600 dark:text-red-400"
      >
        {{ issueText(issue) }}
      </p>
    </div>

    <section v-for="group in groups" :key="group.kind" class="flex flex-col gap-3">
      <div class="flex items-center gap-2 px-1">
        <div :class="[KIND_ICONS[group.kind], 'text-primary-500 text-base']" />
        <h3 class="text-xs text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">
          {{ group.title }}
        </h3>
      </div>

      <article
        v-for="row in group.providers"
        :key="row.manifest.id"
        :class="[
          'flex flex-col gap-3 rounded-2xl border p-4',
          'border-neutral-200/80 bg-white/70',
          'dark:border-neutral-800/80 dark:bg-neutral-900/60',
        ]"
      >
        <header class="flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0 flex items-center gap-2">
            <h4 class="truncate text-sm text-neutral-800 font-semibold dark:text-neutral-100">
              {{ row.manifest.name }}
            </h4>
            <span
              :class="[
                'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase',
                'bg-primary-500/10 text-primary-600',
                'dark:bg-primary-500/15 dark:text-primary-300',
              ]"
            >
              {{ group.title }} · {{ row.manifest.shape }}
            </span>
          </div>

          <Button
            v-if="row.declaration && row.canStore"
            :label="t('settings.pages.providers.inference.actions.new_profile')"
            icon="i-solar:add-circle-bold-duotone"
            size="sm"
            variant="secondary"
            @click="openCreate(row.manifest.id)"
          />
        </header>

        <div v-if="!row.declaration" class="flex flex-wrap items-center gap-2">
          <p class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('settings.pages.providers.inference.no_configuration') }}
          </p>
          <span
            :class="[
              'rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase',
              'bg-neutral-500/10 text-neutral-500',
              'dark:bg-neutral-500/20 dark:text-neutral-400',
            ]"
          >
            {{ t('settings.pages.providers.inference.default_profile') }}
          </span>
        </div>

        <p v-else-if="!row.canStore" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('settings.pages.providers.inference.cannot_store') }}
        </p>

        <div v-else class="flex flex-col gap-2">
          <div
            v-for="profile in row.profiles"
            :key="profile.id"
            :class="[
              'flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2',
              'bg-neutral-100/60 dark:bg-neutral-800/40',
            ]"
          >
            <div class="min-w-0 flex items-center gap-2">
              <div
                :class="[
                  'shrink-0 text-base',
                  profile.id === row.activeId
                    ? 'i-solar:check-circle-bold-duotone text-primary-500'
                    : 'i-solar:user-circle-bold-duotone text-neutral-400',
                ]"
              />
              <span class="truncate text-sm text-neutral-700 font-medium dark:text-neutral-200">
                {{ profile.displayName || profile.id }}
              </span>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <Button
                :label="t('settings.pages.providers.inference.actions.use_profile')"
                :icon="profile.id === row.activeId ? 'i-solar:check-circle-bold-duotone' : undefined"
                :disabled="profile.id === row.activeId"
                :aria-pressed="profile.id === row.activeId"
                size="sm"
                variant="secondary"
                @click="useProfile(row.manifest.id, profile.id)"
              />
              <Button
                :label="t('settings.pages.providers.inference.actions.edit')"
                icon="i-solar:pen-bold-duotone"
                size="sm"
                variant="secondary"
                @click="openEdit(row.manifest.id, profile)"
              />
              <DoubleCheckButton
                variant="danger"
                size="sm"
                @confirm="deleteProfile(row.manifest.id, profile.id)"
              >
                <template #default>
                  {{ t('settings.pages.providers.inference.actions.delete') }}
                </template>
                <template #confirm>
                  {{ t('settings.pages.providers.inference.actions.delete') }}
                </template>
                <template #cancel>
                  {{ t('settings.pages.providers.inference.actions.cancel') }}
                </template>
              </DoubleCheckButton>
            </div>
          </div>

          <div
            v-if="form && form.providerId === row.manifest.id"
            :class="[
              'mt-1 flex flex-col gap-3 rounded-xl border p-3',
              'border-neutral-200/80 dark:border-neutral-800/80',
            ]"
          >
            <div class="flex flex-col gap-1">
              <label class="text-sm text-neutral-700 font-medium dark:text-neutral-200">
                {{ t('settings.pages.providers.inference.display_name') }}
              </label>
              <Input
                :model-value="formDisplayName"
                @update:model-value="setDisplayName"
              />
            </div>

            <div v-for="field in formFields" :key="field.id" class="flex flex-col gap-1">
              <label class="flex items-center gap-1 text-sm text-neutral-700 font-medium dark:text-neutral-200">
                {{ translated(field.label) }}
                <span v-if="field.required" class="text-red-500">*</span>
              </label>
              <p v-if="field.description" class="text-xs text-neutral-500 dark:text-neutral-400">
                {{ translated(field.description) }}
              </p>

              <Checkbox
                v-if="field.kind === 'boolean'"
                :model-value="booleanValue(field.id)"
                @update:model-value="value => setDraft(field.id, value)"
              />

              <Input
                v-else-if="field.kind === 'number'"
                type="number"
                :model-value="numberValue(field.id)"
                :min="field.min"
                :max="field.max"
                :step="field.step"
                @update:model-value="value => setDraft(field.id, value)"
              />

              <Select
                v-else-if="field.kind === 'select'"
                :model-value="textValue(field.id)"
                :options="optionsFor(field)"
                @update:model-value="value => setDraft(field.id, value)"
              />

              <Input
                v-else
                :type="field.secret ? 'password' : 'text'"
                :model-value="textValue(field.id)"
                :placeholder="secretPlaceholder(field)"
                @update:model-value="value => setDraft(field.id, value)"
              />

              <p
                v-for="(issue, index) in issuesFor(field.id)"
                :key="`${issue.code}-${index}`"
                class="text-xs text-red-500"
              >
                {{ issueText(issue) }}
              </p>
            </div>

            <div
              v-if="generalIssues.length"
              class="flex flex-col gap-1 rounded-lg bg-red-500/10 p-3"
            >
              <p
                v-for="(issue, index) in generalIssues"
                :key="`${issue.code}-${index}`"
                class="text-xs text-red-600 dark:text-red-400"
              >
                {{ issueText(issue) }}
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <Button
                :label="t('settings.pages.providers.inference.actions.save')"
                icon="i-solar:diskette-bold-duotone"
                size="sm"
                :loading="isSaving"
                @click="save"
              />
              <Button
                :label="t('settings.pages.providers.inference.actions.cancel')"
                size="sm"
                variant="secondary"
                :disabled="isSaving"
                @click="closeForm"
              />
            </div>
          </div>
        </div>
      </article>
    </section>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: settings.pages.providers.inference.title
  subtitleKey: settings.title
  descriptionKey: settings.pages.providers.inference.description
  stageTransition:
    name: slide
</route>

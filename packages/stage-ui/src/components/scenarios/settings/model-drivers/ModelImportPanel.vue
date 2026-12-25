<script setup lang="ts">
/**
 * The host's model-import panel (§5.3).
 *
 * The host owns the dialog: it takes the input, hands the same files to every driver it asks, merges what they
 * report, orders the reports by confidence, shows the findings, and only commits what the user confirms. The driver
 * owns its format through the `IMPORT` entry this panel loads — `adapter.importEntry(driverId)`, which is resolved
 * and imported exactly like a mount, a panel or a picker.
 *
 * The input arrives one of two ways: `files` when a driver's picker already has them (a builtin it ships, a drop,
 * its own file input) — then the panel skips its chooser and goes straight to the parts the driver reported — or
 * from this panel's own input for a host-side import. Either way the same `File[]` is what probe reads and what
 * `confirmImport` receives, and only the driver that was handed the files is asked.
 *
 * Identity is the adapter's: this panel asks `adapter.mintModelId()`/`mintProfileId()` for each part it commits and
 * hands the ids to the driver, which writes under exactly them. The panel never mints, and the driver never does.
 *
 * The chrome is keyed (`settings.pages.models.model-drivers.import-panel.*`) because the panel is a placed surface:
 * the dev route, Settings → Model through `DriverModelDialog`, and a picker's `requestImport` all open it. What the
 * **driver** reports — probe names, warnings, planned fixes, blocking findings, skip reasons — is not translated
 * here: that is the driver's vocabulary about its own format, and rewriting it in the host would be guessing.
 */
import type {
  ModelDriverAdapter,
  ModelDriverId,
  ModelImportCommitEntry,
  ModelImportPart,
  ModelProbeResult,
} from '@proj-airi/stage-renderer-sdk'

import { Button } from '@proj-airi/ui'
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  adapter: ModelDriverAdapter
  /** The drivers to ask. A driver that ships no import entry is reported as skipped, not hidden. */
  driverIds: ModelDriverId[]
  /**
   * The input the caller already holds, when a picker handed it over.
   *
   * Present means the panel does not ask for a file: it probes these immediately and shows the parts. Absent (or
   * empty) means the host-side import, where the user picks from this panel's own input.
   */
  files?: File[]
}>()

const emit = defineEmits<{
  (event: 'imported', entries: ModelImportCommitEntry[]): void
  (event: 'cancel'): void
}>()

const { t } = useI18n()

interface ImportReport {
  driverId: ModelDriverId
  probe: ModelProbeResult
}

const chosen = shallowRef<File[]>([])
const reports = ref<ImportReport[]>([])
const skipped = ref<Array<{ driverId: ModelDriverId, reason: string }>>([])
const selected = ref(new Set<string>())
const probing = ref(false)
const committing = ref(false)
const error = ref<string>()
const acceptFindings = ref(false)

const keyOf = (driverId: ModelDriverId, partIndex: number) => `${driverId}:${partIndex}`

const selectedParts = computed(() => reports.value.flatMap(report =>
  report.probe.parts
    .filter(part => selected.value.has(keyOf(report.driverId, part.partIndex)))
    .map(part => ({ driverId: report.driverId, part }))),
)

const hasBlocking = computed(() => reports.value.some(report => (report.probe.blockingFindings?.length ?? 0) > 0))

function isSelected(driverId: ModelDriverId, part: ModelImportPart): boolean {
  return selected.value.has(keyOf(driverId, part.partIndex))
}

function toggle(driverId: ModelDriverId, part: ModelImportPart) {
  const next = new Set(selected.value)
  const key = keyOf(driverId, part.partIndex)
  if (next.has(key))
    next.delete(key)
  else
    next.add(key)
  selected.value = next
}

function formatBytes(bytes: number | undefined): string {
  if (!bytes)
    return ''
  if (bytes < 1024 * 1024)
    return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function onFileChange(event: Event) {
  const element = event.target as HTMLInputElement
  const picked = Array.from(element.files ?? [])
  // Cleared before the await, so picking the same file again still fires `change`.
  element.value = ''
  if (picked.length > 0)
    await probe(picked)
}

async function probe(picked: File[]) {
  probing.value = true
  error.value = undefined
  reports.value = []
  skipped.value = []
  selected.value = new Set()
  acceptFindings.value = false
  chosen.value = picked

  try {
    for (const driverId of props.driverIds) {
      const entry = await props.adapter.importEntry(driverId)
      if (!entry.ok) {
        skipped.value.push({ driverId, reason: entry.error.message })
        continue
      }
      if (!entry.value) {
        skipped.value.push({
          driverId,
          reason: t('settings.pages.models.model-drivers.import-panel.error.no-import-surface'),
        })
        continue
      }

      const result = await entry.value.probe({ files: picked })
      if (!result.ok) {
        skipped.value.push({ driverId, reason: `${result.error.code}: ${result.error.message}` })
        continue
      }

      reports.value.push({ driverId, probe: result.value })
    }

    // Confidence orders the reports; the user still confirms. An input nobody could read is not an error here —
    // the skipped list says why, and the user can try another file.
    reports.value.sort((left, right) => right.probe.confidence - left.probe.confidence)

    // Preselect what nothing is blocking. A report with blocking findings starts unselected and needs the
    // explicit "import anyway" below, because the host must not decide that for the user.
    const preselected = new Set<string>()
    for (const report of reports.value) {
      if (report.probe.blockingFindings?.length)
        continue
      for (const part of report.probe.parts)
        preselected.add(keyOf(report.driverId, part.partIndex))
    }
    selected.value = preselected
  }
  finally {
    probing.value = false
  }
}

/**
 * A picker handed the input over with the request, so there is nothing to ask for here: probe the files it was
 * given and go straight to the parts. A host-side import has no `files` and shows the chooser instead.
 */
watch(() => props.files, (files) => {
  if (files && files.length > 0)
    void probe(files)
}, { immediate: true })

async function commit() {
  const picked = chosen.value
  if (picked.length === 0 || committing.value || selectedParts.value.length === 0)
    return

  committing.value = true
  error.value = undefined
  const committed: ModelImportCommitEntry[] = []

  try {
    for (const report of reports.value) {
      const parts = report.probe.parts.filter(part => isSelected(report.driverId, part))
      if (parts.length === 0)
        continue

      const result = await report.probe.confirmImport({
        selections: parts.map(part => ({
          partIndex: part.partIndex,
          // The adapter's ids, one pair per committed part: the driver writes under exactly these and echoes them.
          modelId: props.adapter.mintModelId(),
          profileId: props.adapter.mintProfileId(),
        })),
        input: { files: picked },
        ...(acceptFindings.value && report.probe.blockingFindings?.length
          ? { force: true }
          : {}),
      })

      if (!result.ok) {
        error.value = `${report.driverId}: ${result.error.message}`
        continue
      }
      committed.push(...result.value.entries)
    }

    if (committed.some(entry => entry.result.ok))
      emit('imported', committed)
    else if (!error.value)
      error.value = t('settings.pages.models.model-drivers.import-panel.error.nothing-imported')
  }
  finally {
    committing.value = false
  }
}
</script>

<template>
  <div :class="['flex flex-col gap-4', 'text-sm']">
    <div :class="['flex flex-col gap-1.5']">
      <template v-if="props.files?.length">
        <span :class="['text-xs text-neutral-500 font-medium dark:text-neutral-400']">{{ t('settings.pages.models.model-drivers.import-panel.input') }}</span>
        <div :class="['flex items-center gap-2 border border-neutral-200 rounded-lg bg-neutral-50 px-3 py-2', 'dark:border-neutral-800 dark:bg-neutral-800/40']">
          <div :class="['i-solar:folder-with-files-bold-duotone shrink-0 text-base text-neutral-400']" />
          <span :class="['break-all text-xs text-neutral-700 dark:text-neutral-200']">{{ props.files.map(file => file.name).join(', ') }}</span>
        </div>
      </template>
      <template v-else>
        <label :class="['text-xs text-neutral-500 font-medium dark:text-neutral-400']" for="model-import-file">{{ t('settings.pages.models.model-drivers.import-panel.archive') }}</label>
        <input
          id="model-import-file"
          type="file"
          multiple
          :class="[
            'w-full border border-neutral-200 rounded-lg bg-neutral-50 px-3 py-1.5',
            'text-xs text-neutral-600',
            'file:mr-3 file:border-0 file:rounded-md file:bg-neutral-200 file:px-2.5 file:py-1 file:text-neutral-800 file:font-medium',
            'dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-300',
            'dark:file:bg-neutral-700 dark:file:text-neutral-100',
          ]"
          :disabled="probing || committing"
          @change="onFileChange"
        >
      </template>
      <div v-if="probing" :class="['flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400']">
        <div :class="['i-svg-spinners:ring-resize size-3.5']" />
        {{ t('settings.pages.models.model-drivers.import-panel.probing') }}
      </div>
    </div>

    <div v-if="error" :class="['border border-red-500/30 rounded-lg bg-red-500/5 p-3', 'text-xs text-red-600 dark:text-red-300']">
      {{ error }}
    </div>

    <div
      v-for="report in reports"
      :key="report.driverId"
      :class="['flex flex-col gap-3 border border-neutral-200 rounded-xl bg-neutral-50/70 p-3', 'dark:border-neutral-800 dark:bg-neutral-800/30']"
    >
      <div :class="['flex flex-wrap items-center justify-between gap-2']">
        <span :class="['text-sm text-neutral-900 font-semibold dark:text-neutral-100']">{{ report.probe.name ?? report.driverId }}</span>
        <span :class="['rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400']">
          {{ report.driverId }} · {{ t('settings.pages.models.model-drivers.import-panel.confidence', { confidence: Math.round(report.probe.confidence * 100) }) }}
        </span>
      </div>

      <div v-if="report.probe.warnings?.length" :class="['flex flex-col gap-1 border border-amber-500/25 rounded-lg bg-amber-500/5 px-3 py-2', 'text-xs text-amber-700 dark:text-amber-300']">
        <div v-for="warning in report.probe.warnings" :key="warning">
          ⚠ {{ warning }}
        </div>
      </div>
      <div v-if="report.probe.plannedFixes?.length" :class="['flex flex-col gap-1', 'text-xs text-neutral-600 dark:text-neutral-400']">
        <div v-for="fix in report.probe.plannedFixes" :key="fix">
          ↻ {{ fix }}
        </div>
      </div>
      <div v-if="report.probe.blockingFindings?.length" :class="['flex flex-col gap-1 border border-red-500/20 rounded-lg bg-red-500/5 px-3 py-2', 'text-xs text-red-600 dark:text-red-300']">
        <div v-for="finding in report.probe.blockingFindings" :key="finding">
          ✕ {{ finding }}
        </div>
      </div>

      <div v-if="report.probe.parts.length === 0" :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        {{ t('settings.pages.models.model-drivers.import-panel.no-model') }}
      </div>

      <label
        v-for="part in report.probe.parts"
        :key="part.partIndex"
        :class="[
          'flex items-start gap-2.5 border rounded-lg px-3 py-2 transition-colors',
          isSelected(report.driverId, part)
            ? 'border-primary-500/40 bg-primary-500/5 dark:bg-primary-500/10'
            : 'border-neutral-200 bg-white hover:border-neutral-300 dark:border-neutral-700 dark:bg-neutral-900/40 dark:hover:border-neutral-600',
          committing ? 'cursor-default opacity-60' : 'cursor-pointer',
        ]"
      >
        <input
          type="checkbox"
          :class="['mt-0.5 size-3.5 shrink-0 accent-primary-500', committing ? 'cursor-default' : 'cursor-pointer']"
          :checked="isSelected(report.driverId, part)"
          :disabled="committing"
          @change="toggle(report.driverId, part)"
        >
        <span :class="['flex min-w-0 flex-col gap-0.5']">
          <span :class="['text-xs text-neutral-900 font-medium dark:text-neutral-100']">
            {{ part.name }}
            <span v-if="part.meta.format" :class="['font-normal text-neutral-500 dark:text-neutral-400']">· {{ part.meta.format }}</span>
            <span v-if="part.meta.sizeBytes" :class="['font-normal text-neutral-500 dark:text-neutral-400']">· {{ formatBytes(part.meta.sizeBytes) }}</span>
          </span>
          <span v-if="part.meta.suggestedProfileName" :class="['text-[10px] text-neutral-500 dark:text-neutral-400']">
            {{ t('settings.pages.models.model-drivers.import-panel.default-profile', { name: part.meta.suggestedProfileName }) }}
          </span>
        </span>
      </label>
    </div>

    <div v-if="skipped.length" :class="['flex flex-col gap-1 border border-neutral-200 rounded-lg bg-neutral-50 px-3 py-2', 'text-xs text-neutral-500 dark:border-neutral-800 dark:bg-neutral-800/30 dark:text-neutral-400']">
      <div v-for="entry in skipped" :key="entry.driverId">
        {{ entry.driverId }}: {{ entry.reason }}
      </div>
    </div>

    <label v-if="hasBlocking" :class="['flex items-center gap-2', 'text-xs text-amber-700 dark:text-amber-300']">
      <input v-model="acceptFindings" type="checkbox" :class="['size-3.5 accent-amber-500']" :disabled="committing">
      {{ t('settings.pages.models.model-drivers.import-panel.import-anyway') }}
    </label>

    <div :class="['flex items-center justify-end gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800']">
      <Button variant="secondary" size="sm" :label="t('settings.pages.models.model-drivers.import-panel.cancel')" :disabled="committing" @click="emit('cancel')" />
      <Button
        variant="primary"
        size="sm"
        :label="committing
          ? t('settings.pages.models.model-drivers.import-panel.importing')
          : t('settings.pages.models.model-drivers.import-panel.import', { count: selectedParts.length })"
        :loading="committing"
        :disabled="probing || committing || selectedParts.length === 0"
        @click="commit"
      />
    </div>
  </div>
</template>

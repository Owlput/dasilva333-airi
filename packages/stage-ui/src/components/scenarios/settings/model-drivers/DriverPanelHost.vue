<script setup lang="ts">
/**
 * The host frame for a driver's own panels (§5.6, §11).
 *
 * The host supplies the chrome — title, tabs, scrolling, padding — and the driver supplies the body. The `services`
 * prop is the container this window activated the driver with, so a panel edits driver storage or sends cues and
 * never host state.
 *
 * The selector row is the frame's by default, and can be handed out when a surface renders it somewhere better:
 * `showSelector: false` plus `panelId`/`update:panelId` makes the open panel the owner's state, and `panels` reports
 * the list (labels already resolved) so the owner can draw it without knowing what a declaration is. Settings → Model
 * does exactly that — the driver's panels become the settings sidebar on that page.
 *
 * Two cases are deliberate:
 *
 *   - **a driver with no running entry has no container**, so there is nothing to hand a panel. The host shows the
 *     fallback rather than mounting a component whose `services` prop would be a lie;
 *   - **a prompt fault is a state, not an error.** A prompt-capable driver that published nothing for this model
 *     shows that here, because this is the surface that can fix it (D5, D-17).
 */
import type {
  HostServices,
  ModelDriverAdapter,
  ModelDriverId,
  ModelDriverPanelDeclaration,
  ModelDriverPanelHostSurface,
  ModelDriverPanelProps,
  PromptPublicationState,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from '@proj-airi/stage-renderer-sdk'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { loadPanelDeclarations } from '../../../../libs/model-drivers/panel-declarations'

const props = withDefaults(defineProps<{
  adapter: ModelDriverAdapter
  driverId: ModelDriverId
  modelId: string
  profileId?: string
  mountId?: string
  surface: RendererMountSurfaceKind
  hostSurface: ModelDriverPanelHostSurface
  readiness: RendererMountReadinessState
  readOnly?: boolean
  /**
   * The panel to open, owned by the surface when the selector lives outside this frame.
   *
   * Absent, the frame opens the first declaration (its own behaviour) and reports the choice through
   * `update:panelId`; the owner can then control it from wherever its selector is.
   */
  panelId?: string
  /**
   * Whether this frame draws its own selector row.
   *
   * Off when the owner renders the selector somewhere else — Settings → Model puts it in the settings sidebar, which
   * is the page's navigation instead of the hub's. A frame with no selector of its own must still be told which panel
   * to open (`panelId`), or it shows the first and nothing on screen can change it.
   */
  showSelector?: boolean
  /**
   * The store's state for this `(model, profile)`, from `HostPromptService.stateFor`.
   *
   * The panel does not read the prompt store itself — that is host data, and a panel edits driver state — so the
   * surface that owns the store passes the answer in.
   */
  promptState?: PromptPublicationState
}>(), {
  showSelector: true,
})

const emit = defineEmits<{
  'update:panelId': [id: string]
  'panels': [panels: Array<{ id: string, label: string }>]
}>()

const declarations = ref<ModelDriverPanelDeclaration[]>([])
const activeId = ref<string>()
const body = shallowRef<unknown>()
const error = ref<string>()

const { t, te } = useI18n()

/**
 * Resolve one tab label.
 *
 * A declaration is built outside any component instance, so it cannot call `useI18n()` itself: the contract says the
 * label is "tab title's i18n key or a raw name" and the host resolves it, falling back to the raw value. A driver ships
 * its own records (P3-D23), so a host that merged that bundle gets words and one that did not shows the key — visibly
 * missing rather than silently wrong.
 */
function labelFor(declaration: ModelDriverPanelDeclaration): string {
  return te(declaration.label)
    ? t(declaration.label)
    : declaration.label
}

/**
 * The panels this driver offers, with labels already resolved.
 *
 * Emitted rather than exposed so a surface can render the selector itself without learning how a declaration works or
 * how a label is translated: it gets words and ids. The label resolution is reactive, so a locale change re-emits.
 */
const panelItems = computed(() => declarations.value.map(declaration => ({
  id: declaration.id,
  label: labelFor(declaration),
})))

watch(panelItems, (items) => {
  emit('panels', items.map(item => ({ ...item })))
}, { immediate: true })

const services = ref<HostServices>()

const panelProps = computed<ModelDriverPanelProps | undefined>(() => {
  if (!services.value)
    return undefined
  return {
    modelId: props.modelId,
    ...(props.profileId
      ? { profileId: props.profileId }
      : {}),
    ...(props.mountId
      ? { mountId: props.mountId }
      : {}),
    surface: props.surface,
    hostSurface: props.hostSurface,
    readiness: props.readiness,
    ...(props.readOnly !== undefined
      ? { readOnly: props.readOnly }
      : {}),
    services: services.value,
  }
})

/**
 * A prompt-capable driver that published nothing is a **fault**, and it is visibly different from an empty
 * publication: `('', [])` is a stored value, `undefined` is nothing published at all.
 */
const promptFault = computed(() => props.promptState === 'missing')

async function loadPanel(id: string | undefined) {
  const declaration = declarations.value.find(candidate => candidate.id === id)
  if (!declaration) {
    body.value = undefined
    return
  }
  try {
    const module = await declaration.component()
    body.value = module.default
  }
  catch (cause) {
    error.value = t('settings.pages.models.model-drivers.panel.error.panel-failed', {
      id: declaration.id,
      message: errorMessageFrom(cause) ?? (String(cause)),
    })
    body.value = undefined
  }
}

async function load() {
  // The entry runs in this window (the surface started it), so the container exists; asking for it first keeps a
  // panel from mounting against a `services` object that is not there yet.
  const entry = await props.adapter.ensureEntry(props.driverId)
  if (!entry.ok)
    error.value = entry.error.message
  // `servicesFor` answers from a plain map, so it is read after the entry started rather than in a computed: the map is
  // not reactive, and a computed that read it before would cache "no services" for this frame's whole life.
  services.value = props.adapter.servicesFor(props.driverId)

  const resolved = await loadPanelDeclarations(
    request => props.adapter.loadEntryModule(request),
    props.driverId,
  )
  if (!resolved.ok) {
    error.value = resolved.error.message
    return
  }

  declarations.value = resolved.value.filter(declaration =>
    !declaration.surfaces || declaration.surfaces.includes(props.surface))
  // An owner that names a panel wins, as long as this driver still offers it: a stale id (a driver update, another
  // model's declarations) would otherwise leave the frame with no body and a selector pointing at nothing.
  const preferred = props.panelId && declarations.value.some(declaration => declaration.id === props.panelId)
    ? props.panelId
    : declarations.value[0]?.id
  activeId.value = preferred
  if (preferred)
    emit('update:panelId', preferred)
  await loadPanel(activeId.value)
}

/** Open one panel, and tell the owner — the selector may be outside this frame. */
function selectPanel(id: string) {
  activeId.value = id
  emit('update:panelId', id)
}

watch(activeId, id => void loadPanel(id))
watch(() => props.panelId, (id) => {
  if (id && id !== activeId.value)
    activeId.value = id
})
watch(() => props.modelId, () => void load())

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="flex flex-col gap-3">
    <Callout v-if="error" theme="orange" :label="error" />

    <div
      v-if="showSelector && declarations.length > 1"
      :class="[
        'flex flex-wrap gap-1.5 rounded-xl p-1.5',
        'border border-neutral-200/70 bg-neutral-100/70 dark:border-neutral-800/70 dark:bg-neutral-900/60',
      ]"
    >
      <Button
        v-for="declaration in declarations"
        :key="declaration.id"
        size="sm"
        :variant="declaration.id === activeId ? 'primary' : 'ghost'"
        :aria-pressed="declaration.id === activeId"
        @click="selectPanel(declaration.id)"
      >
        {{ labelFor(declaration) }}
      </Button>
    </div>

    <Callout
      v-if="promptFault"
      theme="orange"
      :label="t('settings.pages.models.model-drivers.panel.prompt-fault')"
    />

    <component :is="body" v-if="body && panelProps" v-bind="panelProps" />

    <Callout
      v-else-if="!error && !services"
      theme="primary"
      :label="t('settings.pages.models.model-drivers.panel.no-services')"
    />

    <Callout
      v-else-if="!error"
      theme="primary"
      :label="t('settings.pages.models.model-drivers.panel.no-panel')"
    />
  </div>
</template>

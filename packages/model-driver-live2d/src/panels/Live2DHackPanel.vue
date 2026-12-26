<script setup lang="ts">
/**
 * L-HACK on the driver (the Live2D sibling of the VRM panel).
 *
 * It inspects and edits **the driver's own renderer**, not a renderer AIRI drew: it finds that object through
 * `authoring/live` — the driver's private index of what it is drawing in this window — and touches it only through
 * `Live2DAuthoring`. That is why the panel lives in this package. A texture is a PIXI `Texture` and a drawable is a
 * Cubism core index; a host page that knew those would be a second renderer, and one that had to reach a mount's canvas
 * would be the thing RFC §8.2 exists to prevent.
 *
 * Five tabs, five questions:
 *
 *   - **Drawables** — the model's parts as a tree, the drawables inside each, and what an author needs about one: its
 *     atlas, its region on that atlas, its part, its draw and render order, its blend and its clipping masks. Hide it or
 *     solo it. A live edit only: the archive never learns about it, and reloading the model restores every part.
 *   - **Atlases** — the textures this model declares, with what each one paints, and the selected drawable's region
 *     outlined on its atlas.
 *   - **Forge** — swap an atlas, whole or **only the rectangle a drawable paints**, and erase a colour out of it. Every
 *     result is staged in `authoring/edits`; the export is the commit.
 *   - **Parameters** — the model's whole parameter deck with the ranges it declares, scrubbed live and pinned per model
 *     through the record the driver already keeps (`settings.model.{id}.parameters`), so a pin outlives the window.
 *   - **Blueprint** — what the stored archive says about itself: textures, motions, groups, hit areas, and the declared
 *     files that are not in the zip.
 *
 * Two things it cannot do, and says so rather than leaving a control that does nothing: *generate* an image (AIRI's
 * artistry lives in the host's stores and IPC, and a driver has neither), and patch the settings file (a descriptor edit
 * changes what the model means, and neither L-HACK nor its VRM sibling does that; the export writes pixels).
 *
 * The atlas↔drawable link is the one thing this panel does that the legacy one declared too complex to attempt: a
 * drawable's `textureIndices` names its atlas and its `vertexUvs` bound the rectangle it paints, so "which part of the
 * image is this mesh" is arithmetic, not guesswork.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { Live2DBlueprint } from '../authoring/blueprint'
import type { Live2DInspectableRenderer } from '../authoring/live'
import type { Live2DAtlas, Live2DDrawable, Live2DParameter, Live2DPart, Live2DUvRect } from '../live2d/view'
import type { Live2DParameterOverrides } from '../settings'

import { errorMessageFrom } from '@moeru/std'
import { RendererMountReadinessState } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, Input, Range, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { readBlueprint } from '../authoring/blueprint'
import { atlasEdits, clearAtlasEdits } from '../authoring/edits'
import { exportPatchedArchive } from '../authoring/export'
import { liveRendererFor, watchLiveRenderers } from '../authoring/live'
import { commitModelParameters, previewModelParameters, readModelParameters, setModelParameter } from '../settings'
import { live2dPreviewRenderer } from './preview-context'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

/** The renderer this panel is looking at, and everything it last said. */
const renderer = shallowRef<Live2DInspectableRenderer>()
const atlases = ref<Live2DAtlas[]>([])
const drawables = ref<Live2DDrawable[]>([])
const parts = ref<Live2DPart[]>([])
const parameters = ref<Live2DParameter[]>([])
const shows = ref(false)
const stagedCount = ref(0)

/** `true` once the renderer on this surface reports this panel's model as loaded, which is when there is a deck to read. */
const canEdit = computed(() => !props.readOnly)
const hasRenderer = computed(() => renderer.value !== undefined)

type Tab = 'drawables' | 'atlases' | 'forge' | 'parameters' | 'blueprint'

/** The tabs, in the order an author works: what exists, what paints it, edit it, tune it, read the archive. */
const TABS: Tab[] = [
  'drawables',
  'atlases',
  'forge',
  'parameters',
  'blueprint',
]
const activeTab = ref<Tab>('drawables')

/** Literal keys so the locale suite can find them: a computed key would be invisible to that check. */
function tabLabel(tab: Tab): string {
  if (tab === 'drawables')
    return t('model-drivers.live2d.lhack.tab-drawables')
  if (tab === 'atlases')
    return t('model-drivers.live2d.lhack.tab-atlases')
  if (tab === 'forge')
    return t('model-drivers.live2d.lhack.tab-forge')
  if (tab === 'parameters')
    return t('model-drivers.live2d.lhack.tab-parameters')
  return t('model-drivers.live2d.lhack.tab-blueprint')
}

const busy = ref(false)
const error = ref<string>()
const notice = ref<string>()

/** The atlas the Forge tab edits, and the drawable the Drawables tab selected. */
const selectedIndex = ref<number>()
const selectedDrawableId = ref<string>()

/** The atlas as it was when it was picked, and the last image this panel put on the model. */
const sourceUrl = ref<string>()
const resultUrl = ref<string>()

const selectedAtlas = computed(() => atlases.value.find(atlas => atlas.index === selectedIndex.value))
const selectedDrawable = computed(() => drawables.value.find(drawable => drawable.id === selectedDrawableId.value))
/** The part the selected drawable belongs to, when the model declares one it can name. */
const selectedPart = computed(() => parts.value.find(part => part.index === selectedDrawable.value?.part))

// ---------------------------------------------------------------------------------------------------------------
// Drawables: a part tree, filtered, with the row detail an author asks for.
// ---------------------------------------------------------------------------------------------------------------

/** Part indices whose children are shown. Collapsed is the default: a model has tens of parts and hundreds of meshes. */
const expanded = ref<Set<number>>(new Set())
const query = ref('')

interface PartGroup {
  part: Live2DPart
  depth: number
  drawables: Live2DDrawable[]
}

interface DrawableTree {
  groups: PartGroup[]
  /** Drawables whose part the model does not declare — a flat list under the tree, so nothing is unreachable. */
  orphans: Live2DDrawable[]
}

/**
 * The tree, already filtered.
 *
 * Built as rows rather than as nested objects so the template stays flat and a cycle in `parentIndices` (a hand-edited
 * model, or a moc the core barely parsed) cannot make the render recurse forever: `placed` and the depth cap end the
 * walk, and anything not reached from a root is offered as a root of its own at the end.
 */
const tree = computed<DrawableTree>(() => {
  const needle = query.value.trim().toLowerCase()
  const matches = (drawable: Live2DDrawable) => needle.length === 0 || drawable.id.toLowerCase().includes(needle)

  const children = new Map<number, Live2DPart[]>()
  const known = new Set<number>()
  for (const part of parts.value) {
    known.add(part.index)
    if (part.parent === undefined)
      continue
    const siblings = children.get(part.parent) ?? []
    siblings.push(part)
    children.set(part.parent, siblings)
  }
  for (const siblings of children.values())
    siblings.sort((left, right) => left.index - right.index)

  const byPart = new Map<number, Live2DDrawable[]>()
  for (const drawable of drawables.value) {
    const owned = byPart.get(drawable.part) ?? []
    owned.push(drawable)
    byPart.set(drawable.part, owned)
  }

  // A part earns a row when it, or something nested inside it, survives the filter — so a search for a mesh keeps its
  // ancestors visible instead of orphaning the match.
  const worthShowing = new Map<number, boolean>()
  const evaluate = (part: Live2DPart, seen: Set<number>): boolean => {
    const cached = worthShowing.get(part.index)
    if (cached !== undefined)
      return cached
    if (seen.has(part.index))
      return false
    seen.add(part.index)
    const own = (byPart.get(part.index) ?? []).some(matches)
    const nested = (children.get(part.index) ?? []).some(child => evaluate(child, seen))
    const value = own || nested || (needle.length > 0 && part.id.toLowerCase().includes(needle))
    worthShowing.set(part.index, value)
    return value
  }

  const groups: PartGroup[] = []
  const placed = new Set<number>()
  const walk = (part: Live2DPart, depth: number): void => {
    if (placed.has(part.index) || depth > 32)
      return
    placed.add(part.index)
    if (evaluate(part, new Set())) {
      groups.push({
        part,
        depth,
        drawables: (byPart.get(part.index) ?? []).filter(matches),
      })
    }
    for (const child of children.get(part.index) ?? [])
      walk(child, depth + 1)
  }

  for (const part of parts.value) {
    if (part.parent === undefined || !known.has(part.parent))
      walk(part, 0)
  }
  // Whatever a root walk did not reach (a parent cycle, an index the model lost) still gets a row at the top level.
  for (const part of parts.value)
    walk(part, 0)

  const orphans = drawables.value.filter(drawable => !known.has(drawable.part) && matches(drawable))
  return { groups, orphans }
})

/** Is this part's body folded away? A search always expands, or the match would be hidden behind a collapsed parent. */
function isCollapsed(index: number): boolean {
  return query.value.trim().length === 0 && !expanded.value.has(index)
}

function togglePart(index: number): void {
  const next = new Set(expanded.value)
  if (next.has(index))
    next.delete(index)
  else
    next.add(index)
  expanded.value = next
}

function expandAll(): void {
  expanded.value = new Set(parts.value.map(part => part.index))
}

function collapseAll(): void {
  expanded.value = new Set()
}

function selectDrawable(drawable: Live2DDrawable): void {
  selectedDrawableId.value = drawable.id
  if (drawable.atlas >= 0 && atlases.value.some(atlas => atlas.index === drawable.atlas)) {
    selectedIndex.value = drawable.atlas
    sourceUrl.value = atlases.value.find(atlas => atlas.index === drawable.atlas)?.url
  }
}

/** Hide or show one drawable. A live edit, and deliberately not staged: the archive has no per-drawable setting. */
function toggleDrawable(drawable: Live2DDrawable): void {
  const current = renderer.value
  if (!current || !canEdit.value)
    return
  if (!current.setDrawableHidden(drawable.id, !drawable.hidden))
    return
  drawables.value = current.drawables()
  parts.value = current.parts()
}

/** Hide everything except this one, the same way an inspector isolates a mesh. */
function soloDrawable(target: Live2DDrawable): void {
  const current = renderer.value
  if (!current || !canEdit.value)
    return
  for (const drawable of drawables.value)
    current.setDrawableHidden(drawable.id, drawable.id !== target.id)
  drawables.value = current.drawables()
  parts.value = current.parts()
}

function togglePartHidden(part: Live2DPart): void {
  const current = renderer.value
  if (!current || !canEdit.value)
    return
  const hide = part.hiddenDrawables < part.drawables
  if (!current.setPartHidden(part.id, hide))
    return
  drawables.value = current.drawables()
  parts.value = current.parts()
}

/** Isolate one part: hide every drawable the model declares that the part does not own. */
function soloPart(part: Live2DPart): void {
  const current = renderer.value
  if (!current || !canEdit.value)
    return
  const owned = new Set(drawables.value.filter(drawable => drawable.part === part.index || isInside(drawable.part, part.index)).map(drawable => drawable.id))
  for (const drawable of drawables.value)
    current.setDrawableHidden(drawable.id, !owned.has(drawable.id))
  drawables.value = current.drawables()
  parts.value = current.parts()
}

/** Is `partIndex` inside `ancestorIndex`, by walking up? Used to make a solo include the part's nested parts. */
function isInside(partIndex: number, ancestorIndex: number): boolean {
  let current = parts.value.find(part => part.index === partIndex)
  for (let guard = 0; current?.parent !== undefined && guard < 32; guard += 1) {
    if (current.parent === ancestorIndex)
      return true
    current = parts.value.find(part => part.index === current?.parent)
  }
  return false
}

function showAllDrawables(): void {
  const current = renderer.value
  if (!current || !canEdit.value)
    return
  for (const drawable of drawables.value)
    current.setDrawableHidden(drawable.id, false)
  drawables.value = current.drawables()
  parts.value = current.parts()
}

/** The atlas and the rectangle a drawable paints, if it has both — what the Forge needs to edit surgically. */
const drawableRegion = computed(() => {
  const drawable = selectedDrawable.value
  if (!drawable || drawable.atlas < 0 || !drawable.uv)
    return undefined
  return { atlas: drawable.atlas, uv: drawable.uv }
})

/**
 * Whether an edit would hit one rectangle rather than the whole atlas.
 *
 * A toggle as well as a fact: the author picks the mode, and the region mode is only offered when there is a rectangle
 * to fill. Declared before the code that reads it, because a `const` in a `<script setup>` is still a temporal dead zone
 * to anything that ran earlier — and `applyAtlas` is called from an event, not from setup, but the reading order should
 * not need that argument.
 */
const applyToRegion = ref(true)

/**
 * Whether a region edit is possible right now: a drawable with a rectangle on the atlas being edited, and an image to
 * paint it over. Without the image there is nothing to copy the rest of the atlas from, so the mode is not offered.
 */
const regionAvailable = computed(() => {
  const region = drawableRegion.value
  return region !== undefined && region.atlas === selectedIndex.value && Boolean(selectedAtlas.value?.url)
})

/** The box a region edit paints into, as CSS percentages, for the previews that outline it. */
function uvStyle(uv: Live2DUvRect | undefined): Record<string, string> | undefined {
  if (!uv)
    return undefined
  return {
    left: `${uv.x * 100}%`,
    top: `${uv.y * 100}%`,
    width: `${uv.width * 100}%`,
    height: `${uv.height * 100}%`,
  }
}

/** Jump to the atlas this drawable paints on, and outline its rectangle there. */
function showRegion(): void {
  const region = drawableRegion.value
  if (!region)
    return
  selectedIndex.value = region.atlas
  sourceUrl.value = atlases.value.find(atlas => atlas.index === region.atlas)?.url
  activeTab.value = 'atlases'
}

/** Jump to the Forge with this drawable's rectangle selected, ready for an upload. */
function repaintRegion(): void {
  const region = drawableRegion.value
  if (!region)
    return
  selectedIndex.value = region.atlas
  sourceUrl.value = atlases.value.find(atlas => atlas.index === region.atlas)?.url
  applyToRegion.value = true
  activeTab.value = 'forge'
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

function uvLabel(uv: Live2DUvRect): string {
  return `${percent(uv.x)}, ${percent(uv.y)} · ${percent(uv.width)} × ${percent(uv.height)}`
}

function blendLabel(drawable: Live2DDrawable): string | undefined {
  if (drawable.blend === 'additive')
    return t('model-drivers.live2d.lhack.blend-additive')
  if (drawable.blend === 'multiplicative')
    return t('model-drivers.live2d.lhack.blend-multiplicative')
  return undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Atlases: the deck, and what the selected drawable paints on each one.
// ---------------------------------------------------------------------------------------------------------------

function selectAtlas(atlas: Live2DAtlas): void {
  selectedIndex.value = atlas.index
  sourceUrl.value = atlas.url
  resultUrl.value = undefined
  activeTab.value = 'forge'
}

function downloadUrl(url: string | undefined, fileName: string): void {
  if (!url)
    return
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
}

function downloadAtlas(atlas: Live2DAtlas): void {
  downloadUrl(atlas.url, `atlas-${atlas.index}.png`)
}

function download(bytes: ArrayBuffer, fileName: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // A download reads the blob asynchronously, and revoking in the same tick cancels it in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** The region drawn over an atlas preview, when the selected drawable paints with that atlas. */
function regionOn(atlas: Live2DAtlas): Live2DUvRect | undefined {
  const region = drawableRegion.value
  return region && region.atlas === atlas.index
    ? region.uv
    : undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Forge: replace the whole atlas, or only the rectangle a drawable paints.
// ---------------------------------------------------------------------------------------------------------------

/**
 * Repaint one rectangle of an atlas.
 *
 * The composite is the whole point of the UV mapping: the atlas's own pixels are copied as they are, the new image is
 * drawn into the drawable's rectangle, and the result goes back through the same `replaceAtlas` an upload does. A
 * "surgical" edit that shipped the patch alone would replace the atlas with one small image stretched over everything.
 */
async function composeRegion(baseUrl: string, uv: Live2DUvRect, patchUrl: string): Promise<string> {
  const load = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('The image could not be decoded'))
    image.src = url
  })

  const [base, patch] = await Promise.all([
    load(baseUrl),
    load(patchUrl),
  ])
  const canvas = document.createElement('canvas')
  canvas.width = base.naturalWidth
  canvas.height = base.naturalHeight
  const context = canvas.getContext('2d')
  if (!context)
    throw new Error('This window has no 2D canvas to compose the atlas with')

  context.drawImage(base, 0, 0)
  // Rounded up so a rectangle that ends on a fraction of a pixel does not leave an unpainted seam.
  context.drawImage(
    patch,
    Math.floor(uv.x * canvas.width),
    Math.floor(uv.y * canvas.height),
    Math.ceil(uv.width * canvas.width),
    Math.ceil(uv.height * canvas.height),
  )
  return canvas.toDataURL('image/png')
}

/**
 * Stage one image on the live model. The renderer records the edit; this panel only says which atlas and which image.
 *
 * `region` is explicit rather than read from the toggle: the eraser works on the whole image it showed the user, and a
 * composed eraser result pushed through the region path would crop the atlas to one rectangle.
 */
async function applyAtlas(url: string, options: { region?: boolean } = {}): Promise<void> {
  const current = renderer.value
  const index = selectedIndex.value
  if (!current || index === undefined || !canEdit.value)
    return

  error.value = undefined
  notice.value = undefined
  busy.value = true
  try {
    const base = selectedAtlas.value?.url ?? sourceUrl.value
    const region = options.region ?? (applyToRegion.value && regionAvailable.value)
    const uv = drawableRegion.value?.uv
    let payload = url

    if (region) {
      // A region edit without the atlas it is a region *of* would silently become a whole-atlas replacement, which is
      // the opposite of what the mode promised. Refuse it instead.
      if (!base || !uv) {
        error.value = t('model-drivers.live2d.lhack.forge-region-unavailable')
        return
      }
      try {
        payload = await composeRegion(base, uv, url)
      }
      catch (cause) {
        error.value = errorMessageFrom(cause) ?? (String(cause))
        return
      }
    }

    if (!await current.replaceAtlas(index, payload)) {
      error.value = t('model-drivers.live2d.lhack.atlas-refused', { index })
      return
    }
    resultUrl.value = payload
    sync()
  }
  finally {
    busy.value = false
  }
}

const uploader = ref<HTMLInputElement>()

function triggerUpload(): void {
  uploader.value?.click()
}

function onUpload(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // Cleared so choosing the same file twice still reports a change; the File is already in hand.
  input.value = ''
  if (!file)
    return

  const reader = new FileReader()
  reader.onload = () => void applyAtlas(String(reader.result))
  reader.readAsDataURL(file)
}

// ---------------------------------------------------------------------------------------------------------------
// The eraser: pick a colour out of an atlas and make every pixel near it transparent.
// ---------------------------------------------------------------------------------------------------------------

const eraserCanvas = ref<HTMLCanvasElement>()
const eraserOpen = ref(false)
const eraserUrl = ref('')
const eraserPicked = ref<[number, number, number]>()
const eraserTolerance = ref(15)

function openEraser(url: string | undefined): void {
  if (!url)
    return
  eraserUrl.value = url
  eraserPicked.value = undefined
  eraserOpen.value = true
  void nextTick(() => {
    const canvas = eraserCanvas.value
    if (!canvas)
      return
    const image = new Image()
    image.onload = () => {
      canvas.width = image.width
      canvas.height = image.height
      canvas.getContext('2d')?.drawImage(image, 0, 0)
    }
    image.src = url
  })
}

function pickColour(event: MouseEvent): void {
  const canvas = eraserCanvas.value
  const context = canvas?.getContext('2d')
  if (!canvas || !context)
    return

  const rect = canvas.getBoundingClientRect()
  const x = Math.floor((event.clientX - rect.left) * (canvas.width / rect.width))
  const y = Math.floor((event.clientY - rect.top) * (canvas.height / rect.height))
  const pixel = context.getImageData(x, y, 1, 1).data
  eraserPicked.value = [pixel[0], pixel[1], pixel[2]]
  purgeNearPicked()
}

function purgeNearPicked(): void {
  const canvas = eraserCanvas.value
  const picked = eraserPicked.value
  const context = canvas?.getContext('2d')
  if (!canvas || !picked || !context)
    return

  const image = new Image()
  image.onload = () => {
    context.drawImage(image, 0, 0)
    const frame = context.getImageData(0, 0, canvas.width, canvas.height)
    const pixels = frame.data
    const [red, green, blue] = picked
    const tolerance = eraserTolerance.value
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const distance = Math.sqrt(
        (pixels[offset] - red) ** 2
        + (pixels[offset + 1] - green) ** 2
        + (pixels[offset + 2] - blue) ** 2,
      )
      if (distance <= tolerance)
        pixels[offset + 3] = 0
    }
    context.putImageData(frame, 0, 0)
  }
  image.src = eraserUrl.value
}

async function bakeEraser(): Promise<void> {
  const canvas = eraserCanvas.value
  if (!canvas)
    return
  let url: string
  try {
    url = canvas.toDataURL('image/png')
  }
  catch (cause) {
    // A canvas that came from another origin is tainted and cannot be read back; say so instead of throwing into the
    // click handler, where nothing would show it.
    error.value = errorMessageFrom(cause) ?? (String(cause))
    return
  }
  eraserOpen.value = false
  // The whole image, not a region: this is the image the user was shown and picked a colour in.
  await applyAtlas(url, { region: false })
}

// ---------------------------------------------------------------------------------------------------------------
// Parameters: the whole deck, pinned through the record the driver already keeps.
// ---------------------------------------------------------------------------------------------------------------

const pinned = ref<Live2DParameterOverrides>({})
const parameterQuery = ref('')

const visibleParameters = computed(() => {
  const needle = parameterQuery.value.trim().toLowerCase()
  if (needle.length === 0)
    return parameters.value
  return parameters.value.filter(parameter => parameter.id.toLowerCase().includes(needle))
})

const pinnedCount = computed(() => Object.keys(pinned.value).length)

function isPinned(id: string): boolean {
  return pinned.value[id] !== undefined
}

/** The value the slider sits at: the pin when there is one, else what the model rests at. */
function parameterValue(parameter: Live2DParameter): number {
  return pinned.value[parameter.id] ?? parameter.default
}

function parameterStep(parameter: Live2DParameter): number {
  const range = parameter.max - parameter.min
  if (!(range > 0))
    return 0.01
  if (range >= 200)
    return 1
  if (range >= 20)
    return 0.1
  return 0.01
}

function parameterText(parameter: Live2DParameter): string {
  return parameterValue(parameter).toFixed(2)
}

async function loadPinned(): Promise<void> {
  try {
    pinned.value = await readModelParameters(props.services, props.modelId)
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

/** Publish a pin to every window now; the record is written when the slider is released (`commitParameters`). */
function previewParameter(id: string, value: number): void {
  if (!canEdit.value)
    return
  error.value = undefined
  try {
    pinned.value = previewModelParameters(props.services, props.modelId, { ...pinned.value, [id]: value })
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

async function commitParameters(): Promise<void> {
  if (!canEdit.value)
    return
  try {
    await commitModelParameters(props.services, props.modelId)
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

/** A discrete edit — a removal, or the whole map — so it publishes and commits in one step. */
async function setPinned(id: string, value: number | undefined): Promise<void> {
  if (!canEdit.value)
    return
  error.value = undefined
  try {
    pinned.value = await setModelParameter(props.services, props.modelId, pinned.value, id, value)
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

async function unpinAll(): Promise<void> {
  if (!canEdit.value)
    return
  error.value = undefined
  try {
    pinned.value = previewModelParameters(props.services, props.modelId, {})
    await commitModelParameters(props.services, props.modelId)
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Blueprint: what the stored archive says about itself.
// ---------------------------------------------------------------------------------------------------------------

const blueprint = ref<Live2DBlueprint>()
const blueprintError = ref<string>()
const blueprintBusy = ref(false)

/**
 * The descriptor's files as one list: the moc, every texture, then the physics and pose.
 *
 * One list rather than four blocks, because they answer one question — is everything this model declares actually in the
 * zip — and a reader scanning for a missing file should not have to visit four sections to find it.
 */
const blueprintFileRows = computed<Live2DBlueprint['textures']>(() => {
  const value = blueprint.value
  if (!value)
    return []
  return [
    ...(value.moc
      ? [value.moc]
      : []),
    ...value.textures,
    ...(value.physics
      ? [value.physics]
      : []),
    ...(value.pose
      ? [value.pose]
      : []),
  ]
})

async function loadBlueprint(): Promise<void> {
  blueprintBusy.value = true
  blueprintError.value = undefined
  try {
    blueprint.value = await readBlueprint({ storage: props.services.storage, modelId: props.modelId })
  }
  catch (cause) {
    blueprintError.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    blueprintBusy.value = false
  }
}

function refresh(): void {
  sync()
  if (activeTab.value === 'blueprint')
    void loadBlueprint()
}

watch(activeTab, (tab) => {
  if (tab === 'blueprint' && !blueprint.value && !blueprintBusy.value)
    void loadBlueprint()
})

// ---------------------------------------------------------------------------------------------------------------
// Read the renderer, and commit the archive.
// ---------------------------------------------------------------------------------------------------------------

/**
 * Read everything the tabs show, from the one object that knows.
 *
 * `shows` is not "a renderer exists": the preview may be mounting, loading another model, or refused. Only a loaded
 * model is a deck, and showing an empty one beside a `MODEL_ERROR` would claim the model has no textures.
 */
function sync(): void {
  const current = renderer.value
  const state = current?.state()
  const loaded = state?.readiness === RendererMountReadinessState.MODEL_LOADED && state.modelId === props.modelId
  shows.value = loaded
  atlases.value = loaded && current
    ? current.atlases()
    : []
  drawables.value = loaded && current
    ? current.drawables()
    : []
  parts.value = loaded && current
    ? current.parts()
    : []
  parameters.value = loaded && current
    ? current.parameters()
    : []
  stagedCount.value = atlasEdits(props.modelId).size

  if (selectedIndex.value === undefined)
    selectedIndex.value = atlases.value[0]?.index
  if (selectedDrawableId.value && !drawables.value.some(drawable => drawable.id === selectedDrawableId.value))
    selectedDrawableId.value = undefined
  // The atlas a staged swap replaced is the new source for the next region edit; the picked "source" stays as it was,
  // so the before/after pair still means before and after.
  const atlas = selectedAtlas.value
  if (atlas && sourceUrl.value === undefined)
    sourceUrl.value = atlas.url
}

/**
 * Drop every staged edit and put the archive back on screen.
 *
 * A reload rather than a reverse swap: the original textures live in the archive and nowhere else once a swap has
 * happened, so re-reading the model is the only revert that is actually the original. `MODEL_LOADED → LOADING_MODEL` is
 * a declared transition, and the profile travels with the load, so the look survives the revert. It also restores the
 * drawables this panel hid, because a load clears the hidden set — which is why the button covers both.
 */
async function revertAll(): Promise<void> {
  const current = renderer.value
  if (!current || !canEdit.value)
    return

  error.value = undefined
  notice.value = undefined
  busy.value = true
  try {
    clearAtlasEdits(props.modelId)
    stagedCount.value = 0
    resultUrl.value = undefined
    const outcome = await current.load({
      modelId: props.modelId,
      ...(props.profileId
        ? { profileId: props.profileId }
        : {}),
    })
    if (!outcome.ok)
      error.value = outcome.refusal.message
    sync()
    sourceUrl.value = selectedAtlas.value?.url
  }
  finally {
    busy.value = false
  }
}

async function exportArchive(): Promise<void> {
  if (!canEdit.value)
    return

  error.value = undefined
  notice.value = undefined
  busy.value = true
  try {
    const patched = await exportPatchedArchive({
      storage: props.services.storage,
      modelId: props.modelId,
      edits: atlasEdits(props.modelId),
    })
    download(patched.archive, patched.fileName)
    notice.value = t('model-drivers.live2d.lhack.exported', { count: patched.patched })
    if (patched.skipped > 0)
      notice.value = `${notice.value} ${t('model-drivers.live2d.lhack.exported-skipped', { count: patched.skipped })}`
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    busy.value = false
  }
}

let withdrawal: (() => void) | undefined
let stopFollowing: (() => void) | undefined

/** A model or profile change is a new deck, a new pin set and a new archive: drop what belonged to the old one. */
function forget(): void {
  selectedDrawableId.value = undefined
  selectedIndex.value = undefined
  sourceUrl.value = undefined
  resultUrl.value = undefined
  blueprint.value = undefined
  expanded.value = new Set()
  void loadPinned()
}

function followRenderer(next: Live2DInspectableRenderer | undefined) {
  stopFollowing?.()
  stopFollowing = undefined
  renderer.value = next
  // A readiness or model change on this renderer is the only other thing that can change what the tabs answer.
  stopFollowing = next?.onChange(() => sync())
  sync()
}

let stopPreviewRenderer: (() => void) | undefined

onMounted(() => {
  withdrawal = watchLiveRenderers(props.surface, next => followRenderer(live2dPreviewRenderer.value ?? next))
  stopPreviewRenderer = watch(live2dPreviewRenderer, next => followRenderer(next ?? liveRendererFor(props.surface)))
  void loadPinned()
})

onUnmounted(() => {
  stopFollowing?.()
  stopFollowing = undefined
  stopPreviewRenderer?.()
  stopPreviewRenderer = undefined
  withdrawal?.()
  withdrawal = undefined
})

watch(() => props.modelId, () => forget())
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.live2d.lhack.title')"
    icon="i-solar:mask-h-bold-duotone"
    :description="t('model-drivers.live2d.lhack.description')"
  >
    <template v-if="stagedCount > 0" #badges>
      <StatusBadge tone="warning" icon="i-solar:magic-stick-3-bold-duotone">
        {{ t('model-drivers.live2d.lhack.staged', { count: stagedCount }) }}
      </StatusBadge>
    </template>

    <template #actions>
      <Button
        size="sm"
        variant="ghost"
        icon="i-solar:refresh-bold-duotone"
        :title="t('model-drivers.live2d.lhack.refresh')"
        :aria-label="t('model-drivers.live2d.lhack.refresh')"
        @click="refresh"
      />
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <div
      v-else
      :class="[
        'flex flex-col gap-3 rounded-xl p-3 text-neutral-200',
        'bg-neutral-950 ring-1 ring-neutral-800/80',
      ]"
    >
      <div v-if="notice" class="rounded-lg bg-emerald-500/10 p-2 text-xs text-emerald-300">
        {{ notice }}
      </div>

      <div v-if="!hasRenderer" class="rounded bg-neutral-800/60 p-3 text-xs text-neutral-400">
        {{ t('model-drivers.live2d.lhack.no-renderer') }}
      </div>

      <div v-else-if="!shows" class="rounded bg-neutral-800/60 p-3 text-xs text-neutral-400">
        {{ t('model-drivers.live2d.lhack.no-model') }}
      </div>

      <template v-else>
        <div :class="['flex gap-1 rounded-lg bg-white/5 p-1 text-[9px] font-bold tracking-widest uppercase']">
          <button
            v-for="tab of TABS"
            :key="tab"
            type="button"
            :class="['flex-1 rounded-md py-1.5 transition', activeTab === tab ? 'bg-purple-500 text-black' : 'text-neutral-400 hover:bg-white/5']"
            @click="activeTab = tab"
          >
            {{ tabLabel(tab) }}
          </button>
        </div>

        <!-- ---------------------------------------------------------------------------------------------- Drawables -->
        <div v-if="activeTab === 'drawables'" class="flex flex-col gap-2">
          <p class="text-[10px] text-neutral-500">
            {{ t('model-drivers.live2d.lhack.drawables-hint') }}
          </p>

          <div class="flex items-center gap-1">
            <div class="min-w-0 flex-1">
              <Input v-model="query" />
            </div>
            <Button size="sm" variant="secondary" @click="expandAll">
              {{ t('model-drivers.live2d.lhack.expand-all') }}
            </Button>
            <Button size="sm" variant="secondary" @click="collapseAll">
              {{ t('model-drivers.live2d.lhack.collapse-all') }}
            </Button>
          </div>
          <span class="text-[9px] text-neutral-600">{{ t('model-drivers.live2d.lhack.filter-drawables') }}</span>

          <p v-if="parts.length === 0 && drawables.length === 0" class="p-2 text-xs text-neutral-500 italic">
            {{ t('model-drivers.live2d.lhack.drawables-empty') }}
          </p>

          <div v-else class="max-h-96 flex flex-col overflow-y-auto pr-1">
            <div v-for="group in tree.groups" :key="group.part.index" class="flex flex-col">
              <div class="flex items-center justify-between gap-1 border-b border-white/5 rounded px-1 py-1 hover:bg-white/5" :style="{ paddingLeft: `${group.depth * 10 + 4}px` }">
                <button type="button" class="min-w-0 flex flex-1 items-center gap-1 text-left" @click="togglePart(group.part.index)">
                  <div :class="isCollapsed(group.part.index) ? 'i-solar:alt-arrow-right-bold' : 'i-solar:alt-arrow-down-bold'" class="size-3 shrink-0 text-neutral-500" />
                  <span class="truncate text-[11px] text-neutral-200 font-mono">{{ group.part.id }}</span>
                  <span :class="['shrink-0 rounded px-1 text-[9px]', group.part.hiddenDrawables > 0 ? 'bg-red-500/20 text-red-300' : 'bg-white/10 text-neutral-400']">
                    {{ t('model-drivers.live2d.lhack.part-count', { hidden: group.part.hiddenDrawables, total: group.part.drawables }) }}
                  </span>
                </button>
                <div class="flex shrink-0 items-center gap-1">
                  <button type="button" class="rounded p-1 hover:bg-white/10" :disabled="!canEdit" :title="t('model-drivers.live2d.lhack.solo')" @click="soloPart(group.part)">
                    <div i-solar:target-bold-duotone class="text-purple-400" />
                  </button>
                  <button type="button" class="rounded p-1 hover:bg-white/10" :disabled="!canEdit" @click="togglePartHidden(group.part)">
                    <div :class="group.part.hiddenDrawables >= group.part.drawables && group.part.drawables > 0 ? 'i-solar:eye-closed-bold-duotone text-red-400' : 'i-solar:eye-bold-duotone text-purple-400'" />
                  </button>
                </div>
              </div>

              <template v-if="!isCollapsed(group.part.index)">
                <div
                  v-for="drawable in group.drawables"
                  :key="drawable.id"
                  :class="['flex cursor-pointer items-center justify-between gap-1 rounded px-1 py-0.5 text-[11px] hover:bg-white/5', drawable.id === selectedDrawableId ? 'bg-purple-500/15 text-purple-200' : drawable.hidden ? 'text-neutral-500' : 'text-neutral-300']"
                  :style="{ paddingLeft: `${(group.depth + 1) * 10 + 14}px` }"
                  @click="selectDrawable(drawable)"
                >
                  <div class="min-w-0 flex items-center gap-1">
                    <span class="truncate font-mono">{{ drawable.id }}</span>
                    <span v-if="drawable.atlas >= 0" class="shrink-0 rounded bg-white/10 px-1 text-[8px] text-neutral-400">{{ t('model-drivers.live2d.lhack.drawable-atlas', { index: drawable.atlas }) }}</span>
                    <span v-if="blendLabel(drawable)" class="shrink-0 rounded bg-purple-500/20 px-1 text-[8px] text-purple-300">{{ blendLabel(drawable) }}</span>
                    <span v-if="drawable.masks > 0" class="shrink-0 rounded bg-white/10 px-1 text-[8px] text-neutral-400">{{ drawable.masks }}×</span>
                  </div>
                  <div class="flex shrink-0 items-center gap-1">
                    <button type="button" class="rounded p-0.5 hover:bg-white/10" :disabled="!canEdit" :title="t('model-drivers.live2d.lhack.solo')" @click.stop="soloDrawable(drawable)">
                      <div i-solar:target-bold-duotone class="text-purple-400" />
                    </button>
                    <button type="button" class="rounded p-0.5 hover:bg-white/10" :disabled="!canEdit" @click.stop="toggleDrawable(drawable)">
                      <div :class="drawable.hidden ? 'i-solar:eye-closed-bold-duotone text-red-400' : 'i-solar:eye-bold-duotone text-purple-400'" class="text-xs" />
                    </button>
                  </div>
                </div>
              </template>
            </div>

            <!-- A drawable whose part the model does not declare is still reachable, at the top level. -->
            <div
              v-for="drawable in tree.orphans"
              :key="drawable.id"
              :class="['flex cursor-pointer items-center justify-between gap-1 rounded px-1 py-0.5 text-[11px] hover:bg-white/5', drawable.id === selectedDrawableId ? 'bg-purple-500/15 text-purple-200' : drawable.hidden ? 'text-neutral-500' : 'text-neutral-300']"
              :style="{ paddingLeft: '4px' }"
              @click="selectDrawable(drawable)"
            >
              <div class="min-w-0 flex items-center gap-1">
                <span class="truncate font-mono">{{ drawable.id }}</span>
                <span v-if="drawable.atlas >= 0" class="shrink-0 rounded bg-white/10 px-1 text-[8px] text-neutral-400">{{ t('model-drivers.live2d.lhack.drawable-atlas', { index: drawable.atlas }) }}</span>
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <button type="button" class="rounded p-0.5 hover:bg-white/10" :disabled="!canEdit" @click.stop="toggleDrawable(drawable)">
                  <div :class="drawable.hidden ? 'i-solar:eye-closed-bold-duotone text-red-400' : 'i-solar:eye-bold-duotone text-purple-400'" class="text-xs" />
                </button>
              </div>
            </div>
          </div>

          <div class="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
            <span class="text-[10px] text-neutral-500">{{ t('model-drivers.live2d.lhack.drawables-count', { count: drawables.length, parts: parts.length }) }}</span>
            <Button size="sm" variant="secondary" :disabled="!canEdit" @click="showAllDrawables">
              {{ t('model-drivers.live2d.lhack.show-all') }}
            </Button>
          </div>

          <!-- What the selected drawable is, and where it paints. -->
          <div class="border border-white/10 rounded-lg bg-white/5 p-2">
            <div class="text-[9px] text-purple-300 font-bold tracking-widest uppercase">
              {{ t('model-drivers.live2d.lhack.detail-title') }}
            </div>
            <p v-if="!selectedDrawable" class="mt-1 text-[10px] text-neutral-500 italic">
              {{ t('model-drivers.live2d.lhack.detail-none') }}
            </p>
            <div v-else class="mt-1 flex flex-col gap-1 text-[10px]">
              <div class="flex items-center justify-between gap-2">
                <span class="text-neutral-500">{{ t('model-drivers.live2d.lhack.detail-id') }}</span>
                <code class="truncate text-neutral-200">{{ selectedDrawable.id }}</code>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-neutral-500">{{ t('model-drivers.live2d.lhack.detail-part') }}</span>
                <code class="truncate text-neutral-200">{{ selectedPart?.id ?? t('model-drivers.live2d.lhack.detail-unparented') }}</code>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-neutral-500">{{ t('model-drivers.live2d.lhack.detail-atlas') }}</span>
                <span class="text-neutral-200">{{ selectedDrawable.atlas >= 0 ? t('model-drivers.live2d.lhack.drawable-atlas', { index: selectedDrawable.atlas }) : t('model-drivers.live2d.lhack.drawable-no-atlas') }}</span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-neutral-500">{{ t('model-drivers.live2d.lhack.detail-region') }}</span>
                <code class="truncate text-neutral-200">{{ selectedDrawable.uv ? uvLabel(selectedDrawable.uv) : '—' }}</code>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-neutral-500">{{ t('model-drivers.live2d.lhack.detail-order') }}</span>
                <code class="text-neutral-200">{{ selectedDrawable.drawOrder }} / {{ selectedDrawable.renderOrder }}</code>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-neutral-500">{{ t('model-drivers.live2d.lhack.detail-blend') }}</span>
                <span class="text-neutral-200">{{ blendLabel(selectedDrawable) ?? t('model-drivers.live2d.lhack.blend-normal') }}</span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-neutral-500">{{ t('model-drivers.live2d.lhack.detail-masks') }}</span>
                <span class="text-neutral-200">
                  {{ t('model-drivers.live2d.lhack.detail-mask-value', { count: selectedDrawable.masks }) }}<template v-if="selectedDrawable.invertedMask"> · {{ t('model-drivers.live2d.lhack.detail-mask-inverted') }}</template>
                </span>
              </div>
              <div class="mt-1 flex gap-1">
                <Button size="sm" variant="secondary" class="flex-1" :disabled="!drawableRegion" @click="showRegion">
                  {{ t('model-drivers.live2d.lhack.action-show-region') }}
                </Button>
                <Button size="sm" variant="primary" class="flex-1" :disabled="!drawableRegion || !canEdit" @click="repaintRegion">
                  {{ t('model-drivers.live2d.lhack.action-repaint-region') }}
                </Button>
              </div>
            </div>
          </div>
        </div>

        <!-- ------------------------------------------------------------------------------------------------- Atlases -->
        <div v-else-if="activeTab === 'atlases'" class="flex flex-col gap-2">
          <p v-if="atlases.length === 0" class="p-2 text-xs text-neutral-500 italic">
            {{ t('model-drivers.live2d.lhack.atlases-empty') }}
          </p>
          <div v-else class="grid grid-cols-2 gap-2">
            <div
              v-for="atlas in atlases"
              :key="atlas.index"
              :class="['group relative flex cursor-pointer flex-col gap-1 rounded-xl border p-2 transition', selectedIndex === atlas.index ? 'border-purple-500 bg-purple-500/10' : 'border-white/10 bg-white/5 hover:border-white/30']"
              @click="selectAtlas(atlas)"
            >
              <div class="relative w-full overflow-hidden rounded-lg bg-black/40">
                <img v-if="atlas.url" :src="atlas.url" class="block w-full opacity-70 transition group-hover:opacity-100">
                <div v-else class="aspect-square w-full flex items-center justify-center text-[10px] text-neutral-600">
                  {{ t('model-drivers.live2d.lhack.atlas-no-source') }}
                </div>
                <!-- The selected drawable's rectangle, drawn where it actually is on this atlas. -->
                <div
                  v-if="regionOn(atlas)"
                  class="pointer-events-none absolute border-2 border-purple-400 bg-purple-500/25 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
                  :style="uvStyle(regionOn(atlas))"
                />
              </div>
              <div class="flex items-center justify-between text-[10px] font-bold uppercase">
                <span class="text-neutral-300">{{ t('model-drivers.live2d.lhack.atlas-label', { index: atlas.index }) }}</span>
                <button v-if="atlas.url" type="button" class="rounded p-0.5 text-neutral-400 hover:text-white" @click.stop="downloadAtlas(atlas)">
                  <div i-solar:download-minimalistic-bold-duotone class="text-xs" />
                </button>
              </div>
              <span class="text-[9px] text-neutral-500">{{ t('model-drivers.live2d.lhack.atlas-drawables', { count: atlas.drawables }) }}</span>
            </div>
          </div>
        </div>

        <!-- --------------------------------------------------------------------------------------------------- Forge -->
        <div v-else-if="activeTab === 'forge'" class="flex flex-col gap-3">
          <p v-if="!selectedAtlas" class="p-2 text-xs text-neutral-500 italic">
            {{ t('model-drivers.live2d.lhack.select-atlas') }}
          </p>
          <template v-else>
            <div class="flex gap-1 rounded-lg bg-white/5 p-1 text-[9px] font-bold uppercase">
              <button
                type="button"
                :class="['flex-1 rounded-md py-1 transition', !applyToRegion || !regionAvailable ? 'bg-purple-500 text-black' : 'text-neutral-400 hover:bg-white/5']"
                @click="applyToRegion = false"
              >
                {{ t('model-drivers.live2d.lhack.mode-whole') }}
              </button>
              <button
                type="button"
                :class="['flex-1 rounded-md py-1 transition', applyToRegion && regionAvailable ? 'bg-purple-500 text-black' : 'text-neutral-400', !regionAvailable ? 'cursor-not-allowed opacity-40' : 'hover:bg-white/5']"
                :disabled="!regionAvailable"
                @click="applyToRegion = true"
              >
                {{ t('model-drivers.live2d.lhack.mode-region') }}
              </button>
            </div>

            <div class="grid grid-cols-2 gap-2">
              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between">
                  <span class="text-[9px] text-neutral-500 font-bold uppercase">{{ t('model-drivers.live2d.lhack.source') }}</span>
                  <button v-if="sourceUrl" type="button" class="rounded p-0.5 text-neutral-400 hover:text-white" :title="t('model-drivers.live2d.lhack.download')" @click="downloadUrl(sourceUrl, `atlas-${selectedAtlas.index}.png`)">
                    <div i-solar:download-minimalistic-bold-duotone class="text-xs" />
                  </button>
                </div>
                <div class="relative overflow-hidden border border-white/10 rounded-lg bg-black/40">
                  <img v-if="sourceUrl" :src="sourceUrl" class="block w-full opacity-70">
                  <div
                    v-if="applyToRegion && regionAvailable && drawableRegion"
                    class="pointer-events-none absolute border-2 border-purple-400 bg-purple-500/20"
                    :style="uvStyle(drawableRegion.uv)"
                  />
                  <div v-else-if="!sourceUrl" class="aspect-square w-full" />
                </div>
              </div>
              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between">
                  <span class="text-[9px] text-purple-400 font-bold uppercase">{{ t('model-drivers.live2d.lhack.result') }}</span>
                  <button v-if="resultUrl" type="button" class="rounded p-0.5 text-neutral-400 hover:text-white" :title="t('model-drivers.live2d.lhack.download')" @click="downloadUrl(resultUrl, 'lhack-result.png')">
                    <div i-solar:download-square-bold-duotone class="text-xs" />
                  </button>
                </div>
                <div class="relative flex items-center justify-center overflow-hidden border border-purple-500/30 rounded-lg border-dashed bg-purple-500/5">
                  <img v-if="resultUrl" :src="resultUrl" class="block w-full">
                  <div v-else class="aspect-square w-full flex items-center justify-center">
                    <div i-solar:ghost-bold-duotone class="text-2xl text-white/10" />
                  </div>
                </div>
              </div>
            </div>

            <p class="text-[10px] text-neutral-500">
              {{ applyToRegion && regionAvailable ? t('model-drivers.live2d.lhack.forge-region-hint') : t('model-drivers.live2d.lhack.forge-whole-hint') }}
            </p>
            <p v-if="!regionAvailable" class="text-[10px] text-neutral-600 italic">
              {{ t('model-drivers.live2d.lhack.forge-region-unavailable') }}
            </p>

            <div class="flex gap-2">
              <Button variant="primary" class="flex-1 bg-purple-600" :disabled="!canEdit || busy" @click="triggerUpload">
                {{ t('model-drivers.live2d.lhack.upload') }}
              </Button>
              <Button variant="secondary" class="flex-1" :disabled="!canEdit || busy" @click="openEraser(resultUrl || sourceUrl)">
                {{ t('model-drivers.live2d.lhack.erase') }}
              </Button>
            </div>
            <input ref="uploader" type="file" accept="image/png" class="hidden" @change="onUpload">

            <p class="text-[10px] text-neutral-500">
              {{ t('model-drivers.live2d.lhack.forge-note') }}
            </p>
          </template>
        </div>

        <!-- ---------------------------------------------------------------------------------------------- Parameters -->
        <div v-else-if="activeTab === 'parameters'" class="flex flex-col gap-2">
          <p class="text-[10px] text-neutral-500">
            {{ t('model-drivers.live2d.lhack.parameters-intro', { modelId: props.modelId }) }}
          </p>

          <div class="flex items-center gap-1">
            <div class="min-w-0 flex-1">
              <Input v-model="parameterQuery" />
            </div>
            <Button size="sm" variant="secondary" :disabled="!canEdit || pinnedCount === 0" @click="unpinAll">
              {{ t('model-drivers.live2d.lhack.parameters-reset') }}
            </Button>
          </div>
          <div class="flex items-center justify-between">
            <span class="text-[9px] text-neutral-600">{{ t('model-drivers.live2d.lhack.parameters-filter') }}</span>
            <span class="text-[9px] text-neutral-500">{{ t('model-drivers.live2d.lhack.parameters-pinned-count', { count: pinnedCount }) }}</span>
          </div>

          <p v-if="parameters.length === 0" class="p-2 text-xs text-neutral-500 italic">
            {{ t('model-drivers.live2d.lhack.parameters-empty') }}
          </p>
          <p v-else-if="visibleParameters.length === 0" class="p-2 text-xs text-neutral-500 italic">
            {{ t('model-drivers.live2d.lhack.parameters-none-match') }}
          </p>

          <div v-else class="max-h-96 flex flex-col gap-1 overflow-y-auto pr-1">
            <div
              v-for="parameter in visibleParameters"
              :key="parameter.id"
              class="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-white/5"
            >
              <span :class="['w-[44%] shrink-0 truncate font-mono text-[10px]', isPinned(parameter.id) ? 'text-purple-300' : 'text-neutral-300']" :title="t('model-drivers.live2d.lhack.parameters-range', { min: parameter.min, max: parameter.max, value: parameter.value.toFixed(3) })">
                {{ parameter.id }}
              </span>
              <Range
                class="min-w-0 flex-1"
                :model-value="parameterValue(parameter)"
                :min="parameter.min"
                :max="parameter.max"
                :step="parameterStep(parameter)"
                :disabled="!canEdit || parameter.max <= parameter.min"
                @update:model-value="value => previewParameter(parameter.id, value)"
                @change="commitParameters()"
              />
              <span class="w-12 shrink-0 text-right text-[10px] text-neutral-400 font-mono">{{ parameterText(parameter) }}</span>
              <button
                v-if="isPinned(parameter.id)"
                type="button"
                class="shrink-0 rounded p-0.5 text-purple-400 hover:bg-white/10 hover:text-white"
                :title="t('model-drivers.live2d.lhack.parameters-unpin')"
                @click="setPinned(parameter.id, undefined)"
              >
                <div i-solar:close-circle-bold-duotone class="text-[10px]" />
              </button>
              <div v-else class="size-4 shrink-0" />
            </div>
          </div>

          <p class="text-[10px] text-neutral-600">
            {{ t('model-drivers.live2d.lhack.parameters-note') }}
          </p>
        </div>

        <!-- ----------------------------------------------------------------------------------------------- Blueprint -->
        <div v-else class="flex flex-col gap-2">
          <div class="flex items-center justify-between gap-1">
            <span class="truncate text-[9px] text-neutral-500">
              {{ t('model-drivers.live2d.lhack.blueprint-file', { file: blueprint?.settingsFile ?? '…' }) }}
            </span>
            <Button size="sm" variant="secondary" :disabled="blueprintBusy" @click="loadBlueprint">
              {{ t('model-drivers.live2d.lhack.blueprint-refresh') }}
            </Button>
          </div>

          <Callout v-if="blueprintError" theme="orange" :label="blueprintError" />

          <template v-else-if="blueprint">
            <div class="flex flex-wrap gap-2 text-[9px] text-neutral-400">
              <span v-if="blueprint.version !== undefined" class="rounded bg-white/10 px-1">{{ t('model-drivers.live2d.lhack.blueprint-version', { version: blueprint.version }) }}</span>
              <span class="rounded bg-white/10 px-1">{{ t('model-drivers.live2d.lhack.blueprint-textures', { count: blueprint.textures.length }) }}</span>
              <span class="rounded bg-white/10 px-1">{{ t('model-drivers.live2d.lhack.blueprint-motions', { count: blueprint.motions.length }) }}</span>
              <span class="rounded bg-white/10 px-1">{{ t('model-drivers.live2d.lhack.blueprint-expressions', { count: blueprint.expressions.length }) }}</span>
              <span class="rounded bg-white/10 px-1">{{ t('model-drivers.live2d.lhack.blueprint-groups', { count: blueprint.groups.length }) }}</span>
              <span class="rounded bg-white/10 px-1">{{ t('model-drivers.live2d.lhack.blueprint-hit-areas', { count: blueprint.hitAreas.length }) }}</span>
            </div>

            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-1 text-[9px] text-neutral-500 font-bold uppercase">
                <div i-solar:layers-minimalistic-bold-duotone />
                {{ t('model-drivers.live2d.lhack.blueprint-files') }}
              </div>
              <div class="flex flex-col gap-0.5">
                <div v-for="row in blueprintFileRows" :key="row.path" class="flex items-center justify-between gap-1 text-[10px]">
                  <code class="truncate text-neutral-300">{{ row.path }}</code>
                  <span :class="row.present ? 'text-emerald-400' : 'text-orange-400'">{{ row.present ? t('model-drivers.live2d.lhack.blueprint-present') : t('model-drivers.live2d.lhack.blueprint-missing') }}</span>
                </div>
              </div>
            </div>

            <div v-if="blueprint.motions.length > 0" class="flex flex-col gap-1">
              <div class="flex items-center gap-1 text-[9px] text-neutral-500 font-bold uppercase">
                <div i-solar:videocamera-record-bold-duotone />
                {{ t('model-drivers.live2d.lhack.blueprint-motion-groups') }}
              </div>
              <div v-for="motion in blueprint.motions" :key="motion.group" class="flex items-center justify-between gap-1 text-[10px]">
                <code class="truncate text-neutral-300">{{ motion.group }}</code>
                <span :class="motion.missing > 0 ? 'text-orange-400' : 'text-neutral-400'">
                  {{ t('model-drivers.live2d.lhack.blueprint-motion-count', { count: motion.count, missing: motion.missing }) }}
                </span>
              </div>
            </div>

            <div v-if="blueprint.expressions.length > 0" class="flex flex-col gap-1">
              <div class="flex items-center gap-1 text-[9px] text-neutral-500 font-bold uppercase">
                <div i-solar:expressionless-circle-bold-duotone />
                {{ t('model-drivers.live2d.lhack.blueprint-expression-names') }}
              </div>
              <div class="flex flex-wrap gap-1">
                <span v-for="expression in blueprint.expressions" :key="expression.path" :class="['rounded px-1 text-[9px]', expression.present ? 'bg-white/10 text-neutral-300' : 'bg-orange-500/20 text-orange-300']">
                  {{ expression.name }}
                </span>
              </div>
            </div>

            <div v-if="blueprint.groups.length > 0" class="flex flex-col gap-1">
              <div class="flex items-center gap-1 text-[9px] text-neutral-500 font-bold uppercase">
                <div i-solar:folder-with-files-bold-duotone />
                {{ t('model-drivers.live2d.lhack.blueprint-group-names') }}
              </div>
              <div v-for="group in blueprint.groups" :key="`${group.target}:${group.name}`" class="flex items-center justify-between gap-1 text-[10px]">
                <code class="truncate text-neutral-300">{{ group.name }}</code>
                <span class="shrink-0 text-neutral-500">{{ t('model-drivers.live2d.lhack.blueprint-group-value', { target: group.target, count: group.count }) }}</span>
              </div>
            </div>

            <div v-if="blueprint.hitAreas.length > 0" class="flex flex-col gap-1">
              <div class="flex items-center gap-1 text-[9px] text-neutral-500 font-bold uppercase">
                <div i-solar:hand-stars-bold-duotone />
                {{ t('model-drivers.live2d.lhack.blueprint-hit-area-ids') }}
              </div>
              <div v-for="area in blueprint.hitAreas" :key="area.id" class="flex items-center justify-between gap-1 text-[10px]">
                <code class="truncate text-neutral-300">{{ area.id }}</code>
                <span class="shrink-0 text-neutral-500">{{ area.name }}</span>
              </div>
            </div>

            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-1 text-[9px] text-neutral-500 font-bold uppercase">
                <div i-solar:danger-triangle-bold-duotone />
                {{ t('model-drivers.live2d.lhack.blueprint-missing-title') }}
              </div>
              <p v-if="blueprint.missing.length === 0" class="text-[10px] text-emerald-400">
                {{ t('model-drivers.live2d.lhack.blueprint-missing-none') }}
              </p>
              <template v-else>
                <p v-for="path in blueprint.missing" :key="path" class="truncate text-[10px] text-orange-300" :title="path">
                  {{ path }}
                </p>
              </template>
            </div>

            <p class="text-[10px] text-neutral-600">
              {{ t('model-drivers.live2d.lhack.blueprint-note') }}
            </p>
          </template>

          <p v-else class="p-2 text-xs text-neutral-500 italic">
            {{ t('model-drivers.live2d.lhack.blueprint-loading') }}
          </p>
        </div>

        <!-- The commit. Visible from every tab, because every tab stages into the same archive. -->
        <div class="flex flex-col gap-2 border-t border-white/10 pt-3">
          <Button
            variant="primary"
            size="sm"
            class="w-full bg-purple-500 text-black font-black tracking-widest uppercase"
            :disabled="!canEdit || busy || stagedCount === 0"
            @click="exportArchive"
          >
            {{ busy ? t('model-drivers.live2d.lhack.working') : t('model-drivers.live2d.lhack.export') }}
          </Button>
          <Button variant="secondary" size="sm" class="w-full" :disabled="!canEdit || busy" @click="revertAll">
            {{ t('model-drivers.live2d.lhack.revert') }}
          </Button>
        </div>
      </template>

      <!-- The eraser, over the panel rather than in a flow: it needs the room, and it is a modal decision. -->
      <div v-if="eraserOpen" class="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 p-6">
        <div class="max-h-full max-w-2xl w-full flex flex-col gap-3 overflow-y-auto rounded-2xl bg-neutral-900 p-5 shadow-2xl">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2 text-sm text-white font-black tracking-widest uppercase">
              <div i-solar:broom-bold-duotone class="text-xl text-purple-400" />
              {{ t('model-drivers.live2d.lhack.eraser-title') }}
            </div>
            <button type="button" class="text-neutral-400 hover:text-white" @click="eraserOpen = false">
              <div i-solar:close-circle-bold-duotone class="text-xl" />
            </button>
          </div>

          <p class="text-[10px] text-neutral-500">
            {{ t('model-drivers.live2d.lhack.eraser-hint') }}
          </p>

          <canvas ref="eraserCanvas" class="max-h-96 w-full cursor-crosshair rounded-lg bg-neutral-800 object-contain" @click="pickColour" />

          <div class="flex items-center justify-between gap-3">
            <span class="text-[10px] text-neutral-400 font-bold uppercase">{{ t('model-drivers.live2d.lhack.eraser-tolerance') }}</span>
            <input v-model.number="eraserTolerance" type="range" min="1" max="100" class="flex-1" @change="purgeNearPicked">
            <div v-if="eraserPicked" class="size-5 border border-white/20 rounded-full" :style="{ backgroundColor: `rgb(${eraserPicked[0]}, ${eraserPicked[1]}, ${eraserPicked[2]})` }" />
          </div>

          <p class="text-[10px] text-neutral-600">
            {{ t('model-drivers.live2d.lhack.eraser-scope') }}
          </p>

          <div class="flex gap-2">
            <Button variant="secondary" class="flex-1" @click="eraserOpen = false">
              {{ t('model-drivers.live2d.lhack.eraser-abort') }}
            </Button>
            <Button variant="primary" class="flex-1 bg-purple-500 text-black" :disabled="!eraserPicked" @click="bakeEraser">
              {{ t('model-drivers.live2d.lhack.eraser-apply') }}
            </Button>
          </div>
        </div>
      </div>
    </div>
  </SettingsPanel>
</template>

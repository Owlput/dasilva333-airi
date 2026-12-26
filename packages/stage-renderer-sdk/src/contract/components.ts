/**
 * Concepts that belong to the model driver as a whole: panels, the picker, and the transfer bundle.
 */
import type { Component } from 'vue'

import type { HostServices } from './host-services'
import type { CharacterId, ModelId, ModelProfileId } from './model'
import type { ModelProbeInput, ModelProbeResult } from './provider'
import type {
  ContractFailure,
  ContractResult,
  MaybePromise,
  ModelDriverId,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from './shared'

/** The host chrome a driver panel can be mounted into. */
export enum ModelDriverPanelHostSurface {
  SETTINGS = 'settings',
  POPOVER = 'popover',
  INLINE = 'inline',
}

/**
 * A panel the driver contributes to the host's settings surfaces, resolved through the `PANELS` entry.
 */
export interface ModelDriverPanelDeclaration {
  /** Stable within the driver; the host uses it to remember the active tab. */
  id: string
  /** Tab title, an i18n key the host resolves before falling back to the raw value. */
  label: string
  /** Surfaces this panel is worth mounting in; absent means all. */
  surfaces?: RendererMountSurfaceKind[]
  /** Host chrome this panel can be mounted into; absent means `settings` only. */
  hostSurfaces?: ModelDriverPanelHostSurface[]
  /** Lazy factory for the component the host mounts with `ModelDriverPanelProps`. */
  component: () => Promise<ModelDriverPanelComponentModule>
}

/** What a panel's lazy factory resolves to; `default` is what the host mounts. */
export interface ModelDriverPanelComponentModule {
  default: ModelDriverPanelComponent
}

/**
 * A driver-provided panel component: takes `ModelDriverPanelProps` and nothing else from the host.
 * A runtime driver may instead export the tag of a custom element that owns its own renderer.
 */
export type ModelDriverPanelComponent = Component<ModelDriverPanelProps> | string

/**
 * The panel contract: host-provided frame, driver-provided body, and no writes to AIRI state.
 */
export interface ModelDriverPanelProps {
  /** The model this panel edits. */
  modelId: ModelId
  /** The profile the mount currently shows, when known. */
  profileId?: ModelProfileId
  /** The mount this panel is paired with, when there is one; absent for a catalog-level panel. */
  mountId?: string
  /** Which surface the panel is rendered in, so it can adapt its own layout. */
  surface: RendererMountSurfaceKind
  /** Which host chrome the panel is rendered into. */
  hostSurface: ModelDriverPanelHostSurface
  /** Viewing only: the panel MUST NOT change the renderer's stored state; `persistent: false` cues are allowed. */
  readOnly?: boolean
  /** The same service container the driver receives at activation. */
  services: HostServices
}

/**
 * The driver's own preview for the model settings page.
 *
 * The host supplies the selection and the container; the driver creates and holds the raw renderer. Readiness is
 * the renderer's own state, never a host-supplied prop or a manager query.
 */
export interface ModelDriverPreviewProps {
  modelId: ModelId
  profileId?: ModelProfileId
  services: HostServices
}

/** What a driver preview reports back to the host chrome for its existing loading/error presentation. */
export interface ModelDriverPreviewEmits {
  (event: 'stateChange', state: RendererMountReadinessState): void
  (event: 'error', failure: ContractFailure): void
  (event: 'loadFailed', message: string): void
}

/** The one host-used verb on a driver preview: theme extraction still belongs to the host. */
export interface ModelDriverPreviewExposed {
  captureFrame: () => Promise<Blob | null>
}

/** A driver-drawn settings preview. Unlike a panel it owns the renderer and the element it draws in. */
export type ModelDriverPreviewComponent = Component<ModelDriverPreviewProps> | string

/** What a driver preview module resolves to. */
export interface ModelDriverPreviewComponentModule {
  default: ModelDriverPreviewComponent
}

/** One model a user picked, in the only form AIRI accepts: ids it already holds. */
export interface ModelSelection {
  modelId: ModelId
  profileId: ModelProfileId
}

/**
 * The props of a driver-provided model picker, which owns the choice and asks the host to import.
 */
export interface ModelPickerProps {
  /** The character being served, so the picker can mark its current choice. */
  characterId?: CharacterId
  /** The model the character currently uses, when it has one. */
  currentModelId?: ModelId
  /** The profile the character currently uses, when it has one. */
  currentProfileId?: ModelProfileId
  /** Open the host import surface with these files, resolving when it closes; absent means no surface, so no import. */
  requestImport?: (request: ModelImportRequest) => Promise<void>
  /** The same service container the driver receives at activation. */
  services: HostServices
}

/** What a picker reports; `select` carries imported ids only. */
export interface ModelPickerEmits {
  /** The imported model and profile the user chose; never a builtin. */
  select: (selection: ModelSelection) => void
  /** The user closed the picker without choosing. */
  cancel: () => void
}

/** The input a picker hands to the host's import flow; the picker may not write, mint or commit it. */
export interface ModelImportRequest {
  /**
   * The input exactly as the picker has it — an archive, or a model plus its files — as one set the
   * host does not split.
   */
  files: File[]
}

/**
 * A driver-provided picker component; its emits are named in `ModelPickerEmits`.
 * A runtime driver may instead export the tag of a custom element that owns its own renderer.
 */
export type ModelPickerComponent = Component<ModelPickerProps> | string

/** What the picker entry resolves to; `default` is what the host mounts. */
export interface ModelPickerComponentModule {
  default: ModelPickerComponent
}

/**
 * The driver's import surface, addressed as `ModelDriverEntryKind.IMPORT`; the host owns the dialog.
 */
export interface ModelImportEntry {
  /** Inspect one input and report the models inside it, writing nothing; it must agree with the provider's `probe`. */
  probe: (input: ModelProbeInput) => MaybePromise<ContractResult<ModelProbeResult>>
}

/** What the host passes when it builds an import entry. */
export interface ModelImportEntryOptions {
  /** The window's container for this driver, the same one panels, pickers and the provider receive. */
  services: HostServices
}

/** What the import entry module exports. */
export interface ModelImportEntryModule {
  createImportEntry: (options: ModelImportEntryOptions) => ModelImportEntry | Promise<ModelImportEntry>
}

/** A driver packaged for off-device storage; opaque, with no field describing its contents. */
export interface ModelDriverTransferBundle {
  /** Which driver produced it; the host routes a bundle by this. */
  modelDriverId: ModelDriverId
  /** Opaque payload: settings, catalogue, per-model state, profiles, blobs. */
  payload: Blob
}

/** What an import did; a partial restore succeeds and reports warnings. */
export interface ModelDriverImportReport {
  /** Parts the driver could not restore. Non-fatal; everything else was restored. */
  warnings?: string[]
}

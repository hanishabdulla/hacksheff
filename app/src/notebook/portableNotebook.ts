import type { Editor, TLEditorSnapshot } from 'tldraw'
import type { PearceSavedAsset } from '../pearce/types'
import type { ScientificScene } from '../simulation/contracts'
import { normalizeScene } from '../simulation/validation'
import type { AttachmentShape } from './AttachmentShape'
import {
  importCachedAudioExplanations,
  listCachedAudioExplanations,
  validateCachedAudioEntry,
  type CachedAudioEntry,
} from './audioCache'
import {
  listVaultEntries,
  saveVaultEntry,
  type VaultEntry,
  type VaultStorage,
} from './offlineVault'
import { fitPage } from './sample'

export const PORTABLE_NOTEBOOK_FORMAT = 'chalk-notebook'
export const PORTABLE_NOTEBOOK_VERSION = 1
export const MAX_PORTABLE_NOTEBOOK_BYTES = 45_000_000

export interface PortableSimulationSpec {
  attachmentId: string
  pageId?: string
  title: string
  scene: ScientificScene
}

export interface PortableModelAssetSpec {
  attachmentId: string
  pageId?: string
  title: string
  assets: PearceSavedAsset[]
  cadState?: unknown
}

export interface PortableNotebookBundle {
  format: typeof PORTABLE_NOTEBOOK_FORMAT
  version: typeof PORTABLE_NOTEBOOK_VERSION
  exportedAt: string
  title: string
  document: TLEditorSnapshot
  simulations: PortableSimulationSpec[]
  modelAssets: PortableModelAssetSpec[]
  vault: VaultEntry[]
  audioCache: CachedAudioEntry[]
}

export interface PortableNotebookImportSummary {
  title: string
  pages: number
  simulations: number
  modelAssets: number
  vault: number
  audioClips: number
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extractAttachmentsFromSnapshot(snapshot: TLEditorSnapshot): {
  simulations: PortableSimulationSpec[]
  modelAssets: PortableModelAssetSpec[]
} {
  const simulations: PortableSimulationSpec[] = []
  const modelAssets: PortableModelAssetSpec[] = []
  const store = (snapshot as { document?: { store?: Record<string, unknown> } })?.document?.store
  if (!isObjectRecord(store)) return { simulations, modelAssets }

  for (const record of Object.values(store)) {
    if (!isObjectRecord(record) || record.typeName !== 'shape' || record.type !== 'attachment') {
      continue
    }
    const shape = record as unknown as AttachmentShape & { parentId?: string }
    const title = typeof shape.props?.title === 'string' ? shape.props.title : 'Attachment'
    const pageId = typeof shape.parentId === 'string' ? shape.parentId : undefined

    if (typeof shape.props?.scene === 'string' && shape.props.scene.trim()) {
      try {
        const scene = normalizeScene(JSON.parse(shape.props.scene))
        simulations.push({
          attachmentId: shape.id,
          pageId,
          title,
          scene,
        })
      } catch {
        /* Skip malformed scene payload. */
      }
    }

    if (typeof shape.props?.assets === 'string' && shape.props.assets.trim()) {
      try {
        const parsed = JSON.parse(shape.props.assets)
        if (Array.isArray(parsed) && parsed.length > 0) {
          modelAssets.push({
            attachmentId: shape.id,
            pageId,
            title,
            assets: parsed as PearceSavedAsset[],
            ...(shape.meta?.chalkCad !== undefined ? { cadState: shape.meta.chalkCad } : {}),
          })
        }
      } catch {
        /* Skip malformed assets payload. */
      }
    }
  }

  return { simulations, modelAssets }
}

/**
 * Packages the entire notebook (pages, ink, notes, images, embedded simulation specs, 3D model
 * assets, offline vault items, and cached voice explanations) into one portable `.chalk.json` bundle.
 */
export async function exportPortableNotebook(
  editor: Editor,
  options: {
    title?: string
    vaultStorage?: VaultStorage | null
    audioEntries?: CachedAudioEntry[]
  } = {}
): Promise<PortableNotebookBundle> {
  const document = editor.getSnapshot()
  const { simulations, modelAssets } = extractAttachmentsFromSnapshot(document)
  const vault = listVaultEntries(options.vaultStorage)
  const audioCache = options.audioEntries ?? (await listCachedAudioExplanations())

  return {
    format: PORTABLE_NOTEBOOK_FORMAT,
    version: PORTABLE_NOTEBOOK_VERSION,
    exportedAt: new Date().toISOString(),
    title: (options.title || 'My science notebook').trim().slice(0, 100) || 'My science notebook',
    document,
    simulations,
    modelAssets,
    vault,
    audioCache,
  }
}

/** Strictly validates an untrusted `.chalk.json` string before importing into Chalk. */
export function parsePortableNotebook(raw: string): PortableNotebookBundle {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('The notebook file is empty.')
  }
  if (raw.length > MAX_PORTABLE_NOTEBOOK_BYTES) {
    throw new Error('The notebook file is too large to import on this device.')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Could not read this file. Choose a valid .markr.json notebook export.')
  }

  if (!isObjectRecord(parsed)) {
    throw new Error('Invalid notebook file format.')
  }
  if (parsed.format !== PORTABLE_NOTEBOOK_FORMAT && parsed.format !== 'markr-notebook') {
    throw new Error('This file is not a markr notebook export (.markr.json).')
  }
  if (parsed.version !== PORTABLE_NOTEBOOK_VERSION) {
    throw new Error(`Unsupported notebook version (${String(parsed.version)}).`)
  }
  if (
    !isObjectRecord(parsed.document) ||
    !isObjectRecord(parsed.document.document) ||
    !isObjectRecord((parsed.document.document as Record<string, unknown>).store)
  ) {
    throw new Error('The notebook export is missing its pages and drawing data.')
  }

  const simulations: PortableSimulationSpec[] = []
  if (Array.isArray(parsed.simulations)) {
    for (const item of parsed.simulations) {
      if (!isObjectRecord(item) || typeof item.attachmentId !== 'string') continue
      try {
        simulations.push({
          attachmentId: item.attachmentId,
          pageId: typeof item.pageId === 'string' ? item.pageId : undefined,
          title: typeof item.title === 'string' ? item.title.slice(0, 120) : 'Simulation',
          scene: normalizeScene(item.scene as never),
        })
      } catch {
        /* Drop invalid simulation entry rather than failing the whole notebook. */
      }
    }
  }

  const modelAssets: PortableModelAssetSpec[] = []
  if (Array.isArray(parsed.modelAssets)) {
    for (const item of parsed.modelAssets) {
      if (
        !isObjectRecord(item) ||
        typeof item.attachmentId !== 'string' ||
        !Array.isArray(item.assets)
      ) {
        continue
      }
      modelAssets.push({
        attachmentId: item.attachmentId,
        pageId: typeof item.pageId === 'string' ? item.pageId : undefined,
        title: typeof item.title === 'string' ? item.title.slice(0, 120) : '3D Model',
        assets: item.assets as PearceSavedAsset[],
        ...(item.cadState !== undefined ? { cadState: item.cadState } : {}),
      })
    }
  }

  const vault: VaultEntry[] = Array.isArray(parsed.vault) ? (parsed.vault as VaultEntry[]) : []
  const audioCache: CachedAudioEntry[] = []
  if (Array.isArray(parsed.audioCache)) {
    for (const rawClip of parsed.audioCache) {
      const valid = validateCachedAudioEntry(rawClip)
      if (valid) audioCache.push(valid)
    }
  }

  return {
    format: PORTABLE_NOTEBOOK_FORMAT,
    version: PORTABLE_NOTEBOOK_VERSION,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    title:
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 100)
        : 'Imported notebook',
    document: parsed.document as unknown as TLEditorSnapshot,
    simulations,
    modelAssets,
    vault,
    audioCache,
  }
}

/**
 * Restores a validated `.chalk.json` notebook bundle into the live editor, offline vault,
 * and local audio explanation cache. Works 100% offline.
 */
export async function importPortableNotebook(
  editor: Editor,
  bundle: PortableNotebookBundle,
  options: {
    vaultStorage?: VaultStorage | null
    skipAudioImport?: boolean
  } = {}
): Promise<PortableNotebookImportSummary> {
  // Ensure every exported simulation spec and 3D model asset is embedded back into the snapshot store
  // even if a transfer tool pruned redundant fields.
  const snapshotCopy = structuredClone(bundle.document) as TLEditorSnapshot & {
    document: { store: Record<string, Record<string, unknown>> }
  }
  const store = snapshotCopy.document?.store
  if (isObjectRecord(store)) {
    for (const sim of bundle.simulations) {
      const shape = store[sim.attachmentId]
      if (isObjectRecord(shape) && shape.type === 'attachment' && isObjectRecord(shape.props)) {
        if (!shape.props.scene) shape.props.scene = JSON.stringify(sim.scene)
      }
    }
    for (const model of bundle.modelAssets) {
      const shape = store[model.attachmentId]
      if (isObjectRecord(shape) && shape.type === 'attachment' && isObjectRecord(shape.props)) {
        if (!shape.props.assets) shape.props.assets = JSON.stringify(model.assets)
        if (model.cadState !== undefined && isObjectRecord(shape.meta) && !shape.meta.chalkCad) {
          shape.meta.chalkCad = model.cadState
        }
      }
    }
  }

  editor.loadSnapshot(snapshotCopy)

  // Restore offline vault items (oldest first so newest stays at the front).
  let vaultCount = 0
  const reversedVault = [...bundle.vault].reverse()
  for (const entry of reversedVault) {
    let saved: VaultEntry | null = null
    if (entry.kind === 'world') {
      saved = saveVaultEntry(
        { kind: 'world', scene: entry.scene, title: entry.title },
        options.vaultStorage,
        entry.savedAt
      )
    } else if (entry.kind === 'cad') {
      saved = saveVaultEntry(
        { kind: 'cad', catalogId: entry.catalogId, title: entry.title },
        options.vaultStorage,
        entry.savedAt
      )
    } else if (entry.kind === 'widget') {
      saved = saveVaultEntry(
        { kind: 'widget', html: entry.html, title: entry.title },
        options.vaultStorage,
        entry.savedAt
      )
    }
    if (saved) vaultCount++
  }

  const audioClips = options.skipAudioImport
    ? bundle.audioCache.length
    : await importCachedAudioExplanations(bundle.audioCache)

  try {
    fitPage(editor)
  } catch {
    /* Non-browser test editors may not have a viewport container. */
  }

  const extracted = extractAttachmentsFromSnapshot(snapshotCopy)
  return {
    title: bundle.title,
    pages: editor.getPages().length,
    simulations: Math.max(bundle.simulations.length, extracted.simulations.length),
    modelAssets: Math.max(bundle.modelAssets.length, extracted.modelAssets.length),
    vault: vaultCount,
    audioClips,
  }
}

export function downloadPortableNotebook(
  bundle: PortableNotebookBundle,
  filename?: string
): string {
  const slug = (filename || bundle.title || 'markr-notebook')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const safeName = `${slug || 'markr-notebook'}.markr.json`
  const json = JSON.stringify(bundle, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = safeName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return safeName
}

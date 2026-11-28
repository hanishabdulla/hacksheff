import type { SceneInput } from '../simulation/contracts'
import { validateScientificScene } from '../simulation/validation'
import { validateScene } from '../worlds/validation'

/** Learning artifacts a student can reopen without a network: local worlds, bundled CAD, widgets. */
export const VAULT_KEY = 'chalk-offline-vault-v1'
export const VAULT_CHANGE_EVENT = 'chalk-offline-vault-change'
export const MAX_VAULT_ENTRIES = 20
export const MAX_WIDGET_HTML = 100_000
const MAX_TITLE = 80

export type VaultStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

interface VaultBase {
  id: string
  title: string
  savedAt: number
}
export type VaultEntry = VaultBase &
  (
    | { kind: 'world'; scene: SceneInput }
    | { kind: 'cad'; catalogId: string }
    | { kind: 'widget'; html: string }
  )
export type VaultInput =
  | { kind: 'world'; scene: SceneInput; title?: string }
  | { kind: 'cad'; catalogId: string; title: string }
  | { kind: 'widget'; html: string; title: string }

function defaultStorage(): VaultStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** FNV-1a: a short stable fingerprint so identical items share one id. */
function fingerprint(text: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function cleanTitle(value: unknown, fallback: string) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return (text || fallback).slice(0, MAX_TITLE)
}

const catalogPattern = /^[a-z0-9][a-z0-9-]{0,63}$/

/** Validates untrusted input (from callers or storage). Returns null when it cannot be kept. */
function toEntry(value: unknown, savedAt: number): VaultEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  try {
    if (input.kind === 'world') {
      const scene: SceneInput =
        input.scene &&
        typeof input.scene === 'object' &&
        'version' in input.scene &&
        (input.scene as { version?: unknown }).version === 2
          ? validateScientificScene(input.scene)
          : validateScene(input.scene)
      return {
        kind: 'world',
        id: `world-${fingerprint(scene.id)}`,
        title: cleanTitle(input.title, cleanTitle(scene.title, 'Saved experiment')),
        savedAt,
        scene,
      }
    }
    if (input.kind === 'cad') {
      if (typeof input.catalogId !== 'string' || !catalogPattern.test(input.catalogId)) return null
      return {
        kind: 'cad',
        id: `cad-${fingerprint(input.catalogId)}`,
        title: cleanTitle(input.title, '3D model'),
        savedAt,
        catalogId: input.catalogId,
      }
    }
    if (input.kind === 'widget') {
      if (typeof input.html !== 'string' || !input.html.trim() || input.html.length > MAX_WIDGET_HTML)
        return null
      const title = cleanTitle(input.title, 'Interactive visual')
      return {
        kind: 'widget',
        id: `widget-${fingerprint(title + '\n' + input.html)}`,
        title,
        savedAt,
        html: input.html,
      }
    }
  } catch {
    /* Invalid scenes are dropped rather than replayed. */
  }
  return null
}

function readEntries(storage: VaultStorage | null): VaultEntry[] {
  if (!storage) return []
  let raw: string | null
  try {
    raw = storage.getItem(VAULT_KEY)
  } catch {
    return []
  }
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown }
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) throw new Error()
    const seen = new Set<string>()
    const entries: VaultEntry[] = []
    for (const item of parsed.entries) {
      const savedAt = Number((item as { savedAt?: unknown })?.savedAt)
      const entry = toEntry(item, Number.isFinite(savedAt) ? savedAt : 0)
      if (entry && !seen.has(entry.id)) {
        seen.add(entry.id)
        entries.push(entry)
      }
    }
    return entries.slice(0, MAX_VAULT_ENTRIES)
  } catch {
    // Corrupt vault: start fresh instead of failing every later save.
    try {
      storage.removeItem(VAULT_KEY)
    } catch {
      /* Read-only storage. */
    }
    return []
  }
}

function notify() {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(VAULT_CHANGE_EVENT))
  } catch {
    /* Non-DOM environments. */
  }
}

/** Writes entries, shedding the oldest when storage is full. Returns what was stored, or null. */
function writeEntries(storage: VaultStorage, entries: VaultEntry[]): VaultEntry[] | null {
  for (let keep = entries.length; keep >= 1; keep--) {
    const next = entries.slice(0, keep)
    try {
      storage.setItem(VAULT_KEY, JSON.stringify({ version: 1, entries: next }))
      notify()
      return next
    } catch {
      /* QuotaExceededError or similar: retry with fewer entries. */
    }
  }
  return null
}

export function listVaultEntries(storage: VaultStorage | null = defaultStorage()): VaultEntry[] {
  return readEntries(storage)
}

/** Saves (or refreshes) an entry and moves it to the front. Never throws. */
export function saveVaultEntry(
  input: VaultInput,
  storage: VaultStorage | null = defaultStorage(),
  now = Date.now()
): VaultEntry | null {
  if (!storage) return null
  const entry = toEntry(input, now)
  if (!entry) return null
  const entries = [entry, ...readEntries(storage).filter((e) => e.id !== entry.id)].slice(
    0,
    MAX_VAULT_ENTRIES
  )
  return writeEntries(storage, entries) ? entry : null
}

export function removeVaultEntry(id: string, storage: VaultStorage | null = defaultStorage()) {
  if (!storage) return false
  const entries = readEntries(storage)
  const next = entries.filter((e) => e.id !== id)
  if (next.length === entries.length) return false
  if (!next.length) return clearVault(storage)
  return writeEntries(storage, next) !== null
}

export function clearVault(storage: VaultStorage | null = defaultStorage()) {
  if (!storage) return false
  try {
    storage.removeItem(VAULT_KEY)
    notify()
    return true
  } catch {
    return false
  }
}

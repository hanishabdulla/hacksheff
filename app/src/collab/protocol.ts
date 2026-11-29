import type { Editor, TLRecord } from 'tldraw'

export type CollabMode = 'idle' | 'cloud' | 'lan' | 'p2p' | 'offline-queued'

export interface CollabPeer {
  peerId: string
  name: string
  color: string
  pageId?: string | null
  x?: number | null
  y?: number | null
  updatedAt: number
}

export interface StoreDelta {
  added: TLRecord[]
  updated: TLRecord[]
  removed: string[]
}

export interface DocumentSnapshot {
  records: TLRecord[]
  ts: number
}

export type CollabMessage =
  | { type: 'hello'; peer: CollabPeer }
  | { type: 'snapshot'; peerId: string; snapshot: DocumentSnapshot }
  | { type: 'delta'; peerId: string; delta: StoreDelta; ts: number }
  | { type: 'presence'; peer: CollabPeer }
  | { type: 'leave'; peerId: string }

export interface CollabTransport {
  readonly mode: CollabMode
  sendDelta(delta: StoreDelta, snapshot?: DocumentSnapshot): void
  sendPresence(peer: CollabPeer): void
  onRemoteDelta(handler: (peerId: string, delta: StoreDelta) => void): () => void
  onRemoteSnapshot(handler: (peerId: string, snapshot: DocumentSnapshot) => void): () => void
  onPeersChange(handler: (peers: CollabPeer[]) => void): () => void
  onModeChange(handler: (mode: CollabMode) => void): () => void
  disconnect(): void
}

const SYNCED_TYPES = new Set(['page', 'shape', 'asset'])

export const PEER_COLORS = [
  '#2563eb',
  '#d97706',
  '#059669',
  '#7c3aed',
  '#db2777',
  '#0891b2',
  '#dc2626',
  '#4f46e5',
] as const

export function pickPeerColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0
  return PEER_COLORS[Math.abs(hash) % PEER_COLORS.length]
}

export function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const pick = () => alphabet[Math.floor(Math.random() * alphabet.length)]
  return `${pick()}${pick()}${pick()}-${pick()}${pick()}${pick()}`
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 24)
}

export function isSyncedRecord(record: unknown): record is TLRecord {
  if (!record || typeof record !== 'object') return false
  const r = record as { id?: unknown; typeName?: unknown }
  return typeof r.id === 'string' && typeof r.typeName === 'string' && SYNCED_TYPES.has(r.typeName)
}

export function captureDocumentSnapshot(editor: Editor): DocumentSnapshot {
  const records = editor.store.allRecords().filter(isSyncedRecord)
  return {
    records: JSON.parse(JSON.stringify(records)) as TLRecord[],
    ts: Date.now(),
  }
}

export function isEmptyDelta(delta: StoreDelta): boolean {
  return delta.added.length === 0 && delta.updated.length === 0 && delta.removed.length === 0
}

/**
 * Non-destructively merges a remote snapshot into the local tldraw store.
 * Preserves local shapes not present remotely so offline edits are never lost.
 */
export function mergeRemoteSnapshot(editor: Editor, snapshot: DocumentSnapshot): number {
  if (!snapshot || !Array.isArray(snapshot.records) || snapshot.records.length === 0) return 0
  const incoming = snapshot.records.filter(isSyncedRecord)
  if (!incoming.length) return 0

  const pages = incoming.filter((r) => r.typeName === 'page')
  const assets = incoming.filter((r) => r.typeName === 'asset')
  const shapes = incoming.filter((r) => r.typeName === 'shape')
  const existingPageIds = new Set(editor.getPages().map((p) => String(p.id)))
  const fallbackPageId = editor.getCurrentPageId()

  const toPut: TLRecord[] = []
  for (const page of pages) {
    if (!existingPageIds.has(String(page.id))) {
      toPut.push(page)
      existingPageIds.add(String(page.id))
    }
  }
  for (const asset of assets) {
    toPut.push(asset)
  }
  for (const shape of shapes) {
    const parentId = (shape as { parentId?: string }).parentId
    if (parentId && parentId.startsWith('page:') && !existingPageIds.has(parentId)) {
      toPut.push({ ...shape, parentId: fallbackPageId } as TLRecord)
    } else {
      toPut.push(shape)
    }
  }

  if (!toPut.length) return 0
  editor.store.mergeRemoteChanges(() => {
    try {
      editor.store.put(toPut)
    } catch {
      for (const rec of toPut) {
        try {
          editor.store.put([rec])
        } catch {
          /* Skip incompatible record cleanly without aborting the rest of the merge. */
        }
      }
    }
  })
  return toPut.length
}

/** Applies an incremental remote delta into the local tldraw store without echoing it back. */
export function applyRemoteDelta(editor: Editor, delta: StoreDelta): void {
  if (!delta) return
  const added = Array.isArray(delta.added) ? delta.added.filter(isSyncedRecord) : []
  const updated = Array.isArray(delta.updated) ? delta.updated.filter(isSyncedRecord) : []
  const removed = Array.isArray(delta.removed)
    ? delta.removed.filter((id): id is string => typeof id === 'string' && !id.startsWith('page:'))
    : []
  if (!added.length && !updated.length && !removed.length) return

  const toPut = [...added, ...updated]
  editor.store.mergeRemoteChanges(() => {
    if (toPut.length) {
      try {
        editor.store.put(toPut)
      } catch {
        for (const rec of toPut) {
          try {
            editor.store.put([rec])
          } catch {
            /* Skip single malformed record cleanly. */
          }
        }
      }
    }
    if (removed.length) {
      const existing = removed.filter((id) => editor.store.has(id as TLRecord['id']))
      if (existing.length) {
        try {
          editor.store.remove(existing as TLRecord['id'][])
        } catch {
          /* Ignore already-removed records. */
        }
      }
    }
  })
}

/**
 * Binds a live tldraw Editor bidirectionally to any CollabTransport (Cloud DB, LAN, or P2P WebRTC).
 * Batches rapid ink point updates (~60ms) and throttles cursor presence (~80ms).
 */
export function bindEditorCollab(
  editor: Editor,
  self: { peerId: string; name: string; color: string },
  transport: CollabTransport
): () => void {
  let disposed = false
  let pendingAdded = new Map<string, TLRecord>()
  let pendingUpdated = new Map<string, TLRecord>()
  let pendingRemoved = new Set<string>()
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null

  const flush = () => {
    flushTimer = null
    if (disposed) return
    const delta: StoreDelta = {
      added: [...pendingAdded.values()],
      updated: [...pendingUpdated.values()],
      removed: [...pendingRemoved.values()],
    }
    pendingAdded = new Map()
    pendingUpdated = new Map()
    pendingRemoved = new Set()
    if (isEmptyDelta(delta)) return
    // Send lightweight delta immediately (~400 bytes) — never block live ink on full snapshots!
    transport.sendDelta(delta)
    if (snapshotTimer) clearTimeout(snapshotTimer)
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null
      if (disposed) return
      transport.sendDelta({ added: [], updated: [], removed: [] }, captureDocumentSnapshot(editor))
    }, 2200)
  }

  const unlistenStore = editor.store.listen(
    ({ changes }) => {
      if (disposed) return
      // tldraw records are immutable, so keep references; transports serialise once per flush
      // (deep-cloning a growing stroke on every Pencil point was O(n²) per stroke).
      let touched = false
      for (const rec of Object.values(changes.added)) {
        if (!isSyncedRecord(rec)) continue
        pendingRemoved.delete(rec.id)
        pendingAdded.set(rec.id, rec)
        touched = true
      }
      for (const [, after] of Object.values(changes.updated)) {
        if (!isSyncedRecord(after)) continue
        if (pendingAdded.has(after.id)) {
          pendingAdded.set(after.id, after)
        } else {
          pendingUpdated.set(after.id, after)
        }
        touched = true
      }
      for (const rec of Object.values(changes.removed)) {
        if (!isSyncedRecord(rec)) continue
        pendingAdded.delete(rec.id)
        pendingUpdated.delete(rec.id)
        pendingRemoved.add(rec.id)
        touched = true
      }
      if (touched && !flushTimer) {
        flushTimer = setTimeout(flush, 32)
      }
    },
    { scope: 'document', source: 'user' }
  )

  const offDelta = transport.onRemoteDelta((peerId, delta) => {
    if (disposed || peerId === self.peerId) return
    applyRemoteDelta(editor, delta)
  })

  const offSnapshot = transport.onRemoteSnapshot((peerId, snapshot) => {
    if (disposed || peerId === self.peerId) return
    mergeRemoteSnapshot(editor, snapshot)
  })

  // Broadcast live pointer presence on the active page (~22Hz).
  let lastPresenceAt = 0
  const container = editor.getContainer()
  const onPointerMove = (event: PointerEvent) => {
    if (disposed) return
    const now = performance.now()
    if (now - lastPresenceAt < 45) return
    lastPresenceAt = now
    try {
      const point = editor.screenToPage({ x: event.clientX, y: event.clientY })
      transport.sendPresence({
        peerId: self.peerId,
        name: self.name,
        color: self.color,
        pageId: editor.getCurrentPageId(),
        x: Math.round(point.x * 10) / 10,
        y: Math.round(point.y * 10) / 10,
        updatedAt: Date.now(),
      })
    } catch {
      /* Ignore transient projection errors before mount completes. */
    }
  }
  container.addEventListener('pointermove', onPointerMove, { passive: true })

  // Send initial presence heartbeat every 4 seconds so peer badges stay fresh.
  const sendHeartbeat = () => {
    if (disposed) return
    transport.sendPresence({
      peerId: self.peerId,
      name: self.name,
      color: self.color,
      pageId: editor.getCurrentPageId(),
      x: null,
      y: null,
      updatedAt: Date.now(),
    })
  }
  sendHeartbeat()
  const heartbeatTimer = setInterval(sendHeartbeat, 4000)

  return () => {
    disposed = true
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    if (snapshotTimer) {
      clearTimeout(snapshotTimer)
      snapshotTimer = null
    }
    clearInterval(heartbeatTimer)
    container.removeEventListener('pointermove', onPointerMove)
    unlistenStore()
    offDelta()
    offSnapshot()
  }
}

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useValue, type Editor } from 'tldraw'
import type { CollabPeer } from './protocol'
import './collab.css'

export const STALE_PEER_MS = 15_000

export interface CollaboratorCursorsProps {
  editor: Editor | null
  peers: CollabPeer[]
  /** Defaults to the editor's current page. */
  currentPageId?: string | null
  /** Hide our own cursor if the transport echoes it back. */
  selfPeerId?: string
  /**
   * Render into `editor.getContainer()` (default) so the overlay always lines up with the canvas.
   * Set false to render in place inside a positioned parent that matches the container.
   */
  portal?: boolean
}

interface PlacedCursor {
  peer: CollabPeer
  left: number
  top: number
}

/** Selects remote peers that should show a live cursor on the given page. */
export function visibleCursorPeers(
  peers: CollabPeer[],
  pageId: string | null | undefined,
  now = Date.now(),
  selfPeerId?: string
): CollabPeer[] {
  if (!pageId) return []
  return peers.filter(
    (peer) =>
      peer.peerId !== selfPeerId &&
      peer.pageId === pageId &&
      typeof peer.x === 'number' &&
      typeof peer.y === 'number' &&
      Number.isFinite(peer.x) &&
      Number.isFinite(peer.y) &&
      now - (peer.updatedAt || 0) <= STALE_PEER_MS
  )
}

export function CollaboratorCursors({ editor, peers, currentPageId, selfPeerId, portal = true }: CollaboratorCursorsProps) {
  // Re-render on camera pans/zooms, viewport resizes and page switches.
  const view = useValue(
    'markr collab cursor view',
    () => {
      if (!editor) return null
      const camera = editor.getCamera()
      const bounds = editor.getViewportScreenBounds()
      return {
        pageId: String(editor.getCurrentPageId()),
        key: `${camera.x}:${camera.y}:${camera.z}:${bounds.x}:${bounds.y}:${bounds.w}:${bounds.h}`,
      }
    },
    [editor]
  )

  // Tick so stale cursors fade out even when no new presence arrives.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 2000)
    return () => clearInterval(timer)
  }, [])

  if (!editor || !view) return null
  const pageId = currentPageId ?? view.pageId
  const visible = visibleCursorPeers(peers, pageId, Date.now(), selfPeerId)

  let container: HTMLElement | null = null
  try {
    container = editor.getContainer()
  } catch {
    container = null
  }
  if (!container) return null
  const rect = container.getBoundingClientRect()

  const placed: PlacedCursor[] = []
  for (const peer of visible) {
    try {
      const screen = editor.pageToScreen({ x: peer.x as number, y: peer.y as number })
      const left = screen.x - rect.left
      const top = screen.y - rect.top
      // Skip cursors well outside the visible canvas.
      if (left < -40 || top < -40 || left > rect.width + 40 || top > rect.height + 40) continue
      placed.push({ peer, left, top })
    } catch {
      /* Projection can fail mid-unmount. */
    }
  }

  const overlay = (
    <div className="markr-collab-cursors" aria-hidden="true" data-view={view.key}>
      {placed.map(({ peer, left, top }) => (
        <div
          key={peer.peerId}
          className="markr-collab-cursor"
          style={{ transform: `translate3d(${left}px, ${top}px, 0)`, ['--peer-color' as string]: peer.color }}
        >
          <svg width="18" height="20" viewBox="0 0 18 20" fill="none">
            <path
              d="M1.5 1.5 L1.5 16.2 L5.6 12.4 L8.4 18.4 L11.2 17.1 L8.5 11.2 L14.2 11.2 Z"
              fill={peer.color}
              stroke="#ffffff"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
          <span className="markr-collab-cursor-name">{peer.name || 'Guest'}</span>
        </div>
      ))}
    </div>
  )

  return portal ? createPortal(overlay, container) : overlay
}

export default CollaboratorCursors

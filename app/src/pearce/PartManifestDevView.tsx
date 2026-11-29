import { useMemo, useState, type CSSProperties } from 'react'
import type { PartManifest, PartManifestEntry } from '../copilot/types'

export interface PartManifestDevViewProps {
  manifest: PartManifest | null
  selectedPartId: string | null
  onSelectPart: (partId: string) => void
  onIsolatePart: (partId: string) => void
  onClose: () => void
}

const PANEL_STYLE: CSSProperties = {
  position: 'absolute',
  top: 12,
  right: 12,
  bottom: 12,
  width: 'min(360px, calc(100% - 24px))',
  zIndex: 20,
  display: 'flex',
  flexDirection: 'column',
  background: 'rgba(255, 254, 250, 0.96)',
  color: '#14171d',
  border: '1px solid #181a1f',
  borderRadius: 10,
  boxShadow: '0 12px 32px rgba(17, 19, 24, 0.16)',
  backdropFilter: 'blur(8px)',
  pointerEvents: 'auto',
  overflow: 'hidden',
  fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', sans-serif",
}

const MONO_FONT = "ui-monospace, 'SF Mono', Menlo, monospace"

function matchesQuery(part: PartManifestEntry, query: string): boolean {
  if (!query) return true
  const q = query.toLowerCase()
  return (
    part.displayName.toLowerCase().includes(q) ||
    part.id.toLowerCase().includes(q) ||
    part.group.toLowerCase().includes(q) ||
    part.nodeNames.some((n) => n.toLowerCase().includes(q)) ||
    (part.notes?.toLowerCase().includes(q) ?? false)
  )
}

/**
 * Monochrome developer overlay listing every logical part in a `PartManifest`,
 * surfacing glTF node bindings, `[UNVERIFIED]` audit badges, notes, and click-to-isolate.
 */
export function PartManifestDevView({
  manifest,
  selectedPartId,
  onSelectPart,
  onIsolatePart,
  onClose,
}: PartManifestDevViewProps) {
  const [query, setQuery] = useState('')
  const [unverifiedOnly, setUnverifiedOnly] = useState(false)

  const counts = useMemo(() => {
    if (!manifest) return { total: 0, unverified: 0, nodes: 0 }
    let unverified = 0
    let nodes = 0
    for (const p of manifest.parts) {
      if (!p.verified) unverified += 1
      nodes += p.nodeNames.length
    }
    return { total: manifest.parts.length, unverified, nodes }
  }, [manifest])

  const filteredParts = useMemo(() => {
    if (!manifest) return []
    const trimmed = query.trim()
    return manifest.parts.filter((part) => {
      if (unverifiedOnly && part.verified) return false
      return matchesQuery(part, trimmed)
    })
  }, [manifest, query, unverifiedOnly])

  const handleActivatePart = (partId: string) => {
    onSelectPart(partId)
    onIsolatePart(partId)
  }

  return (
    <aside style={PANEL_STYLE} aria-label="Part manifest reference">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 12px',
          borderBottom: '1px solid #181a1f',
          background: '#f5f4ef',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, letterSpacing: '0.01em' }}>
            {manifest ? manifest.displayName : 'Part Manifest Reference'}
          </div>
          <div
            style={{
              fontFamily: MONO_FONT,
              fontSize: 10,
              color: '#4b5260',
              marginTop: 2,
            }}
          >
            {manifest
              ? `${counts.total} parts · ${counts.nodes} nodes · ${counts.unverified} unverified`
              : 'No manifest loaded'}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close part manifest reference"
          style={{
            padding: '4px 9px',
            borderRadius: 6,
            border: '1px solid #181a1f',
            background: '#fffefa',
            color: '#14171d',
            fontFamily: MONO_FONT,
            fontSize: 10.5,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Close
        </button>
      </div>

      {manifest ? (
        <>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 12px',
              borderBottom: '1px solid #d7dbe2',
              background: '#faf9f5',
            }}
          >
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter part, group, node_..."
              aria-label="Filter manifest parts"
              style={{
                flex: 1,
                minWidth: 0,
                height: 28,
                padding: '0 8px',
                borderRadius: 6,
                border: '1px solid #b8c0cc',
                background: '#ffffff',
                color: '#14171d',
                fontFamily: MONO_FONT,
                fontSize: 11,
                outline: 'none',
              }}
            />
            <button
              type="button"
              aria-pressed={unverifiedOnly}
              onClick={() => setUnverifiedOnly((prev) => !prev)}
              style={{
                height: 28,
                padding: '0 8px',
                borderRadius: 6,
                border: '1px solid #181a1f',
                background: unverifiedOnly ? '#181a1f' : '#ffffff',
                color: unverifiedOnly ? '#ffffff' : '#181a1f',
                fontFamily: MONO_FONT,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Unverified ({counts.unverified})
            </button>
          </div>

          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {filteredParts.length === 0 ? (
              <div
                style={{
                  padding: '20px 12px',
                  textAlign: 'center',
                  fontFamily: MONO_FONT,
                  fontSize: 11,
                  color: '#657082',
                }}
              >
                No parts match the current filter.
              </div>
            ) : (
              filteredParts.map((part) => {
                const isSelected = part.id === selectedPartId
                return (
                  <div
                    key={part.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleActivatePart(part.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        handleActivatePart(part.id)
                      }
                    }}
                    style={{
                      padding: '9px 10px',
                      borderRadius: 7,
                      border: isSelected ? '2px solid #14171d' : '1px solid #cfd5df',
                      background: isSelected ? '#f1efe8' : '#ffffff',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 700, color: '#111318' }}>
                          {part.displayName}
                        </div>
                        <div
                          style={{
                            fontFamily: MONO_FONT,
                            fontSize: 10,
                            color: '#576070',
                            marginTop: 1,
                          }}
                        >
                          {part.group} · {part.id}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                        {!part.verified && (
                          <span
                            style={{
                              padding: '2px 5px',
                              borderRadius: 4,
                              background: '#14171d',
                              color: '#ffffff',
                              fontFamily: MONO_FONT,
                              fontSize: 9.5,
                              fontWeight: 700,
                              letterSpacing: '0.03em',
                            }}
                          >
                            [UNVERIFIED]
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleActivatePart(part.id)
                          }}
                          style={{
                            padding: '2px 7px',
                            borderRadius: 4,
                            border: '1px solid #181a1f',
                            background: isSelected ? '#181a1f' : '#fffefa',
                            color: isSelected ? '#ffffff' : '#181a1f',
                            fontFamily: MONO_FONT,
                            fontSize: 9.5,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          {isSelected ? 'Isolated' : 'Isolate'}
                        </button>
                      </div>
                    </div>

                    <div
                      style={{
                        fontFamily: MONO_FONT,
                        fontSize: 10,
                        color: '#2d333d',
                        background: '#f5f4ef',
                        border: '1px solid #e1e4ea',
                        borderRadius: 4,
                        padding: '4px 6px',
                        wordBreak: 'break-word',
                      }}
                    >
                      nodes ({part.nodeNames.length}): {part.nodeNames.join(', ')}
                    </div>

                    {part.notes && (
                      <div
                        style={{
                          fontSize: 11,
                          lineHeight: 1.38,
                          color: '#464d59',
                        }}
                      >
                        {part.notes}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </>
      ) : (
        <div
          style={{
            padding: '24px 16px',
            fontFamily: MONO_FONT,
            fontSize: 11.5,
            color: '#576070',
          }}
        >
          No part manifest is available for the active model.
        </div>
      )}
    </aside>
  )
}

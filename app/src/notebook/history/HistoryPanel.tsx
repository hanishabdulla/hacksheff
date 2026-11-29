import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Bookmark, GitCommitVertical, History, PenLine, RefreshCw, RotateCcw, Sparkles, Users, X } from 'lucide-react'
import { checkpointTitle, describeSummary, hasChanges, type CheckpointMeta } from './historyCore'
import type { NoteHistory } from './useNoteHistory'
import './history.css'

type Filter = 'all' | 'saved' | 'ai'

const KIND_ICON = {
  auto: PenLine,
  manual: Bookmark,
  ai: Sparkles,
  restore: RotateCcw,
  collab: Users,
} as const

const KIND_LABEL = {
  auto: 'Autosave',
  manual: 'Saved version',
  ai: 'markr AI',
  restore: 'Restore',
  collab: 'Collaborators',
} as const

function dayLabel(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })
}

const timeLabel = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function HistoryPanel({
  history,
  onClose,
  onNotice,
}: {
  history: NoteHistory
  onClose: () => void
  onNotice?: (message: string) => void
}) {
  const { checkpoints, ready, error, saveVersion, restore } = history
  const [filter, setFilter] = useState<Filter>('all')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [localError, setLocalError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const visible = useMemo(
    () =>
      checkpoints.filter((cp) =>
        filter === 'all' ? true : filter === 'ai' ? cp.kind === 'ai' : cp.kind === 'manual' || cp.kind === 'restore'
      ),
    [checkpoints, filter]
  )
  const groups = useMemo(() => {
    const out: Array<{ day: string; items: CheckpointMeta[] }> = []
    for (const cp of visible) {
      const day = dayLabel(cp.createdAt)
      const last = out[out.length - 1]
      if (last && last.day === day) last.items.push(cp)
      else out.push({ day, items: [cp] })
    }
    return out
  }, [visible])
  const aiCount = checkpoints.filter((c) => c.kind === 'ai').length

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setBusy('save')
    setLocalError('')
    try {
      const cp = await saveVersion(message)
      if (cp) {
        setMessage('')
        onNotice?.(`Saved version “${cp.message}”.`)
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Could not save this version.')
    } finally {
      setBusy(null)
    }
  }

  const doRestore = async (cp: CheckpointMeta) => {
    setBusy(cp.id)
    setLocalError('')
    try {
      await restore(cp.id)
      setConfirmId(null)
      onNotice?.(`Restored the version from ${timeLabel(cp.createdAt)}. Undo (or two-finger tap) reverts it.`)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Could not restore that version.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <aside
      ref={rootRef}
      className="markr-history"
      role="dialog"
      aria-label="Version history"
      tabIndex={-1}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header className="markr-history-header">
        <strong>
          <History size={15} /> Version history
        </strong>
        <button type="button" className="markr-history-icon" aria-label="Close version history" onClick={onClose}>
          <X size={16} />
        </button>
      </header>

      <form className="markr-history-save" onSubmit={save}>
        <input
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Name this version (optional)"
          aria-label="Version name"
          maxLength={120}
        />
        <button type="submit" disabled={busy !== null || !ready}>
          {busy === 'save' ? <RefreshCw size={14} className="markr-history-spin" /> : <Bookmark size={14} />}
          Save version
        </button>
      </form>

      <div className="markr-history-filters" role="radiogroup" aria-label="Filter versions">
        {(
          [
            ['all', `All (${checkpoints.length})`],
            ['saved', 'Saved'],
            ['ai', `markr AI (${aiCount})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={filter === id}
            className={filter === id ? 'is-active' : ''}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {(error || localError) && (
        <p className="markr-history-error" role="alert">
          {localError || error}
        </p>
      )}

      <div className="markr-history-list">
        {!ready ? (
          <p className="markr-history-empty">
            <RefreshCw size={14} className="markr-history-spin" /> Loading history…
          </p>
        ) : groups.length === 0 ? (
          <p className="markr-history-empty">
            {filter === 'ai'
              ? 'No AI changes yet. When markr writes on your page, the change is saved here with the question that caused it.'
              : 'No versions yet. Checkpoints are saved automatically as you write.'}
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.day}>
              <h4>{group.day}</h4>
              <ol>
                {group.items.map((cp, index) => {
                  const Icon = KIND_ICON[cp.kind]
                  const isLatest = cp.id === checkpoints[0]?.id
                  return (
                    <li key={cp.id} className={`markr-history-item kind-${cp.kind}`}>
                      <div className="markr-history-rail" aria-hidden="true">
                        <GitCommitVertical size={16} />
                        {index < group.items.length - 1 && <span />}
                      </div>
                      <div className="markr-history-thumb" aria-hidden="true">
                        {cp.thumbnail ? <img src={cp.thumbnail} alt="" /> : <Icon size={16} />}
                      </div>
                      <div className="markr-history-body">
                        <div className="markr-history-title">
                          <span className={`markr-history-badge kind-${cp.kind}`}>
                            <Icon size={11} /> {KIND_LABEL[cp.kind]}
                          </span>
                          <time dateTime={new Date(cp.createdAt).toISOString()}>{timeLabel(cp.createdAt)}</time>
                        </div>
                        <strong>{checkpointTitle(cp)}</strong>
                        {cp.prompt && (
                          <blockquote title="The question that produced this change">
                            <Sparkles size={11} /> “{cp.prompt}”
                          </blockquote>
                        )}
                        <small>
                          {(cp.message || cp.kind === 'ai') && hasChanges(cp.summary)
                            ? `${describeSummary(cp.summary)} · `
                            : ''}
                          {cp.shapeCount} items · {cp.pageCount} page{cp.pageCount === 1 ? '' : 's'}
                        </small>
                        {isLatest ? (
                          <span className="markr-history-current">Current</span>
                        ) : confirmId === cp.id ? (
                          <div className="markr-history-confirm">
                            <span>Rewind the notebook to this version? Your current work is saved first.</span>
                            <button type="button" className="is-primary" disabled={busy !== null} onClick={() => doRestore(cp)}>
                              {busy === cp.id ? <RefreshCw size={13} className="markr-history-spin" /> : <RotateCcw size={13} />}
                              Restore
                            </button>
                            <button type="button" onClick={() => setConfirmId(null)} disabled={busy !== null}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button type="button" className="markr-history-restore" onClick={() => setConfirmId(cp.id)}>
                            <RotateCcw size={13} /> Restore this version
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ol>
            </section>
          ))
        )}
      </div>

      <footer className="markr-history-footer">
        Checkpoints are kept on this device and work offline. Every markr AI edit is linked to the question that
        caused it.
      </footer>
    </aside>
  )
}

export default HistoryPanel

import { LessonPicker } from '../lessons/LessonPicker'
import type { LessonId } from '../lessons/catalog'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  Cog,
  Ellipsis,
  FileText,
  FileUp,
  FlaskConical,
  FolderInput,
  GraduationCap,
  House,
  Inbox,
  Layers,
  LogOut,
  Menu,
  Network,
  PenLine,
  Pencil,
  Plane,
  Plus,
  Search,
  Settings,
  Sigma,
  Sparkles,
  Timer,
  Trash2,
  Upload,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  createFolder,
  deleteFolder,
  deleteNote,
  folderColor,
  folderNoteCounts,
  FOLDER_COLORS,
  formatRelativeTime,
  loadLibrary,
  MAX_FOLDER_NAME_LENGTH,
  MAX_TITLE_LENGTH,
  recentNotes,
  updateFolder,
  updateNote,
  type FolderColor,
  type LibraryState,
  type NotebookFolder,
  type NotebookNote,
} from '../notebook/libraryStore'
import type { VaultEntry } from '../notebook/offlineVault'
import { OFFLINE_STATUS_LABEL, type OfflineStatus } from '../notebook/offlinePolicy'
import './home.css'

export type LabIntent =
  | 'sample'
  | 'cad-piston'
  | 'pearce-2cyl'
  | 'dijkstra'
  | 'derivative'
  | 'pendulum'
  | 'step-assembly'
  | 'gearbox'

export interface HomeShellProps {
  library: LibraryState
  onLibraryChange: (next: LibraryState) => void
  onOpenNote: (noteId: string) => void
  onCreateLessonNotebook: (ids: LessonId[]) => void
  onCreateNote: (folderId: string | null) => void
  onImportNotebookFile: (file: File) => Promise<void>
  onRunLabIntent: (intent: LabIntent) => void
  onOpenClassLab: () => void
  onOpenSmokeNotebook: () => void
  onOpenSettings: () => void
  vault: VaultEntry[]
  onOpenVaultEntry: (entry: VaultEntry) => void
  onRemoveVaultEntry: (id: string) => void
  offlineStatus: OfflineStatus
  offGrid: boolean
  onToggleOffGrid: () => void
  authUser: { name?: string; email?: string; picture?: string } | null
  authStatusLabel: string
  canSignOut: boolean
  onSignOut: () => void
  notice?: string
  onDismissNotice?: () => void
}

type View = { kind: 'home' } | { kind: 'all' } | { kind: 'unfiled' } | { kind: 'folder'; id: string }

type Confirm =
  | { kind: 'note'; id: string; title: string }
  | { kind: 'folder'; id: string; name: string; count: number }

interface LabDemo {
  intent: LabIntent
  title: string
  subtitle: string
  icon: LucideIcon
  tint: string
  bg: string
}

const LAB_DEMOS: LabDemo[] = [
  {
    intent: 'pearce-2cyl',
    title: '2-Cylinder Engine · Pearce',
    subtitle: 'Voice-guided 3D copilot',
    icon: Cog,
    tint: '#7c4800',
    bg: '#ffddb3',
  },
  {
    intent: 'cad-piston',
    title: 'CAD Piston Assembly',
    subtitle: 'Explode, section and inspect',
    icon: Boxes,
    tint: '#284777',
    bg: '#d6e3ff',
  },
  {
    intent: 'dijkstra',
    title: "Dijkstra's Algorithm",
    subtitle: 'Step through shortest paths',
    icon: Network,
    tint: '#573e5c',
    bg: '#fad8fd',
  },
  {
    intent: 'derivative',
    title: 'Calculus Derivative',
    subtitle: 'Tangent lines, live',
    icon: Sigma,
    tint: '#6d354f',
    bg: '#ffd8e8',
  },
  {
    intent: 'pendulum',
    title: 'Reference Pendulum',
    subtitle: 'Simulation · works offline',
    icon: Timer,
    tint: '#18523a',
    bg: '#c7edd9',
  },
  {
    intent: 'step-assembly',
    title: 'STEP Mechanical Assembly',
    subtitle: 'OpenCASCADE · local import',
    icon: Layers,
    tint: '#00504a',
    bg: '#bcece6',
  },
  {
    intent: 'gearbox',
    title: 'Gearbox Assembly',
    subtitle: 'Meshing gears in motion',
    icon: Cog,
    tint: '#3e4759',
    bg: '#dae2f9',
  },
]

const VAULT_META: Record<VaultEntry['kind'], { label: string; icon: LucideIcon; tint: string; bg: string }> = {
  world: { label: 'Simulation · saved offline', icon: FlaskConical, tint: '#18523a', bg: '#c7edd9' },
  cad: { label: '3D model · saved offline', icon: Boxes, tint: '#284777', bg: '#d6e3ff' },
  widget: { label: 'Visual · saved offline', icon: Sparkles, tint: '#573e5c', bg: '#fad8fd' },
}

const SIDEBAR_RECENT_LIMIT = 5
const HOME_RECENT_LIMIT = 12
const IMPORT_ACCEPT = '.json,.markr.json,.chalk.json,application/json'
const COMPACT_RAIL_QUERY = '(max-width: 1199px)'
const DRAWER_QUERY = '(max-width: 879px)'

function initials(name: string) {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean)
  const letters = (parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')
  return (letters || 'M').toUpperCase()
}

function pagesLabel(count: number) {
  return count === 1 ? '1 page' : `${count} pages`
}

function notesLabel(count: number) {
  return count === 1 ? '1 note' : `${count} notes`
}

function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

/** Horizontal carousel state: which edges still have content, and paging by one viewport. */
function useCarousel<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [edges, setEdges] = useState({ start: false, end: false })
  const update = useCallback(() => {
    const el = ref.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setEdges({ start: el.scrollLeft > 4, end: el.scrollLeft < max - 4 })
  }, [])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    update()
    el.addEventListener('scroll', update, { passive: true })
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    resize?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      resize?.disconnect()
    }
  })
  const page = useCallback((dir: 1 | -1) => {
    const el = ref.current
    if (!el) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: reduce ? 'auto' : 'smooth' })
  }, [])
  return { ref, edges, page }
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

/** Inline text editor: Enter saves, Esc cancels, blur saves. */
function InlineRename({
  initial,
  maxLength,
  label,
  className,
  onSave,
  onCancel,
}: {
  initial: string
  maxLength: number
  label: string
  className?: string
  onSave: (value: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    const trimmed = value.trim()
    if (save && trimmed && trimmed !== initial) onSave(trimmed)
    else onCancel()
  }
  return (
    <input
      className={`markr-rename ${className ?? ''}`}
      aria-label={label}
      value={value}
      maxLength={maxLength}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') finish(true)
        else if (event.key === 'Escape') finish(false)
      }}
      onBlur={() => finish(true)}
    />
  )
}

function ColorSwatches({
  value,
  onChange,
  size = 'md',
}: {
  value: FolderColor
  onChange: (color: FolderColor) => void
  size?: 'sm' | 'md'
}) {
  return (
    <div className={`markr-swatches markr-swatches-${size}`} role="radiogroup" aria-label="Folder color">
      {FOLDER_COLORS.map((color) => (
        <button
          key={color.id}
          type="button"
          role="radio"
          aria-checked={value === color.id}
          aria-label={color.label}
          title={color.label}
          className="markr-swatch"
          style={{ '--swatch': color.hex } as CSSProperties}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation()
            onChange(color.id)
          }}
        >
          {value === color.id && <Check size={size === 'sm' ? 9 : 11} strokeWidth={3} />}
        </button>
      ))}
    </div>
  )
}

function FolderDot({ color, size = 8 }: { color: FolderColor; size?: number }) {
  return (
    <span
      className="markr-dot"
      aria-hidden="true"
      style={{ background: folderColor(color).hex, width: size, height: size }}
    />
  )
}

export function HomeShell(props: HomeShellProps) {
  const {
    library,
    onLibraryChange,
    onOpenNote,
    onCreateNote,
    onCreateLessonNotebook,
    onImportNotebookFile,
    onRunLabIntent,
    onOpenClassLab,
    onOpenSettings,
    vault,
    onOpenVaultEntry,
    onRemoveVaultEntry,
    offlineStatus,
    offGrid,
    onToggleOffGrid,
    authUser,
    authStatusLabel,
    canSignOut,
    onSignOut,
    notice,
    onDismissNotice,
  } = props

  const now = useNow()
  const isCompactRail = useMediaQuery(COMPACT_RAIL_QUERY)
  const isDrawer = useMediaQuery(DRAWER_QUERY)
  const showMediumRail = isCompactRail && !isDrawer

  const [view, setView] = useState<View>({ kind: 'home' })
  const [query, setQuery] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [showAllRecent, setShowAllRecent] = useState(false)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [newFolderColor, setNewFolderColor] = useState<FolderColor>('blue')
  const [folderMenu, setFolderMenu] = useState<string | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null)
  const [noteMenu, setNoteMenu] = useState<string | null>(null)
  const [moveMenu, setMoveMenu] = useState(false)
  const [renamingNote, setRenamingNote] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [avatarFailed, setAvatarFailed] = useState(false)

  const fileInput = useRef<HTMLInputElement>(null)
  const labsCarousel = useCarousel<HTMLUListElement>()
  const searchInput = useRef<HTMLInputElement>(null)
  const confirmCancel = useRef<HTMLButtonElement>(null)

  const commit = useCallback(() => onLibraryChange(loadLibrary()), [onLibraryChange])

  useEffect(() => {
    if (view.kind === 'folder' && !library.folders.some((folder) => folder.id === view.id)) {
      setView({ kind: 'home' })
    }
  }, [library.folders, view])

  useEffect(() => setAvatarFailed(false), [authUser?.picture])

  const closeMenus = useCallback(() => {
    setFolderMenu(null)
    setNoteMenu(null)
    setMoveMenu(false)
    setProfileOpen(false)
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (target?.closest?.('[data-markr-menu]')) return
      closeMenus()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (confirm) setConfirm(null)
      else if (folderMenu || noteMenu || profileOpen) closeMenus()
      else if (drawerOpen) setDrawerOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [closeMenus, confirm, drawerOpen, folderMenu, noteMenu, profileOpen])

  useEffect(() => {
    if (confirm) confirmCancel.current?.focus()
  }, [confirm])

  useEffect(() => {
    if (!isCompactRail) setDrawerOpen(false)
  }, [isCompactRail])

  const counts = useMemo(() => folderNoteCounts(library), [library])
  const folderById = useMemo(
    () => new Map(library.folders.map((folder) => [folder.id, folder] as const)),
    [library.folders]
  )
  const allRecent = useMemo(() => recentNotes(library), [library])

  const searching = query.trim().length > 0
  const activeFolder: NotebookFolder | undefined = view.kind === 'folder' ? folderById.get(view.id) : undefined
  const filter = view.kind === 'folder' ? view.id : view.kind === 'unfiled' ? 'unfiled' : 'all'
  const contextFolderId = view.kind === 'folder' ? view.id : null

  const mainNotes = useMemo(() => {
    if (searching) return recentNotes(library, query, filter)
    const notes = recentNotes(library, '', filter)
    return view.kind === 'home' ? notes.slice(0, HOME_RECENT_LIMIT) : notes
  }, [filter, library, query, searching, view.kind])

  const sidebarNotes = showAllRecent ? allRecent : allRecent.slice(0, SIDEBAR_RECENT_LIMIT)

  const navigate = (next: View) => {
    setView(next)
    closeMenus()
    if (isCompactRail) setDrawerOpen(false)
  }

  const openNote = (id: string) => {
    closeMenus()
    setDrawerOpen(false)
    onOpenNote(id)
  }

  const newNote = (folderId: string | null = contextFolderId) => {
    closeMenus()
    setDrawerOpen(false)
    onCreateNote(folderId)
  }

  const pickImport = () => {
    setImportError(null)
    fileInput.current?.click()
  }

  const handleImport = async (file: File) => {
    setImporting(true)
    setImportError(null)
    try {
      await onImportNotebookFile(file)
      commit()
    } catch (error) {
      setImportError(error instanceof Error && error.message ? error.message : 'That file could not be imported.')
    } finally {
      setImporting(false)
    }
  }

  const saveNewFolder = () => {
    const name = newFolderName.trim()
    if (!name) return
    createFolder(name, newFolderColor)
    setCreatingFolder(false)
    setNewFolderName('')
    commit()
  }

  const cancelNewFolder = () => {
    setCreatingFolder(false)
    setNewFolderName('')
  }

  const runConfirm = () => {
    if (!confirm) return
    if (confirm.kind === 'note') deleteNote(confirm.id)
    else {
      deleteFolder(confirm.id)
      if (view.kind === 'folder' && view.id === confirm.id) setView({ kind: 'home' })
    }
    setConfirm(null)
    commit()
  }

  // ---- Header content -------------------------------------------------------

  const todayLabel = new Date(now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  let heading: ReactNode
  let subheading: string | null = null
  if (searching) {
    heading = 'Search results'
    subheading = `${notesLabel(mainNotes.length)} matching “${query.trim()}”`
  } else if (activeFolder) {
    heading = (
      <>
        <FolderDot color={activeFolder.color} size={11} />
        {activeFolder.name}
      </>
    )
    subheading = notesLabel(counts.byFolder[activeFolder.id] ?? 0)
  } else if (view.kind === 'unfiled') {
    heading = (
      <>
        <Inbox size={20} className="markr-heading-icon" />
        Unfiled
      </>
    )
    subheading = notesLabel(counts.unfiled)
  } else if (view.kind === 'all') {
    heading = 'All notes'
    subheading = notesLabel(library.notes.length)
  } else {
    heading = todayLabel
    subheading = null
  }

  const showOffline = offGrid || offlineStatus === 'offline' || offlineStatus === 'off-grid'
  const displayName = authUser?.name || authUser?.email || 'Local notebook'
  const sectionTitle = searching
    ? 'Matching notes'
    : view.kind === 'home'
      ? 'Recent notes'
      : view.kind === 'all'
        ? 'Everything, newest first'
        : 'Notes'

  // ---- Render helpers -------------------------------------------------------

  const renderNoteCard = (note: NotebookNote) => {
    const folder = note.folderId ? folderById.get(note.folderId) : undefined
    const menuOpen = noteMenu === note.id
    const renaming = renamingNote === note.id
    return (
      <li key={note.id} className={`markr-card${menuOpen ? ' is-menu-open' : ''}`}>
        <button
          type="button"
          className="markr-card-open"
          onClick={() => !renaming && openNote(note.id)}
          aria-label={`Open ${note.title}`}
        >
          <span className="markr-thumb">
            {note.thumbnail ? (
              <img src={note.thumbnail} alt="" loading="lazy" draggable={false} />
            ) : (
              <span className="markr-thumb-skeleton" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            )}
          </span>
        </button>
        <div className="markr-card-meta">
          {renaming ? (
            <InlineRename
              initial={note.title}
              maxLength={MAX_TITLE_LENGTH}
              label="Note title"
              onSave={(title) => {
                updateNote(note.id, { title })
                setRenamingNote(null)
                commit()
              }}
              onCancel={() => setRenamingNote(null)}
            />
          ) : (
            <button type="button" className="markr-card-title" onClick={() => openNote(note.id)} title={note.title}>
              {note.title}
            </button>
          )}
          <span className="markr-card-sub">
            {folder ? (
              <>
                <FolderDot color={folder.color} size={6} />
                <span className="markr-card-folder">{folder.name}</span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <span>{pagesLabel(note.pageCount)}</span>
          </span>
          <span className="markr-card-time">{formatRelativeTime(note.updatedAt, now)}</span>
        </div>
        <div className="markr-card-actions" data-markr-menu>
          <button
            type="button"
            className="markr-kebab markr-card-kebab"
            aria-label={`More actions for ${note.title}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              event.stopPropagation()
              setFolderMenu(null)
              setProfileOpen(false)
              setMoveMenu(false)
              setNoteMenu(menuOpen ? null : note.id)
            }}
          >
            <Ellipsis size={16} />
          </button>
          {menuOpen && (
            <div className="markr-menu markr-card-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setNoteMenu(null)
                  setRenamingNote(note.id)
                }}
              >
                <Pencil size={14} /> Rename
              </button>
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={moveMenu}
                className="markr-menu-sub-trigger"
                onClick={() => setMoveMenu((open) => !open)}
              >
                <FolderInput size={14} /> Move to folder
                <ChevronRight size={13} className={`markr-menu-chevron${moveMenu ? ' is-open' : ''}`} />
              </button>
              {moveMenu && (
                <div className="markr-submenu" role="menu" aria-label="Move to folder">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={note.folderId === null}
                    onClick={() => {
                      updateNote(note.id, { folderId: null })
                      closeMenus()
                      commit()
                    }}
                  >
                    <Inbox size={13} /> Unfiled
                    {note.folderId === null && <Check size={13} className="markr-menu-check" />}
                  </button>
                  {library.folders.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={note.folderId === item.id}
                      onClick={() => {
                        updateNote(note.id, { folderId: item.id })
                        closeMenus()
                        commit()
                      }}
                    >
                      <FolderDot color={item.color} /> <span className="markr-ellipsis">{item.name}</span>
                      {note.folderId === item.id && <Check size={13} className="markr-menu-check" />}
                    </button>
                  ))}
                </div>
              )}
              <div className="markr-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                onClick={() => {
                  closeMenus()
                  setConfirm({ kind: 'note', id: note.id, title: note.title })
                }}
              >
                <Trash2 size={14} /> Delete
              </button>
            </div>
          )}
        </div>
      </li>
    )
  }

  const renderFolderRow = (folder: NotebookFolder) => {
    const active = view.kind === 'folder' && view.id === folder.id && !searching
    const menuOpen = folderMenu === folder.id
    const count = counts.byFolder[folder.id] ?? 0
    if (renamingFolder === folder.id) {
      return (
        <li key={folder.id} className="markr-row is-editing">
          <FolderDot color={folder.color} />
          <InlineRename
            initial={folder.name}
            maxLength={MAX_FOLDER_NAME_LENGTH}
            label="Folder name"
            onSave={(name) => {
              updateFolder(folder.id, { name })
              setRenamingFolder(null)
              commit()
            }}
            onCancel={() => setRenamingFolder(null)}
          />
        </li>
      )
    }
    return (
      <li key={folder.id} className={`markr-row-wrap${menuOpen ? ' is-menu-open' : ''}`}>
        <button
          type="button"
          className={`markr-row${active ? ' is-active' : ''}`}
          aria-current={active ? 'page' : undefined}
          onClick={() => {
            setQuery('')
            navigate({ kind: 'folder', id: folder.id })
          }}
        >
          <span className="markr-row-icon">
            <FolderDot color={folder.color} />
          </span>
          <span className="markr-row-label">{folder.name}</span>
          <span className="markr-row-count">{count}</span>
        </button>
        <div className="markr-row-actions" data-markr-menu>
          <button
            type="button"
            className="markr-kebab"
            aria-label={`Folder actions for ${folder.name}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              event.stopPropagation()
              setNoteMenu(null)
              setProfileOpen(false)
              setFolderMenu(menuOpen ? null : folder.id)
            }}
          >
            <Ellipsis size={15} />
          </button>
          {menuOpen && (
            <div className="markr-menu markr-folder-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setFolderMenu(null)
                  setRenamingFolder(folder.id)
                }}
              >
                <Pencil size={14} /> Rename
              </button>
              <div className="markr-menu-label">Color</div>
              <div className="markr-menu-swatches">
                <ColorSwatches
                  size="sm"
                  value={folder.color}
                  onChange={(color) => {
                    updateFolder(folder.id, { color })
                    commit()
                  }}
                />
              </div>
              <div className="markr-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                onClick={() => {
                  setFolderMenu(null)
                  setConfirm({ kind: 'folder', id: folder.id, name: folder.name, count })
                }}
              >
                <Trash2 size={14} /> Delete folder
              </button>
            </div>
          )}
        </div>
      </li>
    )
  }

  const quickActions: { label: string; icon: LucideIcon; onClick: () => void; accent?: boolean }[] = [
    { label: 'Take notes', icon: PenLine, onClick: () => newNote(), accent: true },
    { label: importing ? 'Importing…' : 'Import file', icon: FileUp, onClick: pickImport },
    { label: 'Pearce 3D Copilot', icon: Cog, onClick: () => onRunLabIntent('pearce-2cyl') },
    { label: 'Smoke notebook', icon: FileText, onClick: props.onOpenSmokeNotebook },
    { label: 'Class Lab', icon: GraduationCap, onClick: onOpenClassLab },
    { label: 'Science samples', icon: FlaskConical, onClick: () => onRunLabIntent('sample') },
  ]

  const emptyMessage = searching
    ? { title: 'No notes match your search', body: 'Try a different title, or start a fresh note.' }
    : activeFolder
      ? { title: `${activeFolder.name} is empty`, body: 'New notes you create here will be filed in this folder.' }
      : view.kind === 'unfiled'
        ? { title: 'Nothing unfiled', body: 'Every note is tucked into a folder.' }
        : { title: 'No notes yet', body: 'A blank page is a good place to start.' }

  const hideSidebar = isCompactRail && !drawerOpen

  return (
    <div className={`markr-shell${drawerOpen ? ' is-drawer-open' : ''}${showMediumRail ? ' has-compact-rail' : ''}`}>
      <input
        ref={fileInput}
        type="file"
        hidden
        accept={IMPORT_ACCEPT}
        aria-label="Import markr notebook file"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void handleImport(file)
        }}
      />

      {/* -------------------------------------- Medium M3 96px Navigation Rail (880-1199px) */}
      {showMediumRail && (
        <nav className="markr-rail-compact" aria-label="Quick navigation">
          <div className="markr-rail-compact-top">
            <button
              type="button"
              className="markr-icon-btn"
              aria-label="Open navigation drawer"
              aria-controls="markr-sidebar"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              <Menu size={22} />
            </button>
            <button
              type="button"
              className="markr-fab markr-fab-square"
              aria-label="New note"
              title="New note"
              onClick={() => newNote()}
            >
              <Plus size={24} />
            </button>
          </div>

          <div className="markr-rail-compact-items">
            <button
              type="button"
              className={`markr-rail-dest${view.kind === 'home' && !searching ? ' is-active' : ''}`}
              aria-current={view.kind === 'home' && !searching ? 'page' : undefined}
              onClick={() => {
                setQuery('')
                navigate({ kind: 'home' })
              }}
            >
              <span className="markr-rail-pill">
                <House size={20} />
              </span>
              <span>Home</span>
            </button>
            <button
              type="button"
              className={`markr-rail-dest${view.kind === 'all' && !searching ? ' is-active' : ''}`}
              aria-current={view.kind === 'all' && !searching ? 'page' : undefined}
              onClick={() => {
                setQuery('')
                navigate({ kind: 'all' })
              }}
            >
              <span className="markr-rail-pill">
                <FileText size={20} />
              </span>
              <span>Notes</span>
            </button>
            <button
              type="button"
              className="markr-rail-dest"
              onClick={onOpenClassLab}
            >
              <span className="markr-rail-pill">
                <GraduationCap size={20} />
              </span>
              <span>Lab</span>
            </button>
          </div>

          <div className="markr-rail-compact-bottom">
            <button
              type="button"
              className={`markr-icon-btn markr-offgrid-btn${offGrid ? ' is-on' : ''}`}
              aria-label={offGrid ? 'Turn Off-Grid mode off' : 'Turn Off-Grid mode on'}
              aria-pressed={offGrid}
              title={offGrid ? 'Off-Grid: local only' : 'Go Off-Grid'}
              onClick={onToggleOffGrid}
            >
              <Plane size={19} />
            </button>
            <button type="button" className="markr-icon-btn" aria-label="Settings" title="Settings" onClick={onOpenSettings}>
              <Settings size={19} />
            </button>
          </div>
        </nav>
      )}

      {/* -------------------------------------------------- Expanded M3 Navigation Drawer / Rail */}
      <aside
        className="markr-sidebar"
        aria-label="Library"
        id="markr-sidebar"
        aria-hidden={hideSidebar || undefined}
        inert={hideSidebar || undefined}
      >
        <div className="markr-side-top">
          <span className="markr-wordmark" aria-label="markr">
            markr<span className="markr-wordmark-dot">.</span>
          </span>
          {isCompactRail && (
            <button
              type="button"
              className="markr-icon-btn"
              aria-label="Close sidebar"
              onClick={() => setDrawerOpen(false)}
            >
              <X size={20} />
            </button>
          )}
        </div>

        {/* Iconic M3 Extended FAB */}
        <div className="markr-fab-wrap">
          <button type="button" className="markr-fab markr-fab-extended" onClick={() => newNote()}>
            <Plus size={20} strokeWidth={2.2} />
            <span>New note</span>
          </button>
        </div>

        <div className="markr-side-scroll">
          <nav className="markr-nav" aria-label="Primary">
            <button
              type="button"
              className={`markr-row${view.kind === 'home' && !searching ? ' is-active' : ''}`}
              aria-current={view.kind === 'home' && !searching ? 'page' : undefined}
              onClick={() => {
                setQuery('')
                navigate({ kind: 'home' })
              }}
            >
              <span className="markr-row-icon">
                <House size={18} />
              </span>
              <span className="markr-row-label">Home</span>
            </button>
            <button
              type="button"
              className={`markr-row${view.kind === 'all' && !searching ? ' is-active' : ''}`}
              aria-current={view.kind === 'all' && !searching ? 'page' : undefined}
              onClick={() => {
                setQuery('')
                navigate({ kind: 'all' })
              }}
            >
              <span className="markr-row-icon">
                <FileText size={18} />
              </span>
              <span className="markr-row-label">All notes</span>
              <span className="markr-row-count">{library.notes.length}</span>
            </button>
            <button
              type="button"
              className="markr-row"
              onClick={() => {
                setDrawerOpen(false)
                onOpenClassLab()
              }}
            >
              <span className="markr-row-icon">
                <GraduationCap size={18} />
              </span>
              <span className="markr-row-label">Class Lab</span>
            </button>
          </nav>

          <section className="markr-side-section" aria-labelledby="markr-side-recent">
            <header className="markr-side-head">
              <h2 id="markr-side-recent">Recent notes</h2>
              <button
                type="button"
                className="markr-icon-btn markr-icon-btn-sm"
                aria-label="Import a .markr.json notebook"
                title="Import notebook file"
                onClick={pickImport}
                disabled={importing}
              >
                <Upload size={15} />
              </button>
            </header>
            {allRecent.length ? (
              <ul className="markr-list">
                {sidebarNotes.map((note) => {
                  const folder = note.folderId ? folderById.get(note.folderId) : undefined
                  return (
                    <li key={note.id}>
                      <button type="button" className="markr-row markr-note-row" onClick={() => openNote(note.id)}>
                        <span className="markr-row-icon">
                          <FileText size={16} />
                        </span>
                        <span className="markr-row-label">{note.title}</span>
                        {folder && <FolderDot color={folder.color} size={6} />}
                      </button>
                    </li>
                  )
                })}
                {allRecent.length > SIDEBAR_RECENT_LIMIT && (
                  <li>
                    <button
                      type="button"
                      className="markr-row markr-more-row"
                      aria-expanded={showAllRecent}
                      onClick={() => setShowAllRecent((open) => !open)}
                    >
                      <span className="markr-row-icon">
                        <Ellipsis size={16} />
                      </span>
                      <span className="markr-row-label">{showAllRecent ? 'Show less' : 'See more'}</span>
                    </button>
                  </li>
                )}
              </ul>
            ) : (
              <p className="markr-side-empty">No notes yet.</p>
            )}
          </section>

          <section className="markr-side-section" aria-labelledby="markr-side-folders">
            <header className="markr-side-head">
              <h2 id="markr-side-folders">Folders</h2>
              <button
                type="button"
                className="markr-icon-btn markr-icon-btn-sm"
                aria-label="New folder"
                title="New folder"
                aria-expanded={creatingFolder}
                onClick={() => {
                  setCreatingFolder((open) => !open)
                  setNewFolderName('')
                }}
              >
                <Plus size={16} />
              </button>
            </header>

            {creatingFolder && (
              <div className="markr-folder-creator">
                <div className="markr-folder-creator-row">
                  <FolderDot color={newFolderColor} size={10} />
                  <input
                    autoFocus
                    aria-label="New folder name"
                    placeholder="Folder name"
                    maxLength={MAX_FOLDER_NAME_LENGTH}
                    value={newFolderName}
                    onChange={(event) => setNewFolderName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') saveNewFolder()
                      else if (event.key === 'Escape') {
                        event.stopPropagation()
                        cancelNewFolder()
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="markr-icon-btn markr-icon-btn-sm markr-creator-save"
                    aria-label="Create folder"
                    disabled={!newFolderName.trim()}
                    onClick={saveNewFolder}
                  >
                    <Check size={14} />
                  </button>
                </div>
                <ColorSwatches value={newFolderColor} onChange={setNewFolderColor} />
              </div>
            )}

            <ul className="markr-list">
              <li className="markr-row-wrap">
                <button
                  type="button"
                  className={`markr-row${view.kind === 'unfiled' && !searching ? ' is-active' : ''}`}
                  aria-current={view.kind === 'unfiled' && !searching ? 'page' : undefined}
                  onClick={() => {
                    setQuery('')
                    navigate({ kind: 'unfiled' })
                  }}
                >
                  <span className="markr-row-icon">
                    <Inbox size={16} />
                  </span>
                  <span className="markr-row-label">Unfiled</span>
                  <span className="markr-row-count">{counts.unfiled}</span>
                </button>
              </li>
              {library.folders.map(renderFolderRow)}
            </ul>
          </section>
        </div>

        <div className="markr-side-bottom">
          <div className="markr-profile-wrap" data-markr-menu>
            <button
              type="button"
              className="markr-profile"
              aria-haspopup="dialog"
              aria-expanded={profileOpen}
              onClick={() => {
                setFolderMenu(null)
                setNoteMenu(null)
                setProfileOpen((open) => !open)
              }}
            >
              <span className="markr-avatar" aria-hidden="true">
                {authUser?.picture && !avatarFailed ? (
                  <img
                    src={authUser.picture}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                  />
                ) : (
                  initials(displayName)
                )}
              </span>
              <span className="markr-profile-text">
                <span className="markr-profile-name">{displayName}</span>
                <span className="markr-profile-status">{authStatusLabel}</span>
              </span>
            </button>
            {profileOpen && (
              <div className="markr-menu markr-profile-pop" role="dialog" aria-label="Account">
                <div className="markr-profile-pop-head">
                  <span className="markr-avatar markr-avatar-lg" aria-hidden="true">
                    {authUser?.picture && !avatarFailed ? (
                      <img src={authUser.picture} alt="" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} />
                    ) : (
                      initials(displayName)
                    )}
                  </span>
                  <span className="markr-profile-text">
                    <span className="markr-profile-name">{displayName}</span>
                    {authUser?.email && <span className="markr-profile-email">{authUser.email}</span>}
                  </span>
                </div>
                <p className="markr-profile-pop-status">{authStatusLabel}</p>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileOpen(false)
                    onOpenSettings()
                  }}
                >
                  <Settings size={14} /> Settings
                </button>
                {canSignOut && (
                  <button
                    type="button"
                    role="menuitem"
                    className="is-danger"
                    onClick={() => {
                      setProfileOpen(false)
                      onSignOut()
                    }}
                  >
                    <LogOut size={14} /> Sign out
                  </button>
                )}
              </div>
            )}
          </div>
          <button type="button" className="markr-icon-btn" aria-label="Settings" title="Settings" onClick={onOpenSettings}>
            <Settings size={18} />
          </button>
          <button
            type="button"
            className={`markr-icon-btn markr-offgrid-btn${offGrid ? ' is-on' : ''}`}
            aria-label={offGrid ? 'Turn Off-Grid mode off' : 'Turn Off-Grid mode on'}
            aria-pressed={offGrid}
            title={offGrid ? 'Off-Grid: local only' : 'Go Off-Grid'}
            onClick={onToggleOffGrid}
          >
            <Plane size={18} />
          </button>
        </div>
      </aside>

      {isCompactRail && drawerOpen && (
        <div className="markr-scrim" aria-hidden="true" onClick={() => setDrawerOpen(false)} />
      )}

      {/* -------------------------------------------------- Main M3 Rounded Surface Pane */}
      <main className="markr-main" aria-label="Notes">
        {/* M3 Top Search Bar Row */}
        <div className="markr-m3-searchbar-row">
          <div className="markr-search-bar-wrap">
            {isDrawer && (
              <button
                type="button"
                className="markr-icon-btn markr-hamburger"
                aria-label="Open sidebar"
                aria-controls="markr-sidebar"
                aria-expanded={drawerOpen}
                onClick={() => setDrawerOpen(true)}
              >
                <Menu size={21} />
              </button>
            )}
            <label className="markr-search">
              <Search size={18} aria-hidden="true" />
              <input
                ref={searchInput}
                type="search"
                placeholder="Search notes by title"
                aria-label="Search notes by title"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    event.stopPropagation()
                    setQuery('')
                  } else if (event.key === 'Enter' && isCompactRail) setDrawerOpen(false)
                }}
              />
              {query && (
                <button
                  type="button"
                  className="markr-search-clear"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery('')
                    searchInput.current?.focus()
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </label>
          </div>

          <div className="markr-main-actions">
            {showOffline && (
              <span className="markr-badge" title={OFFLINE_STATUS_LABEL[offGrid ? 'off-grid' : offlineStatus]}>
                {offGrid || offlineStatus === 'off-grid' ? <Plane size={13} /> : <WifiOff size={13} />}
                <span>{offGrid || offlineStatus === 'off-grid' ? 'Off-Grid' : 'Offline'}</span>
              </span>
            )}
            <button type="button" className="markr-btn markr-btn-tonal" onClick={() => onRunLabIntent('pearce-2cyl')}>
              <Cog size={16} />
              <span className="markr-btn-text">Pearce 3D</span>
            </button>
            <button type="button" className="markr-btn markr-btn-primary markr-head-new-btn" onClick={() => newNote()}>
              <Plus size={17} />
              <span className="markr-btn-text">New note</span>
            </button>
          </div>
        </div>

        <div className="markr-main-scroll">
          <header className="markr-main-head">
            <div className="markr-main-title">
              <div className="markr-main-title-text">
                <h1>{heading}</h1>
                {subheading && <p>{subheading}</p>}
              </div>
            </div>
          </header>

          <section className="markr-section markr-lessons" aria-labelledby="markr-main-lessons">
            <header className="markr-section-head">
              <h2 id="markr-main-lessons">Guided lessons</h2>
            </header>
            <p className="markr-section-sub">Five editable pages with prepared explanations and local experiments. Open “Five guided lessons” below, or choose pages for a new notebook.</p>
            <LessonPicker label="Create notebook with selected pages" onAdd={onCreateLessonNotebook} />
          </section>

          {(notice || importError) && (
            <div className="markr-notice" role="status">
              <span>{importError ?? notice}</span>
              <button
                type="button"
                className="markr-icon-btn markr-icon-btn-sm"
                aria-label="Dismiss"
                onClick={() => {
                  if (importError) setImportError(null)
                  else onDismissNotice?.()
                }}
              >
                <X size={15} />
              </button>
            </div>
          )}

          {view.kind === 'home' && !searching && (
            <div className="markr-quick" role="toolbar" aria-label="Quick actions">
              {quickActions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  className={`markr-pill${action.accent ? ' is-accent' : ''}`}
                  onClick={action.onClick}
                  disabled={action.label === 'Importing…'}
                >
                  <action.icon size={16} />
                  {action.label}
                </button>
              ))}
            </div>
          )}

          <section className="markr-section" aria-labelledby="markr-main-notes">
            <header className="markr-section-head">
              <h2 id="markr-main-notes">{sectionTitle}</h2>
              {view.kind === 'home' && !searching && library.notes.length > HOME_RECENT_LIMIT && (
                <button type="button" className="markr-link" onClick={() => navigate({ kind: 'all' })}>
                  See all {library.notes.length}
                </button>
              )}
              {view.kind !== 'home' && !searching && (
                <button type="button" className="markr-link" onClick={() => navigate({ kind: 'home' })}>
                  Back to Home
                </button>
              )}
            </header>
            {mainNotes.length ? (
              <ul className="markr-grid">
                {view.kind !== 'home' || searching ? null : (
                  <li className="markr-card markr-card-new">
                    <button type="button" className="markr-card-open" onClick={() => newNote()} aria-label="New note">
                      <span className="markr-thumb markr-thumb-new">
                        <Plus size={28} strokeWidth={1.75} />
                      </span>
                    </button>
                    <div className="markr-card-meta">
                      <span className="markr-card-title is-muted">New note</span>
                      <span className="markr-card-sub">Blank paper</span>
                    </div>
                  </li>
                )}
                {mainNotes.map(renderNoteCard)}
              </ul>
            ) : (
              <div className="markr-empty">
                <div className="markr-empty-art" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <h3>{emptyMessage.title}</h3>
                <p>{emptyMessage.body}</p>
                <button type="button" className="markr-btn markr-btn-primary" onClick={() => newNote()}>
                  <Plus size={17} /> New note
                </button>
              </div>
            )}
          </section>

          {view.kind === 'home' && !searching && (
            <section className="markr-section" aria-labelledby="markr-main-labs">
              <header className="markr-section-head">
                <h2 id="markr-main-labs">Interactive Labs &amp; Study Materials</h2>
                {(labsCarousel.edges.start || labsCarousel.edges.end) && (
                  <div className="markr-carousel-nav">
                    <button
                      type="button"
                      className="markr-carousel-btn"
                      aria-label="Scroll labs left"
                      disabled={!labsCarousel.edges.start}
                      onClick={() => labsCarousel.page(-1)}
                    >
                      <ChevronLeft size={20} />
                    </button>
                    <button
                      type="button"
                      className="markr-carousel-btn"
                      aria-label="Scroll labs right"
                      disabled={!labsCarousel.edges.end}
                      onClick={() => labsCarousel.page(1)}
                    >
                      <ChevronRight size={20} />
                    </button>
                  </div>
                )}
              </header>
              <ul
                ref={labsCarousel.ref}
                className={`markr-labs${labsCarousel.edges.start ? ' fade-start' : ''}${labsCarousel.edges.end ? ' fade-end' : ''}`}
              >
                {vault.map((entry) => {
                  const meta = VAULT_META[entry.kind]
                  return (
                    <li key={entry.id} className="markr-lab is-vault">
                      <button type="button" className="markr-lab-open" onClick={() => onOpenVaultEntry(entry)}>
                        <span className="markr-lab-icon" style={{ color: meta.tint, background: meta.bg }}>
                          <meta.icon size={20} />
                        </span>
                        <span className="markr-lab-text">
                          <span className="markr-lab-title">{entry.title}</span>
                          <span className="markr-lab-sub">{meta.label}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="markr-lab-remove"
                        aria-label={`Remove saved ${entry.title}`}
                        title="Remove from this device"
                        onClick={() => onRemoveVaultEntry(entry.id)}
                      >
                        <X size={14} />
                      </button>
                    </li>
                  )
                })}
                {LAB_DEMOS.map((demo) => (
                  <li key={demo.intent} className="markr-lab">
                    <button type="button" className="markr-lab-open" onClick={() => onRunLabIntent(demo.intent)}>
                      <span className="markr-lab-icon" style={{ color: demo.tint, background: demo.bg }}>
                        <demo.icon size={20} />
                      </span>
                      <span className="markr-lab-text">
                        <span className="markr-lab-title">{demo.title}</span>
                        <span className="markr-lab-sub">{demo.subtitle}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {/* Fixed M3 FAB on compact phone screens */}
        <button
          type="button"
          className="markr-fab markr-fab-mobile"
          aria-label="New note"
          onClick={() => newNote()}
        >
          <Plus size={24} />
        </button>
      </main>

      {confirm && (
        <div className="markr-dialog-scrim" onClick={() => setConfirm(null)}>
          <div
            className="markr-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="markr-confirm-title"
            aria-describedby="markr-confirm-body"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="markr-confirm-title">
              {confirm.kind === 'note' ? `Delete “${confirm.title}”?` : `Delete folder “${confirm.name}”?`}
            </h2>
            <p id="markr-confirm-body">
              {confirm.kind === 'note'
                ? 'This note and all of its pages will be permanently removed from this device.'
                : confirm.count
                  ? `${notesLabel(confirm.count)} will move to Unfiled. No notes are deleted.`
                  : 'This folder is empty. No notes are affected.'}
            </p>
            <div className="markr-dialog-actions">
              <button ref={confirmCancel} type="button" className="markr-btn markr-btn-text-only" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button type="button" className="markr-btn markr-btn-danger" onClick={runConfirm}>
                <Trash2 size={15} /> Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default HomeShell

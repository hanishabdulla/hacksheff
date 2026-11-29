import {
  DefaultColorStyle,
  DefaultSizeStyle,
  useValue,
  type Editor,
  type TLDefaultColorStyle,
} from 'tldraw'
import {
  Eraser,
  Highlighter,
  ImagePlus,
  LassoSelect,
  Sparkle,
  MousePointer2,
  PenLine,
  Type,
  Undo2,
  Redo2,
  Hand,
} from 'lucide-react'
import { hasTouchScreen, setFingerDraw, useFingerDraw } from './fingerDraw'
export type NotebookTool = 'draw' | 'eraser' | 'highlight' | 'explore' | 'text' | 'select'
const tools = [
  ['draw', PenLine, 'Pen'],
  ['eraser', Eraser, 'Eraser'],
  ['highlight', Highlighter, 'Highlighter'],
  ['explore', LassoSelect, 'Explore'],
  ['text', Type, 'Text'],
  ['select', MousePointer2, 'Select'],
] as const
const colors: Array<{ id: TLDefaultColorStyle; hex: string; name: string }> = [
  { id: 'black', hex: '#30343b', name: 'Black' },
  { id: 'blue', hex: '#436a9d', name: 'Blue' },
  { id: 'red', hex: '#be5657', name: 'Red' },
  { id: 'green', hex: '#567966', name: 'Green' },
]
export function Toolbar({
  editor,
  tool,
  onTool,
  onImage,
  askOpen,
  onAsk,
}: {
  editor: Editor | null
  tool: NotebookTool
  onTool: (tool: NotebookTool) => void
  onImage: () => void
  askOpen: boolean
  onAsk: () => void
}) {
  const current = useValue(
    'drawing options',
    () => ({
      tool: tool === 'explore' ? tool : editor?.getCurrentToolId() || tool,
      color: editor?.getStyleForNextShape(DefaultColorStyle) || 'black',
      size: editor?.getStyleForNextShape(DefaultSizeStyle) || 'm',
    }),
    [editor, tool]
  )
  const fingerDraw = useFingerDraw()
  const touch = hasTouchScreen()
  return (
    <div className="drawing-toolbar" aria-label="Drawing tools">
      <div className="tool-cluster">
        {tools.map(([id, Icon, label]) => (
          <button
            key={id}
            className={`drawing-tool ${current.tool === id ? 'selected' : ''}`}
            title={id === 'explore' ? 'Explore — circle notes or a diagram' : label}
            aria-label={label}
            data-lesson-action={id === 'explore' ? 'explore' : undefined}
            aria-pressed={current.tool === id}
            onClick={() => onTool(id)}
          >
            <Icon size={22} strokeWidth={1.65} />
            <span>{label}</span>
          </button>
        ))}
        <button id="ask-chalk-trigger" aria-expanded={askOpen} className={`drawing-tool ${askOpen ? 'selected' : ''}`} aria-label="Ask markr" title="Ask markr — talk about the whole page" aria-pressed={askOpen} onClick={onAsk}>
          <Sparkle size={22} strokeWidth={1.65} /><span>Ask markr</span>
        </button>
        <button
          className="drawing-tool"
          aria-label="Insert image"
          title="Insert image"
          onClick={onImage}
        >
          <ImagePlus size={22} strokeWidth={1.65} />
          <span>Image</span>
        </button>
      </div>
      <i className="toolbar-divider" />
      <div className="ink-colors" aria-label="Ink colour">
        {colors.map((c) => (
          <button
            key={c.id}
            className={`ink-color ${current.color === c.id ? 'selected' : ''}`}
            aria-pressed={current.color === c.id}
            title={c.name + ' ink'}
            aria-label={c.name + ' ink'}
            style={{ '--ink': c.hex } as React.CSSProperties}
            onClick={() => editor?.setStyleForNextShapes(DefaultColorStyle, c.id)}
          >
            <span />
          </button>
        ))}
      </div>
      <i className="toolbar-divider" />
      <div className="stroke-sizes" aria-label="Stroke thickness">
        {(['s', 'm', 'l'] as const).map((size, i) => (
          <button
            key={size}
            aria-label={['Fine stroke', 'Medium stroke', 'Thick stroke'][i]}
            title={['Fine stroke', 'Medium stroke', 'Thick stroke'][i]}
            className={current.size === size ? 'selected' : ''}
            aria-pressed={current.size === size}
            onClick={() => editor?.setStyleForNextShapes(DefaultSizeStyle, size)}
          >
            <span style={{ height: 2 + i * 2, width: 2 + i * 2 }} />
          </button>
        ))}
      </div>
      {touch && (
        <button
          type="button"
          className={`drawing-tool finger-toggle ${fingerDraw ? 'selected' : ''}`}
          aria-pressed={fingerDraw}
          aria-label="Draw with finger"
          title={
            fingerDraw
              ? 'Finger drawing on: one finger writes, two fingers scroll and zoom'
              : 'Pencil only: Apple Pencil writes, fingers scroll. Tap to draw with your finger'
          }
          onClick={() => setFingerDraw(!fingerDraw)}
        >
          <Hand size={22} strokeWidth={1.65} />
          <span>{fingerDraw ? 'Finger' : 'Pencil'}</span>
        </button>
      )}
      <div className="toolbar-history">
        <button aria-label="Undo" onClick={() => editor?.undo()}>
          <Undo2 size={19} />
        </button>
        <button aria-label="Redo" onClick={() => editor?.redo()}>
          <Redo2 size={19} />
        </button>
      </div>
    </div>
  )
}

import { useEditor, useValue } from 'tldraw'
export function Paper() {
  const editor = useEditor()
  const view = useValue(
    'paper position',
    () => {
      const { x, y } = editor.pageToViewport({ x: 0, y: 0 })
      return { x, y, z: editor.getZoomLevel() }
    },
    [editor]
  )
  return (
    <div
      className="paper-sheet"
      aria-hidden="true"
      style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.z})` }}
    >
      <div className="paper-rule" />
    </div>
  )
}

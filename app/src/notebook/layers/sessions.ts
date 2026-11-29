import type { Editor, TLPageId, TLShape } from 'tldraw'

export const LAYER_COLORS = [
  { id: 'orange', label: 'Orange', hex: '#c87838' },
  { id: 'blue', label: 'Blue', hex: '#436a9d' },
  { id: 'violet', label: 'Violet', hex: '#8165a4' },
  { id: 'green', label: 'Green', hex: '#567966' },
] as const
export type LayerColor = typeof LAYER_COLORS[number]['id']
export interface LayerTurn { role: 'user' | 'ai'; text: string }
export interface ChalkLayer {
  id: string
  color: LayerColor
  visible: boolean
  history: LayerTurn[]
}
export interface ChalkLayers { version: 1; active: LayerColor; sessions: Partial<Record<LayerColor, ChalkLayer>> }
export function readLayers(raw: unknown): ChalkLayers {
  const result: ChalkLayers = { version: 1, active: 'orange', sessions: {} }
  const value = raw as ChalkLayers | undefined
  if (value?.version !== 1) return result
  for (const color of LAYER_COLORS) {
    const s = value.sessions?.[color.id]
    if (!s || typeof s.id !== 'string' || !s.id || s.id.length > 100 || s.color !== color.id) continue
    result.sessions[color.id] = {
      id: s.id, color: color.id, visible: s.visible !== false,
      history: Array.isArray(s.history) ? s.history.filter(t => t && ['user', 'ai'].includes(t.role) && typeof t.text === 'string').slice(-40).map(t => ({ role: t.role, text: t.text.slice(0, 4000) })) : [],
    }
  }
  if (LAYER_COLORS.some(c => c.id === value.active)) result.active = value.active
  return result
}
export function pageLayers(editor: Editor, pageId = editor.getCurrentPageId()) {
  return readLayers(editor.getPage(pageId)?.meta.chalkLayers)
}
export function writeLayers(editor: Editor, pageId: TLPageId, layers: ChalkLayers) {
  const page = editor.getPage(pageId)
  if (page) editor.run(() => editor.updatePage({ id: pageId, meta: { ...page.meta, chalkLayers: JSON.parse(JSON.stringify(layers)) } }), { history: 'ignore' })
}
export function selectLayer(editor: Editor, pageId: TLPageId, color: LayerColor): ChalkLayer {
  const layers = pageLayers(editor, pageId)
  layers.active = color
  const layer = layers.sessions[color] ?? { id: crypto.randomUUID(), color, visible: true, history: [] }
  layers.sessions[color] = layer
  writeLayers(editor, pageId, layers)
  return layer
}
export function appendLayerTurn(editor: Editor, pageId: TLPageId, sessionId: string, turn: LayerTurn) {
  const layers = pageLayers(editor, pageId)
  const layer = Object.values(layers.sessions).find(s => s.id === sessionId)
  if (!layer) return
  const previous = layer.history.at(-1)
  if (previous?.role === turn.role && previous.text === turn.text) return
  layer.history = [...layer.history, { ...turn, text: turn.text.slice(0, 4000) }].slice(-40)
  writeLayers(editor, pageId, layers)
}
export function ownsLayerMark(shape: TLShape, pageId: TLPageId, sessionId: string) {
  const owner = shape.meta.chalkLayer as { pageId?: string; sessionId?: string } | undefined
  return shape.meta.ai === true && shape.type === 'chalk-mark' && owner?.pageId === pageId && owner.sessionId === sessionId
}
export function layerShapeVisibility(shape: TLShape, editor: Editor): 'hidden' | 'inherit' {
  const owner = shape.meta.chalkLayer as { pageId?: TLPageId; sessionId?: string } | undefined
  if (shape.type !== 'chalk-mark' || shape.meta.ai !== true || !owner?.pageId) return 'inherit'
  const layer = Object.values(pageLayers(editor, owner.pageId).sessions).find(s => s.id === owner.sessionId)
  return layer?.visible ? 'inherit' : 'hidden'
}
export function clearLayer(editor: Editor, pageId: TLPageId, sessionId: string) {
  const layers = pageLayers(editor, pageId)
  const layer = Object.values(layers.sessions).find(s => s.id === sessionId)
  if (!layer) return
  const ids = getPageShapes(editor, pageId).filter(s => ownsLayerMark(s, pageId, sessionId)).map(s => s.id)
  editor.run(() => {
    editor.deleteShapes(ids)
    delete layers.sessions[layer.color]
    writeLayers(editor, pageId, layers)
  }, { ignoreShapeLock: true, history: 'ignore' })
}

export function getPageShapes(editor: Editor, pageId: TLPageId): TLShape[] {
  return [...editor.getPageShapeIds(pageId)].map(id => editor.getShape(id)).filter((s): s is TLShape => !!s)
}

import type { InteractionMode, RenderMode } from './types'
export type Triple = [number, number, number]
export type Rotation = [number, number, number, number]
export interface SavedCadPart {
  id: string
  parentId?: string
  removed?: boolean
  visible: boolean
  position: Triple
  rotation: Rotation
  scale: Triple
  explodeOffset: Triple
  pullOffset: Triple
  pullTarget: Triple
}
/** Source assets remain in attachment.props.assets; this record contains only local inspection state. */
export interface CadAssemblyState {
  version: 1
  parts: SavedCadPart[]
  view: { rotation: Rotation; position: Triple; scale: number }
  renderMode: RenderMode
  interactionMode: InteractionMode
  section: { current: number; target: number }
  explode: { current: number; target: number }
  selectedId?: string
  isolatedId?: string
}
const tuple = (v: unknown, n: number) =>
  Array.isArray(v) &&
  v.length === n &&
  v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e9)
export function readCadState(raw: unknown): CadAssemblyState | null {
  if (raw == null) return null // Legacy preview/assets-only attachment: hydrate using existing defaults.
  const s = raw as CadAssemblyState
  if (
    s.version !== 1 ||
    !Array.isArray(s.parts) ||
    s.parts.length > 5000 ||
    !s.view ||
    !s.section ||
    !s.explode
  )
    return null
  if (
    !['paper', 'machined', 'blueprint', 'xray', 'graphite'].includes(s.renderMode) ||
    !['VIEW', 'SECTION', 'INSPECT', 'EXPLODE'].includes(s.interactionMode)
  )
    return null
  if (
    !tuple(s.view.rotation, 4) ||
    !tuple(s.view.position, 3) ||
    !Number.isFinite(s.view.scale) ||
    s.view.scale < 0.25 ||
    s.view.scale > 5
  )
    return null
  if (
    ![s.section.current, s.section.target, s.explode.current, s.explode.target].every(
      Number.isFinite
    ) ||
    Math.abs(s.section.current) > 1.125 ||
    Math.abs(s.section.target) > 1.125 ||
    s.explode.current < 0 ||
    s.explode.current > 1 ||
    s.explode.target < 0 ||
    s.explode.target > 1
  )
    return null
  const ids = new Set<string>()
  for (const p of s.parts) {
    if (
      !p ||
      typeof p.id !== 'string' ||
      !p.id ||
      ids.has(p.id) ||
      typeof p.visible !== 'boolean'
    )
      return null
    if ((p.removed !== undefined && typeof p.removed !== 'boolean') || (p.parentId !== undefined && typeof p.parentId !== 'string')) return null
    if (
      !tuple(p.position, 3) ||
      !tuple(p.rotation, 4) ||
      !tuple(p.scale, 3) ||
      !tuple(p.explodeOffset, 3) ||
      !tuple(p.pullOffset, 3) ||
      !tuple(p.pullTarget, 3)
    )
      return null
    if (p.scale.some((x) => x <= 0 || x > 1e8)) return null
    ids.add(p.id)
  }
  return JSON.parse(JSON.stringify(s)) as CadAssemblyState
}
/** Deterministic legacy ID migration; new assets persist a UUID and keep it across additions. */
export function cadAssetId(
  asset: { id?: string; name: string; dataUrl: string },
  index = 0
): string {
  if (asset.id) return asset.id
  let hash = 2166136261
  for (let i = 0; i < asset.dataUrl.length; i++)
    hash = Math.imul(hash ^ asset.dataUrl.charCodeAt(i), 16777619)
  return `legacy-${(hash >>> 0).toString(36)}-${index}-${asset.name}`
}

import * as THREE from 'three'
import type { SectionAxis } from '../copilot/types'

const SECTION_HALF_EXTENT = 1.125

export class SectionController {
  readonly plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1.2)
  readonly frameGroup = new THREE.Group()

  private frameLine: THREE.LineLoop
  private active = false
  private axis: SectionAxis = 'y'
  private targetOffset = 0.05
  private currentOffset = 0.05

  constructor() {
    const s = 1.22
    const pts = [
      new THREE.Vector3(-s, 0, -s),
      new THREE.Vector3(s, 0, -s),
      new THREE.Vector3(s, 0, s),
      new THREE.Vector3(-s, 0, s),
    ]
    const geom = new THREE.BufferGeometry().setFromPoints(pts)
    const mat = new THREE.LineBasicMaterial({
      color: 0x465675,
      transparent: true,
      opacity: 0.65,
    })
    this.frameLine = new THREE.LineLoop(geom, mat)
    this.frameGroup.add(this.frameLine)

    const tick = 0.14
    const crossPts = [
      new THREE.Vector3(-s - tick, 0, 0),
      new THREE.Vector3(-s, 0, 0),
      new THREE.Vector3(s, 0, 0),
      new THREE.Vector3(s + tick, 0, 0),
    ]
    const tickGeom = new THREE.BufferGeometry().setFromPoints(crossPts)
    const tickMat = new THREE.LineBasicMaterial({
      color: 0x465675,
      transparent: true,
      opacity: 0.42,
    })
    this.frameGroup.add(new THREE.LineSegments(tickGeom, tickMat))
    this.frameGroup.visible = false
    this.syncTransform()
  }

  get isActive(): boolean {
    return this.active
  }

  get axisName(): SectionAxis {
    return this.axis
  }

  get offset(): number {
    return this.currentOffset
  }

  get normalizedOffset(): number {
    return this.currentOffset / SECTION_HALF_EXTENT
  }

  get isAnimating(): boolean {
    return Math.abs(this.targetOffset - this.currentOffset) > 0.0005
  }

  private syncTransform(): void {
    if (this.axis === 'x') {
      this.plane.normal.set(-1, 0, 0)
      this.frameGroup.rotation.set(0, 0, -Math.PI / 2)
      this.frameGroup.position.set(this.currentOffset, 0, 0)
    } else if (this.axis === 'z') {
      this.plane.normal.set(0, 0, -1)
      this.frameGroup.rotation.set(Math.PI / 2, 0, 0)
      this.frameGroup.position.set(0, 0, this.currentOffset)
    } else {
      this.plane.normal.set(0, -1, 0)
      this.frameGroup.rotation.set(0, 0, 0)
      this.frameGroup.position.set(0, this.currentOffset, 0)
    }
    this.plane.constant = this.currentOffset
  }

  saveState() {
    return this.axis === 'y'
      ? { current: this.currentOffset, target: this.targetOffset }
      : { axis: this.axis, current: this.currentOffset, target: this.targetOffset }
  }

  restoreState(state: { axis?: SectionAxis; current: number; target: number }): void {
    this.axis = state.axis === 'x' || state.axis === 'z' ? state.axis : 'y'
    this.currentOffset = state.current
    this.targetOffset = state.target
    this.syncTransform()
  }

  setActive(active: boolean): void {
    this.active = active
    this.frameGroup.visible = active
  }

  setNormalizedHeight(normY: number): void {
    const clamped = Math.max(0, Math.min(1, normY))
    this.targetOffset = (0.5 - clamped) * 2.25
  }

  setAxisAndOffset(axis: SectionAxis, normalizedOffset: number): void {
    this.axis = axis
    const clamped = Math.max(-1, Math.min(1, normalizedOffset))
    this.targetOffset = clamped * SECTION_HALF_EXTENT
    this.syncTransform()
  }

  applyDragDeltaY(deltaY: number): void {
    const next = this.targetOffset - deltaY * 2.25
    this.targetOffset = Math.max(-SECTION_HALF_EXTENT, Math.min(SECTION_HALF_EXTENT, next))
  }

  setDarkTheme(isDark: boolean): void {
    const col = isDark ? 0xe6edf8 : 0x465675
    ;(this.frameLine.material as THREE.LineBasicMaterial).color.setHex(col)
    const ticks = this.frameGroup.children[1] as THREE.LineSegments | undefined
    if (ticks) (ticks.material as THREE.LineBasicMaterial).color.setHex(col)
  }

  reset(): void {
    this.axis = 'y'
    this.targetOffset = 0.05
    this.syncTransform()
  }

  update(dt: number): boolean {
    const prev = this.currentOffset
    const diff = this.targetOffset - this.currentOffset
    if (Math.abs(diff) <= 0.0005) {
      this.currentOffset = this.targetOffset
      this.syncTransform()
      return Math.abs(this.currentOffset - prev) > 0
    }
    const alpha = 1 - Math.exp(-14 * dt)
    this.currentOffset += diff * alpha
    if (Math.abs(this.targetOffset - this.currentOffset) <= 0.0005) {
      this.currentOffset = this.targetOffset
    }
    this.syncTransform()
    return true
  }

  dispose(): void {
    this.frameLine.geometry.dispose()
    ;(this.frameLine.material as THREE.Material).dispose()
    const ticks = this.frameGroup.children[1] as THREE.LineSegments | undefined
    if (ticks) {
      ticks.geometry.dispose()
      ;(ticks.material as THREE.Material).dispose()
    }
  }
}

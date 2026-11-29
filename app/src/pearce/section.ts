import * as THREE from 'three'

export class SectionController {
  readonly plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1.2)
  readonly frameGroup = new THREE.Group()

  private frameLine: THREE.LineLoop
  private active = false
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
  }

  get isActive(): boolean {
    return this.active
  }

  get offset(): number {
    return this.currentOffset
  }

  saveState() {
    return { current: this.currentOffset, target: this.targetOffset }
  }

  restoreState(state: { current: number; target: number }): void {
    this.currentOffset = state.current
    this.targetOffset = state.target
    this.plane.constant = state.current
    this.frameGroup.position.y = state.current
  }

  setActive(active: boolean): void {
    this.active = active
    this.frameGroup.visible = active
  }

  setNormalizedHeight(normY: number): void {
    const clamped = Math.max(0, Math.min(1, normY))
    this.targetOffset = (0.5 - clamped) * 2.25
  }

  setDarkTheme(isDark: boolean): void {
    const col = isDark ? 0xe6edf8 : 0x465675
    ;(this.frameLine.material as THREE.LineBasicMaterial).color.setHex(col)
    const ticks = this.frameGroup.children[1] as THREE.LineSegments | undefined
    if (ticks) (ticks.material as THREE.LineBasicMaterial).color.setHex(col)
  }

  reset(): void {
    this.targetOffset = 0.05
  }

  update(dt: number): void {
    const alpha = 1 - Math.exp(-14 * dt)
    this.currentOffset += (this.targetOffset - this.currentOffset) * alpha
    this.plane.normal.set(0, -1, 0)
    this.plane.constant = this.currentOffset
    this.frameGroup.position.y = this.currentOffset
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

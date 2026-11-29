import * as THREE from 'three'
import type { SavedCadPart } from './persistence'

export interface AssemblyPart {
  id: number
  stableId: string
  parentId?: string
  manifestPartId?: string
  partGroup?: string
  name: string
  object: THREE.Object3D
  meshes: THREE.Mesh[]
  basePosition: THREE.Vector3
  explodeOffset: THREE.Vector3
  pullOffset: THREE.Vector3
  pullTarget: THREE.Vector3
  size: THREE.Vector3
}

function collectRealMeshes(node: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  node.traverse((obj) => {
    if (
      (obj as THREE.Mesh).isMesh &&
      obj.name !== '__pearce_cap' &&
      obj.name !== '__pearce_edges'
    ) {
      out.push(obj as THREE.Mesh)
    }
  })
  return out
}

function hasAnyRealMesh(node: THREE.Object3D): boolean {
  let found = false
  node.traverse((obj) => {
    if (
      !found &&
      (obj as THREE.Mesh).isMesh &&
      obj.name !== '__pearce_cap' &&
      obj.name !== '__pearce_edges'
    ) {
      found = true
    }
  })
  return found
}

function cleanPartName(raw: string, index: number): string {
  const trimmed = raw.trim().replace(/^_+/, '').replace(/[_-]+/g, ' ')
  if (!trimmed || trimmed.toLowerCase() === 'mesh' || trimmed.toLowerCase() === 'object') {
    return `Part ${String(index + 1).padStart(2, '0')}`
  }
  return trimmed.slice(0, 48)
}

export class AssemblyExploder {
  parts: AssemblyPart[] = []
  meshToPart = new Map<THREE.Mesh, AssemblyPart>()

  private currentFactor = 0
  private targetFactor = 0
  private velocity = 0
  private partFactorCurrent = new Map<number, number>()
  private partFactorTarget = new Map<number, number>()

  get factor(): number {
    return this.currentFactor
  }

  get target(): number {
    return this.targetFactor
  }

  get isAnimating(): boolean {
    if (Math.abs(this.targetFactor - this.currentFactor) > 0.0005 || Math.abs(this.velocity) > 0.0005) {
      return true
    }
    for (const [partId, target] of this.partFactorTarget) {
      const curr = this.partFactorCurrent.get(partId) ?? this.currentFactor
      if (Math.abs(target - curr) > 0.0005) return true
    }
    for (const part of this.parts) {
      if (part.pullOffset.distanceToSquared(part.pullTarget) > 1e-6) return true
    }
    return false
  }

  setup(root: THREE.Object3D): AssemblyPart[] {
    this.parts = []
    this.meshToPart.clear()
    this.currentFactor = 0
    this.targetFactor = 0
    this.velocity = 0
    this.partFactorCurrent.clear()
    this.partFactorTarget.clear()

    root.updateMatrixWorld(true)

    let cursor: THREE.Object3D = root
    for (let depth = 0; depth < 8; depth++) {
      const meaningfulChildren = cursor.children.filter(
        (c) => c.name !== '__pearce_cap' && c.name !== '__pearce_edges' && hasAnyRealMesh(c)
      )
      if (meaningfulChildren.length === 1) cursor = meaningfulChildren[0]
      else break
    }

    let candidateNodes = cursor.children.filter(
      (c) => c.name !== '__pearce_cap' && c.name !== '__pearce_edges' && hasAnyRealMesh(c)
    )

    if (candidateNodes.length > 0 && candidateNodes.length <= 3) {
      const expanded: THREE.Object3D[] = []
      for (const n of candidateNodes) {
        const sub = n.children.filter(
          (c) => c.name !== '__pearce_cap' && c.name !== '__pearce_edges' && hasAnyRealMesh(c)
        )
        if (sub.length >= 2) expanded.push(...sub)
        else expanded.push(n)
      }
      if (expanded.length > candidateNodes.length) candidateNodes = expanded
    }

    if (candidateNodes.length <= 1) candidateNodes = collectRealMeshes(root)

    const rootBox = new THREE.Box3().setFromObject(root)
    const rootCenter = rootBox.getCenter(new THREE.Vector3())
    const rootSize = rootBox.getSize(new THREE.Vector3())
    const rootRadius = Math.max(rootSize.length() * 0.5, 0.01)

    const invParent = new THREE.Matrix4()
    const worldDir = new THREE.Vector3()
    const localDir = new THREE.Vector3()

    candidateNodes.forEach((node, idx) => {
      const meshes = collectRealMeshes(node)
      if (meshes.length === 0) return

      const box = new THREE.Box3()
      for (const m of meshes) box.expandByObject(m)
      const center = box.getCenter(new THREE.Vector3())
      const size = box.getSize(new THREE.Vector3())

      const customOffset = node.userData?.disassembleOffset
      if (
        Array.isArray(customOffset) &&
        customOffset.length === 3 &&
        customOffset.every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        localDir.set(customOffset[0], customOffset[1], customOffset[2])
      } else {
        worldDir.subVectors(center, rootCenter)
        const dist = worldDir.length()
        if (dist < 1e-4) {
          const theta = idx * 2.39996323
          worldDir.set(
            Math.cos(theta) * 0.4,
            (idx % 2 === 0 ? 1 : -1) * 0.35,
            Math.sin(theta) * 0.4
          )
        } else {
          const weight = 0.45 + (dist / rootRadius) * 0.95
          worldDir.normalize().multiplyScalar(weight * rootRadius * 0.85)
        }

        if (node.parent) {
          node.parent.updateMatrixWorld(true)
          invParent.copy(node.parent.matrixWorld).invert()
          localDir.copy(worldDir).transformDirection(invParent)
          const parentScale = new THREE.Vector3()
          node.parent.matrixWorld.decompose(
            new THREE.Vector3(),
            new THREE.Quaternion(),
            parentScale
          )
          const avgScale = Math.max(
            (Math.abs(parentScale.x) + Math.abs(parentScale.y) + Math.abs(parentScale.z)) / 3,
            1e-4
          )
          localDir.multiplyScalar(worldDir.length() / avgScale)
        } else {
          localDir.copy(worldDir)
        }
      }

      const path: number[] = []
      let ancestor = node
      while (ancestor !== root && ancestor.parent) {
        path.unshift(ancestor.parent.children.indexOf(ancestor))
        ancestor = ancestor.parent
      }
      const source = String(root.userData.chalkSourceId || 'legacy-base')
      const manifestPartId =
        typeof node.userData?.manifestPartId === 'string' ? node.userData.manifestPartId : undefined
      const partGroup =
        typeof node.userData?.partGroup === 'string' ? node.userData.partGroup : undefined
      const rawDisplayName =
        typeof node.userData?.manifestDisplayName === 'string' && node.userData.manifestDisplayName.trim()
          ? node.userData.manifestDisplayName.trim()
          : node.name || meshes[0].name
      const part: AssemblyPart = {
        id: idx,
        stableId: `${source}/part/${path.join('.') || 'root'}`,
        parentId: `${source}/node/${path.slice(0, -1).join('.') || 'root'}`,
        manifestPartId,
        partGroup,
        name: cleanPartName(rawDisplayName, idx),
        object: node,
        meshes,
        basePosition: node.position.clone(),
        explodeOffset: localDir.clone(),
        pullOffset: new THREE.Vector3(),
        pullTarget: new THREE.Vector3(),
        size,
      }

      this.parts.push(part)
      for (const m of meshes) this.meshToPart.set(m, part)
    })

    return this.parts
  }

  saveParts(): SavedCadPart[] {
    return this.parts.map((p) => ({
      id: p.stableId,
      parentId: p.parentId,
      visible: p.object.visible,
      position: p.basePosition.toArray(),
      rotation: p.object.quaternion.toArray(),
      scale: p.object.scale.toArray(),
      explodeOffset: p.explodeOffset.toArray(),
      pullOffset: p.pullOffset.toArray(),
      pullTarget: p.pullTarget.toArray(),
    }))
  }

  restoreParts(saved: SavedCadPart[]): void {
    const byId = new Map(saved.map((p) => [p.id, p]))
    for (const part of this.parts) {
      const p = byId.get(part.stableId)
      if (!p || p.removed) continue
      part.basePosition.fromArray(p.position)
      part.object.quaternion.fromArray(p.rotation).normalize()
      part.object.scale.fromArray(p.scale)
      part.object.visible = p.visible
      part.explodeOffset.fromArray(p.explodeOffset)
      part.pullOffset.fromArray(p.pullOffset)
      part.pullTarget.fromArray(p.pullTarget)
      part.object.position
        .copy(part.basePosition)
        .addScaledVector(part.explodeOffset, this.currentFactor)
        .add(part.pullOffset)
    }
  }

  restoreFactors(current: number, target: number): void {
    this.currentFactor = current
    this.targetFactor = target
    this.velocity = 0
    this.partFactorCurrent.clear()
    this.partFactorTarget.clear()
  }

  setTarget(factor: number, partIds?: string[]): void {
    const clamped = Math.max(0, Math.min(1, factor))
    const finalFactor = clamped < 0.01 ? 0 : clamped
    if (!partIds || partIds.length === 0) {
      this.targetFactor = finalFactor
      this.partFactorTarget.clear()
      return
    }
    const wanted = new Set(partIds)
    for (const part of this.parts) {
      if (
        (part.manifestPartId && wanted.has(part.manifestPartId)) ||
        wanted.has(part.stableId) ||
        wanted.has(part.name) ||
        wanted.has(String(part.id))
      ) {
        if (!this.partFactorCurrent.has(part.id)) {
          this.partFactorCurrent.set(part.id, this.currentFactor)
        }
        this.partFactorTarget.set(part.id, finalFactor)
      }
    }
  }

  addDelta(delta: number): void {
    this.partFactorTarget.clear()
    const next = Math.max(0, Math.min(1, this.targetFactor + delta))
    this.targetFactor = delta < 0 && next < 0.01 ? 0 : next
  }

  toggle(): void {
    this.setTarget(this.targetFactor > 0.2 ? 0 : 0.72)
  }

  dragPartWorld(part: AssemblyPart, worldDelta: THREE.Vector3): void {
    const parent = part.object.parent
    if (!parent) {
      part.pullTarget.add(worldDelta)
      return
    }
    parent.updateMatrixWorld(true)
    const inv = new THREE.Matrix4().copy(parent.matrixWorld).invert()
    const localDelta = worldDelta.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(inv))
    part.pullTarget.add(localDelta)
  }

  resetAll(): void {
    this.targetFactor = 0
    this.partFactorTarget.clear()
    for (const part of this.parts) part.pullTarget.set(0, 0, 0)
  }

  /** Pull one specific part out along its disassembly vector without disturbing other parts. */
  disassemblePart(partId: number, distanceFactor = 0.95): AssemblyPart | null {
    const part = this.parts.find((p) => p.id === partId)
    if (!part) return null
    const clamped = Math.max(0.25, Math.min(1.6, Number.isFinite(distanceFactor) ? distanceFactor : 0.95))
    part.object.visible = true
    part.pullTarget.copy(part.explodeOffset).multiplyScalar(clamped)
    return part
  }

  /** Smoothly snap one specific part back to its assembled home position. */
  reassemblePart(partId: number): AssemblyPart | null {
    const part = this.parts.find((p) => p.id === partId)
    if (!part) return null
    part.object.visible = true
    part.pullTarget.set(0, 0, 0)
    return part
  }

  /** Disassemble every part individually into its staged position (global factor = 0 so parts snap back independently). */
  disassembleAll(distanceFactor = 0.95): void {
    this.targetFactor = 0
    const clamped = Math.max(0.35, Math.min(1.5, Number.isFinite(distanceFactor) ? distanceFactor : 0.95))
    for (const part of this.parts) {
      part.object.visible = true
      part.pullTarget.copy(part.explodeOffset).multiplyScalar(clamped)
    }
  }

  isPartDisassembled(partId: number): boolean {
    const part = this.parts.find((p) => p.id === partId)
    if (!part) return false
    return part.pullTarget.length() > 0.06
  }

  getDisassembledIds(): number[] {
    return this.parts.filter((p) => p.pullTarget.length() > 0.06).map((p) => p.id)
  }

  /** If a dragged part is brought close to its home origin, magnetically snap it into place. */
  snapPartIfNearHome(part: AssemblyPart): boolean {
    if (part.pullTarget.length() <= 0.06) return false
    const snapRadius = Math.max(0.26, part.explodeOffset.length() * 0.42)
    if (part.pullTarget.length() <= snapRadius) {
      part.pullTarget.set(0, 0, 0)
      return true
    }
    return false
  }

  addPart(node: THREE.Object3D, name: string): AssemblyPart {
    node.updateMatrixWorld(true)
    const meshes = collectRealMeshes(node)
    const box = new THREE.Box3()
    for (const m of meshes) box.expandByObject(m)
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())

    const nextId = this.parts.reduce((m, p) => Math.max(m, p.id), -1) + 1
    const explodeOffset =
      center.length() > 0.05
        ? center.clone().normalize().multiplyScalar(0.55)
        : new THREE.Vector3(0.55, 0.2, 0)

    const part: AssemblyPart = {
      id: nextId,
      stableId: String(node.userData.chalkSourceId || `component-${nextId}`),
      parentId: 'assembly',
      name: cleanPartName(name, nextId),
      object: node,
      meshes,
      basePosition: node.position.clone(),
      explodeOffset,
      pullOffset: new THREE.Vector3(),
      pullTarget: new THREE.Vector3(),
      size,
    }
    this.parts.push(part)
    for (const m of meshes) this.meshToPart.set(m, part)
    return part
  }

  removePart(partId: number): AssemblyPart | null {
    const idx = this.parts.findIndex((p) => p.id === partId)
    if (idx === -1) return null
    const [removed] = this.parts.splice(idx, 1)
    for (const m of removed.meshes) this.meshToPart.delete(m)
    return removed
  }

  update(dt: number): boolean {
    let changed = false
    const stiffness = 120
    const damping = 2 * Math.sqrt(stiffness)
    if (
      Math.abs(this.targetFactor - this.currentFactor) >= 0.0005 ||
      Math.abs(this.velocity) >= 0.0005
    ) {
      changed = true
      const force = (this.targetFactor - this.currentFactor) * stiffness - this.velocity * damping
      this.velocity += force * dt
      this.currentFactor += this.velocity * dt
      if (
        Math.abs(this.targetFactor - this.currentFactor) < 0.0005 &&
        Math.abs(this.velocity) < 0.0005
      ) {
        this.currentFactor = this.targetFactor
        this.velocity = 0
      }
    }

    const pullAlpha = 1 - Math.exp(-16 * dt)
    for (const part of this.parts) {
      const targetPartFactor = this.partFactorTarget.get(part.id)
      let partFactor = this.currentFactor
      if (targetPartFactor !== undefined) {
        let curr = this.partFactorCurrent.get(part.id) ?? this.currentFactor
        const diff = targetPartFactor - curr
        if (Math.abs(diff) >= 0.0005) {
          changed = true
          curr += diff * pullAlpha
          if (Math.abs(targetPartFactor - curr) < 0.0005) curr = targetPartFactor
        } else {
          curr = targetPartFactor
        }
        this.partFactorCurrent.set(part.id, curr)
        partFactor = curr
      } else if (this.partFactorCurrent.has(part.id)) {
        // Blend smoothly back to global factor when selective target is cleared
        let curr = this.partFactorCurrent.get(part.id)!
        const diff = this.currentFactor - curr
        if (Math.abs(diff) >= 0.0005) {
          changed = true
          curr += diff * pullAlpha
          this.partFactorCurrent.set(part.id, curr)
          partFactor = curr
        } else {
          this.partFactorCurrent.delete(part.id)
          partFactor = this.currentFactor
        }
      }

      if (part.pullOffset.distanceToSquared(part.pullTarget) > 1e-6) {
        changed = true
        part.pullOffset.lerp(part.pullTarget, pullAlpha)
        if (part.pullOffset.distanceToSquared(part.pullTarget) <= 1e-6) {
          part.pullOffset.copy(part.pullTarget)
        }
      }

      part.object.position
        .copy(part.basePosition)
        .addScaledVector(part.explodeOffset, partFactor)
        .add(part.pullOffset)
    }
    return changed
  }
}

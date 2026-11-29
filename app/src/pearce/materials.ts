import * as THREE from 'three'
import type { RenderMode } from './types'
import { APPEARANCE_PALETTE, isAppearanceToken, type AppearanceToken } from './parametric3d'

export interface StyledMeshRecord {
  mesh: THREE.Mesh
  edges: THREE.LineSegments | null
  capMesh: THREE.Mesh
}

const MAX_EDGE_TRIANGLES = 180_000

/**
 * Chalk-harmonized technical CAD materials:
 * - paper (default): warm alabaster solids + graphite ink lines matching Chalk's notebook sheet
 * - machined: satin anodized aluminum on warm studio stone
 * - blueprint: Chalk's slate-navy (#34425c) architectural drafting view with white CAD lines
 * - xray: dark monochrome Fresnel hologram for deep internal assembly inspection
 */
export class ChalkCadMaterials {
  readonly clippingPlanes: THREE.Plane[]

  readonly paperMat: THREE.MeshLambertMaterial
  readonly graphiteMat: THREE.MeshLambertMaterial
  readonly graphiteEdgeMat: THREE.LineBasicMaterial
  readonly machinedMat: THREE.MeshLambertMaterial
  readonly blueprintMat: THREE.MeshLambertMaterial
  readonly xrayMat: THREE.ShaderMaterial

  readonly paperEdgeMat: THREE.LineBasicMaterial
  readonly machinedEdgeMat: THREE.LineBasicMaterial
  readonly blueprintEdgeMat: THREE.LineBasicMaterial
  readonly xrayEdgeMat: THREE.LineBasicMaterial

  readonly ghostLightMat: THREE.MeshLambertMaterial
  readonly ghostDarkMat: THREE.MeshLambertMaterial
  readonly ghostEdgeMat: THREE.LineBasicMaterial
  readonly highlightLightMat: THREE.MeshLambertMaterial
  readonly highlightDarkMat: THREE.MeshLambertMaterial
  readonly highlightEdgeMat: THREE.LineBasicMaterial

  readonly sectionCapMat: THREE.ShaderMaterial

  private readonly appearanceCache = new Map<string, THREE.MeshLambertMaterial>()
  private clipEnabled = false
  private edgesEnabled = true

  constructor(clippingPlane: THREE.Plane) {
    this.clippingPlanes = [clippingPlane]

    this.paperMat = new THREE.MeshLambertMaterial({
      color: 0xfbf9f4,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
      clippingPlanes: this.clippingPlanes,
      side: THREE.FrontSide,
    })

    this.machinedMat = new THREE.MeshLambertMaterial({
      color: 0xd0d5dd,
      emissive: 0x161b22,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: this.clippingPlanes,
      side: THREE.FrontSide,
    })

    this.graphiteMat = new THREE.MeshLambertMaterial({
      color: 0x323944, emissive: 0x0b0f16,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      clippingPlanes: this.clippingPlanes, side: THREE.FrontSide,
    })
    this.graphiteEdgeMat = new THREE.LineBasicMaterial({
      color: 0xc3ccda, transparent: true, opacity: 0.34, clippingPlanes: this.clippingPlanes,
    })
    this.blueprintMat = new THREE.MeshLambertMaterial({
      color: 0x3b4c6b,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
      clippingPlanes: this.clippingPlanes,
      side: THREE.FrontSide,
    })

    this.xrayMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xf4f7fc) },
        uClipPlane: { value: new THREE.Vector4(0, -1, 0, 100) },
        uClipEnabled: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying vec3 vWorldPos;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          vec4 mvPos = viewMatrix * worldPos;
          vViewPos = -mvPos.xyz;
          vNormalView = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform vec4 uClipPlane;
        uniform float uClipEnabled;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying vec3 vWorldPos;
        void main() {
          if (uClipEnabled > 0.5 && dot(vWorldPos, uClipPlane.xyz) + uClipPlane.w < 0.0) {
            discard;
          }
          vec3 N = normalize(gl_FrontFacing ? vNormalView : -vNormalView);
          vec3 V = normalize(vViewPos);
          float fresnel = pow(1.0 - abs(dot(N, V)), 2.1);
          float alpha = 0.06 + fresnel * 0.62;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })

    this.paperEdgeMat = new THREE.LineBasicMaterial({
      color: 0x30343b,
      transparent: true,
      opacity: 0.78,
      clippingPlanes: this.clippingPlanes,
    })

    this.machinedEdgeMat = new THREE.LineBasicMaterial({
      color: 0x30343b,
      transparent: true,
      opacity: 0.28,
      clippingPlanes: this.clippingPlanes,
    })

    this.blueprintEdgeMat = new THREE.LineBasicMaterial({
      color: 0xf4f6fb,
      transparent: true,
      opacity: 0.88,
      clippingPlanes: this.clippingPlanes,
    })

    this.xrayEdgeMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    })

    this.ghostLightMat = new THREE.MeshLambertMaterial({
      color: 0x465675,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    })

    this.ghostDarkMat = new THREE.MeshLambertMaterial({
      color: 0xb8c4d6,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    })

    this.ghostEdgeMat = new THREE.LineBasicMaterial({
      color: 0x7b889c,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    })

    this.highlightLightMat = new THREE.MeshLambertMaterial({
      color: 0xff5b1f,
      emissive: 0xff4a10, emissiveIntensity: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: this.clippingPlanes,
    })

    this.highlightDarkMat = new THREE.MeshLambertMaterial({
      color: 0xff5b1f,
      emissive: 0xff4a10, emissiveIntensity: 0.32,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: this.clippingPlanes,
    })

    this.highlightEdgeMat = new THREE.LineBasicMaterial({
      color: 0x26344b,
      transparent: true,
      opacity: 1.0,
      clippingPlanes: this.clippingPlanes,
    })

    this.sectionCapMat = new THREE.ShaderMaterial({
      uniforms: {
        uBase: { value: new THREE.Color(0x465675) },
        uLine: { value: new THREE.Color(0xf7f5f0) },
        uClipPlane: { value: new THREE.Vector4(0, -1, 0, 100) },
        uClipEnabled: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uBase;
        uniform vec3 uLine;
        uniform vec4 uClipPlane;
        uniform float uClipEnabled;
        varying vec3 vWorldPos;
        void main() {
          if (uClipEnabled > 0.5 && dot(vWorldPos, uClipPlane.xyz) + uClipPlane.w < 0.0) {
            discard;
          }
          float hatch = step(0.82, fract((vWorldPos.x + vWorldPos.z + vWorldPos.y) * 28.0));
          vec3 col = mix(uBase, uLine, hatch * 0.48);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      side: THREE.BackSide,
    })
  }

  private getAppearanceMaterial(
    token: AppearanceToken,
    mode: 'paper' | 'machined'
  ): THREE.MeshLambertMaterial {
    const key = `${mode}:${token}`
    const cached = this.appearanceCache.get(key)
    if (cached) return cached
    const style = APPEARANCE_PALETTE[token]
    const mat = new THREE.MeshLambertMaterial({
      color: style.hex,
      emissive: mode === 'machined' ? 0x101318 : 0x000000,
      polygonOffset: true,
      polygonOffsetFactor: mode === 'paper' ? 1.5 : 1,
      polygonOffsetUnits: mode === 'paper' ? 1.5 : 1,
      clippingPlanes: this.clipEnabled ? this.clippingPlanes : [],
      transparent: Boolean(style.transparent),
      opacity: style.transparent ? (style.opacity ?? 0.34) : 1,
      depthWrite: !style.transparent,
      side: style.transparent ? THREE.DoubleSide : THREE.FrontSide,
    })
    this.appearanceCache.set(key, mat)
    return mat
  }

  setEdgesEnabled(enabled: boolean): void {
    this.edgesEnabled = enabled
  }

  get areEdgesEnabled(): boolean {
    return this.edgesEnabled
  }

  syncClipPlane(plane: THREE.Plane, enabled: boolean): void {
    this.clipEnabled = enabled
    const v = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
    const flag = enabled ? 1.0 : 0.0
    this.xrayMat.uniforms.uClipPlane.value.copy(v)
    this.xrayMat.uniforms.uClipEnabled.value = flag
    this.sectionCapMat.uniforms.uClipPlane.value.copy(v)
    this.sectionCapMat.uniforms.uClipEnabled.value = flag

    const active = enabled ? this.clippingPlanes : []
    this.graphiteMat.clippingPlanes = active
    this.graphiteEdgeMat.clippingPlanes = active
    this.paperMat.clippingPlanes = active
    this.machinedMat.clippingPlanes = active
    this.blueprintMat.clippingPlanes = active
    this.paperEdgeMat.clippingPlanes = active
    this.machinedEdgeMat.clippingPlanes = active
    this.blueprintEdgeMat.clippingPlanes = active
    this.xrayEdgeMat.clippingPlanes = active
    this.ghostLightMat.clippingPlanes = active
    this.ghostDarkMat.clippingPlanes = active
    this.ghostEdgeMat.clippingPlanes = active
    this.highlightLightMat.clippingPlanes = active
    this.highlightDarkMat.clippingPlanes = active
    this.highlightEdgeMat.clippingPlanes = active
    for (const mat of this.appearanceCache.values()) {
      mat.clippingPlanes = active
    }
  }

  instrumentObject(root: THREE.Object3D, renderMode: RenderMode): StyledMeshRecord[] {
    const records: StyledMeshRecord[] = []
    const meshes: THREE.Mesh[] = []

    root.traverse((obj) => {
      if (
        (obj as THREE.Mesh).isMesh &&
        obj.name !== '__pearce_cap' &&
        obj.name !== '__pearce_edges'
      ) {
        meshes.push(obj as THREE.Mesh)
      }
    })

    for (const mesh of meshes) {
      const origMat = mesh.material
      if (Array.isArray(origMat)) origMat.forEach((m) => m.dispose())
      else if (origMat) origMat.dispose()

      const geom = mesh.geometry
      if (!geom.attributes.normal) geom.computeVertexNormals()

      const triCount = geom.index
        ? geom.index.count / 3
        : (geom.attributes.position?.count ?? 0) / 3
      let edges: THREE.LineSegments | null = null
      if (triCount > 0 && triCount <= MAX_EDGE_TRIANGLES) {
        const edgeGeom = new THREE.EdgesGeometry(geom, 28)
        edges = new THREE.LineSegments(edgeGeom, this.paperEdgeMat)
        edges.name = '__pearce_edges'
        edges.raycast = () => {}
        mesh.add(edges)
      }

      const capMesh = new THREE.Mesh(geom, this.sectionCapMat)
      capMesh.name = '__pearce_cap'
      capMesh.visible = false
      capMesh.raycast = () => {}
      mesh.add(capMesh)

      records.push({ mesh, edges, capMesh })
    }

    this.applyRenderMode(records, renderMode, null, false)
    return records
  }

  applyRenderMode(
    records: StyledMeshRecord[],
    mode: RenderMode,
    highlightedMeshes: Set<THREE.Mesh> | null,
    sectionActive: boolean
  ): void {
    const isDark = mode === 'blueprint' || mode === 'xray' || mode === 'graphite'
    this.sectionCapMat.uniforms.uBase.value.setHex(isDark ? 0xe6ecf5 : 0x465675)
    this.sectionCapMat.uniforms.uLine.value.setHex(isDark ? 0x1b2433 : 0xf7f5f0)
    this.highlightEdgeMat.color.setHex(isDark ? 0xffc2a6 : 0xc2410c)

    const hasFocus = highlightedMeshes !== null && highlightedMeshes.size > 0

    for (const rec of records) {
      rec.capMesh.visible = sectionActive && mode !== 'xray'

      if (hasFocus) {
        const isFocused = highlightedMeshes.has(rec.mesh)
        if (isFocused) {
          rec.mesh.material = isDark ? this.highlightDarkMat : this.highlightLightMat
          if (rec.edges) {
            rec.edges.visible = this.edgesEnabled
            rec.edges.material = this.highlightEdgeMat
          }
        } else {
          rec.mesh.material = isDark ? this.ghostDarkMat : this.ghostLightMat
          if (rec.edges) {
            rec.edges.visible = this.edgesEnabled
            rec.edges.material = this.ghostEdgeMat
          }
        }
        continue
      }

      switch (mode) {
        case 'paper': {
          const token = rec.mesh.userData?.chalkAppearance
          rec.mesh.material = isAppearanceToken(token)
            ? this.getAppearanceMaterial(token, 'paper')
            : this.paperMat
          if (rec.edges) {
            rec.edges.visible = this.edgesEnabled && token !== 'glass'
            rec.edges.material = this.paperEdgeMat
          }
          break
        }
        case 'machined': {
          const token = rec.mesh.userData?.chalkAppearance
          rec.mesh.material = isAppearanceToken(token)
            ? this.getAppearanceMaterial(token, 'machined')
            : this.machinedMat
          if (rec.edges) {
            rec.edges.visible = this.edgesEnabled && token !== 'glass'
            rec.edges.material = this.machinedEdgeMat
          }
          break
        }
        case 'graphite':
          rec.mesh.material = this.graphiteMat
          if (rec.edges) {
            rec.edges.visible = this.edgesEnabled
            rec.edges.material = this.graphiteEdgeMat
          }
          break
        case 'blueprint':
          rec.mesh.material = this.blueprintMat
          if (rec.edges) {
            rec.edges.visible = this.edgesEnabled
            rec.edges.material = this.blueprintEdgeMat
          }
          break
        case 'xray':
          rec.mesh.material = this.xrayMat
          if (rec.edges) {
            rec.edges.visible = this.edgesEnabled
            rec.edges.material = this.xrayEdgeMat
          }
          break
      }
    }
  }

  disposeRecords(records: StyledMeshRecord[]): void {
    for (const rec of records) {
      rec.mesh.geometry.dispose()
      if (rec.edges) rec.edges.geometry.dispose()
    }
  }

  dispose(): void {
    this.graphiteMat.dispose()
    this.graphiteEdgeMat.dispose()
    this.paperMat.dispose()
    this.machinedMat.dispose()
    this.blueprintMat.dispose()
    this.xrayMat.dispose()
    this.paperEdgeMat.dispose()
    this.machinedEdgeMat.dispose()
    this.blueprintEdgeMat.dispose()
    this.xrayEdgeMat.dispose()
    this.ghostLightMat.dispose()
    this.ghostDarkMat.dispose()
    this.ghostEdgeMat.dispose()
    this.highlightLightMat.dispose()
    this.highlightDarkMat.dispose()
    this.highlightEdgeMat.dispose()
    this.sectionCapMat.dispose()
    for (const mat of this.appearanceCache.values()) mat.dispose()
    this.appearanceCache.clear()
  }
}

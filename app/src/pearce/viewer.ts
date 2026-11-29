import * as THREE from 'three'
import { readCadState, type CadAssemblyState, type SavedCadPart } from './persistence'
import { ChalkCadMaterials, type StyledMeshRecord } from './materials'
import { AssemblyExploder, type AssemblyPart } from './explode'
import { SectionController } from './section'
import type {
  GestureFrame,
  InteractionMode,
  PartCallout,
  PartSummary,
  RenderMode,
  Vec2,
} from './types'
import type {
  CopilotSceneAdapter,
  CopilotViewState,
  PartBoundsMm,
  PartScreenAnchor,
  SectionAxis,
} from '../copilot/types'

export type ViewerQualityTier = 'full' | 'reduced-dpr' | 'no-edges'

interface QuatSample {
  timeMs: number
  quat: THREE.Quaternion
  angAxis: THREE.Vector3
  angVel: number
}

const MIN_SCALE = 0.25
const MAX_SCALE = 5.0
// Zoom out as the assembly separates so an exploded engine stays inside the stage.
const EXPLODE_FIT_GAIN = 0.85
const ROLLBACK_MS = 80
const HISTORY_MS = 180
const ROTATE_GAIN = 4.6
const SPEED_BOOST = 0.45

function preferredDpr(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const coarse =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  return Math.min(raw, coarse ? 1.5 : 2)
}

function measureLayoutSize(el: HTMLElement): { width: number; height: number } {
  const w = el.clientWidth
  const h = el.clientHeight
  if (w > 0 && h > 0) return { width: w, height: h }
  const rect = el.getBoundingClientRect()
  return { width: Math.max(1, rect.width), height: Math.max(1, rect.height) }
}

// Exact colours and tile spacing from WorkshopGrid; surfaces are visual only.
const WORKSHOP_ENV = { background: 0x101010, floor: 0x111111, grid: 0xe2e5eb, wallGrid: 0xf0f0f2, tile: 0.16 }
const THEME_BG: Record<RenderMode, number> = {
  paper: 0xecebe6,
  machined: 0xedeae3,
  blueprint: 0x34425c,
  xray: 0x0b0e14,
  graphite: 0x0a0c10,
}

export class PearceStageViewer {
  private canvas: HTMLCanvasElement
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private resizeObserver: ResizeObserver

  private hemisphere = new THREE.HemisphereLight(0xfffdf8, 0xb8c0cc, 1.35)
  private graphiteRim = new THREE.DirectionalLight(0xa9bfff, 1.6)
  private materials: ChalkCadMaterials
  private removedParts = new Map<string, SavedCadPart>()
  private exploder = new AssemblyExploder()
  private section = new SectionController()

  private pivot = new THREE.Group()
  private modelContainer = new THREE.Group()
  private styledRecords: StyledMeshRecord[] = []
  private floorGridMesh: THREE.Mesh
  private floorGrid: THREE.ShaderMaterial
  private workshopWall: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>

  private targetQuat = new THREE.Quaternion()
  private targetPos = new THREE.Vector3(0, 0, 0)
  private targetScaleLog = 0
  private currentScale = 1

  private inertiaAxis = new THREE.Vector3(0, 1, 0)
  private inertiaVel = 0
  private quatHistory: QuatSample[] = []
  private lastInteractMs = 0
  private hasUserInteracted = false
  private resetting = false
  private focusAnimating = false
  private dirty = true

  private renderMode: RenderMode = 'paper'
  private interactionMode: InteractionMode = 'VIEW'
  private raycaster = new THREE.Raycaster()
  private hoveredPart: AssemblyPart | null = null
  private grabbedPart: AssemblyPart | null = null
  private pinnedPartId: number | null = null
  private isolatedPartId: number | null = null
  private explicitIsolated = false
  private mmPerUnit = 100
  private hasRealUnits = false

  private qualityTier: ViewerQualityTier = 'full'
  private onQualityTierChangeCb: ((tier: ViewerQualityTier) => void) | null = null
  private lowFpsSeconds = 0
  private highFpsSeconds = 0

  private mouseDragging = false
  private mousePanning = false
  private mouseGrabbingPart = false
  private contextLost = false
  private onContextLostCb: ((lost: boolean) => void) | null = null
  private onPartSelectedCb: ((partId: number | null) => void) | null = null
  private onInteractionCb: ((reason: string) => void) | null = null
  private onPartReassembledCb:
    | ((
        part: PartSummary,
        status: {
          challengeActive: boolean
          total: number
          fitted: PartSummary[]
          disassembled: PartSummary[]
        }
      ) => void)
    | null = null
  private reassemblyChallengeActive = false
  private lastNotifiedInteractMs = 0
  private liveFrameCanvas: HTMLCanvasElement | null = null
  private pendingFrameCaptureResolvers: Array<(b64: string | null) => void> = []
  private width = 640
  private height = 480

  private readonly tmpVecA = new THREE.Vector3()
  private readonly tmpVecB = new THREE.Vector3()
  private readonly tmpCenter = new THREE.Vector3()
  private readonly tmpSize = new THREE.Vector3()
  private readonly tmpWorldDelta = new THREE.Vector3()
  private readonly tmpNdc = new THREE.Vector2()
  private readonly tmpBox = new THREE.Box3()
  private readonly tmpBoxInner = new THREE.Box3()
  private readonly tmpQuat = new THREE.Quaternion()
  private readonly tmpCallout: PartCallout = {
    name: '',
    dimensions: '',
    anchorScreen: { x: 0, y: 0 },
    grabbed: false,
  }
  private readonly partAnchorsCache: PartScreenAnchor[] = []
  private cleanupPointers: () => void = () => {}
  private cleanupContextListeners: () => void = () => {}

  constructor(container: HTMLElement) {
    this.container = container
    const canvas = document.createElement('canvas')
    canvas.className = 'pearce-gl-canvas'
    container.prepend(canvas)
    this.canvas = canvas

    // Use layout dimensions (clientWidth/Height) rather than getBoundingClientRect() so
    // an opening CSS scale transform on the modal never locks the WebGL buffer to thumbnail size.
    const measured = measureLayoutSize(container)
    this.width = measured.width
    this.height = measured.height

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    })
    this.renderer.setPixelRatio(this.effectiveDpr())
    this.renderer.setSize(this.width, this.height, false)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.NeutralToneMapping
    this.renderer.toneMappingExposure = 1.04
    this.renderer.localClippingEnabled = true

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(THEME_BG.paper)

    this.camera = new THREE.PerspectiveCamera(28, this.width / this.height, 0.05, 100)
    this.camera.position.set(0, 0.35, 5.2)
    this.camera.lookAt(0, 0, 0)

    const onContextLost = (e: Event) => {
      e.preventDefault()
      this.contextLost = true
      this.onContextLostCb?.(true)
    }
    const onContextRestored = () => {
      this.contextLost = false
      try {
        this.handleResize()
        this.dirty = true
      } catch {
        /* ignore transient rebuild errors */
      }
      this.onContextLostCb?.(false)
    }
    canvas.addEventListener('webglcontextlost', onContextLost, false)
    canvas.addEventListener('webglcontextrestored', onContextRestored, false)
    this.cleanupContextListeners = () => {
      canvas.removeEventListener('webglcontextlost', onContextLost, false)
      canvas.removeEventListener('webglcontextrestored', onContextRestored, false)
    }

    this.scene.add(this.hemisphere)
    this.graphiteRim.position.set(3, 1.75, 3.5)
    this.graphiteRim.visible = false
    this.scene.add(this.graphiteRim)

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.35)
    keyLight.position.set(-3.5, 4.5, 4.0)
    this.scene.add(keyLight)

    const fillLight = new THREE.DirectionalLight(0xd5dce6, 0.7)
    fillLight.position.set(4, 1, 3)
    this.scene.add(fillLight)

    const rimLight = new THREE.DirectionalLight(0xf5f7ff, 1.45)
    rimLight.position.set(3.8, 2.2, -4.5)
    this.scene.add(rimLight)

    this.materials = new ChalkCadMaterials(this.section.plane)
    this.materials.syncClipPlane(this.section.plane, false)
    this.section.setDarkTheme(true)

    this.floorGrid = this.createFloorGrid()
    this.floorGridMesh = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), this.floorGrid)
    this.floorGridMesh.rotation.x = -Math.PI / 2
    this.floorGridMesh.position.y = -1.25
    this.floorGridMesh.raycast = () => {}
    this.floorGridMesh.renderOrder = -101
    this.floorGridMesh.visible = false
    this.scene.add(this.floorGridMesh)
    const wallMaterial = this.createFloorGrid()
    wallMaterial.uniforms.uBase.value.setHex(WORKSHOP_ENV.background)
    wallMaterial.uniforms.uColor.value.setHex(WORKSHOP_ENV.wallGrid)
    wallMaterial.uniforms.uOpacity.value = 0.038
    this.workshopWall = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), wallMaterial)
    this.workshopWall.position.z = -1.8
    this.workshopWall.raycast = () => {}
    this.workshopWall.renderOrder = -102
    this.workshopWall.visible = false
    this.scene.add(this.workshopWall)

    this.pivot.add(this.modelContainer)
    this.scene.add(this.pivot)
    this.scene.add(this.section.frameGroup)

    this.setDefaultOrientation()
    this.pivot.quaternion.copy(this.targetQuat)

    this.cleanupPointers = this.bindPointerFallback()
    this.resizeObserver = new ResizeObserver(() => this.handleResize())
    this.resizeObserver.observe(container)
  }

  private effectiveDpr(): number {
    return this.qualityTier === 'full' ? preferredDpr() : 1
  }

  markDirty(): void {
    this.dirty = true
  }

  private markInteracted(nowMs = performance.now()): void {
    this.hasUserInteracted = true
    this.lastInteractMs = nowMs
    this.dirty = true
  }

  setOnQualityTierChange(cb: ((tier: ViewerQualityTier) => void) | null): void {
    this.onQualityTierChangeCb = cb
    if (cb) cb(this.qualityTier)
  }

  setEdgesEnabled(enabled: boolean): void {
    this.materials.setEdgesEnabled(enabled)
    this.refreshMaterialHighlights()
    this.dirty = true
  }

  private applyQualityTier(tier: ViewerQualityTier): void {
    if (this.qualityTier === tier) return
    this.qualityTier = tier
    this.renderer.setPixelRatio(this.effectiveDpr())
    this.renderer.setSize(this.width, this.height, false)
    this.materials.setEdgesEnabled(tier !== 'no-edges')
    this.refreshMaterialHighlights()
    this.dirty = true
    this.onQualityTierChangeCb?.(tier)
  }

  setOnContextLost(cb: ((lost: boolean) => void) | null): void {
    this.onContextLostCb = cb
  }

  setOnPartSelected(cb: ((partId: number | null) => void) | null): void {
    this.onPartSelectedCb = cb
  }

  setOnInteraction(cb: ((reason: string) => void) | null): void {
    this.onInteractionCb = cb
  }

  setOnPartReassembled(
    cb:
      | ((
          part: PartSummary,
          status: {
            challengeActive: boolean
            total: number
            fitted: PartSummary[]
            disassembled: PartSummary[]
          }
        ) => void)
      | null
  ): void {
    this.onPartReassembledCb = cb
  }

  private findPartByQuery(query: string): AssemblyPart | null {
    const q = query.trim().toLowerCase()
    if (!q) return null
    const parts = this.exploder.parts
    const asNum = Number(q)
    return (
      parts.find((p) => p.manifestPartId?.toLowerCase() === q) ||
      parts.find((p) => p.stableId.toLowerCase() === q) ||
      (Number.isInteger(asNum) ? parts.find((p) => p.id === asNum) : undefined) ||
      parts.find((p) => p.name.toLowerCase() === q) ||
      parts.find((p) => p.name.toLowerCase().includes(q)) ||
      parts.find((p) => q.includes(p.name.toLowerCase())) ||
      null
    )
  }

  getPartByKey(partId: string): AssemblyPart | null {
    const exact =
      this.exploder.parts.find((p) => p.manifestPartId === partId || p.stableId === partId) ?? null
    if (exact) return exact
    return this.findPartByQuery(partId)
  }

  getAssemblyStatus(): {
    challengeActive: boolean
    total: number
    fitted: PartSummary[]
    disassembled: PartSummary[]
  } {
    const fitted: PartSummary[] = []
    const disassembled: PartSummary[] = []
    for (const p of this.exploder.parts) {
      const summary: PartSummary = {
        id: p.id,
        name: p.name,
        visible: p.object.visible,
        dimensions: this.formatDims(p.size),
      }
      if (this.exploder.isPartDisassembled(p.id)) disassembled.push(summary)
      else fitted.push(summary)
    }
    return {
      challengeActive: this.reassemblyChallengeActive,
      total: this.exploder.parts.length,
      fitted,
      disassembled,
    }
  }

  disassemblePartByQuery(query: string, distanceFactor = 0.95): PartSummary | null {
    const match = this.findPartByQuery(query)
    if (!match) return null
    this.exploder.setTarget(0)
    this.exploder.disassemblePart(match.id, distanceFactor)
    this.setInteractionMode('INSPECT')
    this.isolatedPartId = null
    this.explicitIsolated = false
    for (const p of this.exploder.parts) p.object.visible = true
    this.pinnedPartId = match.id
    this.refreshMaterialHighlights()
    this.onPartSelectedCb?.(match.id)
    this.markInteracted()
    return this.getPartSummary(match.id)
  }

  reassemblePartById(partId: number): PartSummary | null {
    const wasDisassembled = this.exploder.isPartDisassembled(partId)
    const part = this.exploder.reassemblePart(partId)
    if (!part) return null
    this.pinnedPartId = part.id
    this.refreshMaterialHighlights()
    this.onPartSelectedCb?.(part.id)
    this.markInteracted()
    const summary = this.getPartSummary(part.id)
    if (summary && wasDisassembled) {
      const status = this.getAssemblyStatus()
      if (this.reassemblyChallengeActive && status.disassembled.length === 0) {
        this.reassemblyChallengeActive = false
      }
      this.onPartReassembledCb?.(summary, this.getAssemblyStatus())
    }
    return summary
  }

  reassemblePartByQuery(query: string): PartSummary | null {
    const match = this.findPartByQuery(query)
    if (!match) return null
    return this.reassemblePartById(match.id)
  }

  startReassemblyChallenge(): { totalParts: number; partNames: string[] } {
    this.reassemblyChallengeActive = true
    this.isolatedPartId = null
    this.explicitIsolated = false
    this.pinnedPartId = null
    this.setInteractionMode('INSPECT')
    this.exploder.disassembleAll(0.95)
    this.refreshMaterialHighlights()
    this.onPartSelectedCb?.(null)
    this.markInteracted()
    return {
      totalParts: this.exploder.parts.length,
      partNames: this.exploder.parts.map((p) => p.name),
    }
  }

  endReassemblyChallenge(reassemble = false): void {
    this.reassemblyChallengeActive = false
    if (reassemble) {
      this.exploder.resetAll()
      this.pinnedPartId = null
      this.refreshMaterialHighlights()
      this.onPartSelectedCb?.(null)
      this.markInteracted()
    }
  }

  private emitInteraction(reason: string): void {
    if (!this.onInteractionCb) return
    const now = performance.now()
    if (now - this.lastNotifiedInteractMs < 240) return
    this.lastNotifiedInteractMs = now
    this.onInteractionCb(reason)
  }

  getSectionNormalized(): number {
    return Math.max(0, Math.min(1, 0.5 - this.section.offset / 2.25))
  }

  setSectionNormalized(normY: number): void {
    this.markInteracted()
    this.section.setNormalizedHeight(normY)
  }

  get selectedPartId(): number | null {
    return this.pinnedPartId
  }

  get currentRenderMode(): RenderMode {
    return this.renderMode
  }

  get currentInteractionMode(): InteractionMode {
    return this.interactionMode
  }

  get explodeFactor(): number {
    return this.exploder.factor
  }

  get sectionOffsetMm(): number {
    return this.section.offset * this.mmPerUnit
  }

  get usesRealUnits(): boolean {
    return this.hasRealUnits
  }

  get hasHoveredPart(): boolean {
    return this.hoveredPart !== null
  }

  get isDarkTheme(): boolean {
    return this.renderMode === 'blueprint' || this.renderMode === 'xray' || this.renderMode === 'graphite'
  }

  getRenderStats(): { drawCalls: number; triangles: number; pixelRatio: number } {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      pixelRatio: this.renderer.getPixelRatio(),
    }
  }

  private setDefaultOrientation(): void {
    const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 2.62)
    const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.24)
    this.targetQuat.copy(qPitch).multiply(qYaw).normalize()
  }

  private createFloorGrid(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(WORKSHOP_ENV.grid) },
        uBase: { value: new THREE.Color(WORKSHOP_ENV.floor) },
        uOpacity: { value: 0.085 },
        uSolid: { value: 1 },
        uDensity: { value: 1 / WORKSHOP_ENV.tile },
      },
      vertexShader: /* glsl */ `
        varying vec2 vGridCoord;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vGridCoord = position.xy;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uSolid;
        uniform float uDensity;
        uniform vec3 uBase;
        varying vec2 vGridCoord;
        void main() {
          vec2 coord = vGridCoord * uDensity;
          vec2 grid = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
          float line = 1.0 - min(min(grid.x, grid.y), 1.0);
          float dist = length(vGridCoord);
          float fade = 1.0 - smoothstep(0.8, 5.5, dist);
          float a = line * mix(fade, 1.0, uSolid) * uOpacity;
          // Match the standard Workshop line material's display-space alpha blend.
          vec3 base = linearToOutputTexel(vec4(uBase, 1.0)).rgb;
          vec3 ink = linearToOutputTexel(vec4(uColor, 1.0)).rgb;
          if (uSolid > 0.5) gl_FragColor = vec4(mix(base, ink, a), 1.0);
          else {
            if (a < 0.002) discard;
            gl_FragColor = vec4(ink, a);
          }
        }
      `,
      transparent: false,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    })
  }

  setModel(root: THREE.Object3D, mmPerUnit = 100, hasRealUnits = false,
    sourceId = 'legacy-base'
  ): number {
    root.userData.chalkSourceId = sourceId
    this.removedParts.clear()
    if (this.modelContainer.children.length > 0) {
      this.modelContainer.clear()
      this.materials.disposeRecords(this.styledRecords)
      this.styledRecords = []
    }

    this.hoveredPart = null
    this.grabbedPart = null
    this.pinnedPartId = null
    this.isolatedPartId = null
    this.explicitIsolated = false
    this.mmPerUnit = mmPerUnit
    this.hasRealUnits = hasRealUnits

    this.modelContainer.add(root)
    this.styledRecords = this.materials.instrumentObject(root, this.renderMode)
    this.exploder.setup(root)

    this.resetView(true)
    this.hasUserInteracted = false
    this.refreshMaterialHighlights()
    this.markDirty()
    return this.exploder.parts.length
  }

  setModelFromObject(root: THREE.Object3D, name: string, sourceId = 'legacy-base'): number {
    root.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(root)
    const center = box.getCenter(new THREE.Vector3())
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const scale = 1.0 / Math.max(sphere.radius, 1e-4)

    const wrapper = new THREE.Group()
    wrapper.name = name
    root.position.sub(center).multiplyScalar(scale)
    root.scale.multiplyScalar(scale)
    wrapper.add(root)
    return this.setModel(wrapper, 100, false, sourceId)
  }

  addPartToAssembly(partRoot: THREE.Object3D, name: string, targetScale = 0.55,
    sourceId: string = crypto.randomUUID()
  ): number {
    partRoot.updateMatrixWorld(true)
    const rawBox = new THREE.Box3().setFromObject(partRoot)
    const rawCenter = rawBox.getCenter(new THREE.Vector3())
    const rawSphere = rawBox.getBoundingSphere(new THREE.Sphere())
    const scale = targetScale / Math.max(rawSphere.radius, 1e-4)

    const wrapper = new THREE.Group()
    wrapper.name = name
    wrapper.userData.chalkSourceId = sourceId
    partRoot.position.sub(rawCenter).multiplyScalar(scale)
    partRoot.scale.multiplyScalar(scale)
    wrapper.add(partRoot)

    const existingCount = this.exploder.parts.length
    const offsetAngle = (existingCount % 6) * 0.55
    wrapper.position.set(
      0.85 * Math.cos(offsetAngle),
      0.15 * Math.sin(offsetAngle),
      0.25 * Math.sin(offsetAngle)
    )

    this.modelContainer.add(wrapper)
    const newRecords = this.materials.instrumentObject(wrapper, this.renderMode)
    this.styledRecords.push(...newRecords)

    const added = this.exploder.addPart(wrapper, name)
    this.pinnedPartId = added.id
    this.isolatedPartId = null
    this.explicitIsolated = false
    this.markInteracted()
    this.refreshMaterialHighlights()
    return added.id
  }

  captureAssemblyState(): CadAssemblyState {
    const stableId = (id: number | null) =>
      this.exploder.parts.find((p) => p.id === id)?.stableId
    return {
      version: 1,
      parts: [...this.exploder.saveParts(), ...this.removedParts.values()],
      view: {
        rotation: this.pivot.quaternion.toArray(),
        position: this.pivot.position.toArray(),
        scale: this.currentScale,
      },
      renderMode: this.renderMode,
      interactionMode: this.interactionMode,
      section: this.section.saveState(),
      explode: { current: this.exploder.factor, target: this.exploder.target },
      selectedId: stableId(this.pinnedPartId),
      isolatedId: stableId(this.isolatedPartId),
    }
  }

  restoreAssemblyState(raw: unknown): boolean {
    const state = readCadState(raw)
    if (!state) return false
    // Match stable source/path IDs only: assets added since this snapshot keep their initial state.
    this.exploder.restoreFactors(state.explode.current, state.explode.target)
    this.exploder.restoreParts(state.parts)
    for (const saved of state.parts)
      if (saved.removed) {
        const part = this.exploder.parts.find((p) => p.stableId === saved.id)
        if (part) {
          this.pinnedPartId = part.id
          this.removePinnedPart()
        }
        this.removedParts.set(saved.id, saved)
      }
    this.pivot.quaternion.fromArray(state.view.rotation).normalize()
    this.targetQuat.copy(this.pivot.quaternion)
    this.pivot.position.fromArray(state.view.position)
    this.targetPos.copy(this.pivot.position)
    this.currentScale = state.view.scale
    this.pivot.scale.setScalar(state.view.scale)
    this.targetScaleLog = Math.log(state.view.scale)
    this.inertiaVel = 0
    this.resetting = false
    this.lastInteractMs = performance.now()
    this.section.restoreState(state.section)
    this.setRenderMode(state.renderMode)
    this.setInteractionMode(state.interactionMode)
    this.pinnedPartId =
      this.exploder.parts.find((p) => p.stableId === state.selectedId)?.id ?? null
    this.isolatedPartId =
      this.exploder.parts.find((p) => p.stableId === state.isolatedId)?.id ?? null
    this.explicitIsolated = this.isolatedPartId !== null
    this.refreshMaterialHighlights()
    this.markDirty()
    return true
  }

  getPartSummaries(): PartSummary[] {
    return this.exploder.parts.map((p) => ({
      id: p.id,
      manifestPartId: p.manifestPartId,
      name: p.name,
      visible: p.object.visible,
      dimensions: this.formatDims(p.size),
    }))
  }

  togglePartVisibility(partId: number): void {
    const part = this.exploder.parts.find((p) => p.id === partId)
    if (!part) return
    part.object.visible = !part.object.visible
    this.isolatedPartId = null
    this.explicitIsolated = false
    this.refreshMaterialHighlights()
    this.markDirty()
  }

  setPinnedPart(partId: number | null): void {
    this.pinnedPartId = partId
    this.refreshMaterialHighlights()
    this.markDirty()
  }

  toggleIsolateActivePart(): boolean {
    if (this.isolatedPartId !== null || this.explicitIsolated) {
      this.showAllParts()
      return false
    }
    const active =
      this.grabbedPart ??
      this.hoveredPart ??
      (this.pinnedPartId !== null
        ? (this.exploder.parts.find((p) => p.id === this.pinnedPartId) ?? null)
        : null)
    if (!active) return false
    this.isolatedPartId = active.id
    this.explicitIsolated = true
    for (const p of this.exploder.parts) p.object.visible = p.id === active.id
    this.refreshMaterialHighlights()
    this.markDirty()
    return true
  }

  showAllParts(): void {
    this.isolatedPartId = null
    this.explicitIsolated = false
    this.pinnedPartId = null
    for (const p of this.exploder.parts) p.object.visible = true
    this.refreshMaterialHighlights()
    this.markDirty()
  }

  rotatePinnedPart(axis: 'x' | 'y' | 'z', radians: number): void {
    const part =
      this.pinnedPartId !== null
        ? this.exploder.parts.find((p) => p.id === this.pinnedPartId)
        : null
    if (!part) return
    part.object.rotation[axis] += radians
    this.markInteracted()
  }

  scalePinnedPart(factor: number): void {
    const part =
      this.pinnedPartId !== null
        ? this.exploder.parts.find((p) => p.id === this.pinnedPartId)
        : null
    if (!part) return
    const next = Math.max(0.15, Math.min(4, part.object.scale.x * factor))
    part.object.scale.setScalar(next)
    this.markInteracted()
  }

  removePinnedPart(): boolean {
    if (this.pinnedPartId === null) return false
    const before = this.exploder
      .saveParts()
      .find(
        (p) => p.id === this.exploder.parts.find((p) => p.id === this.pinnedPartId)?.stableId
      )
    const removed = this.exploder.removePart(this.pinnedPartId)
    if (!removed) return false
    if (before) this.removedParts.set(before.id, { ...before, removed: true })

    const removedMeshes = new Set(removed.meshes)
    const keep: StyledMeshRecord[] = []
    const drop: StyledMeshRecord[] = []
    for (const rec of this.styledRecords) {
      if (removedMeshes.has(rec.mesh)) drop.push(rec)
      else keep.push(rec)
    }
    this.styledRecords = keep
    this.materials.disposeRecords(drop)
    removed.object.parent?.remove(removed.object)
    this.pinnedPartId = null
    this.hoveredPart = null
    this.grabbedPart = null
    this.refreshMaterialHighlights()
    this.markInteracted()
    return true
  }

  private formatDims(size: THREE.Vector3): string {
    const sx = size.x * this.mmPerUnit
    const sy = size.y * this.mmPerUnit
    const sz = size.z * this.mmPerUnit
    const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v.toFixed(1))
    const unit = this.hasRealUnits ? 'mm' : 'u'
    return `${fmt(sx)}×${fmt(sy)}×${fmt(sz)} ${unit}`
  }

  setRenderMode(mode: RenderMode): void {
    this.renderMode = mode
    this.scene.background = new THREE.Color(THEME_BG[mode])
    const dark = this.isDarkTheme
    this.hemisphere.intensity = mode === 'graphite' ? 1.35 * 0.65 : 1.35
    this.graphiteRim.visible = mode === 'graphite'
    this.floorGrid.uniforms.uColor.value.setHex(dark ? 0xe6edf8 : 0x465675)
    this.floorGrid.uniforms.uOpacity.value = dark ? 0.08 : 0.11
    this.section.setDarkTheme(dark)
    this.refreshMaterialHighlights()
    this.markDirty()
  }

  setInteractionMode(mode: InteractionMode): void {
    this.interactionMode = mode
    const secActive = mode === 'SECTION'
    this.section.setActive(secActive)
    this.materials.syncClipPlane(this.section.plane, secActive)
    if (mode !== 'INSPECT') {
      this.hoveredPart = null
      this.grabbedPart = null
    }
    this.refreshMaterialHighlights()
    this.markDirty()
  }

  cycleInteractionMode(): InteractionMode {
    const order: InteractionMode[] = ['VIEW', 'SECTION', 'INSPECT', 'EXPLODE']
    const next = order[(order.indexOf(this.interactionMode) + 1) % order.length]
    this.setInteractionMode(next)
    return next
  }

  toggleExplode(): void {
    this.exploder.toggle()
    this.markInteracted()
  }

  setExploded(exploded: boolean): void {
    this.exploder.setTarget(exploded ? 0.72 : 0)
    this.markInteracted()
  }

  setExplodeAmount(amount: number, partIds?: string[]): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0))
    this.exploder.setTarget(clamped, partIds)
    this.markInteracted()
  }

  setCameraView(view: 'isometric' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom'): void {
    const qYaw = new THREE.Quaternion()
    const qPitch = new THREE.Quaternion()
    switch (view) {
      case 'front':
        this.targetQuat.identity()
        break
      case 'back':
        this.targetQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
        break
      case 'left':
        this.targetQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
        break
      case 'right':
        this.targetQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2)
        break
      case 'top':
        this.targetQuat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)
        break
      case 'bottom':
        this.targetQuat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
        break
      case 'isometric':
      default:
        qYaw.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 2.62)
        qPitch.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.24)
        this.targetQuat.copy(qPitch).multiply(qYaw).normalize()
        break
    }
    this.inertiaVel = 0
    this.resetting = true
    this.markInteracted()
  }

  focusPartByQuery(query: string, isolate = false): PartSummary | null {
    const match = this.findPartByQuery(query)
    if (!match) return null

    this.setInteractionMode('INSPECT')
    for (const p of this.exploder.parts) {
      p.object.visible = isolate ? p.id === match.id : true
    }
    this.isolatedPartId = isolate ? match.id : null
    this.explicitIsolated = isolate
    this.pinnedPartId = match.id
    this.refreshMaterialHighlights()
    this.onPartSelectedCb?.(match.id)
    this.markInteracted()
    return {
      id: match.id,
      name: match.name,
      visible: match.object.visible,
      dimensions: this.formatDims(match.size),
    }
  }

  focusPart(partKey: string): boolean {
    const match = this.getPartByKey(partKey)
    if (!match) return false
    match.object.visible = true
    this.isolatedPartId = null
    this.explicitIsolated = false
    this.pinnedPartId = match.id
    this.refreshMaterialHighlights()
    this.onPartSelectedCb?.(match.id)

    this.pivot.updateMatrixWorld(true)
    this.tmpBox.makeEmpty()
    for (const m of match.meshes) this.tmpBox.expandByObject(m)
    if (!this.tmpBox.isEmpty()) {
      this.tmpBox.getCenter(this.tmpCenter)
      this.tmpBox.getSize(this.tmpSize)
      // Shift pivot so focused part center moves closer to origin without clipping out of view
      const offsetX = this.tmpCenter.x - this.pivot.position.x
      const offsetY = this.tmpCenter.y - this.pivot.position.y
      this.targetPos.set(
        Math.max(-1.4, Math.min(1.4, -offsetX)),
        Math.max(-1.0, Math.min(1.0, -offsetY)),
        0
      )
      const partSpan = Math.max(0.28, this.tmpSize.length())
      const desiredZoom = Math.max(1.0, Math.min(2.2, 0.95 / partSpan))
      this.targetScaleLog = Math.max(
        Math.log(MIN_SCALE),
        Math.min(Math.log(MAX_SCALE), Math.log(desiredZoom))
      )
      this.focusAnimating = true
    }
    this.markInteracted()
    return true
  }

  getLiveTelemetry(): {
    renderMode: RenderMode
    interactionMode: InteractionMode
    explodePercent: number
    sectionPercent: number
    zoomScale: number
    pinnedPart: PartSummary | null
    hoveredPart: PartSummary | null
    isolatedPart: PartSummary | null
    parts: PartSummary[]
  } {
    const pinned = this.pinnedPartId !== null ? this.getPartSummary(this.pinnedPartId) : null
    const hovered = this.hoveredPart ? this.getPartSummary(this.hoveredPart.id) : null
    const isolated = this.isolatedPartId !== null ? this.getPartSummary(this.isolatedPartId) : null
    return {
      renderMode: this.renderMode,
      interactionMode: this.interactionMode,
      explodePercent: Math.round(this.exploder.factor * 100),
      sectionPercent: Math.round(this.getSectionNormalized() * 100),
      zoomScale: Number(this.currentScale.toFixed(2)),
      pinnedPart: pinned,
      hoveredPart: hovered,
      isolatedPart: isolated,
      parts: this.getPartSummaries(),
    }
  }

  /**
   * Captures a compact live JPEG frame (base64 without data URL prefix) of the exact current
   * 3D viewport (including shading, grid, highlights, and section cut) for Gemini Live vision.
   */
  captureLiveFrameJpeg(maxW = 640, maxH = 360, quality = 0.68): string | null {
    if (this.contextLost) return null
    const cw = this.canvas.width
    const ch = this.canvas.height
    if (cw < 4 || ch < 4) return null

    this.renderer.render(this.scene, this.camera)
    const scale = Math.min(1, maxW / cw, maxH / ch)
    const dw = Math.max(2, Math.round(cw * scale))
    const dh = Math.max(2, Math.round(ch * scale))

    if (!this.liveFrameCanvas) {
      this.liveFrameCanvas = document.createElement('canvas')
    }
    if (this.liveFrameCanvas.width !== dw || this.liveFrameCanvas.height !== dh) {
      this.liveFrameCanvas.width = dw
      this.liveFrameCanvas.height = dh
    }
    const ctx = this.liveFrameCanvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(this.canvas, 0, 0, dw, dh)
    const dataUrl = this.liveFrameCanvas.toDataURL('image/jpeg', quality)
    const idx = dataUrl.indexOf(',')
    return idx >= 0 ? dataUrl.slice(idx + 1) : null
  }

  /**
   * Captures an async, low-resolution JPEG frame (320x180 by default) off the hot path
   * right after a rendered frame using canvas.toBlob — never synchronous toDataURL.
   */
  captureLiveFrameJpegAsync(maxW = 320, maxH = 180, quality = 0.55): Promise<string | null> {
    if (this.contextLost || this.canvas.width < 4 || this.canvas.height < 4) {
      return Promise.resolve(null)
    }
    if (this.pendingFrameCaptureResolvers.length >= 2) {
      return Promise.resolve(null)
    }
    return new Promise((resolve) => {
      const cw = this.canvas.width
      const ch = this.canvas.height
      const scale = Math.min(1, maxW / cw, maxH / ch)
      const dw = Math.max(2, Math.round(cw * scale))
      const dh = Math.max(2, Math.round(ch * scale))
      if (!this.liveFrameCanvas) {
        this.liveFrameCanvas = document.createElement('canvas')
      }
      if (this.liveFrameCanvas.width !== dw || this.liveFrameCanvas.height !== dh) {
        this.liveFrameCanvas.width = dw
        this.liveFrameCanvas.height = dh
      }
      const onRendered = (b64: string | null) => {
        clearTimeout(timeoutId)
        resolve(b64)
      }
      const captureTask = (_ignored: string | null) => {
        const ctx = this.liveFrameCanvas?.getContext('2d')
        if (!ctx || !this.liveFrameCanvas) {
          onRendered(null)
          return
        }
        ctx.drawImage(this.canvas, 0, 0, dw, dh)
        this.liveFrameCanvas.toBlob(
          async (blob) => {
            if (!blob) {
              onRendered(null)
              return
            }
            try {
              const buf = await blob.arrayBuffer()
              const bytes = new Uint8Array(buf)
              let binary = ''
              const chunk = 0x8000
              for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
              }
              onRendered(btoa(binary))
            } catch {
              onRendered(null)
            }
          },
          'image/jpeg',
          quality
        )
      }
      const timeoutId = setTimeout(() => {
        const idx = this.pendingFrameCaptureResolvers.indexOf(captureTask)
        if (idx >= 0) {
          this.pendingFrameCaptureResolvers.splice(idx, 1)
          resolve(null)
        }
      }, 350)
      this.pendingFrameCaptureResolvers.push(captureTask)
      this.dirty = true
    })
  }

  getPartSummary(partId: number): PartSummary | null {
    const part = this.exploder.parts.find((p) => p.id === partId)
    if (!part) return null
    return {
      id: part.id,
      manifestPartId: part.manifestPartId,
      name: part.name,
      visible: part.object.visible,
      dimensions: this.formatDims(part.size),
    }
  }

  resetView(immediate = false): void {
    this.setDefaultOrientation()
    this.targetPos.set(0, 0, 0)
    this.targetScaleLog = 0
    this.inertiaVel = 0
    this.quatHistory = []
    this.focusAnimating = false
    this.exploder.resetAll()
    this.section.reset()
    this.hoveredPart = null
    this.grabbedPart = null
    this.pinnedPartId = null
    this.isolatedPartId = null
    this.explicitIsolated = false
    for (const p of this.exploder.parts) p.object.visible = true
    this.refreshMaterialHighlights()
    this.dirty = true

    if (immediate) {
      this.pivot.quaternion.copy(this.targetQuat)
      this.pivot.position.copy(this.targetPos)
      this.currentScale = 1
      this.pivot.scale.setScalar(1)
      this.resetting = false
    } else {
      this.resetting = true
      this.markInteracted()
    }
  }

  createCopilotSceneAdapter(getMeta: () => { modelId: string; modelTitle: string }): CopilotSceneAdapter {
    const resolveKeys = (keys: string[]): Set<AssemblyPart> => {
      const out = new Set<AssemblyPart>()
      for (const k of keys) {
        const part = this.getPartByKey(k)
        if (part) out.add(part)
      }
      return out
    }
    const partKey = (p: AssemblyPart): string => p.manifestPartId ?? p.stableId

    return {
      explode: (factor, partIds) => {
        this.setExplodeAmount(factor, partIds)
      },
      isolate: (partIds) => {
        const wanted = resolveKeys(partIds)
        if (wanted.size === 0) return
        for (const p of this.exploder.parts) {
          p.object.visible = wanted.has(p)
        }
        this.explicitIsolated = wanted.size < this.exploder.parts.length
        this.isolatedPartId = wanted.size === 1 ? [...wanted][0].id : -1
        this.pinnedPartId = wanted.size === 1 ? [...wanted][0].id : null
        this.refreshMaterialHighlights()
        this.markInteracted()
      },
      show: (partIds) => {
        const showAll =
          partIds.length === 0 || partIds.some((id) => id === '*' || id.toLowerCase() === 'all')
        if (showAll) {
          this.showAllParts()
          return
        }
        const wanted = resolveKeys(partIds)
        for (const p of wanted) p.object.visible = true
        const anyHidden = this.exploder.parts.some((p) => !p.object.visible)
        if (!anyHidden) {
          this.isolatedPartId = null
          this.explicitIsolated = false
        }
        this.refreshMaterialHighlights()
        this.markInteracted()
      },
      hide: (partIds) => {
        const drop = resolveKeys(partIds)
        for (const p of drop) {
          p.object.visible = false
          if (this.pinnedPartId === p.id) this.pinnedPartId = null
          if (this.isolatedPartId === p.id) this.isolatedPartId = null
        }
        this.refreshMaterialHighlights()
        this.markInteracted()
      },
      highlight: (partId) => {
        if (!partId) {
          this.setPinnedPart(null)
          return
        }
        const match = this.getPartByKey(partId)
        if (!match) return
        this.setPinnedPart(match.id)
      },
      focus: (partId) => {
        this.focusPart(partId)
      },
      section: (axis, offset) => {
        this.interactionMode = 'SECTION'
        this.section.setActive(true)
        this.section.setAxisAndOffset(axis, offset)
        this.materials.syncClipPlane(this.section.plane, true)
        this.refreshMaterialHighlights()
        this.markInteracted()
      },
      reset: () => {
        this.setInteractionMode('VIEW')
        this.resetView(false)
      },
      select: (partId) => {
        if (!partId) {
          this.setPinnedPart(null)
          this.onPartSelectedCb?.(null)
          return
        }
        const match = this.getPartByKey(partId)
        if (!match) return
        this.setPinnedPart(match.id)
        this.onPartSelectedCb?.(match.id)
      },
      getPartBoundsMm: (partId): PartBoundsMm | null => {
        const match = this.getPartByKey(partId)
        if (!match) return null
        this.pivot.updateMatrixWorld(true)
        this.tmpBox.makeEmpty()
        for (const m of match.meshes) this.tmpBox.expandByObject(m)
        if (this.tmpBox.isEmpty()) return null
        // Convert back to pivot-local coordinates so measurements stay invariant to zoom/pan
        this.tmpBoxInner.makeEmpty()
        for (const m of match.meshes) {
          m.geometry.computeBoundingBox()
          const b = m.geometry.boundingBox
          if (!b) continue
          this.tmpBoxInner.union(b)
        }
        const box = this.tmpBoxInner.isEmpty() ? this.tmpBox : this.tmpBoxInner
        box.getCenter(this.tmpCenter)
        box.getSize(this.tmpSize)
        const s = this.mmPerUnit
        return {
          partId: partKey(match),
          centerMm: [
            Number((this.tmpCenter.x * s).toFixed(2)),
            Number((this.tmpCenter.y * s).toFixed(2)),
            Number((this.tmpCenter.z * s).toFixed(2)),
          ],
          minMm: [
            Number((box.min.x * s).toFixed(2)),
            Number((box.min.y * s).toFixed(2)),
            Number((box.min.z * s).toFixed(2)),
          ],
          maxMm: [
            Number((box.max.x * s).toFixed(2)),
            Number((box.max.y * s).toFixed(2)),
            Number((box.max.z * s).toFixed(2)),
          ],
          sizeMm: [
            Number((this.tmpSize.x * s).toFixed(2)),
            Number((this.tmpSize.y * s).toFixed(2)),
            Number((this.tmpSize.z * s).toFixed(2)),
          ],
        }
      },
      getState: (): CopilotViewState => {
        const meta = getMeta()
        const visiblePartIds: string[] = []
        const hiddenPartIds: string[] = []
        for (const p of this.exploder.parts) {
          const k = partKey(p)
          if (p.object.visible) visiblePartIds.push(k)
          else hiddenPartIds.push(k)
        }
        const pinned =
          this.pinnedPartId !== null
            ? (this.exploder.parts.find((p) => p.id === this.pinnedPartId) ?? null)
            : null
        return {
          modelId: meta.modelId,
          modelTitle: meta.modelTitle,
          interactionMode: this.interactionMode,
          renderMode: this.renderMode,
          explodeFactor: Number(this.exploder.factor.toFixed(3)),
          section: {
            active: this.section.isActive,
            axis: this.section.axisName,
            offset: Number(this.section.normalizedOffset.toFixed(3)),
          },
          selectedPartId: pinned ? partKey(pinned) : null,
          highlightedPartId: pinned ? partKey(pinned) : null,
          isolatedPartIds: this.explicitIsolated ? visiblePartIds : [],
          hiddenPartIds,
          visiblePartIds,
          partCount: this.exploder.parts.length,
        }
      },
    }
  }

  /**
   * Captures a clean transparent PNG of the current 3D model state (without floor grid or background)
   * so Chalk can update the floating attachment card right on the notebook paper.
   */
  captureTransparentSnapshot(): string {
    const prevBg = this.scene.background
    const prevGrid = this.floorGridMesh.visible
    const prevWall = this.workshopWall.visible
    const prevFrame = this.section.frameGroup.visible
    this.scene.background = null
    this.floorGridMesh.visible = false
    this.workshopWall.visible = false
    this.section.frameGroup.visible = false
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.clear()
    this.renderer.render(this.scene, this.camera)

    // Downscale cleanly to a compact 480x560 transparent PNG for tldraw IndexedDB storage
    const targetW = 480
    const targetH = 560
    const off = document.createElement('canvas')
    off.width = targetW
    off.height = targetH
    const ctx = off.getContext('2d')
    let dataUrl = ''
    if (ctx) {
      const cw = this.canvas.width || 1
      const ch = this.canvas.height || 1
      const scale = Math.min(targetW / cw, targetH / ch)
      const dw = cw * scale
      const dh = ch * scale
      ctx.drawImage(this.canvas, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh)
      dataUrl = off.toDataURL('image/png')
    } else {
      dataUrl = this.canvas.toDataURL('image/png')
    }

    this.scene.background = prevBg
    this.floorGridMesh.visible = prevGrid
    this.workshopWall.visible = prevWall
    this.section.frameGroup.visible = prevFrame
    this.renderer.render(this.scene, this.camera)
    return dataUrl
  }

  applyGestureFrame(g: GestureFrame, nowMs: number, dt: number): void {
    const mutating =
      g.action !== 'idle' ||
      g.clutchStarted ||
      g.explodeDelta !== null ||
      g.sectionDragDeltaY !== null
    if (mutating) {
      this.markInteracted(nowMs)
      this.resetting = false
      this.focusAnimating = false
    }

    if (g.clutchStarted) {
      this.inertiaVel = 0
      this.quatHistory = [
        {
          timeMs: nowMs,
          quat: this.targetQuat.clone(),
          angAxis: new THREE.Vector3(0, 1, 0),
          angVel: 0,
        },
      ]
    }

    if (g.rotateDelta && !g.settling) {
      const dx = g.rotateDelta.x
      const dy = g.rotateDelta.y
      const dist = Math.hypot(dx, dy)
      if (dist > 1e-5) {
        const axis = this.tmpVecA
          .set(dy, dx, 0)
          .normalize()
          .applyQuaternion(this.camera.quaternion)
        const angle = ROTATE_GAIN * dist * (1 + SPEED_BOOST * Math.min(g.rotateSpeed, 2.5))
        this.tmpQuat.setFromAxisAngle(axis, angle)
        this.targetQuat.premultiply(this.tmpQuat).normalize()
        this.pivot.quaternion.copy(this.targetQuat)
        this.dirty = true

        const angVel = Math.min(angle / Math.max(dt, 1 / 120), 8.0)
        this.quatHistory.push({
          timeMs: nowMs,
          quat: this.targetQuat.clone(),
          angAxis: axis.clone(),
          angVel,
        })
        while (this.quatHistory.length > 2 && nowMs - this.quatHistory[0].timeMs > HISTORY_MS) {
          this.quatHistory.shift()
        }
      }
    }

    if (g.clutchReleased) {
      const targetTime = nowMs - ROLLBACK_MS
      let chosen: QuatSample | null = null
      for (let i = this.quatHistory.length - 1; i >= 0; i--) {
        if (this.quatHistory[i].timeMs <= targetTime) {
          chosen = this.quatHistory[i]
          break
        }
      }
      if (chosen) {
        this.targetQuat.copy(chosen.quat)
        this.pivot.quaternion.copy(chosen.quat)
        this.dirty = true
        if (chosen.angVel > 0.25) {
          this.inertiaAxis.copy(chosen.angAxis)
          this.inertiaVel = Math.min(chosen.angVel * 0.72, 5.5)
        }
      }
      this.quatHistory = []
    }

    if (g.twoHand) {
      this.inertiaVel = 0
      const nextLog = this.targetScaleLog + Math.log(g.twoHand.scaleFactor)
      this.targetScaleLog = Math.max(
        Math.log(MIN_SCALE),
        Math.min(Math.log(MAX_SCALE), nextLog)
      )

      const panScale = 2.6
      const right = this.tmpVecA.set(1, 0, 0).applyQuaternion(this.camera.quaternion)
      const up = this.tmpVecB.set(0, 1, 0).applyQuaternion(this.camera.quaternion)
      this.targetPos.addScaledVector(right, g.twoHand.panDelta.x * panScale)
      this.targetPos.addScaledVector(up, -g.twoHand.panDelta.y * panScale)
      this.targetPos.x = Math.max(-1.8, Math.min(1.8, this.targetPos.x))
      this.targetPos.y = Math.max(-1.2, Math.min(1.2, this.targetPos.y))

      if (Math.abs(g.twoHand.rollDelta) > 1e-4) {
        const fwd = this.tmpVecA.set(0, 0, -1).applyQuaternion(this.camera.quaternion)
        this.tmpQuat.setFromAxisAngle(fwd, -g.twoHand.rollDelta)
        this.targetQuat.premultiply(this.tmpQuat).normalize()
        this.pivot.quaternion.copy(this.targetQuat)
      }
      this.dirty = true
    }

    if (g.explodeDelta !== null) {
      this.exploder.addDelta(g.explodeDelta)
      this.dirty = true
    }
    if (this.interactionMode === 'SECTION' && g.sectionDragDeltaY !== null) {
      this.section.applyDragDeltaY(g.sectionDragDeltaY)
      this.dirty = true
    }

    if (this.interactionMode === 'INSPECT') {
      if (g.inspectGrabbing) {
        if (!this.grabbedPart && this.hoveredPart) this.grabbedPart = this.hoveredPart
        if (this.grabbedPart && g.inspectGrabDelta) {
          this.dragPartByScreenDelta(
            this.grabbedPart,
            g.inspectGrabDelta.x,
            g.inspectGrabDelta.y
          )
          this.dirty = true
        }
      } else {
        if (this.grabbedPart !== null) {
          this.grabbedPart = null
          this.dirty = true
        }
        if (g.pointer) this.pickPartAt(g.pointer.x, g.pointer.y)
        else if (this.hoveredPart !== null) {
          this.hoveredPart = null
          this.refreshMaterialHighlights()
          this.dirty = true
        }
      }
    }
  }

  private dragPartByScreenDelta(part: AssemblyPart, dx: number, dy: number): void {
    const dist = this.camera.position.distanceTo(this.pivot.position)
    const vFov = THREE.MathUtils.degToRad(this.camera.fov)
    const viewHeight = 2 * Math.tan(vFov / 2) * dist
    const viewWidth = viewHeight * this.camera.aspect

    const right = this.tmpVecA.set(1, 0, 0).applyQuaternion(this.camera.quaternion)
    const up = this.tmpVecB.set(0, 1, 0).applyQuaternion(this.camera.quaternion)
    this.tmpWorldDelta
      .set(0, 0, 0)
      .addScaledVector(right, dx * viewWidth)
      .addScaledVector(up, -dy * viewHeight)
    this.exploder.dragPartWorld(part, this.tmpWorldDelta)
    this.dirty = true
  }

  private pickPartAt(normX: number, normY: number): void {
    if (this.modelContainer.children.length === 0) return
    this.tmpNdc.set(normX * 2 - 1, -(normY * 2 - 1))
    this.raycaster.setFromCamera(this.tmpNdc, this.camera)
    const hits = this.raycaster.intersectObject(this.modelContainer, true)

    let hitPart: AssemblyPart | null = null
    for (const hit of hits) {
      if ((hit.object as THREE.Mesh).isMesh && hit.object.visible) {
        const p = this.exploder.meshToPart.get(hit.object as THREE.Mesh)
        if (p && p.object.visible) {
          hitPart = p
          break
        }
      }
    }

    if (hitPart !== this.hoveredPart) {
      this.hoveredPart = hitPart
      this.refreshMaterialHighlights()
      this.dirty = true
    }
  }

  private refreshMaterialHighlights(): void {
    const pinned =
      this.pinnedPartId !== null
        ? (this.exploder.parts.find((p) => p.id === this.pinnedPartId) ?? null)
        : null
    const focus = this.grabbedPart ?? this.hoveredPart ?? pinned
    const set = focus && this.isolatedPartId === null ? new Set(focus.meshes) : null
    this.materials.applyRenderMode(
      this.styledRecords,
      this.renderMode,
      set,
      this.section.isActive
    )
    this.dirty = true
  }

  getActivePartCallout(): PartCallout | null {
    const pinned =
      this.pinnedPartId !== null
        ? (this.exploder.parts.find((p) => p.id === this.pinnedPartId) ?? null)
        : null
    const part = this.grabbedPart ?? this.hoveredPart ?? pinned
    if (!part || !part.object.visible) return null

    this.tmpBox.makeEmpty()
    for (const m of part.meshes) this.tmpBox.expandByObject(m)
    if (this.tmpBox.isEmpty()) return null
    this.tmpBox.getCenter(this.tmpCenter)
    this.tmpCenter.project(this.camera)
    if (this.tmpCenter.z > 1) return null

    this.tmpCallout.name = part.name
    this.tmpCallout.dimensions = this.formatDims(part.size)
    this.tmpCallout.anchorScreen.x = (this.tmpCenter.x + 1) * 0.5
    this.tmpCallout.anchorScreen.y = (1 - this.tmpCenter.y) * 0.5
    this.tmpCallout.grabbed = this.grabbedPart === part
    return this.tmpCallout
  }

  getPartScreenAnchors(): PartScreenAnchor[] {
    const parts = this.exploder.parts
    if (this.partAnchorsCache.length !== parts.length) {
      while (this.partAnchorsCache.length < parts.length) {
        this.partAnchorsCache.push({ partId: '', x: 0, y: 0, visible: false, depth: 0 })
      }
      this.partAnchorsCache.length = parts.length
    }
    this.camera.updateMatrixWorld()
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const slot = this.partAnchorsCache[i]
      slot.partId = part.manifestPartId ?? part.stableId
      if (!part.object.visible) {
        slot.visible = false
        slot.x = 0
        slot.y = 0
        slot.depth = 1
        continue
      }
      this.tmpBox.makeEmpty()
      for (const m of part.meshes) this.tmpBox.expandByObject(m)
      if (this.tmpBox.isEmpty()) {
        slot.visible = false
        continue
      }
      this.tmpBox.getCenter(this.tmpCenter)
      this.tmpCenter.project(this.camera)
      const sx = (this.tmpCenter.x + 1) * 0.5
      const sy = (1 - this.tmpCenter.y) * 0.5
      slot.x = sx
      slot.y = sy
      slot.depth = this.tmpCenter.z
      slot.visible = this.tmpCenter.z >= -1 && this.tmpCenter.z <= 1 && sx >= 0 && sx <= 1 && sy >= 0 && sy <= 1
    }
    return this.partAnchorsCache
  }

  private updateAdaptiveQuality(dt: number): void {
    if (dt <= 0.002 || dt >= 0.25) return
    const instFps = 1 / dt
    if (instFps < 50) {
      this.lowFpsSeconds += dt
      this.highFpsSeconds = 0
      if (this.lowFpsSeconds >= 2.0) {
        this.lowFpsSeconds = 0
        if (this.qualityTier === 'full') this.applyQualityTier('reduced-dpr')
        else if (this.qualityTier === 'reduced-dpr') this.applyQualityTier('no-edges')
      }
    } else if (instFps >= 56) {
      this.lowFpsSeconds = 0
      if (this.qualityTier !== 'full') {
        this.highFpsSeconds += dt
        if (this.highFpsSeconds >= 4.0) {
          this.highFpsSeconds = 0
          if (this.qualityTier === 'no-edges') this.applyQualityTier('reduced-dpr')
          else if (this.qualityTier === 'reduced-dpr') this.applyQualityTier('full')
        }
      }
    } else {
      this.lowFpsSeconds = 0
      this.highFpsSeconds = 0
    }
  }

  render(nowMs: number, dt: number, activeHands: number): void {
    if (this.contextLost) return
    let needsRender = this.dirty

    if (this.inertiaVel > 0.002 && !this.mouseDragging && !this.resetting) {
      this.tmpQuat.setFromAxisAngle(this.inertiaAxis, this.inertiaVel * dt)
      this.targetQuat.premultiply(this.tmpQuat).normalize()
      this.pivot.quaternion.copy(this.targetQuat)
      this.inertiaVel *= Math.exp(-4.0 * dt)
      needsRender = true
    } else if (this.inertiaVel <= 0.002) {
      this.inertiaVel = 0
    }

    const attractEligible =
      !this.resetting &&
      !this.focusAnimating &&
      !this.mouseDragging &&
      activeHands === 0 &&
      (!this.hasUserInteracted || nowMs - this.lastInteractMs > 30_000)

    if (this.resetting) {
      const a = 1 - Math.exp(-8 * dt)
      this.pivot.quaternion.slerp(this.targetQuat, a)
      needsRender = true
      if (this.pivot.quaternion.angleTo(this.targetQuat) < 0.003) {
        this.pivot.quaternion.copy(this.targetQuat)
        this.resetting = false
      }
    } else if (attractEligible) {
      this.tmpQuat.setFromAxisAngle(this.tmpVecA.set(0, 1, 0), 0.14 * dt)
      this.targetQuat.premultiply(this.tmpQuat).normalize()
      this.pivot.quaternion.copy(this.targetQuat)
      needsRender = true
    }

    const posAlpha = 1 - Math.exp(-14 * dt)
    if (this.pivot.position.distanceToSquared(this.targetPos) > 1e-7) {
      this.pivot.position.lerp(this.targetPos, posAlpha)
      if (this.pivot.position.distanceToSquared(this.targetPos) <= 1e-7) {
        this.pivot.position.copy(this.targetPos)
      }
      needsRender = true
    }

    const desiredScale = Math.exp(this.targetScaleLog)
    if (Math.abs(desiredScale - this.currentScale) > 1e-4) {
      this.currentScale += (desiredScale - this.currentScale) * posAlpha
      if (Math.abs(desiredScale - this.currentScale) <= 1e-4) {
        this.currentScale = desiredScale
      }
      needsRender = true
    }

    if (
      this.focusAnimating &&
      this.pivot.position.distanceToSquared(this.targetPos) <= 1e-7 &&
      Math.abs(desiredScale - this.currentScale) <= 1e-4
    ) {
      this.focusAnimating = false
    }

    if (this.exploder.update(dt)) needsRender = true
    const fittedScale = this.currentScale / (1 + EXPLODE_FIT_GAIN * Math.max(0, this.exploder.factor))
    if (Math.abs(this.pivot.scale.x - fittedScale) > 1e-5) {
      this.pivot.scale.setScalar(fittedScale)
      needsRender = true
    }
    if (this.section.update(dt)) needsRender = true
    if (this.section.isActive) this.materials.syncClipPlane(this.section.plane, true)

    if (this.pendingFrameCaptureResolvers.length > 0) {
      needsRender = true
    }

    if (needsRender) {
      this.updateAdaptiveQuality(dt)
      this.renderer.render(this.scene, this.camera)
      this.dirty = false

      if (this.pendingFrameCaptureResolvers.length > 0) {
        const resolvers = this.pendingFrameCaptureResolvers.splice(0)
        for (const r of resolvers) r(null)
      }
    }
  }

  private bindPointerFallback(): () => void {
    type ActivePointer = {
      x: number
      y: number
      startX: number
      startY: number
      clientX: number
      clientY: number
      type: string
    }
    const activePointers = new Map<number, ActivePointer>()
    let gestureMode: 'none' | 'orbit' | 'pan' | 'grab' | 'pinch' | 'pending-inspect' = 'none'
    let pinchPrev: { dist: number; midX: number; midY: number; angle: number } | null = null
    let pendingPart: AssemblyPart | null = null

    const toNorm = (e: PointerEvent): Vec2 => {
      const r = this.canvas.getBoundingClientRect()
      return {
        x: (e.clientX - r.left) / Math.max(1, r.width),
        y: (e.clientY - r.top) / Math.max(1, r.height),
      }
    }

    const releaseCaptureSafe = (id: number) => {
      try {
        if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id)
      } catch {
        /* ignore capture errors on WebKit */
      }
    }

    const resetAllPointers = () => {
      for (const id of activePointers.keys()) releaseCaptureSafe(id)
      activePointers.clear()
      gestureMode = 'none'
      pinchPrev = null
      pendingPart = null
      this.mouseDragging = false
      this.mousePanning = false
      if (this.mouseGrabbingPart) {
        this.mouseGrabbingPart = false
        this.grabbedPart = null
        this.refreshMaterialHighlights()
      }
    }

    const startPinch = () => {
      const pts = [...activePointers.values()]
      if (pts.length < 2) return
      if (this.mouseGrabbingPart) {
        this.mouseGrabbingPart = false
        this.grabbedPart = null
        this.refreshMaterialHighlights()
      }
      pendingPart = null
      gestureMode = 'pinch'
      this.mouseDragging = true
      this.mousePanning = false
      pinchPrev = {
        dist: Math.max(
          1,
          Math.hypot(pts[0].clientX - pts[1].clientX, pts[0].clientY - pts[1].clientY)
        ),
        midX: (pts[0].x + pts[1].x) * 0.5,
        midY: (pts[0].y + pts[1].y) * 0.5,
        angle: Math.atan2(pts[1].clientY - pts[0].clientY, pts[1].clientX - pts[0].clientX),
      }
    }

    const onDown = (e: PointerEvent) => {
      // Ignore secondary mouse buttons other than right-click pan.
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return
      // Palm rejection: ignore touch events while Apple Pencil is actively manipulating the model.
      if (
        e.pointerType === 'touch' &&
        [...activePointers.values()].some((p) => p.type === 'pen')
      ) {
        return
      }

      try {
        this.canvas.setPointerCapture(e.pointerId)
      } catch {
        /* ignore synthetic or WebKit pointer capture errors */
      }
      this.markInteracted()
      this.resetting = false
      this.focusAnimating = false
      this.inertiaVel = 0

      const pt = toNorm(e)
      activePointers.set(e.pointerId, {
        x: pt.x,
        y: pt.y,
        startX: e.clientX,
        startY: e.clientY,
        clientX: e.clientX,
        clientY: e.clientY,
        type: e.pointerType,
      })

      if (activePointers.size >= 2) {
        startPinch()
        return
      }

      if (this.interactionMode === 'INSPECT' && e.button === 0 && !e.shiftKey) {
        this.pickPartAt(pt.x, pt.y)
        if (this.hoveredPart) {
          if (e.pointerType === 'touch') {
            // On iPad touch: tap selects/pins a part; dragging an already-pinned part pulls it,
            // while dragging an unpinned part orbits so the user is never trapped on full-screen models.
            pendingPart = this.hoveredPart
            gestureMode = 'pending-inspect'
            this.mouseDragging = true
            this.mousePanning = false
            return
          }
          pendingPart = this.hoveredPart
          this.grabbedPart = this.hoveredPart
          this.mouseGrabbingPart = true
          gestureMode = 'grab'
          this.refreshMaterialHighlights()
          return
        }
      }

      this.mouseDragging = true
      this.mousePanning = e.button === 2 || e.shiftKey
      gestureMode = this.mousePanning ? 'pan' : 'orbit'
    }

    const onMove = (e: PointerEvent) => {
      const pt = toNorm(e)
      const tracked = activePointers.get(e.pointerId)
      if (!tracked) {
        if (this.interactionMode === 'INSPECT' && e.pointerType !== 'touch') {
          this.pickPartAt(pt.x, pt.y)
        } else if (this.interactionMode === 'SECTION' && e.altKey) {
          this.section.setNormalizedHeight(pt.y)
          this.dirty = true
        }
        return
      }

      const dx = pt.x - tracked.x
      const dy = pt.y - tracked.y
      tracked.x = pt.x
      tracked.y = pt.y
      tracked.clientX = e.clientX
      tracked.clientY = e.clientY
      this.markInteracted()

      if (gestureMode === 'pinch' && activePointers.size >= 2 && pinchPrev) {
        const pts = [...activePointers.values()]
        const dist = Math.max(
          1,
          Math.hypot(pts[0].clientX - pts[1].clientX, pts[0].clientY - pts[1].clientY)
        )
        const midX = (pts[0].x + pts[1].x) * 0.5
        const midY = (pts[0].y + pts[1].y) * 0.5
        const angle = Math.atan2(pts[1].clientY - pts[0].clientY, pts[1].clientX - pts[0].clientX)

        const scaleRatio = dist / pinchPrev.dist
        if (Number.isFinite(scaleRatio) && scaleRatio > 0.25 && scaleRatio < 4) {
          const nextLog = this.targetScaleLog + Math.log(scaleRatio)
          this.targetScaleLog = Math.max(
            Math.log(MIN_SCALE),
            Math.min(Math.log(MAX_SCALE), nextLog)
          )
        }

        const panDx = midX - pinchPrev.midX
        const panDy = midY - pinchPrev.midY
        const right = this.tmpVecA.set(1, 0, 0).applyQuaternion(this.camera.quaternion)
        const up = this.tmpVecB.set(0, 1, 0).applyQuaternion(this.camera.quaternion)
        this.targetPos.addScaledVector(right, panDx * 2.6)
        this.targetPos.addScaledVector(up, -panDy * 2.6)
        this.targetPos.x = Math.max(-1.8, Math.min(1.8, this.targetPos.x))
        this.targetPos.y = Math.max(-1.2, Math.min(1.2, this.targetPos.y))

        // Two-finger twist / roll for iPad touch parity
        const angleDelta = Math.atan2(
          Math.sin(angle - pinchPrev.angle),
          Math.cos(angle - pinchPrev.angle)
        )
        if (Math.abs(angleDelta) > 1e-4) {
          const fwd = this.tmpVecA.set(0, 0, -1).applyQuaternion(this.camera.quaternion)
          this.tmpQuat.setFromAxisAngle(fwd, -angleDelta)
          this.targetQuat.premultiply(this.tmpQuat).normalize()
          this.pivot.quaternion.copy(this.targetQuat)
        }

        pinchPrev = { dist, midX, midY, angle }
        return
      }

      if (gestureMode === 'pending-inspect' && pendingPart) {
        const movedPx = Math.hypot(e.clientX - tracked.startX, e.clientY - tracked.startY)
        if (movedPx < 10) return
        if (this.pinnedPartId === pendingPart.id) {
          this.grabbedPart = pendingPart
          this.mouseGrabbingPart = true
          gestureMode = 'grab'
          this.refreshMaterialHighlights()
        } else {
          pendingPart = null
          gestureMode = 'orbit'
        }
      }

      if (gestureMode === 'grab' && this.mouseGrabbingPart && this.grabbedPart) {
        this.dragPartByScreenDelta(this.grabbedPart, dx, dy)
        if (this.reassemblyChallengeActive && this.exploder.snapPartIfNearHome(this.grabbedPart)) {
          const snapped = this.grabbedPart
          this.mouseGrabbingPart = false
          this.grabbedPart = null
          gestureMode = 'none'
          this.pinnedPartId = snapped.id
          this.refreshMaterialHighlights()
          const summary = this.getPartSummary(snapped.id)
          if (summary) {
            const status = this.getAssemblyStatus()
            if (status.disassembled.length === 0) this.reassemblyChallengeActive = false
            this.onPartReassembledCb?.(summary, this.getAssemblyStatus())
          }
          return
        }
        this.emitInteraction(`grabbed part ${this.grabbedPart.name}`)
        return
      }

      if (gestureMode === 'pan') {
        const right = this.tmpVecA.set(1, 0, 0).applyQuaternion(this.camera.quaternion)
        const up = this.tmpVecB.set(0, 1, 0).applyQuaternion(this.camera.quaternion)
        this.targetPos.addScaledVector(right, dx * 2.6)
        this.targetPos.addScaledVector(up, -dy * 2.6)
        this.targetPos.x = Math.max(-1.8, Math.min(1.8, this.targetPos.x))
        this.targetPos.y = Math.max(-1.2, Math.min(1.2, this.targetPos.y))
        this.emitInteraction('panned camera')
        return
      }

      if (gestureMode === 'orbit') {
        const dist = Math.hypot(dx, dy)
        if (dist > 1e-5) {
          const axis = this.tmpVecA
            .set(dy, dx, 0)
            .normalize()
            .applyQuaternion(this.camera.quaternion)
          this.tmpQuat.setFromAxisAngle(axis, dist * 4.2)
          this.targetQuat.premultiply(this.tmpQuat).normalize()
          this.pivot.quaternion.copy(this.targetQuat)
          this.emitInteraction('orbited 3D model')
        }
      }
    }

    const onUp = (e: PointerEvent) => {
      const tracked = activePointers.get(e.pointerId)
      releaseCaptureSafe(e.pointerId)
      if (!tracked) return
      activePointers.delete(e.pointerId)

      const movedPx = Math.hypot(e.clientX - tracked.startX, e.clientY - tracked.startY)
      if (
        e.type === 'pointerup' &&
        (gestureMode === 'pending-inspect' || gestureMode === 'grab') &&
        pendingPart &&
        movedPx < 10
      ) {
        if (this.reassemblyChallengeActive && this.exploder.isPartDisassembled(pendingPart.id)) {
          this.reassemblePartById(pendingPart.id)
        } else {
          const nextId = this.pinnedPartId === pendingPart.id ? null : pendingPart.id
          this.setPinnedPart(nextId)
          this.onPartSelectedCb?.(nextId)
        }
      }

      if (activePointers.size >= 2) {
        startPinch()
        return
      }

      if (activePointers.size === 1) {
        // Rebase after lifting one finger from a pinch without jumping into an unintended drag.
        gestureMode = 'none'
        pinchPrev = null
        pendingPart = null
        this.mouseDragging = false
        this.mousePanning = false
        if (this.mouseGrabbingPart) {
          this.mouseGrabbingPart = false
          this.grabbedPart = null
          this.refreshMaterialHighlights()
        }
        return
      }

      resetAllPointers()
    }

    const onCtx = (e: Event) => e.preventDefault()
    const onGesture = (e: Event) => e.preventDefault()

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      this.markInteracted()
      if (this.interactionMode === 'SECTION' && e.shiftKey) {
        this.section.applyDragDeltaY(Math.sign(e.deltaY) * 0.035)
        this.dirty = true
        return
      }
      const delta = -e.deltaY * 0.0012
      this.targetScaleLog = Math.max(
        Math.log(MIN_SCALE),
        Math.min(Math.log(MAX_SCALE), this.targetScaleLog + delta)
      )
      this.emitInteraction('zoomed 3D model')
    }

    this.canvas.addEventListener('pointerdown', onDown)
    this.canvas.addEventListener('pointermove', onMove)
    this.canvas.addEventListener('pointerup', onUp)
    this.canvas.addEventListener('pointercancel', onUp)
    this.canvas.addEventListener('lostpointercapture', onUp)
    this.canvas.addEventListener('contextmenu', onCtx)
    this.canvas.addEventListener('gesturestart', onGesture, { passive: false })
    this.canvas.addEventListener('gesturechange', onGesture, {
      passive: false,
    })
    this.canvas.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('blur', resetAllPointers)

    return () => {
      resetAllPointers()
      this.canvas.removeEventListener('pointerdown', onDown)
      this.canvas.removeEventListener('pointermove', onMove)
      this.canvas.removeEventListener('pointerup', onUp)
      this.canvas.removeEventListener('pointercancel', onUp)
      this.canvas.removeEventListener('lostpointercapture', onUp)
      this.canvas.removeEventListener('contextmenu', onCtx)
      this.canvas.removeEventListener('gesturestart', onGesture)
      this.canvas.removeEventListener('gesturechange', onGesture)
      this.canvas.removeEventListener('wheel', onWheel)
      window.removeEventListener('blur', resetAllPointers)
    }
  }

  private handleResize(): void {
    const measured = measureLayoutSize(this.container)
    this.width = measured.width
    this.height = measured.height
    this.camera.aspect = this.width / this.height
    // Reserve the inspector column while keeping HUD projections in camera coordinates.
    const wide = this.width >= 960
    this.camera.fov = wide ? 22 : this.camera.aspect < 1
      ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(28) / 2) / this.camera.aspect))
      : 28
    this.camera.setViewOffset(this.width, this.height, wide ? 110 : 0, 0, this.width, this.height)
    this.camera.updateProjectionMatrix()
    this.renderer.setPixelRatio(this.effectiveDpr())
    this.renderer.setSize(this.width, this.height, false)
    this.dirty = true
  }

  dispose(): void {
    if (this.pendingFrameCaptureResolvers.length > 0) {
      const resolvers = this.pendingFrameCaptureResolvers.splice(0)
      for (const r of resolvers) r(null)
    }
    this.cleanupPointers()
    this.cleanupContextListeners()
    this.resizeObserver.disconnect()
    this.materials.disposeRecords(this.styledRecords)
    this.materials.dispose()
    this.section.dispose()
    this.floorGridMesh.geometry.dispose()
    this.floorGrid.dispose()
    this.workshopWall.geometry.dispose()
    this.workshopWall.material.dispose()
    this.renderer.dispose()
    try {
      this.renderer.forceContextLoss()
    } catch {
      /* ignore context-loss errors */
    }
    this.canvas.remove()
  }
}

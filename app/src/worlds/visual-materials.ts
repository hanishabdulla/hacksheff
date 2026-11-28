import * as THREE from 'three'

export const MUSEUM_PALETTE = {
  ivoryBackdrop: '#f4efe6',
  limestoneFloor: '#eae1d3',
  plinthStone: '#ddd2c0',
  plinthWalnut: '#4e3e30',
  brassBright: '#cfa152',
  brassMid: '#b5873b',
  brassDark: '#7a5923',
  rodBronze: '#584c40',
  ropeLinen: '#8c7d6b',
  terracotta: '#c2593f',
  teal: '#1f6f78',
  ochre: '#c48a2c',
  cobalt: '#2e5b84',
  plum: '#7a4563',
  ink: '#1f1d1a',
} as const

const NAMED_CERAMIC_COLORS: Record<string, string> = {
  terracotta: MUSEUM_PALETTE.terracotta,
  teal: MUSEUM_PALETTE.teal,
  ochre: MUSEUM_PALETTE.ochre,
  amber: MUSEUM_PALETTE.ochre,
  gold: MUSEUM_PALETTE.brassBright,
  cobalt: MUSEUM_PALETTE.cobalt,
  blue: MUSEUM_PALETTE.cobalt,
  plum: MUSEUM_PALETTE.plum,
  purple: MUSEUM_PALETTE.plum,
  red: MUSEUM_PALETTE.terracotta,
  green: MUSEUM_PALETTE.teal,
  black: '#2a2723',
  ivory: '#e8dfd0',
}

const FALLBACK_CERAMIC_CYCLE = [
  MUSEUM_PALETTE.terracotta,
  MUSEUM_PALETTE.teal,
  MUSEUM_PALETTE.ochre,
  MUSEUM_PALETTE.cobalt,
  MUSEUM_PALETTE.plum,
]

export function normalizeCeramicColor(raw?: string, index = 0): string {
  if (!raw || typeof raw !== 'string') {
    return FALLBACK_CERAMIC_CYCLE[index % FALLBACK_CERAMIC_CYCLE.length]
  }
  const trimmed = raw.trim().toLowerCase()
  if (NAMED_CERAMIC_COLORS[trimmed]) {
    return NAMED_CERAMIC_COLORS[trimmed]
  }
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) {
    return trimmed
  }
  return FALLBACK_CERAMIC_CYCLE[index % FALLBACK_CERAMIC_CYCLE.length]
}

export function detectWebGLSupport(): { supported: boolean; reason?: string } {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { supported: false, reason: 'Browser environment is unavailable.' }
  }
  try {
    const hasInterface =
      typeof window.WebGL2RenderingContext !== 'undefined' ||
      typeof window.WebGLRenderingContext !== 'undefined'
    if (!hasInterface) {
      return {
        supported: false,
        reason: 'This browser does not expose WebGL rendering.',
      }
    }
    const canvas = document.createElement('canvas')
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl')
    if (!gl) {
      return {
        supported: false,
        reason: 'Unable to initialize a WebGL graphics context.',
      }
    }
    const loseExt = (gl as WebGLRenderingContext).getExtension?.('WEBGL_lose_context')
    loseExt?.loseContext()
    return { supported: true }
  } catch (err) {
    return {
      supported: false,
      reason: err instanceof Error ? err.message : 'WebGL initialization failed.',
    }
  }
}

/**
 * Generates an offline procedural museum-gallery PMREM environment map so glazed
 * ceramic bobs and burnished brass collars catch soft skylight highlights without
 * any external HDRI network fetch.
 */
export function createMuseumEnvironmentMap(
  renderer: THREE.WebGLRenderer
): { texture: THREE.Texture; dispose: () => void } | null {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer)
    pmrem.compileEquirectangularShader()

    const envScene = new THREE.Scene()
    envScene.background = new THREE.Color('#efe9de')

    const geometries: THREE.BufferGeometry[] = []
    const materials: THREE.Material[] = []

    const addLightPanel = (
      width: number,
      height: number,
      position: [number, number, number],
      lookAt: [number, number, number],
      color: string,
      intensity: number
    ) => {
      const geo = new THREE.PlaneGeometry(width, height)
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(color).multiplyScalar(intensity),
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.set(position[0], position[1], position[2])
      mesh.lookAt(lookAt[0], lookAt[1], lookAt[2])
      envScene.add(mesh)
      geometries.push(geo)
      materials.push(mat)
    }

    // Overhead warm museum skylight
    addLightPanel(10, 10, [0, 7, 1.5], [0, 0, 0], '#fff8ea', 2.4)
    // Soft front-right gallery fill
    addLightPanel(6, 5, [6, 3, 5], [0, 0, 0], '#fff2df', 1.45)
    // Cool ivory left bounce card for ceramic glaze separation
    addLightPanel(6, 5, [-6, 2.5, 2.5], [0, 0, 0], '#e3eef0', 1.25)
    // Warm floor bounce
    addLightPanel(14, 14, [0, -6, 0], [0, 0, 0], '#d8ccba', 0.7)

    const target = pmrem.fromScene(envScene, 0.045)
    geometries.forEach((g) => g.dispose())
    materials.forEach((m) => m.dispose())
    pmrem.dispose()

    return { texture: target.texture, dispose: () => target.dispose() }
  } catch {
    return null
  }
}

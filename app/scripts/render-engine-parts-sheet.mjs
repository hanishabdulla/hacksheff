import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')

const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url))
const APP_DIR = resolve(SCRIPT_DIR, '..')
const REPO_ROOT = resolve(APP_DIR, '..')
const MODELS_DIR = resolve(APP_DIR, 'public/models')
const THREE_DIR = resolve(APP_DIR, 'node_modules/three')
const OUTPUT_PATH = resolve(REPO_ROOT, 'docs/engine-parts.png')
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
}

function safeResolveUnder(baseDir, relPath) {
  const cleanRel = decodeURIComponent(relPath.split('?')[0]).replace(/^\/+/, '')
  if (cleanRel.includes('\0')) return null
  const segments = cleanRel.split('/').filter(Boolean)
  if (segments.some((s) => s === '.' || s === '..')) return null
  const target = resolve(baseDir, ...segments)
  const prefix = baseDir.endsWith(sep) ? baseDir : baseDir + sep
  if (target !== baseDir && !target.startsWith(prefix)) return null
  return target
}

function buildHtmlPage() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>2-Cylinder Engine — Part Manifest Reference Sheet</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #f5f4ef;
      color: #14171d;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    #sheet {
      width: 1520px;
      padding: 20px 24px 24px;
      background: #f5f4ef;
    }
    .sheet-head {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 12px;
      margin-bottom: 16px;
      border-bottom: 2px solid #181a1f;
    }
    .sheet-title {
      margin: 0 0 4px;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: #111318;
    }
    .sheet-sub {
      margin: 0;
      font-family: ui-monospace, "SF Mono", Menlo, monospace;
      font-size: 11.5px;
      color: #4b5260;
    }
    .sheet-legend {
      display: flex;
      align-items: center;
      gap: 10px;
      font-family: ui-monospace, "SF Mono", Menlo, monospace;
      font-size: 11px;
      white-space: nowrap;
    }
    .legend-pill {
      padding: 4px 8px;
      border-radius: 4px;
      border: 1px solid #181a1f;
      background: #fffefa;
    }
    .legend-pill.is-unverified {
      background: #181a1f;
      color: #ffffff;
      font-weight: 700;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
    }
    .card {
      display: flex;
      flex-direction: column;
      background: #fffefa;
      border: 1px solid #242830;
      border-radius: 6px;
      overflow: hidden;
    }
    .card.is-overview {
      background: #f0eee8;
    }
    .card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 9px;
      border-bottom: 1px solid #d9dce2;
      background: #faf9f5;
      font-family: ui-monospace, "SF Mono", Menlo, monospace;
      font-size: 10px;
    }
    .card-group {
      color: #4d5563;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      font-weight: 600;
    }
    .badge {
      padding: 2px 6px;
      border-radius: 3px;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      line-height: 1.2;
    }
    .badge-unverified {
      background: #14171d;
      color: #ffffff;
      border: 1px solid #14171d;
    }
    .badge-verified {
      background: #ffffff;
      color: #3a404b;
      border: 1px solid #9aa2b1;
    }
    .thumb-wrap {
      width: 100%;
      aspect-ratio: 360 / 230;
      background: #fbfaf6;
      border-bottom: 1px solid #d9dce2;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .thumb-wrap img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    .card-body {
      padding: 8px 10px 10px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .card-name {
      margin: 0;
      font-size: 13.5px;
      font-weight: 700;
      color: #111318;
      line-height: 1.2;
    }
    .card-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-family: ui-monospace, "SF Mono", Menlo, monospace;
      font-size: 10.5px;
      color: #464d59;
    }
    .card-id {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
      color: #20242c;
    }
    .card-nodes {
      font-family: ui-monospace, "SF Mono", Menlo, monospace;
      font-size: 9.5px;
      color: #6b7280;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  </style>
  <script type="importmap">
    {
      "imports": {
        "three": "/three/build/three.module.js",
        "three/addons/": "/three/examples/jsm/"
      }
    }
  </script>
</head>
<body>
  <main id="sheet">
    <header class="sheet-head">
      <div>
        <h1 class="sheet-title">2-CYLINDER ENGINE — PART MANIFEST REFERENCE SHEET</h1>
        <p id="sheet-sub" class="sheet-sub">Loading 2CylinderEngine.glb and manifest...</p>
      </div>
      <div id="sheet-legend" class="sheet-legend"></div>
    </header>
    <section id="grid" class="grid"></section>
  </main>
  <script type="module">
    import * as THREE from 'three'
    import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

    const THUMB_W = 360
    const THUMB_H = 230
    const ISO_DIR = new THREE.Vector3(-1.05, 0.72, -1.12).normalize()

    function countGeometryTriangles(geom) {
      if (geom.index) return Math.round(geom.index.count / 3)
      if (geom.attributes.position) return Math.round(geom.attributes.position.count / 3)
      return 0
    }

    function resolveNodeKey(obj, associations) {
      let cur = obj
      while (cur) {
        const assoc = associations.get(cur)
        if (assoc && typeof assoc.nodes === 'number') {
          return 'node_' + assoc.nodes
        }
        cur = cur.parent
      }
      return null
    }

    function formatNodeSummary(nodeNames) {
      if (nodeNames.length <= 4) return nodeNames.join(', ')
      return nodeNames.slice(0, 3).join(', ') + ' … +' + (nodeNames.length - 3) + ' more'
    }

    function fitOrthoCameraToBox(camera, box, aspect) {
      const center = box.getCenter(new THREE.Vector3())
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      const dist = Math.max(sphere.radius * 4, 400)

      camera.position.copy(center).addScaledVector(ISO_DIR, dist)
      camera.up.set(0, 1, 0)
      camera.lookAt(center)
      camera.updateMatrixWorld(true)

      const invCam = camera.matrixWorldInverse
      const corners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z),
        new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ]

      let minX = Infinity, maxX = -Infinity
      let minY = Infinity, maxY = -Infinity
      for (const c of corners) {
        c.applyMatrix4(invCam)
        if (c.x < minX) minX = c.x
        if (c.x > maxX) maxX = c.x
        if (c.y < minY) minY = c.y
        if (c.y > maxY) maxY = c.y
      }

      const spanW = Math.max(maxX - minX, 24)
      const spanH = Math.max(maxY - minY, 24)
      const pad = 1.28
      let halfH = (spanH * pad) / 2
      let halfW = (spanW * pad) / 2
      if (halfW / halfH > aspect) {
        halfH = halfW / aspect
      } else {
        halfW = halfH * aspect
      }

      camera.left = -halfW
      camera.right = halfW
      camera.top = halfH
      camera.bottom = -halfH
      camera.near = 0.1
      camera.far = dist * 4 + 2000
      camera.updateProjectionMatrix()
    }

    async function run() {
      const manifestResp = await fetch('/models/2cylinder-engine.parts.json')
      if (!manifestResp.ok) throw new Error('Failed to load manifest JSON')
      const manifest = await manifestResp.json()

      const loader = new GLTFLoader()
      const gltf = await loader.loadAsync('/models/2CylinderEngine.glb')
      const root = gltf.scene
      root.updateMatrixWorld(true)

      const canvas = document.createElement('canvas')
      const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        preserveDrawingBuffer: true,
        alpha: false,
      })
      renderer.setPixelRatio(2)
      renderer.setSize(THUMB_W, THUMB_H, false)
      renderer.setClearColor(0xfbfaf6, 1)
      renderer.outputColorSpace = THREE.SRGBColorSpace

      const scene = new THREE.Scene()
      scene.add(new THREE.HemisphereLight(0xffffff, 0x9ca3af, 1.85))
      const key = new THREE.DirectionalLight(0xffffff, 1.95)
      key.position.set(-450, 520, -380)
      scene.add(key)
      const fill = new THREE.DirectionalLight(0xeef2f7, 0.95)
      fill.position.set(420, 180, 480)
      scene.add(fill)
      const rim = new THREE.DirectionalLight(0xffffff, 0.75)
      rim.position.set(120, -400, -320)
      scene.add(rim)
      scene.add(root)

      const activeMat = new THREE.MeshStandardMaterial({
        color: 0xf1efe9,
        metalness: 0.08,
        roughness: 0.56,
        polygonOffset: true,
        polygonOffsetFactor: 1.5,
        polygonOffsetUnits: 1.5,
      })
      const ghostMat = new THREE.MeshStandardMaterial({
        color: 0x6b7280,
        metalness: 0.04,
        roughness: 0.72,
        transparent: true,
        opacity: 0.075,
        depthWrite: false,
      })
      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x181a1f,
        transparent: true,
        opacity: 0.82,
      })

      const edgeGeomCache = new Map()
      const meshesByNodeKey = new Map()
      const allMeshRecords = []
      let totalTris = 0

      root.traverse((obj) => {
        if (!obj.isMesh) return
        const nodeKey = resolveNodeKey(obj, gltf.parser.associations)
        if (!nodeKey) {
          throw new Error('Could not resolve glTF node index for mesh ' + obj.name)
        }
        const tris = countGeometryTriangles(obj.geometry)
        totalTris += tris

        let edgeGeom = edgeGeomCache.get(obj.geometry)
        if (!edgeGeom) {
          edgeGeom = new THREE.EdgesGeometry(obj.geometry, 26)
          edgeGeomCache.set(obj.geometry, edgeGeom)
        }
        const edgeLines = new THREE.LineSegments(edgeGeom, edgeMat)
        obj.add(edgeLines)

        const rec = { mesh: obj, edgeLines, nodeKey, tris }
        allMeshRecords.push(rec)
        if (!meshesByNodeKey.has(nodeKey)) meshesByNodeKey.set(nodeKey, [])
        meshesByNodeKey.get(nodeKey).push(rec)
      })

      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 5000)
      const aspect = THUMB_W / THUMB_H
      const grid = document.getElementById('grid')

      let verifiedCount = 0
      let verifiedNodes = 0
      let unverifiedCount = 0
      let unverifiedNodes = 0

      function renderTile({
        indexLabel,
        groupLabel,
        badgeText,
        badgeClass,
        displayName,
        idText,
        tris,
        nodeCount,
        nodeLabel,
        activeRecs,
        ghostOthers,
        isOverview = false,
      }) {
        const activeSet = new Set(activeRecs)
        const box = new THREE.Box3()
        for (const rec of allMeshRecords) {
          const isActive = activeSet.has(rec)
          rec.mesh.visible = isActive || ghostOthers
          rec.mesh.material = isActive ? activeMat : ghostMat
          rec.mesh.renderOrder = isActive ? 0 : 1
          rec.edgeLines.visible = isActive
          if (isActive) {
            box.expandByObject(rec.mesh)
          }
        }

        fitOrthoCameraToBox(camera, box, aspect)
        renderer.render(scene, camera)
        const dataUrl = canvas.toDataURL('image/png')

        const card = document.createElement('article')
        card.className = 'card' + (isOverview ? ' is-overview' : '')
        card.innerHTML =
          '<div class="card-top">' +
            '<span class="card-group">' + indexLabel + ' · ' + groupLabel + '</span>' +
            '<span class="badge ' + badgeClass + '">' + badgeText + '</span>' +
          '</div>' +
          '<div class="thumb-wrap"><img alt="' + displayName + '" src="' + dataUrl + '" /></div>' +
          '<div class="card-body">' +
            '<h2 class="card-name">' + displayName + '</h2>' +
            '<div class="card-meta">' +
              '<span class="card-id">' + idText + '</span>' +
              '<span>' + tris.toLocaleString() + ' tris · ' + nodeCount + (nodeCount === 1 ? ' node' : ' nodes') + '</span>' +
            '</div>' +
            '<div class="card-nodes">' + nodeLabel + '</div>' +
          '</div>'
        grid.appendChild(card)
      }

      manifest.parts.forEach((part, idx) => {
        const activeRecs = []
        let partTris = 0
        for (const nodeKey of part.nodeNames) {
          const recs = meshesByNodeKey.get(nodeKey)
          if (!recs || recs.length === 0) {
            throw new Error('Manifest part ' + part.id + ' references missing GLB node ' + nodeKey)
          }
          for (const rec of recs) {
            activeRecs.push(rec)
            partTris += rec.tris
          }
        }

        if (part.verified) {
          verifiedCount += 1
          verifiedNodes += part.nodeNames.length
        } else {
          unverifiedCount += 1
          unverifiedNodes += part.nodeNames.length
        }

        renderTile({
          indexLabel: '#' + String(idx + 1).padStart(2, '0'),
          groupLabel: part.group,
          badgeText: part.verified ? 'VERIFIED' : '[UNVERIFIED]',
          badgeClass: part.verified ? 'badge-verified' : 'badge-unverified',
          displayName: part.displayName,
          idText: part.id,
          tris: partTris,
          nodeCount: part.nodeNames.length,
          nodeLabel: formatNodeSummary(part.nodeNames),
          activeRecs,
          ghostOthers: true,
        })
      })

      renderTile({
        indexLabel: 'ALL',
        groupLabel: 'assembly',
        badgeText: 'OVERVIEW',
        badgeClass: 'badge-verified',
        displayName: 'Full Engine Assembly',
        idText: manifest.modelId,
        tris: totalTris,
        nodeCount: meshesByNodeKey.size,
        nodeLabel: 'All 67 mesh nodes across 23 logical parts',
        activeRecs: allMeshRecords,
        ghostOthers: false,
        isOverview: true,
      })

      document.getElementById('sheet-sub').textContent =
        'modelId: ' + manifest.modelId +
        ' · units: ' + manifest.units +
        ' · ' + manifest.parts.length + ' logical parts' +
        ' · ' + meshesByNodeKey.size + ' glTF mesh nodes' +
        ' · ' + totalTris.toLocaleString() + ' triangles'

      document.getElementById('sheet-legend').innerHTML =
        '<span class="legend-pill">VERIFIED: ' + verifiedCount + ' parts (' + verifiedNodes + ' nodes)</span>' +
        '<span class="legend-pill is-unverified">[UNVERIFIED]: ' + unverifiedCount + ' parts (' + unverifiedNodes + ' nodes)</span>'

      window.__RENDER_DONE__ = {
        parts: manifest.parts.length,
        meshNodes: meshesByNodeKey.size,
        totalTris,
        verifiedCount,
        unverifiedCount,
      }
    }

    run().catch((err) => {
      window.__RENDER_ERROR__ = String(err && err.stack ? err.stack : err)
    })
  </script>
</body>
</html>`
}

async function main() {
  mkdirSync(resolve(REPO_ROOT, 'docs'), { recursive: true })

  const html = buildHtmlPage()
  const server = createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    if (reqPath === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }
    if (reqPath === '/' || reqPath === '/index.html') {
      res.writeHead(200, { 'content-type': MIME_TYPES['.html'] })
      res.end(html)
      return
    }

    let filePath = null
    if (reqPath.startsWith('/models/')) {
      filePath = safeResolveUnder(MODELS_DIR, reqPath.slice('/models/'.length))
    } else if (reqPath.startsWith('/three/')) {
      filePath = safeResolveUnder(THREE_DIR, reqPath.slice('/three/'.length))
    }

    if (!filePath || !existsSync(filePath) || statSync(filePath).isDirectory()) {
      console.error('404 for URL:', reqPath)
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }

    const ext = extname(filePath).toLowerCase()
    const contentType = MIME_TYPES[ext] || 'application/octet-stream'
    res.writeHead(200, { 'content-type': contentType })
    res.end(readFileSync(filePath))
  })

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Failed to bind ephemeral HTTP server')
  }
  const baseUrl = `http://127.0.0.1:${address.port}`

  let browser
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || (existsSync(CHROME_PATH) ? CHROME_PATH : undefined),
      args: [
        '--enable-webgl',
        '--use-gl=angle',
        '--use-angle=swiftshader',
      ],
    })
    const context = await browser.newContext({
      viewport: { width: 1560, height: 1200 },
      deviceScaleFactor: 1,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(30000)

    const consoleErrors = []
    page.on('pageerror', (err) => consoleErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    await page.goto(baseUrl, { waitUntil: 'networkidle' })
    await page.waitForFunction(() => Boolean(window.__RENDER_DONE__ || window.__RENDER_ERROR__))

    const renderErr = await page.evaluate(() => window.__RENDER_ERROR__ || null)
    if (renderErr) {
      throw new Error(`Browser render failed: ${renderErr}`)
    }
    if (consoleErrors.length > 0) {
      throw new Error(`Browser console errors: ${consoleErrors.join(' | ')}`)
    }

    const stats = await page.evaluate(() => window.__RENDER_DONE__)
    const sheet = page.locator('#sheet')
    await sheet.screenshot({ path: OUTPUT_PATH, type: 'png' })

    const bytes = statSync(OUTPUT_PATH).size
    if (bytes <= 40 * 1024) {
      throw new Error(`Generated contact sheet is unexpectedly small (${bytes} bytes)`)
    }
    console.log(
      `Rendered ${OUTPUT_PATH} (${(bytes / 1024).toFixed(1)} KB) — ${stats.parts} parts, ${stats.meshNodes} mesh nodes, ${stats.totalTris.toLocaleString()} tris`
    )
  } finally {
    if (browser) await browser.close()
    await new Promise((resolveClose) => server.close(resolveClose))
  }
}

await main()

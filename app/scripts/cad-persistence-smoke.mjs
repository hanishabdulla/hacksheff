import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const parametricBase = process.env.PARAMETRIC_BASE === '1'
const output = resolve(`artifacts/stabilisation/cad-persistence${parametricBase ? '-parametric' : ''}`)
mkdirSync(output, { recursive: true })
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader'],
})
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
page.setDefaultTimeout(30000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const result = { cloud: 'No AI or paid APIs invoked', offlineReload: false, cspViolations: [] }
page.on('console', message => { if (/Content Security Policy|Refused to.*(?:script|worker|Wasm|WebAssembly)|violates.*(?:policy|directive)/i.test(message.text())) result.cspViolations.push(message.text().slice(0,1000)) })
async function editor() {
  await page.waitForFunction(() => {
    let f = document.querySelector('.tl-container')
    if (!f) return false
    f = f[Object.keys(f).find((k) => k.startsWith('__reactFiber'))]
    for (; f; f = f.return) {
      for (const v of [
        f.memoizedProps?.editor,
        f.memoizedProps?.value,
        f.memoizedProps?.value?.editor,
      ])
        if (v?.getCurrentPageShapes) {
          window.persistenceEditor = v
          return true
        }
    }
    return false
  })
}
async function viewer() {
  return page.evaluate(() => {
    let f = document.querySelector('.pearce-panel')
    f = f[Object.keys(f).find((k) => k.startsWith('__reactFiber'))]
    for (; f; f = f.return) {
      for (let h = f.memoizedState; h; h = h.next) {
        const v = h.memoizedState?.current
        if (v?.captureAssemblyState) {
          window.persistenceViewer = v
          return v.captureAssemblyState()
        }
      }
    }
    throw Error('Mounted CAD viewer not found')
  })
}
async function state() {
  await viewer()
  return page.evaluate(() => window.persistenceViewer.captureAssemblyState())
}
async function open() {
  const title = await page.evaluate(
    (id) => window.persistenceEditor.getShape(id).props.title,
    result.attachmentId
  )
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  const card = page
    .locator('.notebook-attachment')
    .filter({ has: page.getByRole('button', { name: 'Open ' + title, exact: true }) })
  await card.hover()
  await page.getByRole('button', { name: 'Open ' + title, exact: true }).click()
  await page.locator('.pearce-gl-canvas').waitFor()
  await page.locator('.pearce-loading-scrim').waitFor({ state: 'hidden' })
  await viewer()
}
async function close() {
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
}
async function image(index) {
  return page.evaluate((i) => {
    const c = document.createElement('canvas')
    c.width = c.height = 240
    const x = c.getContext('2d')
    x.fillStyle = 'white'
    x.fillRect(0, 0, 240, 240)
    x.fillStyle = 'black'
    x.beginPath()
    x.arc(120, 120, 75 + i * 5, 0, Math.PI * 2)
    x.fill()
    x.fillStyle = 'white'
    x.beginPath()
    x.arc(120, 120, 18 + i * 5, 0, Math.PI * 2)
    x.fill()
    return c.toDataURL('image/png').split(',')[1]
  }, index)
}
async function upload(index, destination) {
  const bytes = Buffer.from(await image(index), 'base64')
  await page.getByRole('button', { name: 'Insert image', exact: true }).click()
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: `flange-${index}.png`, mimeType: 'image/png', buffer: bytes })
  await page.getByRole('dialog', { name: 'Insert image', exact: true }).waitFor()
  if (destination) {
    const select = page.getByRole('combobox', { name: 'Destination attachment' })
    if (result.scientificId)
      assert.equal(await select.locator(`option[value="${result.scientificId}"]`).count(), 0)
    await select.selectOption(destination)
    await page.getByRole('button', { name: 'Add image', exact: true }).click()
  } else
    await page.getByRole('button', { name: /Create model attachment/ }).click()
  await page
    .getByRole('dialog', { name: 'Insert image', exact: true })
    .waitFor({ state: 'hidden' })
}
const closeEnough = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`)
function verify(saved, current) {
  assert.equal(current.parts.length, saved.parts.length)
  for (const part of saved.parts) {
    const p = current.parts.find((p) => p.id === part.id)
    assert.ok(p, part.id)
    assert.equal(p.visible, part.visible)
    assert.equal(p.removed, part.removed)
    for (const k of ['position', 'rotation', 'scale', 'pullTarget'])
      part[k].forEach((v, i) => closeEnough(v, p[k][i]))
  }
  assert.equal(current.renderMode, saved.renderMode)
  assert.equal(current.interactionMode, saved.interactionMode)
  closeEnough(current.section.target, saved.section.target)
  closeEnough(current.explode.target, saved.explode.target)
}
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5173/', {
    waitUntil: 'networkidle',
  })
  await page.getByRole('button', { name: 'Start with a blank page', exact: true }).click()
  await editor()
  if (process.env.EXPECT_OFFLINE_RELOAD === '1') await page.waitForFunction(() => window.__chalkOfflineReady === true, undefined, { timeout: 60000 })
  // A real scientific attachment must never be offered or accepted as a CAD destination.
  await page.getByRole('button', { name: 'Notebook library', exact: true }).click()
  await page.getByRole('button', { name: /Reference pendulum.*local/ }).click()
  await page.locator('.notebook-attachment>img').waitFor()
  result.scientificId = await page.evaluate(
    () =>
      window.persistenceEditor.getCurrentPageShapes().find((s) => s.type === 'attachment').id
  )
  await upload(1)
  result.attachmentId = await page.evaluate(
    () =>
      window.persistenceEditor
        .getCurrentPageShapes()
        .find((s) => s.type === 'attachment' && s.props.mode === 'inspection').id
  )
  await upload(2, result.attachmentId)
  await upload(3, result.attachmentId)
  if (parametricBase) {
    // Exercise the new-main parametric hydration path with the existing saved-state/addition gates.
    await page.evaluate((id) => {
      const editor = window.persistenceEditor
      const shape = editor.getShape(id)
      const entries = JSON.parse(shape.props.assets)
      entries[0] = {
        ...entries[0], kind: 'parametric', specSource: 'vector', assetsRevision: 1,
        parametricSpec: {
          version: 1, title: 'Red sphere',
          parts: [{ id: 'sphere', name: 'Sphere', kind: 'sphere', appearance: 'red', position: [0, 0, 0], radius: 0.3 }],
        },
      }
      editor.updateShape({ id, type: 'attachment', props: { assets: JSON.stringify(entries) } })
    }, result.attachmentId)
    result.parametricBase = true
  }
  console.log('[cad-persistence] Three local image components saved')
  await open()
  assert.equal((await state()).parts.length, 3)
  await page.getByRole('button', { name: 'Inspect', exact: true }).click()
  if (!await page.locator('.pearce-part-row').count()) await page.getByRole('button', { name: /^Parts \(/ }).click()
  for (let i = 0; i < 3; i++) {
    await page.locator('.pearce-part-row').nth(i).click()
    await page.getByRole('button', { name: ['RX', 'RY', 'RZ'][i], exact: true }).click()
    await page.getByRole('button', { name: i === 2 ? '−' : '+', exact: true }).click()
  }
  // Pull an actual solid through pointer events. Find a visible hit rather than assuming
  // the first contour's sample point remains exposed for every supported base geometry.
  const point = await page.evaluate(async () => {
    const v = window.persistenceViewer
    const r = v.canvas.getBoundingClientRect()
    v.modelContainer.updateMatrixWorld(true)
    for (const p of v.exploder.parts) {
      p.meshes[0].geometry.computeBoundingBox()
      const box = p.meshes[0].geometry.boundingBox.clone().setFromObject(p.object)
      for (const dx of [0.25, -0.25, 0, 0.4, -0.4]) {
        const q = box.getCenter(p.size.clone())
        q.x += box.getSize(p.size.clone()).x * dx
        q.project(v.camera)
        const x = r.x + ((q.x + 1) * r.width) / 2
        const y = r.y + ((1 - q.y) * r.height) / 2
        if (document.elementFromPoint(x, y) !== v.canvas) continue
        v.pickPartAt((x - r.x) / r.width, (y - r.y) / r.height)
        if (v.hoveredPart) return { x, y }
      }
    }
    throw new Error('No unobscured solid available for the pointer drag check')
  })
  const beforePull = await state()
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 45, point.y - 30, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  const pulled = await state()
  result.pointerChangedPart = pulled.parts.some((p, i) =>
    p.pullTarget.some((n, j) => Math.abs(n - beforePull.parts[i].pullTarget[j]) > 0.001)
  )
  assert.ok(result.pointerChangedPart, 'Canvas part drag should change a local pull offset')
  await page.locator('.pearce-part-row').nth(2).getByRole('button', { name: /Hide/ }).click()
  await page.getByRole('button', { name: 'Explode', exact: true }).click()
  await page.getByRole('button', { name: 'Section', exact: true }).click()
  await page.getByRole('slider', { name: 'Section cut height', exact: true }).fill('.34')
  await page.getByRole('button', { name: 'Blueprint', exact: true }).click()
  await page.waitForTimeout(500)
  const oldPreview = await page.evaluate(
    (id) => window.persistenceEditor.getShape(id).props.preview,
    result.attachmentId
  )
  await page.getByRole('button', { name: 'Save view', exact: true }).click()
  const saved = await page.evaluate(
    (id) => window.persistenceEditor.getShape(id).meta.chalkCadState,
    result.attachmentId
  )
  assert.ok(saved)
  if (parametricBase) {
    assert.ok(await page.evaluate((id) =>
      JSON.parse(window.persistenceEditor.getShape(id).props.assets)[0].assetsRevision > 1,
    result.attachmentId), 'Saving a manual parametric view must invalidate pending AI refinement')
  }
  result.saved = saved
  assert.notEqual(
    await page.evaluate(
      (id) => window.persistenceEditor.getShape(id).props.preview,
      result.attachmentId
    ),
    oldPreview,
    'Save view updates the notebook preview'
  )
  await page.screenshot({ path: resolve(output, 'saved-three-components.png') })
  await close()
  console.log('[cad-persistence] Transform/view snapshot saved')
  await context.setOffline(true)
  await open()
  verify(saved, await state())
  result.offlineReopen = true
  await close()
  // New component appended after a saved snapshot must survive and leave prior edits alone.
  await upload(4, result.attachmentId)
  await open()
  const added = await state()
  assert.equal(added.parts.length, 4)
  verify(saved, {
    ...added,
    parts: added.parts.filter((p) => saved.parts.some((s) => s.id === p.id)),
  })
  await page.getByRole('button', { name: 'Save view', exact: true }).click()
  result.withAddition = await page.evaluate(
    (id) => window.persistenceEditor.getShape(id).meta.chalkCadState,
    result.attachmentId
  )
  await close()
  const canReloadOffline = await page.evaluate(() => !!navigator.serviceWorker?.controller)
  if (!canReloadOffline) {
    assert.notEqual(
      process.env.EXPECT_OFFLINE_RELOAD,
      '1',
      'Production service worker must control the page'
    )
    await context.setOffline(false)
  }
  await page.waitForTimeout(1400)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await editor()
  await open()
  verify(result.withAddition, await state())
  result.offlineReload = canReloadOffline
  result.reloaded = true
  await page.screenshot({ path: resolve(output, 'reloaded-components.png') })
  for (const [width,height,name] of [[1440,1000,'desktop'],[820,1180,'portrait'],[1180,820,'landscape']]) {
    await page.setViewportSize({width,height}); await page.waitForTimeout(400)
    await page.screenshot({path:resolve(output,`cad-${name}.png`)})
  }
  // Existing portrait interaction can zoom a deliberately pulled/exploded assembly to fit.
  await page.setViewportSize({width:820,height:1180})
  await page.getByRole('button',{name:/^Parts \(/}).click()
  const viewport = await page.locator('.pearce-gl-canvas').boundingBox()
  await page.mouse.move(viewport.x+viewport.width*.3,viewport.y+viewport.height*.5)
  await page.mouse.wheel(0,500); await page.waitForTimeout(600)
  await page.screenshot({path:resolve(output,'cad-portrait-zoomed.png')})
  await page.setViewportSize({width:1440,height:1000})
  await page.getByRole('button',{name:'Inspect',exact:true}).click()
  if (!await page.locator('.pearce-part-row').count()) await page.getByRole('button',{name:/^Parts \(/}).click()
  await page.locator('.pearce-part-row').last().click()
  await page.getByRole('button',{name:'Del',exact:true}).click()
  assert.equal(await page.locator('.pearce-part-row').count(),3)
  await page.getByRole('button',{name:'Save view',exact:true}).click()
  const removed = await page.evaluate(id => window.persistenceEditor.getShape(id).meta.chalkCadState,result.attachmentId)
  assert.equal(removed.parts.filter(p=>p.removed).length,1)
  await close(); await open(); verify(removed,await state())
  result.removalPersisted = true
  await close()
  await context.setOffline(false)
  // Programmatic boundary rejects even when the caller bypasses the filtered selector.
  if (await page.locator('script[src="/@vite/client"]').count()) result.rejectedScientific = await page.evaluate(async (id) => {
    const { appendCadAssetRequest } = await import('/src/notebook/attachments.ts')
    const before = window.persistenceEditor.getShape(id).props.assets
    try {
      await appendCadAssetRequest(window.persistenceEditor, id, {
        version: 1,
        kind: 'diagram2d',
        destination: id,
        assets: [],
        status: 'ready',
      })
      return false
    } catch (e) {
      return (
        window.persistenceEditor.getShape(id).props.assets === before &&
        /Scientific simulations/.test(e.message)
      )
    }
  }, result.scientificId)
  if (await page.locator('script[src="/@vite/client"]').count()) assert.ok(result.rejectedScientific)
  else result.directBoundaryCoverage = 'Production boundary covered by unit test; filtered selector exercised above'
  const previousAssets = await page.evaluate(id => window.persistenceEditor.getShape(id).props.assets, result.attachmentId)
  const blank = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 240; const x = c.getContext('2d'); x.fillStyle = 'white'; x.fillRect(0,0,240,240); return c.toDataURL('image/png').split(',')[1] })
  await page.getByRole('button',{name:'Insert image',exact:true}).click()
  await page.locator('input[type=file]').first().setInputFiles({name:'empty-invalid-component.png',mimeType:'image/png',buffer:Buffer.from(blank,'base64')})
  await page.getByRole('combobox',{name:'Destination attachment'}).selectOption(result.attachmentId)
  await page.getByRole('button',{name:'Add image',exact:true}).click()
  await page.getByRole('dialog',{name:'Insert image',exact:true}).getByRole('alert').waitFor()
  assert.equal(await page.evaluate(id => window.persistenceEditor.getShape(id).props.assets, result.attachmentId),previousAssets)
  result.invalidImageRejected = true
  await page.getByRole('button',{name:'Close image upload',exact:true}).click()
  // Exercise real STEP/IGES OCCT worker/WASM and GLB under production CSP, then reuse offline.
  result.cadFormats = []
  let currentTitle = 'flange-1'
  for (const [catalogId,format,title,expectedParts] of [
    ['mechanical-assembly-step','STEP','Mechanical assembly',4],
    ['ball-bearing-iges','IGES','Ball bearing',1],
    ['gearbox-assy','GLB','Gearbox assembly',5],
  ]) {
    await context.setOffline(false)
    if (format === 'GLB') await page.setViewportSize({width:840,height:620})
    await open(currentTitle)
    await page.getByRole('combobox',{name:'Choose bundled CAD assembly'}).selectOption(catalogId)
    await page.waitForFunction(expected=>document.querySelector('.pearce-format-pill')?.textContent===expected, format, {timeout:60000})
    await page.locator('.pearce-loading-scrim').waitFor({state:'hidden'})
    const loaded = await state()
    assert.equal(loaded.parts.length,expectedParts)
    const record = {format,parts:loaded.parts.length,metadata:await page.locator('.pearce-meta').innerText()}
    await page.getByRole('button',{name:'Save view',exact:true}).click()
    await close(); await context.setOffline(true); await open(title)
    assert.equal((await state()).parts.length,expectedParts)
    assert.equal(await page.locator('.pearce-format-pill').innerText(),format)
    record.offlineReopen = true
    result.cadFormats.push(record)
    writeFileSync(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
    // Desktop/tablet screenshots above cover presentation; avoid a redundant large-GLB SwiftShader compositor capture.
    if (format !== 'GLB') await page.screenshot({path:resolve(output,`${format.toLowerCase()}-offline.png`),timeout:60000})
    await close()
    currentTitle = title
  }
  // A disconnected reload recreates the OCCT worker from cached JS/WASM rather than its live module.
  await page.reload({waitUntil:'domcontentloaded'}); await editor(); await open(currentTitle)
  await page.getByRole('combobox',{name:'Choose bundled CAD assembly'}).selectOption('mechanical-assembly-step')
  await page.waitForFunction(()=>document.querySelector('.pearce-format-pill')?.textContent==='STEP', undefined, {timeout:60000})
  await page.locator('.pearce-loading-scrim').waitFor({state:'hidden'})
  assert.equal((await state()).parts.length,4)
  result.occtWorkerAfterOfflineReload = true
  await page.screenshot({path:resolve(output,'occt-worker-disconnected-reload.png'),timeout:60000})
  await close()
  assert.deepEqual(result.cspViolations, [])
  assert.deepEqual(errors, [])
  result.errors = errors
  writeFileSync(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
  console.log(
    '[cad-persistence] Three transformed components, canvas pull, hidden part, render/section/explode, updated preview, offline reopen/addition, reload and scientific destination refusal passed. Offline reload:',
    result.offlineReload
  )
} catch (error) {
  result.error = error.message
  result.errors = errors
  writeFileSync(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
  await page.screenshot({ path: resolve(output, 'failure.png') })
  throw error
} finally {
  await browser.close()
}

import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Replay a prior real provider output. No provider mock, new inference or generation request.
const base = process.env.CHALK_URL || 'http://localhost:4186'
const sourceFile = resolve(
  process.env.SOURCE_FILE || 'artifacts/stabilisation/live/tutor-05/tutor-responses.json'
)
const sourceBytes = readFileSync(sourceFile)
const responses = JSON.parse(sourceBytes.toString('utf8'))
const raw = responses.at(-1)?.parts?.find((part) => typeof part.text === 'string')?.text
assert.equal(typeof raw, 'string')
const descriptor = JSON.parse(raw)
assert.equal(descriptor.kind, 'illustration')
assert.ok(Array.isArray(descriptor.elements) && descriptor.elements.length > 0)
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const output = resolve('artifacts/stabilisation/widget-real-output')
mkdirSync(output, { recursive: true })
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
})
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
page.setDefaultTimeout(20000)
const errors = [],
  widgetResourceRequests = [],
  cloudRequests = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('request', (request) => {
  if (request.method() === 'POST' && /\/api\/(gemini|tts)(?:$|\?)/.test(request.url()))
    cloudRequests.push(request.url())
  try {
    if (request.frame().parentFrame())
      widgetResourceRequests.push({ url: request.url(), type: request.resourceType() })
  } catch {}
})
try {
  await page.goto(base, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Open sample notebook', exact: true }).click()
  await page.waitForFunction(() => {
    let fiber = document.querySelector('.tl-container')
    if (!fiber) return false
    fiber = fiber[Object.keys(fiber).find((key) => key.startsWith('__reactFiber'))]
    for (; fiber; fiber = fiber.return)
      for (const value of [
        fiber.memoizedProps?.editor,
        fiber.memoizedProps?.value,
        fiber.memoizedProps?.value?.editor,
      ])
        if (value?.getCurrentPageShapes) {
          window.realOutputEditor = value
          return true
        }
    return false
  })
  await page.evaluate(
    ({ raw, title }) => {
      const editor = window.realOutputEditor
      editor.deleteShapes([...editor.getCurrentPageShapeIds()])
      editor.setCurrentTool('select')
      editor.createShape({
        id: 'shape:real-illustration-replay',
        type: 'widget',
        x: 100,
        y: 160,
        meta: { ai: true, source: 'replayed-real-output' },
        props: { w: 720, h: 520, title, html: raw, imageUrl: '', status: 'ready', errorText: '' },
      })
    },
    { raw, title: descriptor.title }
  )
  const iframe = page
    .locator('.tl-canvas iframe[data-chalk-widget="shape:real-illustration-replay"]')
    .filter({ visible: true })
    .first()
  const frame = await (await iframe.elementHandle()).contentFrame()
  await frame
    .getByText('Technical illustration · generated primitives, not a dimensional CAD model', {
      exact: true,
    })
    .waitFor()
  await frame.waitForFunction(
    () => {
      const canvas = document.querySelector('canvas'),
        context = canvas?.getContext('2d')
      if (!context || !canvas.width || !canvas.height) return false
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
      let ink = 0
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i + 3] > 200 && pixels[i] < 180 && pixels[i + 1] < 180 && pixels[i + 2] < 180)
          ink++
      return ink > 100
    },
    undefined,
    { polling: 100 }
  )
  const painted = await frame.evaluate(() => {
    const canvas = document.querySelector('canvas'),
      pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let inkPixels = 0
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i + 3] > 200 && pixels[i] < 180 && pixels[i + 1] < 180 && pixels[i + 2] < 180)
        inkPixels++
    return {
      inkPixels,
      width: canvas.width,
      height: canvas.height,
      hud: document.querySelector('output').textContent,
      descriptor: JSON.parse(document.getElementById('widget-data').textContent),
      png: canvas.toDataURL('image/png'),
    }
  })
  assert.deepEqual(
    painted.descriptor,
    descriptor,
    'the rendered data must exactly match the saved real output'
  )
  assert.ok(painted.inkPixels > 100)
  assert.equal(
    await page.evaluate(
      () => window.realOutputEditor.getShape('shape:real-illustration-replay').props.html
    ),
    raw
  )
  assert.deepEqual(widgetResourceRequests, [])
  assert.deepEqual(cloudRequests, [])
  assert.deepEqual(errors, [])
  const figurePath = resolve(output, 'real-technical-illustration-canvas.png')
  const screenshotPath = resolve(output, 'real-technical-illustration-painted.png')
  writeFileSync(figurePath, Buffer.from(painted.png.split(',')[1], 'base64'))
  await page.screenshot({ path: screenshotPath })
  const { png: _png, descriptor: _descriptor, ...pixels } = painted
  const result = {
    mode: 'exact replay of prior real Gemini output; no new generation and no provider mocks',
    base,
    sourceFile,
    sourceFileSHA256: sha256(sourceBytes),
    rawDescriptorSHA256: sha256(raw),
    responseIndex: responses.length - 1,
    kind: descriptor.kind,
    title: descriptor.title,
    primitiveCount: descriptor.elements.length,
    descriptorPreservedExactly: true,
    ...pixels,
    widgetResourceRequests,
    cloudRequests,
    errors,
    figurePath,
    screenshotPath,
  }
  writeFileSync(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {})
  writeFileSync(
    resolve(output, 'failure.json'),
    JSON.stringify(
      {
        error: String(error),
        sourceFile,
        sourceFileSHA256: sha256(sourceBytes),
        errors,
        cloudRequests,
        widgetResourceRequests,
      },
      null,
      2
    )
  )
  throw error
} finally {
  await context.close()
  await browser.close()
}

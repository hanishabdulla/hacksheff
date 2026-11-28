// Optional real service check. Supply GEMINI_KEY_FILE; never stores credentials in the project.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { interpretDiagram } from '../src/worlds/interpretation'
import { createSimulationRuntime } from '../src/simulation/runtime'
const key = readFileSync(process.env.GEMINI_KEY_FILE!, 'utf8').trim()
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.CHROME_PATH ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
})
const page = await browser.newPage({ viewport: { width: 720, height: 540 } })
mkdirSync('artifacts/live', { recursive: true })
try {
  for (const family of (process.env.LIVE_FAMILIES || 'pendulum,gears').split(
    ',',
  )) {
    const svg =
      family === 'pendulum'
        ? `<path d="M240 70h200 M340 70 L430 370" stroke="#111" stroke-width="5" fill="none"/><circle cx="430" cy="370" r="30" fill="#d93030"/><text x="240" y="210">L = 1.5 m</text><text x="470" y="380">m = 1 kg</text>`
        : `<circle cx="220" cy="270" r="80"/><circle cx="460" cy="270" r="160"/><text x="120" y="140">20 teeth</text><text x="400" y="70">40 teeth</text><text x="100" y="400">input 60 rpm</text><text x="160" y="500">External meshing gears</text>`
    await page.setContent(
      `<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="720" height="540" style="background:white;font:24px sans-serif"><g fill="none" stroke="#111" stroke-width="4">${svg}</g></svg></body>`,
    )
    // Text fill is explicit so handwritten/typed labels appear in the actual PNG.
    await page.evaluate(() =>
      document.querySelectorAll('text').forEach((t) => {
        t.setAttribute('fill', '#111')
        t.setAttribute('stroke', 'none')
      }),
    )
    const image = await page.screenshot()
    writeFileSync(`artifacts/live/${family}-source.png`, image)
    let raw = ''
    const baseFetch = globalThis.fetch
    globalThis.fetch = async (...args) => {
      const response = await baseFetch(...args)
      const json = (await response.clone().json()) as any
      if (!response.ok)
        console.log(
          JSON.stringify({
            status: response.status,
            error: String(json.error?.message || '')
              .replaceAll(key, '[redacted]')
              .slice(0, 1500),
          }),
        )
      raw =
        json.candidates?.[0]?.content?.parts
          ?.map((p: any) => p.text || '')
          .join('') || ''
      return response
    }
    try {
      const result = await interpretDiagram({
        apiKey: key,
        model: 'gemini-flash-latest',
        prompt: `Simulate this ${family} diagram. Preserve colors and labelled quantities.`,
        selection: {
          shapeIds: ['shape:live-crop'],
          bounds: { x: 0, y: 0, w: 720, h: 540 },
          imageDataUrl: `data:image/png;base64,${image.toString('base64')}`,
        },
      })
      writeFileSync(
        `artifacts/live/${family}-result.json`,
        JSON.stringify(result, null, 2),
      )
      if (!result.scene || result.scene.version !== 2)
        throw new Error(`${family}: recognition returned ${result.intent}`)
      if (result.scene.family !== family)
        throw new Error('Wrong recognized family')
      const runtime = createSimulationRuntime(result.scene)
      runtime.step(0.5)
      console.log(
        JSON.stringify({
          family,
          intent: result.intent,
          version: result.scene.version,
          objects: result.scene.objects.length,
          controls: result.scene.parameters.map((p) => p.property),
          finite: Object.values(runtime.snapshot().measurements).every(
            Number.isFinite,
          ),
        }),
      )
    } catch (error) {
      if (raw) writeFileSync(`artifacts/live/${family}-raw.json`, raw)
      throw error
    } finally {
      globalThis.fetch = baseFetch
    }
  }
} finally {
  await browser.close()
}

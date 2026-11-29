import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  headless: true,
  args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
page.setDefaultTimeout(25_000)
const baseURL = process.env.BASE_URL || 'http://localhost:4173'
const telemetry = '**/api/telemetry/batch'
const errors = []
page.on('pageerror', error => errors.push(error.message))
const library = page.getByRole('button', { name: 'Notebook library' })
const lab = page.getByRole('dialog', { name: 'Class Lab' })
const localPoints = lab.locator('[data-run-source="this device"]')
const closeSimulation = page.getByRole('button', { name: 'Close 3D panel' })
async function openLab() {
  await library.click()
  await page.getByRole('button', { name: 'Class Lab', exact: true }).click()
  await lab.getByRole('heading', { name: 'Period vs. length' }).waitFor()
}
async function openSimulation() {
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page.getByRole('button', { name: /Open Reference pendulum/i }).click()
  await page.locator('.world-panel canvas').waitFor()
}
try {
  await page.goto(baseURL)
  await openLab()
  assert.ok(await lab.locator('[data-run-source="simulated class"]').count() >= 30)
  await lab.getByRole('button', { name: 'Close Class Lab' }).click()

  await page.getByRole('button', { name: 'Start with a blank page' }).click()
  await library.click()
  await page.getByRole('button', { name: 'Reference pendulum · local' }).click()
  await openSimulation()
  const time = page.locator('.world-panel .workshop-time')
  await time.waitFor()
  await page.waitForFunction(() => parseFloat(document.querySelector('.workshop-time')?.textContent) >= 8)
  await closeSimulation.click()

  await openLab()
  await localPoints.first().waitFor()
  const count = await localPoints.count()
  await lab.getByRole('button', { name: 'Close Class Lab' }).click()
  console.log('Live pendulum appears in Class Lab.')

  await page.route(telemetry, route => route.abort())
  await openSimulation()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await page.getByText('0.0 s', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await page.waitForFunction(() => parseFloat(document.querySelector('.workshop-time')?.textContent) >= 8)
  await closeSimulation.click()
  const chip = page.locator('.lab-status')
  await page.getByText(/Offline · [1-9]\d* samples queued/).waitFor()
  console.log(await chip.textContent())
  await page.unroute(telemetry)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.getByText(/Synced \d+s ago/).waitFor()

  await openLab()
  await localPoints.nth(count).waitFor()
  console.log('Queued run synced and added a new point.')
  await lab.getByRole('button', { name: 'Close Class Lab' }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('checkbox', { name: 'Share anonymous lab data with my class' }).uncheck()
  await page.getByRole('button', { name: 'Close settings' }).click()
  assert.equal(await chip.textContent(), 'Lab sharing off')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}

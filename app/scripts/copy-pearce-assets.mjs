import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const mpSrc = resolve('node_modules/@mediapipe/tasks-vision/wasm')
const mpDest = resolve('public/mediapipe/wasm')
if (existsSync(mpSrc)) {
  mkdirSync(mpDest, { recursive: true })
  cpSync(mpSrc, mpDest, { recursive: true })
}

const occtSrc = resolve('node_modules/occt-import-js/dist')
const occtDest = resolve('public/occt')
if (existsSync(occtSrc)) {
  mkdirSync(occtDest, { recursive: true })
  for (const file of ['occt-import-js.js', 'occt-import-js.wasm']) {
    const from = resolve(occtSrc, file)
    if (existsSync(from)) copyFileSync(from, resolve(occtDest, file))
  }
}

// Version-matched notebook assets; strict CSP/offline must not depend on a CDN.
const notebookAssets = resolve('node_modules/@tldraw/assets')
for (const folder of ['fonts', 'icons', 'translations', 'embed-icons']) {
  const from = resolve(notebookAssets, folder)
  if (existsSync(from)) cpSync(from, resolve('public/tldraw', folder), { recursive: true })
}
if (existsSync(resolve(notebookAssets, 'LICENSE.md'))) copyFileSync(resolve(notebookAssets, 'LICENSE.md'), resolve('public/tldraw/LICENSE.md'))

if (existsSync(notebookAssets)) {
  const files = readdirSync(resolve(notebookAssets, 'fonts')).filter(name => name.endsWith('.woff2')).map(name => '/tldraw/fonts/' + name)
  files.push('/tldraw/icons/icon/0_merged.svg', '/tldraw/translations/en.json')
  const embeds = resolve(notebookAssets, 'embed-icons')
  if (existsSync(embeds)) files.push(...readdirSync(embeds).filter(name => name.endsWith('.png')).map(name => '/tldraw/embed-icons/' + name))
  writeFileSync(resolve('public/tldraw/asset-manifest.json'), JSON.stringify({ version: '5.6.2', files }))
}

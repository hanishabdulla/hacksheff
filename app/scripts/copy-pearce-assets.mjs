import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs'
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

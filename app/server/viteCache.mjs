import { existsSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

/** Vite validates cache hashes but can reuse a manifest whose files were never fully written. */
export function repairViteCache(cacheDir) {
  const deps = resolve(cacheDir, 'deps')
  const metadataPath = resolve(deps, '_metadata.json')
  if (!existsSync(metadataPath)) return false
  let incomplete = false
  try {
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'))
    const entries = [...Object.values(metadata.optimized ?? {}), ...Object.values(metadata.chunks ?? {})]
    incomplete = entries.some(entry => typeof entry.file !== 'string' || !existsSync(resolve(deps, entry.file)))
  } catch {
    incomplete = true
  }
  if (!incomplete) return false
  // Only disposable generated dependencies are removed; source and notebook data are untouched.
  rmSync(deps, { recursive: true, force: true })
  return true
}

import type { PartManifest, PartManifestEntry } from './types'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid part manifest: ${fieldPath} must be a non-empty string.`)
  }
  return value.trim()
}

function requireStringArray(
  value: unknown,
  fieldPath: string,
  options?: { allowEmpty?: boolean }
): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid part manifest: ${fieldPath} must be an array of strings.`)
  }
  if (!options?.allowEmpty && value.length === 0) {
    throw new Error(`Invalid part manifest: ${fieldPath} must not be empty.`)
  }
  return value.map((item, idx) => requireNonEmptyString(item, `${fieldPath}[${idx}]`))
}

/**
 * Validates and normalizes an untrusted JSON payload against the `PartManifest` contract.
 * Enforces unique part IDs, globally unique node mappings, and valid `connectsTo` references.
 */
export function validatePartManifest(raw: unknown): PartManifest {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid part manifest: root value must be an object.')
  }

  const modelId = requireNonEmptyString(raw.modelId, 'modelId')
  const displayName = requireNonEmptyString(raw.displayName, 'displayName')

  if (raw.version !== 1) {
    throw new Error(`Invalid part manifest: version must be 1 (received ${String(raw.version)}).`)
  }
  if (raw.units !== 'mm') {
    throw new Error(`Invalid part manifest: units must be "mm" (received ${String(raw.units)}).`)
  }
  if (!Array.isArray(raw.parts) || raw.parts.length === 0) {
    throw new Error('Invalid part manifest: parts must be a non-empty array.')
  }

  const seenPartIds = new Set<string>()
  const seenNodeNames = new Map<string, string>()
  const parts: PartManifestEntry[] = []

  for (let i = 0; i < raw.parts.length; i++) {
    const entryRaw = raw.parts[i]
    const prefix = `parts[${i}]`
    if (!isPlainRecord(entryRaw)) {
      throw new Error(`Invalid part manifest: ${prefix} must be an object.`)
    }

    const id = requireNonEmptyString(entryRaw.id, `${prefix}.id`)
    if (seenPartIds.has(id)) {
      throw new Error(`Invalid part manifest: duplicate part id "${id}".`)
    }
    seenPartIds.add(id)

    const nodeNames = requireStringArray(entryRaw.nodeNames, `${prefix}.nodeNames`)
    for (const nodeName of nodeNames) {
      const existingOwner = seenNodeNames.get(nodeName)
      if (existingOwner !== undefined) {
        throw new Error(
          `Invalid part manifest: duplicate nodeName "${nodeName}" (mapped to "${existingOwner}" and "${id}").`
        )
      }
      seenNodeNames.set(nodeName, id)
    }

    const partDisplayName = requireNonEmptyString(entryRaw.displayName, `${prefix}.displayName`)
    const fn = requireNonEmptyString(entryRaw.function, `${prefix}.function`)
    const connectsTo = requireStringArray(entryRaw.connectsTo, `${prefix}.connectsTo`, {
      allowEmpty: true,
    })
    const group = requireNonEmptyString(entryRaw.group, `${prefix}.group`)
    const synonyms = requireStringArray(entryRaw.synonyms, `${prefix}.synonyms`, {
      allowEmpty: true,
    })

    if (typeof entryRaw.verified !== 'boolean') {
      throw new Error(`Invalid part manifest: ${prefix}.verified must be a boolean.`)
    }

    if (entryRaw.notes !== undefined && typeof entryRaw.notes !== 'string') {
      throw new Error(`Invalid part manifest: ${prefix}.notes must be a string when present.`)
    }

    parts.push({
      id,
      nodeNames,
      displayName: partDisplayName,
      function: fn,
      connectsTo,
      group,
      synonyms,
      verified: entryRaw.verified,
      ...(entryRaw.notes !== undefined ? { notes: entryRaw.notes.trim() } : {}),
    })
  }

  for (const part of parts) {
    for (const targetId of part.connectsTo) {
      if (targetId === part.id) {
        throw new Error(`Invalid part manifest: part "${part.id}" cannot connect to itself.`)
      }
      if (!seenPartIds.has(targetId)) {
        throw new Error(
          `Invalid part manifest: part "${part.id}" references unknown connectsTo target "${targetId}".`
        )
      }
    }
  }

  return {
    modelId,
    displayName,
    version: 1,
    units: 'mm',
    parts,
  }
}

/**
 * Fetches `/models/${modelId}.parts.json` and validates it.
 * Returns `null` on missing manifests, network errors, or invalid payloads without throwing.
 */
export async function loadPartManifest(modelId: string): Promise<PartManifest | null> {
  if (typeof modelId !== 'string') return null
  const trimmed = modelId.trim()
  if (!trimmed || /[/\\?#]/.test(trimmed) || trimmed.includes('..')) {
    return null
  }

  try {
    const response = await fetch(`/models/${encodeURIComponent(trimmed)}.parts.json`)
    if (!response.ok) return null
    const json: unknown = await response.json()
    return validatePartManifest(json)
  } catch {
    return null
  }
}

/**
 * Resolves an exact scene node key (e.g. `"node_72"`) to its owning logical part ID.
 * Uses exact matching rather than substring matching to avoid prefix collisions.
 */
export function resolveNodeToPartId(manifest: PartManifest, nodeName: string): string | null {
  if (typeof nodeName !== 'string') return null
  const target = nodeName.trim()
  if (!target) return null

  for (const part of manifest.parts) {
    if (part.nodeNames.includes(target)) {
      return part.id
    }
  }
  return null
}

/**
 * Formats a concise plain-text engineering summary of logical parts, groups, functions,
 * synonyms, and connections for LLM prompts without geometry coordinates or raw node/mesh IDs.
 */
export function buildManifestPromptSummary(manifest: PartManifest): string {
  const byGroup = new Map<string, PartManifestEntry[]>()
  for (const part of manifest.parts) {
    let bucket = byGroup.get(part.group)
    if (!bucket) {
      bucket = []
      byGroup.set(part.group, bucket)
    }
    bucket.push(part)
  }

  const lines: string[] = [
    `Assembly: ${manifest.displayName} (${manifest.modelId}, ${manifest.parts.length} parts)`,
  ]

  for (const [group, entries] of byGroup) {
    lines.push(`\nGroup: ${group}`)
    for (const part of entries) {
      const statusTag = part.verified ? '' : ' (unverified label)'
      const connections =
        part.connectsTo.length > 0 ? part.connectsTo.join(', ') : 'none listed'
      const aliases = part.synonyms.length > 0 ? ` | Synonyms: ${part.synonyms.join(', ')}` : ''
      lines.push(
        `- ${part.displayName} (id: ${part.id})${statusTag}: ${part.function} Connects to: ${connections}.${aliases}`
      )
    }
  }

  return lines.join('\n')
}

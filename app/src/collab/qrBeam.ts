import type { TLRecord } from 'tldraw'
import { isSyncedRecord, type DocumentSnapshot } from './protocol'

/* ------------------------------------------------------------------------------------------------
 * QR Beam: sends a notebook between two devices with *no network at all* — no Wi-Fi, no hotspot,
 * no Bluetooth pairing. The sender loops an animated sequence of QR frames on screen; the receiver's
 * camera collects frames in any order (missed ones come round again) and merges the result
 * non-destructively. Frame format: `MKB1:<beamId>:<index>:<total>:<base64url chunk>`.
 * ---------------------------------------------------------------------------------------------- */

export const BEAM_PREFIX = 'MKB1:'
/** Characters of payload per QR frame. ~720 keeps each code around version 18 (ECC L): dense
 * enough to be quick, sparse enough for a phone or laptop camera to read off a screen. */
export const BEAM_FRAME_CHARS = 720
/** Inline image data bigger than this is left out (it would need hundreds of frames). */
export const BEAM_MAX_ASSET_SRC_CHARS = 48_000
export const BEAM_MAX_FRAMES = 1500

export class BeamError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BeamError'
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4)
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function pipe(bytes: Uint8Array, transform: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(transform)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function randomBeamId(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
  let id = ''
  for (let i = 0; i < 6; i++) id += alphabet[Math.floor(Math.random() * alphabet.length)]
  return id
}

export interface EncodedBeam {
  id: string
  frames: string[]
  /** Compressed payload size in bytes. */
  bytes: number
  recordCount: number
  skippedAssets: number
}

/** Packs the synced notebook records (pages, ink, shapes, small images) into QR frames. */
export async function encodeBeam(snapshot: DocumentSnapshot, frameChars = BEAM_FRAME_CHARS): Promise<EncodedBeam> {
  if (typeof CompressionStream === 'undefined') {
    throw new BeamError('This browser cannot compress data for a QR beam. Use AirDrop / Quick Share instead.')
  }
  let skippedAssets = 0
  const records: TLRecord[] = []
  for (const record of snapshot.records) {
    if (!isSyncedRecord(record)) continue
    if (record.typeName === 'asset') {
      const src = (record as { props?: { src?: unknown } }).props?.src
      if (typeof src === 'string' && src.length > BEAM_MAX_ASSET_SRC_CHARS) {
        skippedAssets++
        continue
      }
    }
    records.push(record)
  }
  if (!records.some((r) => r.typeName === 'shape')) {
    throw new BeamError('There is nothing on this notebook to send yet. Draw something first.')
  }
  const json = JSON.stringify({ v: 1, ts: snapshot.ts || Date.now(), r: records })
  const compressed = await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw'))
  const payload = bytesToBase64Url(compressed)
  const total = Math.max(1, Math.ceil(payload.length / frameChars))
  if (total > BEAM_MAX_FRAMES) {
    throw new BeamError('This notebook is too large to beam by camera. Use AirDrop / Quick Share instead.')
  }
  const id = randomBeamId()
  const frames: string[] = []
  for (let i = 0; i < total; i++) {
    frames.push(`${BEAM_PREFIX}${id}:${i}:${total}:${payload.slice(i * frameChars, (i + 1) * frameChars)}`)
  }
  return { id, frames, bytes: compressed.length, recordCount: records.length, skippedAssets }
}

export function isBeamFrame(text: string): boolean {
  return typeof text === 'string' && text.startsWith(BEAM_PREFIX)
}

export type BeamProgress =
  | { status: 'progress'; id: string; received: number; total: number; isNew: boolean }
  | { status: 'complete'; id: string; total: number; payload: string }

/** Collects beam frames in any order; restarts cleanly if the sender starts a new beam. */
export class BeamAssembler {
  private id = ''
  private total = 0
  private chunks: Array<string | undefined> = []
  private received = 0

  push(text: string): BeamProgress | null {
    if (!isBeamFrame(text)) return null
    const parts = text.slice(BEAM_PREFIX.length).split(':')
    if (parts.length !== 4) return null
    const [id, rawIndex, rawTotal, chunk] = parts
    const index = Number(rawIndex)
    const total = Number(rawTotal)
    if (!/^[a-z0-9]{4,12}$/.test(id) || !Number.isInteger(index) || !Number.isInteger(total)) return null
    if (total < 1 || total > BEAM_MAX_FRAMES || index < 0 || index >= total) return null
    if (!/^[A-Za-z0-9_-]+$/.test(chunk)) return null

    if (id !== this.id || total !== this.total) {
      this.id = id
      this.total = total
      this.chunks = new Array(total)
      this.received = 0
    }
    let isNew = false
    if (this.chunks[index] === undefined) {
      this.chunks[index] = chunk
      this.received++
      isNew = true
    }
    if (this.received === this.total) {
      return { status: 'complete', id, total, payload: this.chunks.join('') }
    }
    return { status: 'progress', id, received: this.received, total: this.total, isNew }
  }

  reset() {
    this.id = ''
    this.total = 0
    this.chunks = []
    this.received = 0
  }
}

/** Inflates and validates a completed beam payload into a mergeable snapshot. */
export async function decodeBeamPayload(payload: string): Promise<DocumentSnapshot> {
  if (typeof DecompressionStream === 'undefined') {
    throw new BeamError('This browser cannot read QR beams. Use AirDrop / Quick Share instead.')
  }
  let parsed: unknown
  try {
    const bytes = await pipe(base64UrlToBytes(payload), new DecompressionStream('deflate-raw'))
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new BeamError('Some QR frames were misread. Keep scanning — the beam repeats automatically.')
  }
  const body = parsed as { v?: unknown; ts?: unknown; r?: unknown }
  if (!body || body.v !== 1 || !Array.isArray(body.r)) {
    throw new BeamError('This QR beam comes from an incompatible version of markr.')
  }
  const records = body.r.filter(isSyncedRecord)
  return { records, ts: typeof body.ts === 'number' ? body.ts : Date.now() }
}

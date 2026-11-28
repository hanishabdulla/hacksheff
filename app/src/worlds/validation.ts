import type { WorldConnection, WorldObject, WorldScene } from './contracts'

function fail(path: string, reason: string): never {
  throw new Error(`Invalid scene at ${path}: ${reason}`)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'expected an object')
  return value as Record<string, unknown>
}

function list(value: unknown, path: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    fail(path, `expected an array with ${min} to ${max} entries`)
  }
  return Array.from(value)
}

function string(value: unknown, path: string, max: number): string {
  if (typeof value !== 'string' || value.length > max || !value.trim()) {
    fail(path, `expected non-empty text up to ${max} characters`)
  }
  return value
}

function id(value: unknown, path: string): string {
  const result = string(value, path, 128)
  if (result.trim() !== result || Object.hasOwn(Object.prototype, result) || result === 'prototype') {
    fail(path, 'invalid identifier')
  }
  return result
}

function number(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(path, `expected a finite number between ${min} and ${max}`)
  }
  return value
}

export function validateGravity(value: unknown): number {
  return number(value, 'gravity', 0, 100)
}

function readObject(value: unknown, index: number): WorldObject {
  const path = `objects[${index}]`
  const obj = record(value, path)
  const objectId = id(obj.id, `${path}.id`)
  const p = list(obj.position, `${path}.position`, 3, 3)
  const coord = (i: number) => number(p[i], `${path}.position[${i}]`, -10_000, 10_000)
  const position: [number, number, number] = [coord(0), coord(1), coord(2)]
  if (obj.kind === 'anchor') return { id: objectId, kind: 'anchor', position }
  if (obj.kind !== 'bob') fail(`${path}.kind`, 'expected anchor or bob')
  return {
    id: objectId, kind: 'bob', position,
    mass: number(obj.mass, `${path}.mass`, 0.01, 1000),
    radius: number(obj.radius, `${path}.radius`, 0.001, 100),
    color: string(obj.color, `${path}.color`, 64),
  }
}

function readConnection(value: unknown, i: number): WorldConnection {
  const path = `connections[${i}]`
  const c = record(value, path)
  if (c.kind !== 'rod' && c.kind !== 'rope') fail(`${path}.kind`, 'expected rod or rope')
  return {
    id: id(c.id, `${path}.id`), kind: c.kind,
    from: id(c.from, `${path}.from`), to: id(c.to, `${path}.to`),
    length: number(c.length, `${path}.length`, 0.05, 100),
  }
}

/** Validates and copies JSON initial conditions without mutating the input. */
export function validateScene(input: unknown): WorldScene {
  const scene = record(input, 'scene')
  if (scene.version !== 1) fail('version', 'expected version 1')
  const sceneId = id(scene.id, 'id')
  const title = string(scene.title, 'title', 256)
  const gravity = validateGravity(scene.gravity)
  const assumptions = list(scene.assumptions, 'assumptions', 0, 32)
    .map((v, i) => string(v, `assumptions[${i}]`, 1024))
  const objects = list(scene.objects, 'objects', 2, 3).map(readObject)
  const connections = list(scene.connections, 'connections', 1, 2).map(readConnection)

  const ids = new Set<string>()
  for (const item of [...objects, ...connections]) {
    if (ids.has(item.id)) fail('id', `duplicate identifier "${item.id}"`)
    ids.add(item.id)
  }

  const anchors = objects.filter(obj => obj.kind === 'anchor')
  if (anchors.length !== 1) fail('objects', 'expected exactly one anchor')
  const objectIds = new Set(objects.map(obj => obj.id))
  const parents = new Set<string>()
  const children = new Map<string, string>()
  for (const c of connections) {
    if (!objectIds.has(c.from) || !objectIds.has(c.to)) fail(c.id, 'unknown endpoint reference')
    if (c.from === c.to || c.to === anchors[0].id) fail(c.id, 'self-cycle or incoming link to anchor')
    if (children.has(c.from) || parents.has(c.to)) fail(c.id, 'branch or multiple parents')
    children.set(c.from, c.to)
    parents.add(c.to)
  }
  let current: string | undefined = anchors[0].id
  let reached = 0
  while (current !== undefined) {
    reached++
    current = children.get(current)
  }
  if (reached !== objects.length) fail('connections', 'disconnected object or cycle outside the anchor chain')

  return { version: 1, id: sceneId, title, gravity, objects, connections, assumptions }
}

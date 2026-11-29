import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { append, flushBatch, openOutbox } from './outbox'

const sample = { time: '2026-01-01T00:00:00.000Z', run_id: 'run', t_sim: 0, theta1: 0.1, omega1: 0 }
const item = { kind: 'samples' as const, value: sample }

test('deletes only the acknowledged snapshot when new samples arrive during upload', async () => {
  const db = await openOutbox(new IDBFactory())
  await append(db, item)
  const next = { ...sample, t_sim: 1 / 30 }
  assert.equal(await flushBatch(db, async batch => {
    assert.deepEqual(batch.samples, [sample])
    await append(db, { ...item, value: next })
    return true
  }), 1)
  assert.equal(await flushBatch(db, async batch => {
    assert.deepEqual(batch.samples, [next])
    return true
  }), 1)
  assert.equal(await flushBatch(db, async () => assert.fail('queue should be empty')), 0)
  db.close()
})

test('persists rows across failed requests and retries the same payload', async () => {
  const factory = new IDBFactory()
  const db = await openOutbox(factory)
  await append(db, item)
  await assert.rejects(flushBatch(db, async () => false), /not acknowledged/)
  db.close()
  const reopened = await openOutbox(factory)
  await assert.rejects(flushBatch(reopened, async () => { throw new Error('offline') }), /offline/)
  assert.equal(await flushBatch(reopened, async batch => {
    assert.deepEqual(batch.samples, [sample])
    return true
  }), 1)
  reopened.close()
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { validateBatch } from './telemetry.mjs'

const id = '11111111-0000-4000-8000-111111111111'
const time = '2026-01-01T00:00:00.000Z'
const run = {
  run_id: id, device_id: id, model: 'pendulum1', gravity: 9.81, length_m: 1,
  mass_kg: 1, initial_angle_deg: 10, started_at: time, is_simulated_class: false,
}
const sample = { time, run_id: id, t_sim: 0, theta1: 0.1, omega1: 0 }
const event = { event_id: id, time, device_id: id, kind: 'question', page: 1, topic: 'pendulum-period' }
const batch = { runs: [run], samples: [sample], events: [event] }

test('accepts typed measurements and allowlisted metadata', () => {
  assert.equal(validateBatch(batch), true)
})

test('rejects malformed or oversized batches and free text', () => {
  for (const invalid of [
    null, { runs: [] }, { ...batch, samples: Array(20_001).fill(sample) },
    { ...batch, runs: [{ ...run, gravity: '9.81' }] },
    { ...batch, runs: [{ ...run, run_id: 'name' }] },
    { ...batch, samples: [{ ...sample, theta1: Infinity }] },
    { ...batch, samples: [{ ...sample, time: '2026-02-30T00:00:00.000Z' }] },
    { ...batch, events: [{ ...event, prompt: 'private question' }] },
    { ...batch, events: [{ ...event, topic: 'private text' }] },
    { ...batch, events: [{ ...event, page: 'My notebook title' }] },
  ]) assert.equal(validateBatch(invalid), false)
})

import { randomUUID } from 'node:crypto'
import { runDatabaseScript } from '../server/database.mjs'
import { databaseStats, insertBatch } from '../server/telemetry.mjs'
import { PendulumRuntime } from '../src/worlds/physics.ts'
import { createPendulumScene } from '../src/worlds/examples.ts'

await runDatabaseScript(async (pool) => {
  const runs = [], samples = [], events = []
  const now = Date.now()
  const iso = time => new Date(time).toISOString()
  // Use a closed hourly chunk so the seed can demonstrate compression immediately.
  const base = (Math.floor(now / 3_600_000) - 2) * 3_600_000
  for (let i = 0; i < 30; i++) {
    const scene = createPendulumScene()
    const length = 0.2 + 1.8 * i / 29
    const angle = 5 + 10 * ((i * 17) % 30) / 29
    const radians = angle * Math.PI / 180
    scene.connections[0].length = length
    scene.objects[1].position = [length * Math.sin(radians), 1.5 - length * Math.cos(radians), 0]
    const solver = new PendulumRuntime(scene)
    const run_id = randomUUID(), device_id = randomUUID()
    const started = base + i * 30_000
    runs.push({
      run_id, device_id, model: 'pendulum1', gravity: scene.gravity, length_m: length,
      mass_kg: scene.objects[1].mass, initial_angle_deg: angle,
      started_at: iso(started), ended_at: iso(started + 20_000), is_simulated_class: true,
    })
    for (let frame = 0; frame < 600; frame++) {
      solver.step(1 / 30)
      const state = solver.snapshot()
      samples.push({
        time: iso(started + (frame + 1) * 1000 / 30), run_id,
        t_sim: state.time, theta1: state.angles['bob-1'], omega1: state.velocities['bob-1'],
        energy: state.totalEnergy,
      })
    }
    events.push({
      event_id: randomUUID(), time: iso(started), device_id, kind: 'sim_open',
    })
  }
  console.log(await insertBatch(pool, { runs, samples, events }))
  await pool.query("CALL refresh_continuous_aggregate('sim_samples_1s', $1::timestamptz, $2::timestamptz)", [
    iso(base), iso(base + 900_000),
  ])
  await pool.query(`
    SELECT compress_chunk(format('%I.%I', chunk_schema, chunk_name)::regclass, if_not_compressed => true)
    FROM timescaledb_information.chunks
    WHERE hypertable_schema = 'public' AND hypertable_name = 'sim_samples'
      AND NOT is_compressed AND range_end <= now() - INTERVAL '1 hour'`)
  console.log((await pool.query('SELECT * FROM class_pendulum_law')).rows[0])
  console.log(await databaseStats(pool))
})

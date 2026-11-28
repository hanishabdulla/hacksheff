import { readFile } from 'node:fs/promises'
import { runDatabaseScript } from '../server/database.mjs'

await runDatabaseScript(async (pool) => {
  const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8')
  await pool.query(schema)
  const { rows } = await pool.query(
    "SELECT hypertable_name FROM timescaledb_information.hypertables WHERE hypertable_schema = 'public' ORDER BY hypertable_name"
  )
  const names = rows.map(row => row.hypertable_name)
  if (!['sim_samples', 'learning_events'].every(name => names.includes(name)))
    throw new Error('Missing expected hypertables.')
  console.log(`Hypertables: ${names.join(', ')}`)
})

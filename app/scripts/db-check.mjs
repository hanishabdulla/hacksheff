import { runDatabaseScript } from '../server/database.mjs'

await runDatabaseScript(async (pool) => {
  const { rows: [server] } = await pool.query('SHOW server_version')
  const { rows: [extension] } = await pool.query(
    "SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'"
  )
  console.log(`Server version: ${server.server_version}`)
  console.log(`TimescaleDB extension version: ${extension?.extversion ?? 'not installed'}`)
  console.log('connection OK')
})

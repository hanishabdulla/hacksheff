import pg from 'pg'

export function loadDatabaseEnv() {
  try {
    process.loadEnvFile(new URL('../.env.local', import.meta.url))
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Could not load app/.env.local.')
  }
}

export function databaseConfig(value) {
  if (!value) return 'TIGER_DATABASE_URL is missing.'
  if (/[<>]/.test(value)) return 'Remove placeholder angle brackets from TIGER_DATABASE_URL.'
  let url
  try {
    url = new URL(value)
    decodeURIComponent(url.username)
    decodeURIComponent(url.password)
    decodeURIComponent(url.pathname)
  } catch {
    return 'Invalid TIGER_DATABASE_URL syntax. Check the port (1–65535) and URL encoding.'
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2)
    return 'TIGER_DATABASE_URL must be a PostgreSQL URL with a host and database.'
  if (url.port === '0') return 'TIGER_DATABASE_URL port must be 1–65535.'
  if (url.searchParams.get('sslmode') !== 'require')
    return 'TIGER_DATABASE_URL must include sslmode=require.'
  url.searchParams.set('sslmode', 'verify-full')
  return { connectionString: url.toString(), connectionTimeoutMillis: 5000, statement_timeout: 15000 }
}

export function createDatabasePool(env = process.env) {
  const config = databaseConfig(env.TIGER_DATABASE_URL)
  if (typeof config === 'string') throw new Error(config)
  const pool = new pg.Pool({ ...config, max: 5 })
  pool.on('error', () => {})
  return pool
}

export async function runDatabaseScript(work) {
  let pool
  try {
    loadDatabaseEnv()
    pool = createDatabasePool()
  } catch {
    const issue = databaseConfig(process.env.TIGER_DATABASE_URL)
    console.error(typeof issue === 'string' ? issue : 'Could not initialize Tiger Data configuration.')
    process.exitCode = 1
    return
  }
  try {
    await work(pool)
  } catch (error) {
    const code = typeof error.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(error.code)
      ? ` (${error.code})` : ''
    console.error(`Tiger Data operation failed${code}.`)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

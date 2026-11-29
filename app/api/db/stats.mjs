import { handleTelemetry } from '../../server/telemetry.mjs'

export default (req, res) =>
  handleTelemetry(req, res, new URL(req.url || '/api/db/stats', 'https://chalk.local'), process.env)

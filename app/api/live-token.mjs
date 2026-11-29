// Vercel Node function; mints single-use ephemeral Gemini Live tokens server-side.
import { handleLiveToken } from '../server/liveToken.mjs'
export default (req, res) =>
  handleLiveToken(req, res, { ...process.env, CHALK_SERVERLESS: 'true' })

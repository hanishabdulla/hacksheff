// Vercel Node function; deploy app/ as the project root with the Vite preset.
import { handleTts } from '../server/tts.mjs'
export default (req, res) => handleTts(req, res, { ...process.env, CHALK_SERVERLESS: 'true' })

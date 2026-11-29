// Vercel Node function; deploy app/ as the project root with the Vite preset.
import { handleGemini } from '../server/gemini.mjs'
export default (req, res) => handleGemini(req, res, { ...process.env, CHALK_SERVERLESS: 'true' })

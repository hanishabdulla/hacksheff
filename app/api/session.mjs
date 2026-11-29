import { handleSession } from '../server/session.mjs'
export default (req, res) => handleSession(req, res, { ...process.env, CHALK_SERVERLESS: 'true' })

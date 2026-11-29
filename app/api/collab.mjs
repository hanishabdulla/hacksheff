import { handleCollab } from '../server/collab.mjs'
export default function handler(req, res) {
  return handleCollab(req, res)
}

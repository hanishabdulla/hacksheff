/** A single owner across notebook read-aloud, page tutoring, Explore recording and both 3D viewers. */
let active: { owner: object; stop: () => void } | null = null
export function claimVoice(owner: object, stop: () => void) {
  if (active?.owner !== owner) active?.stop()
  active = { owner, stop }
}
export function releaseVoice(owner: object) { if (active?.owner === owner) active = null }

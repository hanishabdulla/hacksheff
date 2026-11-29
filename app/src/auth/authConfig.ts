export interface AppAuthUser {
  sub?: string
  name?: string
  email?: string
  picture?: string
}

const CACHED_USER_KEY = 'markr-auth-user-v1'

export function normalizeAuth0Domain(raw: string | undefined): string {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
}

export function getAuth0ClientConfig(): {
  enabled: boolean
  domain: string
  clientId: string
} {
  const domain = normalizeAuth0Domain(import.meta.env.VITE_AUTH0_DOMAIN)
  const clientId = String(import.meta.env.VITE_AUTH0_CLIENT_ID || '').trim()
  return {
    enabled: Boolean(domain && clientId),
    domain,
    clientId,
  }
}

export function readCachedAuthUser(): AppAuthUser | null {
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as AppAuthUser
    if (!parsed || typeof parsed !== 'object') return null
    return {
      sub: typeof parsed.sub === 'string' ? parsed.sub : undefined,
      name: typeof parsed.name === 'string' ? parsed.name : undefined,
      email: typeof parsed.email === 'string' ? parsed.email : undefined,
      picture: typeof parsed.picture === 'string' ? parsed.picture : undefined,
    }
  } catch {
    return null
  }
}

export function writeCachedAuthUser(user: AppAuthUser | null): void {
  try {
    if (!user) {
      localStorage.removeItem(CACHED_USER_KEY)
      return
    }
    localStorage.setItem(
      CACHED_USER_KEY,
      JSON.stringify({
        sub: user.sub,
        name: user.name,
        email: user.email,
        picture: user.picture,
      })
    )
  } catch {
    /* Private browsing / quota errors are non-fatal. */
  }
}

export function getUserInitials(user: AppAuthUser | null): string {
  const source = (user?.name || user?.email || 'M').trim()
  const parts = source.split(/[\s@._-]+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return source.slice(0, 2).toUpperCase() || 'M'
}

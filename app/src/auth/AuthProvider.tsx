import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Auth0Provider, useAuth0 } from '@auth0/auth0-react'
import { exchangeAuth0Session } from '../ai/service'
import { isNetworkBlocked } from '../notebook/offGrid'
import {
  getAuth0ClientConfig,
  readCachedAuthUser,
  writeCachedAuthUser,
  type AppAuthUser,
} from './authConfig'

export interface AppAuthContextValue {
  enabled: boolean
  isLoading: boolean
  isAuthenticated: boolean
  isOfflineCached: boolean
  user: AppAuthUser | null
  error: string | null
  statusLabel: string
  login: (options?: { screenHint?: 'login' | 'signup' }) => void
  logout: () => void
  syncBackendSession: () => Promise<boolean>
}

const AppAuthContext = createContext<AppAuthContextValue>({
  enabled: false,
  isLoading: false,
  isAuthenticated: true,
  isOfflineCached: false,
  user: null,
  error: null,
  statusLabel: 'Local mode',
  login: () => {},
  logout: () => {},
  syncBackendSession: async () => false,
})

function Auth0Bridge({ children }: { children: ReactNode }) {
  const {
    isLoading,
    isAuthenticated,
    user: rawUser,
    error: authError,
    loginWithRedirect,
    logout: auth0Logout,
    getIdTokenClaims,
  } = useAuth0()
  const [cachedUser, setCachedUser] = useState<AppAuthUser | null>(() => readCachedAuthUser())
  const syncedSubRef = useRef<string | null>(null)

  const liveUser = useMemo<AppAuthUser | null>(() => {
    if (!isAuthenticated || !rawUser) return null
    return {
      sub: rawUser.sub,
      name: rawUser.name || rawUser.nickname || rawUser.email,
      email: rawUser.email,
      picture: rawUser.picture,
    }
  }, [isAuthenticated, rawUser])

  useEffect(() => {
    if (liveUser) {
      writeCachedAuthUser(liveUser)
      setCachedUser(liveUser)
    }
  }, [liveUser])

  const syncBackendSession = useCallback(async () => {
    if (!isAuthenticated || isNetworkBlocked()) return false
    try {
      const claims = await getIdTokenClaims()
      const idToken = claims?.__raw
      if (!idToken) return false
      await exchangeAuth0Session(idToken)
      return true
    } catch {
      return false
    }
  }, [getIdTokenClaims, isAuthenticated])

  useEffect(() => {
    if (!isAuthenticated || !liveUser?.sub || isNetworkBlocked()) return
    if (syncedSubRef.current === liveUser.sub) return
    syncedSubRef.current = liveUser.sub
    void syncBackendSession()
  }, [isAuthenticated, liveUser?.sub, syncBackendSession])

  const offlineFallback = !isAuthenticated && Boolean(cachedUser) && isNetworkBlocked()
  const effectiveAuthenticated = isAuthenticated || offlineFallback
  const effectiveUser = liveUser ?? (offlineFallback ? cachedUser : null)

  const login = useCallback(
    (options?: { screenHint?: 'login' | 'signup' }) => {
      try {
        sessionStorage.removeItem('markr-just-logged-out')
      } catch {
        /* ignore */
      }
      const returnTo = window.location.pathname + window.location.search
      void loginWithRedirect({
        appState: { returnTo },
        authorizationParams: {
          redirect_uri: window.location.origin,
          ...(options?.screenHint ? { screen_hint: options.screenHint } : {}),
        },
      })
    },
    [loginWithRedirect]
  )

  const logout = useCallback(() => {
    syncedSubRef.current = null
    writeCachedAuthUser(null)
    setCachedUser(null)
    try {
      sessionStorage.setItem('markr-just-logged-out', '1')
    } catch {
      /* ignore */
    }
    void auth0Logout({
      logoutParams: {
        returnTo: window.location.origin,
      },
    })
  }, [auth0Logout])

  const value = useMemo<AppAuthContextValue>(
    () => ({
      enabled: true,
      isLoading: isLoading && !offlineFallback,
      isAuthenticated: effectiveAuthenticated,
      isOfflineCached: offlineFallback,
      user: effectiveUser,
      error: authError?.message ?? null,
      statusLabel: isAuthenticated
        ? 'Signed in'
        : offlineFallback
          ? 'Offline · saved account'
          : 'Not signed in',
      login,
      logout,
      syncBackendSession,
    }),
    [
      isLoading,
      offlineFallback,
      effectiveAuthenticated,
      effectiveUser,
      authError?.message,
      isAuthenticated,
      login,
      logout,
      syncBackendSession,
    ]
  )

  return <AppAuthContext.Provider value={value}>{children}</AppAuthContext.Provider>
}

export function AppAuthProvider({ children }: { children: ReactNode }) {
  const config = useMemo(() => getAuth0ClientConfig(), [])
  if (!config.enabled) {
    return <>{children}</>
  }
  return (
    <Auth0Provider
      domain={config.domain}
      clientId={config.clientId}
      cacheLocation="localstorage"
      useRefreshTokens
      useRefreshTokensFallback
      authorizationParams={{
        redirect_uri: window.location.origin,
      }}
      onRedirectCallback={(appState) => {
        const target =
          typeof appState?.returnTo === 'string' && appState.returnTo.startsWith('/')
            ? appState.returnTo
            : '/'
        window.history.replaceState({}, document.title, target)
      }}
    >
      <Auth0Bridge>{children}</Auth0Bridge>
    </Auth0Provider>
  )
}

export function useAppAuth(): AppAuthContextValue {
  return useContext(AppAuthContext)
}

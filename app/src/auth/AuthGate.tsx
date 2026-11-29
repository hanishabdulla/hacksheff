import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowRight, LoaderCircle, Lock, Sparkles, WifiOff } from 'lucide-react'
import { isNetworkBlocked } from '../notebook/offGrid'
import { useAppAuth } from './AuthProvider'
import './auth.css'

export function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAppAuth()
  const redirectedRef = useRef(false)

  const params =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
  const cameFromLogout = (() => {
    if (params?.get('logged_out') === '1') return true
    try {
      return typeof sessionStorage !== 'undefined' && sessionStorage.getItem('markr-just-logged-out') === '1'
    } catch {
      return false
    }
  })()
  const hasOAuthError = Boolean(params?.get('error') || auth.error)
  const hasOAuthCode = Boolean(params?.get('code') && params?.get('state'))
  const offline = isNetworkBlocked()

  // Automatically redirect unauthenticated users straight to Auth0 Universal Login,
  // except after explicit sign-out, an OAuth error, or while offline.
  useEffect(() => {
    if (
      !auth.enabled ||
      auth.isLoading ||
      auth.isAuthenticated ||
      cameFromLogout ||
      hasOAuthError ||
      hasOAuthCode ||
      offline ||
      redirectedRef.current
    ) {
      return
    }
    redirectedRef.current = true
    auth.login({ screenHint: 'login' })
  }, [
    auth,
    cameFromLogout,
    hasOAuthError,
    hasOAuthCode,
    offline,
  ])

  if (!auth.enabled || auth.isAuthenticated) {
    return <>{children}</>
  }

  if (auth.isLoading || hasOAuthCode) {
    return (
      <main className="markr-auth-screen" aria-busy="true">
        <div className="markr-auth-card markr-auth-loading">
          <div className="markr-auth-brand">
            markr<span>.</span>
          </div>
          <LoaderCircle size={22} className="markr-auth-spin" />
          <p>Signing you into markr…</p>
        </div>
      </main>
    )
  }

  return (
    <main className="markr-auth-screen">
      <section className="markr-auth-card" aria-label="Sign in to markr">
        <div className="markr-auth-brand">
          markr<span>.</span>
        </div>
        <h1>Your science notebook, ready to think with you.</h1>
        <p className="markr-auth-subtitle">
          Handwritten notes, interactive 3D CAD assemblies, live physics simulations, and an AI
          tutor that draws right beside your work.
        </p>

        {auth.error && (
          <div className="markr-auth-error" role="alert">
            {auth.error}
          </div>
        )}

        {offline && (
          <div className="markr-auth-offline" role="status">
            <WifiOff size={15} />
            <span>You’re offline. Reconnect once to sign in with Auth0.</span>
          </div>
        )}

        <div className="markr-auth-actions">
          <button
            type="button"
            className="markr-auth-primary"
            disabled={offline}
            onClick={() => auth.login({ screenHint: 'login' })}
          >
            <span>Continue with Auth0</span>
            <ArrowRight size={16} />
          </button>
          <button
            type="button"
            className="markr-auth-secondary"
            disabled={offline}
            onClick={() => auth.login({ screenHint: 'signup' })}
          >
            Create a free account
          </button>
        </div>

        <footer className="markr-auth-foot">
          <span>
            <Lock size={13} /> Secured by Auth0
          </span>
          <span>
            <Sparkles size={13} /> Works offline after sign-in
          </span>
        </footer>
      </section>
    </main>
  )
}

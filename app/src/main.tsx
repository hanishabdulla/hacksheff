import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { AppAuthProvider } from './auth/AuthProvider'
import { AuthGate } from './auth/AuthGate'
import { registerServiceWorker } from './notebook/serviceWorker'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppAuthProvider>
      <AuthGate>
        <App />
      </AuthGate>
    </AppAuthProvider>
  </StrictMode>
)

registerServiceWorker()

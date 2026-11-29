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

// iOS Safari ignores user-scalable=no: without this a pinch on Home or a toolbar zooms the whole
// app. The notebook and 3D views handle their own pinch gestures before this runs.
document.addEventListener('gesturestart', (event) => event.preventDefault(), { passive: false })

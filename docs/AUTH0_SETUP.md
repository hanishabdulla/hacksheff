# Auth0 Universal Login for markr

The React SPA uses the official `@auth0/auth0-react` SDK with Authorization Code + PKCE. No Auth0 client secret belongs in this application.

## Application settings

Create or select a **Single Page Application** in the Auth0 Dashboard. Copy its Domain and Client ID into the ignored `app/.env.local`:

```dotenv
VITE_AUTH0_DOMAIN=your-tenant.uk.auth0.com
VITE_AUTH0_CLIENT_ID=your-public-spa-client-id
```

These two identifiers are public browser configuration. Gemini credentials, demo access codes, session secrets, and database URLs remain server-only. Never add `VITE_AUTH0_CLIENT_SECRET`.

Add the origins below to **Allowed Callback URLs**, **Allowed Logout URLs**, and **Allowed Web Origins** in that application's settings, preserving any existing required origins:

```text
https://markr.cydev.cfd
http://localhost:4173
http://localhost:5173
http://localhost:5175
```

The callback and logout URLs use the origin, without a separate callback path. The SDK handles the `code` and `state` response and removes consumed OAuth parameters. Return destinations stay on the application origin. The existing `?pearce=1` entry point is restored after a sign-in redirect.

Auth0-hosted `*.auth0.com` tenant origins are permitted for HTTPS SDK calls and silent-session frames in both Node and Vercel CSPs. Scripts remain bundled locally, and parent `script-src` and widget sandbox policies are not relaxed. For an Auth0 **custom domain**, add that exact HTTPS origin to `connect-src` and `frame-src` in both `app/server/headers.mjs` and `app/vercel.json` before using it in production.

A repeatable allowlist updater is available for tenant administrators:

```sh
node scripts/configure-auth0.mjs /absolute/path/to/management-token-file
```

Use a short-lived Management API token with `read:clients` and `update:clients`. The script validates that the selected client is a SPA, reads only the relevant settings, merges the four origins into all three lists, preserves existing entries, and verifies a readback. It does not save the token or modify other application settings.

Restart the development server after changing local configuration. For deployment, set both `VITE_AUTH0_*` values in the build environment and rebuild; committing `.env.local` will not configure production.

## Behaviour and scope

- Sign in / sign out is available in the notebook header and Settings → Your markr account.
- Missing or malformed configuration leaves the local notebook usable and displays a disabled sign-in control with an explanation.
- Auth0 tokens are held in SDK memory, not localStorage. Auth0's own SSO cookies may restore the account when online; browser third-party cookie policy can affect silent restoration.
- Explicit Off-Grid mode and browser offline state disable account network work. Switching connectivity never remounts or resets the active notebook.
- Account login is optional. Notebooks remain in the existing device-local store; this change does not implement account-based cloud sync.
- Auth0 identity is separate from the existing protected demo/cloud-AI session. Signing in does not grant cloud-AI quota, bypass the demo gate, or remove the existing HTTP-only session, CSRF, origin, and rate-limit checks. A future account-authorized backend requires its own Auth0 API audience and server-side access-token verification.

## Verification

From `app/`:

```sh
npm test
npm run build
node scripts/auth0-smoke.mjs
BASE_URL=http://localhost:5175 node scripts/markr-workspace-smoke.mjs
```

The Auth0 browser fixture starts a separate development server on port 5187, uses an isolated browser context, and mocks only its test tenant. It exercises the real SDK's authorization-code/PKCE redirect, token exchange, return path, profile, logout, memory-only storage, and offline notebook preservation. It creates no live Auth0 users and does not certify real tenant settings. The real Domain/Client ID and dashboard allowlists must be supplied/configured separately.

References: [Auth0 React SDK](https://auth0.github.io/auth0-react/) and [official React quickstart](https://github.com/auth0/auth0-react).

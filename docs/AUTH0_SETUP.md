# Auth0 Universal Login for markr

The React SPA uses the official `@auth0/auth0-react` SDK with Authorization Code + PKCE. No Auth0 client secret belongs in this application.

## Application settings

Create or select a **Single Page Application** in the Auth0 Dashboard. Copy its Domain and Client ID into the ignored `app/.env.local`:

```dotenv
VITE_AUTH0_DOMAIN=your-tenant.uk.auth0.com
VITE_AUTH0_CLIENT_ID=your-public-spa-client-id
AUTH0_DOMAIN=your-tenant.uk.auth0.com
AUTH0_CLIENT_ID=your-public-spa-client-id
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

- The latest Home dashboard and notebook use one `AppAuthProvider` and `AuthGate`. With valid Auth0 configuration, unauthenticated online visitors are redirected to Universal Login. Explicit logout displays the sign-in screen instead of immediately signing in again.
- Without Auth0 configuration, the upstream application's local demo mode remains available. This is useful for isolated UI tests; it does not grant access to a configured production backend.
- Auth0's SDK uses its upstream localStorage/refresh-token settings. A minimal cached user profile allows the upstream offline account flow. This replaces this branch's earlier optional, memory-only account provider.
- After sign-in, the browser exchanges the ID token at `/api/session`. The backend verifies its RS256 signature, issuer, client audience, expiry and subject against the tenant's JWKS before issuing the existing signed HTTP-only session. Existing CSRF, origin checks and quota limits remain in place.
- Notebooks remain in the local note-library store. Account sign-in does not imply cloud notebook synchronization.
- Home → Pearce 3D Copilot and the `?pearce=1` entry point both open the redesigned CAD workspace. Return destinations are constrained to the application origin.

## Verification

From `app/`:

```sh
npm test
npm run build
node scripts/auth0-smoke.mjs
BASE_URL=http://localhost:5175 node scripts/markr-workspace-smoke.mjs
```

The Auth0 browser fixture starts a separate development server on port 5187, uses an isolated browser context, and mocks only its test tenant. It exercises the real SDK's authorization-code/PKCE redirect, token exchange, return path, profile, backend-session exchange, Home navigation, logout, and offline notebook preservation. It creates no live Auth0 users and does not certify real tenant settings. The real Domain/Client ID and dashboard allowlists must be supplied/configured separately.

References: [Auth0 React SDK](https://auth0.github.io/auth0-react/) and [official React quickstart](https://github.com/auth0/auth0-react).

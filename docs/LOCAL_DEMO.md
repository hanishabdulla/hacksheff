# Local demo troubleshooting

Run the app from `app/` with `npm run dev -- --host localhost --port 5175 --strictPort` and keep that terminal running. An already-open notebook can display saved pages after the server stops, but new CAD/physics imports still need the server. A root HTTP 200 alone does not verify lazy 3D workspaces.

Check the server with `lsof -nP -iTCP:5175 -sTCP:LISTEN`. After restarting it, reload the browser once: browsers and React can retain failed module imports. The workspace error screen offers **Reload app** for this case. Saved notebook data lives in browser IndexedDB and localStorage; it should not be cleared to fix a module import.

Vite caches are isolated by port. Startup detects manifests that refer to missing dependency or chunk files and rebuilds the disposable dependency cache. The physics workshop imports Drei's OrbitControls module directly rather than its aggregate entry. Generated widget programs and CSP files are only rewritten when their content changes, avoiding unrelated restarts while a demo is open.

Off-Grid mode blocks cloud tutoring and collaboration, not same-origin files. Physically disconnected demonstrations need the production build and an installed, fully cached service worker. Development TypeScript modules are deliberately not cached.

For macOS agent-launched demos, a session-scoped `launchctl submit` job can keep the server outside the coding process's lifetime. The local job used here is `dev.markr.demo5175`, with logs at `/tmp/markr-demo5175.log` and `/tmp/markr-demo5175-error.log`. Stop it with `launchctl remove dev.markr.demo5175` before starting another server on that port.

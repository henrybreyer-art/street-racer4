# Security policy

Please do not publish private room codes or deployment secrets. Report suspected vulnerabilities privately to the repository owner rather than opening a public issue with exploit details.

## Included safeguards

- Same-origin WebSocket handshake validation (`APP_ORIGIN` can pin a custom production origin; Render's `RENDER_EXTERNAL_URL` is used automatically).
- Random eight-character room codes, per-IP handshake/create/join throttles, per-socket message throttling, a room cap, and a connection cap.
- WebSocket payload size limits, server-side numeric bounds, heartbeat cleanup, and server-generated player names/colors.
- HTTP security headers, a Content Security Policy, a health endpoint, and no access to files outside `public/`.
- GitHub Actions checks syntax, runs the multiplayer integration test, and audits production dependencies before deployment.

These are practical baseline controls, not a guarantee that the application cannot be attacked. Keep the Node runtime and dependencies patched, protect GitHub/hosting accounts with MFA, restrict repository permissions, and rotate deployment secrets if exposed.
# Mini Tokyo Online — public multiplayer server

This package hosts your Mini Tokyo game and its room-code WebSocket relay on one public Node.js service. Keep deployment secrets only in GitHub Actions secrets and your hosting provider; never commit them to this repository. Anyone can view the source while this repository is public. Friends can join from different Wi-Fi networks using the same HTTPS game link.

## What multiplayer currently shares

Players in the same room see each other's character positions, names, and simplified vehicle models. The existing game simulation continues independently in each browser: missions, NPCs, traffic, police, inventory, money, vehicle damage, and world events are **not** shared or server-authoritative in this version. Rooms are held in memory and disappear when the last player leaves or the server restarts.

## Deploy publicly on Render

1. Push this package to the `main` branch of your GitHub repository. The game HTML is stored as a Brotli-compressed source file (`public/index.html.br`) and expanded by the build script before checks and deployment. Include the `.github/` folder, `public/`, `scripts/`, `server.js`, `package.json`, and `render.yaml`.
2. In Render, choose **New → Blueprint** and connect that GitHub repository. Render reads `render.yaml` and creates the Node web service. The service needs a persistent WebSocket-capable web process.
3. After the service is created, copy its **Deploy Hook** URL from the Render service settings.
4. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**. Name it `RENDER_DEPLOY_HOOK_URL` and paste the Render Deploy Hook URL as its value. Never put this secret in source code, chat, or the repository.
5. Open the live HTTPS URL for the service. The game uses `wss://` automatically when served over HTTPS. Create a room and send the eight-character code privately to your friends.

The Render blueprint disables the host's own automatic push deployment so that the included GitHub Actions workflow can run checks first. Every push to `main` runs JavaScript syntax checks, the multiplayer integration tests, and a high/critical production dependency audit. Only when all checks pass does GitHub Actions call the Render Deploy Hook. Pull requests are checked but do not deploy. The workflow secret is required for deployment.

For a custom domain, set the Render service environment variable `APP_ORIGIN` to the exact public origin, e.g. `https://play.example.com` (no path or trailing slash). On Render's default domain, the server uses `RENDER_EXTERNAL_URL` automatically.

## Updating the game safely

Make changes in your private GitHub repository and push them to `main`, or open a pull request and merge it after checks pass. GitHub Actions then deploys the checked version. Dependabot checks npm packages and GitHub Actions weekly and opens update pull requests. Review and merge those updates; the same tests and audit run before they can deploy.

Do not enable unattended automatic merging of dependency updates. An update can fix a vulnerability, but it can also introduce a breaking change. The workflow is intentionally set up to test updates before production deployment.

## Local development

Node.js 24.x is required (the Render runtime is pinned to 24.22.1). The WebSocket relay dependency is pinned to `ws` 8.23.1; npm creates a lockfile when you install locally. Run:

```bash
npm install
npm test
npm start
```

Then open `http://localhost:3000`. This local address is only for development; to play with friends on separate networks, use the hosted HTTPS URL.

## Baseline security protections

- Same-origin WebSocket handshake validation; `APP_ORIGIN` can pin a custom production origin.
- Eight-character random room codes, room and connection caps, and per-IP connection/create/join throttles.
- Per-socket message throttling, a small WebSocket message limit, bounded player coordinates, and a server-generated identity/color.
- WebSocket heartbeat cleanup, HTTP security headers, a Content Security Policy, a health endpoint, and static file access restricted to `public/`.
- CI tests and a production dependency audit before automated deployment.

These protections reduce common risks; they do not make any public service impossible to hack. Use MFA on GitHub and the hosting account, keep repository access restricted, protect the deploy-hook secret, and rotate it immediately if exposed. Room codes are temporary invitations, not accounts or strong user authentication. Anyone with a current room code can join until the room closes.
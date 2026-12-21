# Bughouse Chess Ladder

Web app for managing Elo-style ratings in bughouse chess — multi-client, real-time, file-backed.

**Stack:** React 18 + Vite (client, port 5173) · Node/Express (server, port 3000) · TypeScript · single `.tab` file as source of truth · no database.

## Quick Start

```bash
npm install && cd server && npm install && cd ..
cp server/.env.example server/.env   # edit: ports, origins, API keys
cd server && npm run dev              # Terminal 1
npm run dev                           # Terminal 2
```

**Access:** http://localhost:5173

## Architecture (short)

```
React SPA (src/)  →  DataService  →  localStorage (offline) | /api + SSE (server)
Express server (server/)  →  data/ladder.tab + doc/meta .tab files
Shared types/logic (shared/)  ← imported by both sides
```

- Multi-client sync: SSE push (`/api/ladder/events`) + 5.5s polling with overlap guard.
- Fetch-before-save merge on every save.
- Identity merge: club ladder is the source of truth for player identity across the 7 mini-game files.
- See [ARCHITECTURE.md](./ARCHITECTURE.md) for full detail, [SPECIFICATION.md](./SPECIFICATION.md) for the functional spec.

## Connecting (front door)

- Auto-detect: app probes `/health` on the origin, switches to SERVER mode.
- `#key=KEY` — bookmark link for current origin (fragment never reaches logs).
- `#config=1&server=URL&key=KEY` — full link-safe config.
- Legacy query form `?config=1&server=...&key=...` works but leaks the key to access logs — avoid.
- `?config=2` — reset to local mode.
- Drag-drop `.tab`/`.xls`/`.txt` onto the splash screen (local, no server).
- No key = view-only; the menu-bar "API Key" dialog verifies keys against `/api/auth/verify` before storing.

## Features

- Elo rating engine: hybrid Elo/blending, double-pass averaging, 4-player dual results.
- Enter Games mode: per-cell editing with error codes (1–11).
- Multi-client sync: SSE + polling, fetch-before-save merge.
- Mini-game tournaments: 7 code-identical mini-game files, identity merge, trophy reports.
- Admin: uploads/exports, backups (max 20), backup restore, print labels, admin lock.
- Ratings/trophy/activity reports, HTML print view.

## Configuration

- **Server:** see [SECURITY.md](./SECURITY.md) for env (`PORT`, `NODE_ENV`, `CORS_ORIGINS`, `ADMIN_API_KEY`, `USER_API_KEY`, `TAB_FILE_PATH`) and the production security model.
- **Deploy:** [README_INSTALL.md](./README_INSTALL.md); staging: [STAGING.md](./STAGING.md); scripts: [deploy/README.md](./deploy/README.md).

## Documentation

| Doc | Purpose |
|-----|---------|
| [SPECIFICATION.md](./SPECIFICATION.md) | Functional spec, config reference, endpoint reference, known limitations |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Architecture, multi-client sync design, decisions |
| [Tournament.md](./Tournament.md) | Mini-game tournament flow, identity merge, trophy algorithm |
| [TESTS.md](./TESTS.md) | Test suite: how to run, layout, current state |
| [STRESS_TEST.md](./STRESS_TEST.md) | Rating-convergence stress test |
| [SECURITY.md](./SECURITY.md) | Keys, CORS, rate limiting, production hardening |
| [USER_MANUAL.md](./USER_MANUAL.md) | End-user guide |
| [ADMIN_MANUAL.md](./ADMIN_MANUAL.md) | Administrator operations |
| [README_INSTALL.md](./README_INSTALL.md) | Production install |
| [AGENTS.md](./AGENTS.md) | Agent instructions (dev commands, conventions) |

Historical reference (not specs, no upkeep): [history/](./history/) — shipped planning docs and the previous session's audit summary. See the history files in-place for what they were.

## License

MIT

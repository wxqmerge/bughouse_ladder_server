# Architecture: Bughouse Chess Ladder

Deep-dive reference for developers. For deployment see [README_INSTALL.md](./README_INSTALL.md), for security see [SECURITY.md](./SECURITY.md), for functional spec see [SPECIFICATION.md](./SPECIFICATION.md), for admin operations see [ADMIN_MANUAL.md](./ADMIN_MANUAL.md).

## System overview

Client-server reimplementation of the VB6 Bughouse Chess Ladder. A React SPA (port 5173 dev / static prod) fronts an Express API (port 3000) that stores data in a single tab-separated file. Multi-client sync runs on SSE push with polling fallback. `shared/` holds the single source of truth for types and business logic, compiled and imported by both sides.

```
Browser (React SPA, same origin as API behind nginx)
  LadderForm / Settings / MenuBar
        |
        v
  dataService.ts        <- single entry point for all reads/writes
        |              |
        v              v
  localStorage      HTTP/REST + SSE
  (offline mode)          |
                         v
  Node/Express (port 3000)  ->  data/ladder.tab (+ mini-game files)
  routes: ladder / games / admin / print-layouts; middleware: auth, rate-limit, error
```

- **Frontend** (`src/`): React 18, TypeScript, Vite. Single-file build to `dist/`.
- **Backend** (`server/`): Node/Express, TypeScript, ESM. Build = compile shared → `tsc` → patch shared imports → flatten dist.
- **Shared** (`shared/`): types + utilities consumed by both sides. Compiled separately; generated `.js`/`.d.ts` are build artifacts (gitignored).
- **Data**: `ladder.tab` (server, gitignored) or `localStorage` (offline). No database, no user accounts.

## Client components

- **`App.tsx`** — root. Manages auto-detection (health check), SSE/polling startup, `refreshPlayers` plumbing.
- **`LadderForm.tsx`** — the entire ladder UI: grid, Enter Games mode, recalculate_and_save, merge orchestration, all menu actions. The only component that talks to the rating engine.
- **`storageService.ts`** — unified data access (LOCAL vs SERVER), localStorage keys, delta queue, pending deletes, save orchestration.
- **`dataService.ts`** — server communication with SSE push and polling fallback; `currentMiniGameFile` routes all operations to mini-game files when set.
- **userSettingsStorage.ts** - server URL + API key (separate, non-prefixed key). Keys expire after 14 days; it also stores the last working config for reconnect.

- **`shared/utils/debugUtils.ts`** — canonical `shouldLog(threshold)`; `src/utils/debug.ts` re-exports/delegates. Debug verbose by default (level 5).

Server-side the equivalents are `server/src/services/dataService.ts` (file I/O + locking), `server/src/services/tournamentService.ts` (mini-game persistence + identity merge), and `server/src/services/sseService.ts` (broadcast).

## Multi-client synchronization

### Fetch-before-save
Before saving, the client fetches server state and merges it with local state, so a client's unsaved entries survive another client's save. This is the single most important correctness rule in the system. NOTE: "Push to Server" on reconnect does NOT do this — it pushes local data directly. Always use "Pull from Server" first. (Documented accepted limitation; does not silently corrupt the ladder because the fetch-before-save pattern only relaxes when the two clients genuinely edit the same cell simultaneously — the second save wins.)

### SSE primary, polling fallback
- SSE endpoint: `/api/ladder/events` (unauthenticated by design — see SECURITY.md; events carry ranks/counts/file names only, never names or PII).
- Watching interval: polls every 5.5s with an overlap guard (skip if previous request pending). Health check at 30s.
- Change detection: hash of `{rank, gameResults}` of the player list; on mismatch, subscribers are notified.
- Background refreshes in `getPlayers()` are deduplicated with `activeRefreshCount`.

### Merge strategy
Two merge functions exist, with different jobs:

| Function | Job | Dedup |
|----------|-----|-------|
| `mergeServerWithLocal` | Save path — preserve local unconfirmed cells | Yes (`deduplicatePlayers`) |
| `mergeServerSnapshot` | Cache path — refresh localStorage snapshot from server | No |

Priority (both, with one difference below): **pending deletes > local unconfirmed > server confirmed > server default**. Locally typed cell wins only when it is unconfirmed AND the server has not confirmed that cell. The cache path additionally preserves local-only players (rows that don't exist server-side, e.g. unsaved adds).

### Pending deletes queue
Local deletes (`ladder_pending_deletes`, localStorage) are replayed on reconnect and merge as `null` cells. This is the mechanism that makes "delete cell" survive offline/reload.

### Offline resilience
Game entries persist to localStorage immediately; deletes queue in localStorage; pending deletes replay on reconnect.

## File formats

Two writers produce the `.tab` file — both 14 fixed columns + 31 round columns:

| Writer | Header | Used by |
|--------|--------|---------|
| `shared/utils/tabUtils.ts#playersToTabContent` | `Group\tLast Name\t...` (no version) | client + export |
| `shared/utils/tabUtils.ts#generateTabContent` | same + `\tVersion X` suffix (server variant) | server |

Both layouts are parseable by `parseTabContent`. Do not merge them into one layout casually — the two coexist by design (client-side export vs server-side import).

- **VB6 format** (original, kept parseable): `Group\tLast\tFirst\tRating\tRnk\tN Rate\tGr\tGms\tAttendance\tPhone\tInfo\tSchool\tRoom\t1..31`
- **LadderForm format**: `Rnk\tGroup\tLast\tFirst\tRating\tNew Rating\tGr\tGms\tAttendance\tPhone\tInfo`

## Architecture decisions

1. **SSE over WebSocket** — HTTP-compatible, nginx-friendly, one-way push is sufficient. WS was considered and rejected for complexity.
2. **Single-file data** — no database; human-readable and diffable. Consequence: bulk operations rewrite the whole file; no concurrent-write isolation beyond the in-process `withFileLock`.
3. **Fetch-before-save** — see above; preserves unsaved local edits.
4. **Double-pass rating calculation** — deliberate damping for new players; not a bug. See SPECIFICATION §2.3.
5. **Identity merge** — club ladder is the single source of truth for player identity. On mini-game read, identity is overridden by club ladder; on mini-game save, identity changes split to the club ladder while gameResults stay in the mini-game file. Implementation: `shared/utils/identityMerge.ts` (`mergeIdentityFromClubLadder`, `splitIdentityChanges`, `IDENTITY_FIELDS`). (Note: the stale `IDENTITY_MERGE_v1.3.4.md` doc claiming this was reverted was deleted; it is live.)
6. **Admin lock (60s)** — one client holds exclusive edit rights; force-acquire bypasses; auto-expiry after 60s; `refresh` resets `acquiredAt`.
7. **Shared-secret API keys** — no user accounts; both keys are shared club secrets. In production both are required (server refuses to start).
8. **Unauthenticated SSE** — `EventSource` cannot send headers; keying would put the key in the URL and re-introduce access-log leaks. Accepted risk; mitigated by metadata-only events + per-IP and global connection caps (see SECURITY.md).
9. **`MINI_GAME_FILES` order** — `shared/constants.ts` is the single source of truth (bughouse always last in `MINI_GAME_DIFFICULTY_ORDER`). The two arrays are re-exported from `shared/types/index.ts`.

## Sync configuration

| Parameter | Default | Location |
|-----------|---------|----------|
| SSE endpoint | `/api/ladder/events` | server |
| Poll interval | 5500ms | client (`App.tsx`) |
| Health check | 30000ms | client |
| Hash change detection | JSON of `{rank, gameResults}` | client `dataService.ts` |
| Overlap guard | skip poll if pending | client |

Server URL resolution order: localStorage (user settings) → same-origin auto-detect (`GET /health` with 3s timeout on `window.location.origin`) → local mode.

## SSE events

```
playerUpdated    cellCleared      ladderUpdated   deltasSubmitted   gameSubmitted
gamesSubmitted   miniGameSaved    miniGameWritten playersCopied   miniGamesImported
miniGamesCleared playerAdded      fileUploaded    backupRestored    resultsCleared
playerRemoved    miniGamesCleared
```

Admin broadcasts deliberately carry no names or player fields (metadata: ranks, counts, file names). The SSE route is excluded from the general API limiter so reconnect storms cannot lock out other traffic.

## Performance considerations

- 100 players × 31 rounds = 3100 cells; the full player list is loaded into memory (no pagination) and hashed on each poll — `<1ms`.
- SSE eliminates polling for idle periods (10 clients × 5.5s ≈ 110 GET/min overhead only when SSE drops).
- Fresh-server snapshot locally cached on every background refresh to avoid double-fetching.

## Known limitations

- "Push to Server" does not fetch-merge-first (use "Pull from Server").
- SSE is unauthenticated and carries metadata only.
- Local-mode data is lost if browser storage is cleared; no automatic backup.
- No search/filter; whole ladder is always loaded.
- Shared API key = shared-secret; no per-user identity.
- `.tab` file drops are not part of the app's failure model — the server auto-backs up to `data/backups/` (max 20).

## Historical reference

- `history/plans/` — shipped superpowers implementation plans (normalized-string cells, mini-game request-storm fix, club-ladder source of truth). These are history, not current specs; the current design lives here and in Tournament.md / SPECIFICATION.md.
- `history/agent-session-summary.md` — previous session's audit checkpoint (stale; the bugs it lists have since been addressed).

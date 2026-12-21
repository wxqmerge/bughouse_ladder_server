# Specification: Bughouse Chess Ladder

Functional specification. For architecture decisions and sync design, see [ARCHITECTURE.md](./ARCHITECTURE.md). For the full endpoint list see the appendix at the end. For deployment see [README_INSTALL.md](./README_INSTALL.md); for security see [SECURITY.md](./SECURITY.md).

## 1. System overview

The Bughouse Chess Ladder is a web application for managing Elo-style ratings in bughouse chess — each player is paired with a teammate and games involve two sides of two players. It tracks player identities, ratings, and game results across 31 rounds, producing trophy reports and activity reports. It supports offline standalone use (localStorage-only) and multi-client collaborative use over a central server with real-time push.

**Use cases:** scorekeepers enter game results (auto-calculated ratings); tournament directors follow changes in real time; admins import/export data and manage players across mini-games; players want accurate standings and trophies.

## 2. Functional requirements

### 2.1 Player management

- **Player** — `rank` (1–200, unique), `group`, `lastName`, `firstName`, `rating` (historical), `nRating` (calculated), `trophyEligible` (boolean, user-selectable), `grade` (freeform label), `num_games`, `attendance` (number), `info`, `phone`, `school`, `room`, `gameResults` ((string | null)[31]).
- Auth: create/update/delete require `X-API-Key` (user or admin key). Reads are public.
- **Critical:** identity fields (name, rank, group) reconcile across mini-game files and the club ladder — the club ladder is the source of truth (see 2.4).

### 2.2 Game result entry

- Result string form: `R1[R2][W|L|D|O][R3:R4][S]` — 2-player: `5W6`; 4-player (colon within each pair): `12:13W23:25`. A second result letter is a dual result (e.g. `4W5` means both pair members win).
- Parse failures produce error codes: incomplete entry, invalid format, self-play, duplicate ranks, missing result, too many results, incomplete 4-player, incomplete 2-player, rank > 200.
- **Critical:** the result string is the single source of truth for a game; rating calc, trophy report, and activity report all derive from parsed results.
- **Client-side convention:** an `_` suffix on a cell means "confirmed/saved"; without `_` it is local-unconfirmed. `parseEntry` strips it; it is never stored in the hash.
- **Critical:** opponent cells auto-fill with the reciprocal result on entry (e.g. `4W5` → `4L5`).

### 2.3 Rating calculation

- **›10 games (Elo):** `newRating = current + K · (actual − expected)`, `expected = 1/(1 + 10^((opp − mine)/400))`.
- **‹10 games (blending):** `newRating = (current · numGames · blendFactor + opposingPerfRating) / (numGames + 1)`, `opposingPerfRating = ownRating + multiplier · (WLD perfs)`.
- Multiplier: 400 × perfMultiplierScale for 2-player, 200 for 4-player.
- **Double-pass averaging:** Pass 1 computes nRating from original state; Pass 2 feeds Pass 1's nRating back in (dampening effect for new players). Final = round((pass1 + pass2) / 2). **Deliberate — do not remove.**
- `nRating < 1` clamps to 1. `num_games = 0` players are capped at 1800 init.
- **Knobs:** `kFactor` (20, UI-configurable, 1–100, `ladder_settings`); `blendingFactor` (0.99, hardcoded default, overridable per-call, used by mini-games); `perfMultiplierScale` (0.5, hardcoded default, overridable per-call).

### 2.4 Mini-game / tournament management

- Mini-games are a **special case**, not the default flow. Selecting a mini-game title activates tournament mode: each of the 7 mini-games gets its own `.tab` file (all exist simultaneously).
- **All 7 files are code-identical** — same player copy logic, file saving, trophy calculation, export. No bughouse-specific path.
- **Storage:** server mode → `data/` files; local mode → `localStorage` (one entry per file, prefixed `mini_game_`). Both go through the same `MiniGameStore` interface.
- **Identity merge (live):** club ladder is the single source of truth for identity. On read, mini-game identity is overridden from club ladder (`mergeIdentityFromClubLadder`); on save, identity changes split to the club ladder while gameResults stay in the file (`splitIdentityChanges`). File format unchanged.
- **Trophies:** per tournament, computed independently (see Tournament.md). The trophy report is generated as a `.tab` file.
- **New Day vs tournament:** New Day resets ratings, clears results, advances the title; tournament mode switches files FREELY in any order without New Day.

### 2.5 Multi-client synchronization

- Primary: SSE (`/api/ladder/events`). Fallback: polling every 5.5s with overlap guard; hash-based change detection.
- **Fetch-before-save** is the core pattern: fetch server state → merge (pending deletes > local unconfirmed > server confirmed > server default) → process → save merged.
- **Known limitation:** "Push to Server" on reconnect does NOT fetch-merge-first; use "Pull from Server".
- **Concurrent edits:** two clients editing the same cell — second save wins (fetch-before-save reduces the window, does not eliminate it).

### 2.6 Admin lock

- One client holds exclusive edit rights. Endpoints: `/api/admin-lock/acquire`, `/force`, `/release`, `/refresh`, `/status`.
- **60s auto-expiry** (`ADMIN_LOCK_TIMEOUT` in `adminLock.service.ts`). `refresh` resets `acquiredAt`. Force-acquire bypasses (returns previous holder info). Expired locks are treated as free.

### 2.7 Configuration & setup

- URL params (applied via `history.replaceState`, then cleared):
  - `#key=KEY` — preferred: connect to current origin with key (fragment never reaches logs)
  - `#config=1&server=URL&key=KEY` — link-safe full config
  - `?config=1&server=...&key=...` — legacy query form (kept for back-compat; key lands in server logs)
  - `?config=2` — reset to local mode
  - `?config=3&file=URL` — load remote `.tab`/`.xls`
  - `?config=4` — clear game results, keep player data (confirm dialog)
- Auto-detection: GET `/health` on `window.location.origin` (3s timeout); treat responds/404/401/403 as server-up.
- Drag-drop `.tab`/`.xls`/`.txt` on the splash screen (local, no upload).
- No key = view-only mode; the API Key dialog verifies keys against `/api/auth/verify` before storing; stored keys expire after 14 days.

### 2.8 Print labels

- Browser-side print view; 20 or 30 labels/page; user-configurable field layout (x/y/font per field, percentage offsets). Layouts stored on server (`server/data/print_layouts.json`) and in localStorage.

### 2.9 File import/export

- Import: `.tab`/`.xls`/`.txt` upload; deduplicates players; reconciles identity with club ladder.
- Export: `.zip` bundle (ladder + mini-game files + trophy report).

## 3. Non-functional requirements

| Requirement | Target |
|-------------|--------|
| SSE latency | < 100ms push |
| Polling fallback | < 5.5s |
| Scale | ~100 concurrent clients; ≤200 players |
| Hash computation | < 1ms for 200 players × 31 rounds |
| Request size | 1 MB (configurable) |

**Security model:** two-tier API keys (`ADMIN_API_KEY` → admin routes; `USER_API_KEY` → writes). No cookies/sessions. `CORS_ORIGINS` allowlist (validated at startup; production requires explicit origins). Rate limiting: 5000 req/15min general, 500 req/15min writes, 1200 req/min admin-lock polling, 120 SSE connects/IP/15min + global cap 200. Helmet + CSP in production. See SECURITY.md.

**Reliability:** localStorage-only mode persists data; offline resilience via delta queue + pending deletes; SSE deduplication (writer event filtered client-side).

**Observability:** one-line request logging (IP, method, path, status, duration); `X-Debug-Level` header; 30s SSE heartbeat; extensive gated debug logging (levels 0–5).

**Compliance:** no PII beyond club contact info (phone, school, room, info); no auth tokens, passwords, or payment data.

## 4. Data model

**PlayerData** — single composite type, all fields on one object (see 2.1).

**Match** — `player1..4` ranks, `score1,score2` codes (O=0, L=1, D=2, W=3), `side0Won`.

**LadderData** — `header`, `players`, `rawLines`.

**Constraints:** rank unique per ladder (dedup on import); ranks 1–200; no two players in the same game share a rank; 4-player games need 4 valid players; 2-player games need 2.

**Lifecycle:** players added via admin import, manual entry, or club-ladder→mini-game copy; ratings recalculated on save; identity reconciled on mini-game write; game results entered via cell edit, batch submit, or Enter Games mode. Deleted via cell delete or player removal from all ladders.

## 5. Workflows (abbreviated)

**Enter a game:** parse → validate (error dialog with code + corrected string) → fill opponent cell → mark unsaved → queue delta.

**Save:** fetch-before-save → merge → process matches → double-pass ratings → repopulate game results → save PUT → SSE broadcast. Errors block save (codes 6/10/11).

**Multi-client sync:** Client A saves → SSE → Client B refreshes within <100ms. On SSE drop, polling catches the change within 5.5s.

**Reconnect:** reconnect dialog → "Pull from Server" (fetch-merge-save) or "Push to Server" (direct save, risky) → pending deletes replay.

**New Day:** errors block → transform (ratings finalize, results cleared, attendance reset, title advances) → save → reload.

**Mini-game import:** parse bundle (ZIP or concatenated `=== fileName ===` sections) → per-section parse + dedup → write → reconcile identity.

## 6. Configuration reference

**Server env:** `PORT` (3000), `NODE_ENV`, `CORS_ORIGINS` (comma-separated origins), `ADMIN_API_KEY`/`USER_API_KEY` (required in production), `TAB_FILE_PATH` (./data/ladder.tab), `REQUEST_SIZE_LIMIT` (1mb).

**Client settings** (localStorage under URL-derived prefix `ladder_<host>[_path]_`):

| Key | Contents |
|-----|----------|
| `ladder_settings` | `showRatings`, `debugLevel` (0–20), `kFactor` (1–100) |
| `ladder_players` | local play data (offline/cached snapshot) |
| `ladder_delta_queue` | pending deltas until next flush (5s interval) |
| `ladder_pending_deletes` | queued cell deletions |
| `ladder_pending_newday` | staged New Day operation |
| `ladder_user_settings` | server URL, API key (`apiKeyRole`, `apiKeyTs`) - 14-day TTL |
| `ladder_last_working_config` | last known-good server + key (reconnect dialog) |
| `mini_game_<fileName>` | mini-game files (unprefixed localStorage) |
| sessionStorage `ladder_client_id` | per-tab client id (unprefixed) |
| `data/tournament_state.json` | tournament mode state (server mode, on disk) |

`blendingFactor` and `perfMultiplierScale` are NOT stored client-side; hardcoded defaults in `shared/utils/hashUtils.ts`, overridable via function options.

## 7. Architecture decisions (see ARCHITECTURE.md for full rationale)

- SSE over WebSocket; single-file .tab; no database; fetch-before-save; double-pass damping; admin lock with 60s expiry; club-ladder identity merge; shared-secret keys; unauthenticated SSE (metadata only); mini-games code-identical.

## 8. Known limitations & current bug state

**Accepted limitations (by design, documented):**
- "Push to Server" does not fetch-merge-first — use "Pull from Server".
- SSE is unauthenticated; events carry ranks/counts/file names only.
- Local-mode data lost if browser storage is cleared.
- No pagination; no search; no per-user accounts.
- Deploy bookmark scripts (`deploy/verify.sh`, `deploy/admin-urls.sh`, `deploy/create_html.sh`) print plaintext keys to stdout by design (fragment keys never hit access logs).
- Legacy `?config=1&...&key=...` query form kept for customer bookmark back-compat (key lands in access logs).
- `?override=true` upload bypass kept (explicit admin flag).

**Currently open / needs owner action (not in code):**
- Root `.env` (untracked): `NODE_ENV=production` without `USER_API_KEY` — runtime footgun; `server/.env` supplies both keys in practice. Add the key or remove the file.
- Root `.env` CSP/CORS wiring is owned by deploy pipeline, not the app.

**Regression-relevant known bugs (fixed in this audit, verified):**
- `detectMissingRanks()` always returned `[]` (wrong filter) — fixed; the "Missing ranks" warning is now live in the UI.
- Raw attacker-controlled input logged unconditionally (`hashUtils.ts`) — now gated behind `shouldLogDebug(2)`.
- `PUT /api/admin/tournament/update-player-in-all` accepted arbitrary fields → now whitelist/type-checked (`server/src/playerFields.ts`).
- Deploy bookmark file contained plaintext keys with default permissions → now `chmod 600`.
- `rotate-key-all.sh` sed-rewritten keys could corrupt `.env` if keys contained `\`, `&`, `/` → now escaped via `ladder_escape_sed_replacement()`.

## Appendix: endpoint reference

**Ladder** (`/api/ladder`): `GET` (public), `GET /:rank` (public), `PUT /` (write), `PUT /:rank` (write, rank immutable — `server/src/playerFields.ts` whitelist), `DELETE /:rank/round/:roundIndex` (write), `POST /batch` (write), `POST /mini-games/write` (write), `GET /mini-games/read` (public), `GET /mini-games/check` (public).

**Games** (`/api/games`): `POST /` (write), `POST /batch` (write).

**Admin** (`/api/admin/*`): `POST /upload` (admin), `GET /export`, `GET /backups`, `POST /backups/restore/:filename`, `GET /backups/preview/:filename`, `DELETE /backups/:filename`, `POST /tournament/import`, `POST /tournament/import-single`, `POST /tournament/copy-players`, `POST /tournament/save-mini-game`, `POST /tournament/write-mini-game`, `POST /tournament/clear-mini-games`, `POST /tournament/clear-empty-mini-games`, `POST /tournament/add-player-to-mini-games`, `POST /tournament/remove-player-from-all`, `PUT /tournament/update-player-in-all`, `GET /tournament/read-mini-game` (user key OK), `GET /tournament/check-mini-games` (user key OK), `GET /tournament/export`, `GET /tournament/trophies` (user key OK), `GET /activity-report`, `POST /clear-results`, `GET /export-mini-data`, `GET /tournament/*` partial reads.

**Print layouts** (`/api/print-layouts`): `GET` (public), `POST` (write), `DELETE /:name` (write).

**Auth**: `GET /health` (public; includes live `env`); `GET /api/auth/verify` (key in `X-API-Key`).

**SSE**: `GET /api/ladder/events` (unauthenticated).

**Admin lock** (`/api/admin-lock`): `POST /acquire`, `POST /force`, `POST /release`, `POST /refresh`, `GET /status` (admin key).

**Auth note:** `requireUserKey` admits user or admin key; `requireAdminKey` admits admin key (except read-only `/tournament/*` reads which admit user keys).

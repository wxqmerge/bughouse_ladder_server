# Tournament Flow

Mini-game tournaments are a **special case**, not the default flow. All 7 mini-games are code-identical (same copy logic, saving, trophy calculation, export) — no bughouse-specific path.

## Core concept

When a tournament runs, each mini-game — BG_Game, Bishop_Game, Pillar_Game, Kings_Cross, Pawn_Game, Queen_Game, Bughouse — gets its own saved `.tab` file. All 7 files exist simultaneously. New-Day is **disabled** during tournament mode; the admin switches between mini-games freely through the title menu.

```
Admin selects mini-game title (e.g. BG_Game) from File menu
  → tournament mode activates automatically
  → players + ratings copied to bg_game.tab
  → status banner appears with quick actions
  → play → switch → play more → … (any order, files accumulate independently)
  → Export Tournament Files (ZIP of all 7) / Generate Trophies / Clear Mini-Games
```

## Storage (dual-mode)

Server mode: files in `data/` (`bg_game.tab` … `bughouse.tab`). Local mode: localStorage entries (`mini_game_*`). Both modes share the same `MiniGameStore` interface (`server/src/services/tournamentService.ts` for server, `src/services/miniGameLocalStorage.ts` for local); dataService routes all mini-game operations through whichever store is configured.

File naming: spaces → underscores (`Kings_Cross` → `kings_cross.tab`).

## Mini-game switching

Switching to a title sets `currentMiniGameFile` — all subsequent operations (`getPlayers`, `savePlayers`, `submitGameResult`, `updatePlayer`, `clearPlayerCell`, refresh) route to that file:

- **New file (doesn't exist):** copy players + ratings from the currently active file, add any new players, start with empty gameResults, save, switch data source.
- **Existing file:** load existing file (accumulated results preserved), resume.
- **Switch back to Ladder:** confirmation dialog ("End tournament and switch to Ladder?"); files persist on disk regardless until "Clear Mini-Games" is clicked in Settings.
- **Multi-client:** each client's `DataService` tracks its own `currentMiniGameFile` — no cross-contamination.

## Identity merge (live)

Club ladder is the single source of truth for identity:
- **Read**: mini-game view overrides identity fields from the club ladder (`mergeIdentityFromClubLadder`); gameResults preserved from the file. Players not in the club ladder keep their file identity.
- **Save**: `splitIdentityChanges` — identity updates write to the club ladder; gameResults write to the mini-game file.
- **Implementation**: `shared/utils/identityMerge.ts` (`IDENTITY_FIELDS`, `mergeIdentityFromClubLadder`, `splitIdentityChanges`, `isIdentityField`).

## `num_games` accumulation

New Day increments `num_games` per-day (`(player.num_games || 0) + gameCount`). With identity merge, `num_games` propagates to the club ladder on save and merges back on next read — cumulative across a week of 7 files.

## Trophy awarding

Trophies are awarded per tournament (club ladder section and mini-game tournament section are independent — one trophy file, two independently-ranked sections).

**Rules (both modes):** one trophy per player, first-come-first-served by award order; if top-ranked player already has a trophy, fall through to next eligible; if any grade gets trophies, ALL grades get trophies; ties are acceptable (better too many than too few); trophy count is a floor (`ceil(active / 3)`), not a cap — 1st/2nd places and grade trophies are always awarded.

### Club ladder
Let t = ceil(activePlayers / 3): 1st/2nd/3rd overall (always) → Most Games (always) → grade 1st (if t > 4) → grade 2nd (if trophies remain) → grade 3rd (if trophies remain).

### Mini-game tournament
For each completed mini-game: run 5 rating recalcs first (stability). Let m = completed mini-games, t = ceil(unique active players / 3):
1. 1st place per completed mini-game (hardest first: Queen → Pawn → Kings_Cross → Pillar → Bishop → BG_Game → bughouse; one trophy each).
2. 2nd place per completed mini-game (only if t > m). Same ordering.
3. Grade 1st place (only if t > 2·m) — one trophy per grade.

A player is "active" if they have at least one valid game result; mini-game actives are deduplicated by name across files.

### Trophy report format
```
<url-prefix>-trophies_YYYY-MM-DD.tab

Club Ladder            (if club results exist)
  AWARDED TROPHIES
  Rank | Player | Trophy Type | Mini-Game/Grade | Gr | Rating | Total Games | Games Played

(Mini-game tournament  — if mini-game results exist; independent rank 1..N)
  AWARDED TROPHIES
  ...
```
If both tournaments have results, a blank line separates sections. If only one has results, only that section appears.

## Clearing mini-games

"Clear Mini-Games" deletes all 7 files + ends tournament (results are not preserved). "Clear All" (Settings) deletes club ladder game results. Both paths always call `clearMiniGames()` regardless of mode.

## Export

`GET /api/admin/tournament/export` → ZIP of all 7 `.tab` files (+ club ladder). Local mode returns a combined text blob with `=== filename.tab ===` headers (no ZIP in localStorage).

## Local mode parity (verified)

Trophy generation (5 recalcs per file), import (`.txt`/`.zip` via jszip), export (real ZIP via jszip), player matching (case-insensitive `lastName + firstName` key), game-result merging (`mergeGameResults` — fills old results where current is empty), and all `MiniGameStore` methods — all identical across modes.

## Testing

```bash
cd server && npm run test:run test/tournament.test.ts           # core
cd server && npm run test:run test/tournamentExtended.test.ts   # trophy gen, stress
```

Output files land in `server/output/stress-test/` (gitignored build artifacts).

## Key design decisions

1. Mini-games are separate ladders (same players, independent results, file-per-game).
2. No New-Day in tournament mode — switching uses player copy logic.
3. Existing results are preserved on switch-to existing file; results merge across sessions of the same mini-game.
4. Files persist after switch-away; only "Clear Mini-Games" deletes them.
5. Identity split on save keeps the club ladder canonical.
6. No cross-ladder integration — admin exports files for archival instead.
7. Trophies generated at end of tournament, not tracked live as `trophyEligible` column.
8. Partial tournaments supported — only award completed mini-games.

## Open questions

(none)

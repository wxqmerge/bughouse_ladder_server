# Test Suite

Vitest v4 across the client (jsdom) and server (node). No CI configured.

## Running

```bash
npm run test:run          # client suite (root)
cd server && npm run test:run   # server suite
npm run test:coverage     # v8 coverage report
```

Single file: `npm test src/test/unit/ratingFormula.test.ts`
Single test name: `npm test -t "should return 0.5 when ratings are equal"`

## Current state (2026-12-03)

| Suite | Files | Tests |
|-------|-------|-------|
| Client (root) | 59 | 997 |
| Server | 14 | 225 |
| **Total** | **73** | **1,222** |

All pass. Server tests additionally cover tournament operations (`test/tournament.test.ts`, `test/tournamentExtended.test.ts`).

## Layout

```
src/test/
  setup.ts                  # jsdom setup + jest-dom
  fixtures/players.ts       # shared player fixtures
  unit/                     # rating, migration, settings, admin lock, conflict detection, etc.
  shared/                   # identity merge, dedup, normalization, tab utils
  components/               # LadderForm, MenuBar, Settings gating
server/test/                # admin lock, auth, backup, tournament, mini-games
```

Framework: Vitest v4 · client jsdom · server node · globals enabled · `import.meta.env`/`vi.mock()` for boundaries.

## Categories

**Rating & calculation** — Elo probability formula; blended/Elo hybrid; 4-player dual results; double-pass averaging; stress test (20/50/100/150 players, 2p/4p, ng0/mixed/ng20 — see STRESS_TEST.md).

**Parsing & validation** — `parseEntry` (2p/4p formats), normalization (all permutations of same game must be identical), conflict detection (2p vs 4p never conflict), entry error codes.

**Localization/settings** — server URL normalization, user settings save/load round-trip, K-factor (1–100) and debug level (0–20) clamping, export filename, localStorage key prefixing, client ID.

**Admin & lock** — admin lock acquire/release/force/refresh/status, override dialog, isAdmin propagation (LadderForm → App → Settings), admin vs user gating.

**Data service & sync** — merge/snapshot behavior, pending deletes queue, delta flush, batch buffer, save orchestration.

**Server** — auth middleware exports, admin lock lifecycle, backup rotation, tournament/export/trophy generation, mini-game read/write.

## Writing tests

**Client**
```typescript
import { describe, it, expect } from 'vitest';
import { fn } from '../../../src/path';

describe('fn', () => { it('does something', () => { expect(fn(x)).toBe(y); }); });
```

**Server** (same shape, `import ... from '../src/services/x.js'`).

**Component** (`@testing-library/react`) — `render(<X />)`, semantic queries (`getByRole`, `getByText`).

## Best practices

- `waitFor()` for async work; reset shared state in `beforeEach`.
- Prefer behavioral assertions over implementation details.
- `beforeEach`/`afterEach` for mutable server-side state.
- Backup creation is skipped in test runs (`VITEST` env) to avoid file I/O.
- Tests must not depend on wall-clock timing; polls/timers are by `vi.useFakeTimers()` or injected delays.

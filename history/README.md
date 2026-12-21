# History (not maintained)

Everything in this folder is **historical reference, not a spec**. These were written before the current release and may contain stale claims, unchecked plan checklists, and superseded designs. They are kept for archaeology, not current truth.

## Contents

- `plans/2026-05-26-enter-games-normalized-string.md` — plan for normalized game-cell strings (**shipped**, see `ARCHITECTURE.md`)
- `plans/2026-05-26-fix-mini-game-request-storm.md` — mini-game request-storm fix (**shipped**, dedup via `activeRefreshCount`)
- `plans/2026-05-28-club-ladder-source-of-truth.md` — club ladder identity merge (**shipped**, see `ARCHITECTURE.md`)
- `agent-session-summary.md` — previous session's audit/work checkpoint (**stale**: the bugs it lists have since been addressed; do not treat as the current bug state)

## What was deliberately deleted (not kept)

These were obsolete and removed:
- `ADD_PLAYER_FLOW_TRACE.md`, `ENTER_RECALCULATE_SAVE_TRACE.md` — console-trace dev logs (the flows live in `ARCHITECTURE.md` and `src/components/`)
- `IDENTITY_MERGE_v1.3.4.md` — historical record claiming identity merge was reverted; it is live. The design is in `ARCHITECTURE.md`
- `recalculation_new.md` — stale VB6-match refactor notes (the algorithm spec lives in `SPECIFICATION.md`)
- `tooltip.md` — proposed-tooltip design doc; tooltips are implemented as inline `useTooltips` calls in the components
- `uml-diagram.md` — stale UML (e.g. `attendance: string` vs `number`); not kept in sync with code
- `test_output.txt` — stale test-run dump; live counts live in `TESTS.md`

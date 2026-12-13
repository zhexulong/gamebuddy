# `tools/`

Operational scripts, live-run drivers, benchmarks, fixtures, and shared gate/runner libraries.

## Layout

- `lib/` — Shared libraries imported by gates, runners, and audits.
- `live-run/` — Multi-day and surface live-run orchestration, verdict evaluation, and analysis.
- `scripts/` — Build, CI, and workspace maintenance scripts.
- `perf/` — Performance benchmarks and profiling harnesses.
- `conformance/`, `assertions/`, `ast-grep/`, `baselines/`, `fixtures/` — Shared test/conformance inputs and baselines.
- `prelive.mjs`, `live-action.mjs`, `live-program.mjs` — Primary pre-live and single-slice entrypoints.

> Note: Domain gates (`check-*.mjs`, `audit-*.mjs`) belong in [`gates/`](../gates/README.md) rather than `tools/`.

## Feedback loop

- `pnpm verify --changed --dry-run` prints a local plan. Omit `--dry-run` to execute it. Fast runs changed Stardew eval tests; Focused follows local imports to their tests. Other inputs, missing coverage, structural changes, untracked files and an empty diff select Full (`pnpm prelive`). Never substitute a reduced run for integration or release checks.
- [Stardew decision experiments and rejected hypotheses](eval/stardew/experiment-ledger.md)

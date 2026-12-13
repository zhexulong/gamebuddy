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

- `pnpm verify --changed --dry-run` prints a local plan. Without `--dry-run`, it runs that plan. A clean checkout compares with `HEAD^`; `--base <revision>` compares that revision with the working tree. Fast runs changed tests. Focused follows traced imports across Stardew eval, `tools/lib/`, `live-action`, Host TypeScript (including Host→Tools `loadHostTestModule` loaders), and `integrations/stardew/` C# (`Core.Tests` + Host wire parity for `Core`; `Integration.Tests` with class filters for `*Tests.cs`). Untracked files, structural changes, non-leaf dynamic imports, shared protocols/fixtures, and unclassified inputs select Full (`pnpm prelive`). Local plans never replace integration or release checks.
- `node tools/live-action.mjs --action equip_tool --warm-equip --save-name <single-player-fixture> --dry-run` checks the plan. Omit `--dry-run` only on an idle isolated fixture. The first and second cycles share one boot. Both must equip, restore, and match fresh observations. A mismatch ends the run and requires a new cold launch; the worker never resumes the failed action.
- [Stardew decision experiments and rejected hypotheses](eval/stardew/experiment-ledger.md)

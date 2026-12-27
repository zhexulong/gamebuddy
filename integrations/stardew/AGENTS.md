# Stardew Mod & Game Action Guidelines

This directory owns the Stardew Valley SMAPI integration, native action seams, and action-development contracts (`integrations/stardew/action-development/ACTION_RUNBOOK.md`).

## Authority & Boundaries
- **Mod is the single authority** for action metadata (name, sentence, target kinds), argument bounds, player capability policy (`config.json` with `ActionPolicyVersion: 1`), and typed execution/chore receipts. Host and browser layers hold restrictive projections only.
- **No duplicated search or scoring on the Mod**: Pure text matching lives on the Host; the Mod publishes the destination index (`TryDestinationIndex`) and never duplicates search/ranking logic.
- **Game-thread-only**: All Stardew/SMAPI APIs execute on the game thread (`BridgeProtocol` / `BridgeSession` drained via `UpdateTicked`). Never call game APIs from background tasks.
- **Multiplayer-synced facts only**: Before publishing a field for remote players (`otherFarmers`), verify its `NetFields` / `NetEvent` replication in `ref/external/StardewValleyDecompiled/`; guard fields that reset flags fail to clear (e.g. `FishingRod.whichFish` stays stale after `doDoneFishing`).

## Action Implementation Invariants
- **Self-contained actions**: Every tool action declares its own tool and preconditions via a unified guard-first preamble; plans never require a separate `equip` step before an action.
- **Sync & async terminals**: Synchronous native operations may return an immediate terminal instead of `accepted`; callers and tests must accept either path and assert the terminal.
- **Structured, layer-specific refusals**: Every refusal must name the refusing layer, node/action, and what was compared. Distinct physical causes (e.g., bare tile vs. stone) keep distinct refusal codes.
- **Zero workarounds**: Establish a red check first. Never add arbitrary sleeps, retry loops, or compiler suppressions (`#pragma warning disable`) to paper over game-thread timing.

## Action Lifecycle
1. **Freeze boundary**: Prefer `Reuse` or `Compose` over `Split/new`. Verify the native seam (`ref/external/StardewValleyDecompiled/`) and freeze `Given / When / Then`, postconditions, and non-goals before coding.
2. **Implement**: Deliver one connected path (`request → game-thread admission → native commit → terminal receipt → fresh postcondition`).
3. **Close**: Run deterministic package checks, runner contract gates, and a single-action live slice (`tools/live-action.mjs`, see `tools/live-run/AGENTS.md`). Never relabel static setup or incomplete evidence as a live pass.
4. **Publish**: Update Mod catalog/policy authority first, then update restrictive Host/protocol projections.

## Build & Fixture Deployment
- **Never rebuild or deploy while Stardew/SMAPI is running**, and **never touch** `D:\Steam\steamapps\common\Stardew Valley\Mods`.
- **The built release is the single source of the Mod**: `integrations/stardew/bin/Release/net6.0/` (Release has no `.pdb`), passed as `--release-dir`. Multiplayer runs stamp `GameBuddy.Stardew.dll` and `manifest.json` (plus `GameBuddy.Stardew.pdb` only when present) from `releaseDir` into each armed run-root profile inside `armGateProfiles`, refusing `built_mod_missing:<path>` when absent and verifying the copied DLL SHA256. Stale pre-copied DLLs under `stardew-profiles/A-host` / `A-ai-client` are not deployment authority and must not block a run.
- `tools/lib/deployed-module-identity.mjs` guards the shared fixture copy used by single-action slices: copy `GameBuddy.Stardew.dll` + `manifest.json` from the Release directory to `%LOCALAPPDATA%\GameBuddy\stardew-fixtures\mods\GameBuddy` and confirm identical SHA256s before launching a single-action live run.

## Verification Commands
- **Decompiled-source coverage** (zero-LLM static checks: whether Stardew engine mechanisms/fields are actually exposed by the Mod — distinct from rung-2 LLM visibility A/B and the full empirical routing table in `tools/live-run/AGENTS.md`):
  - `node gates/stardew/audit-stardew-state-coverage.mjs` — compares decompiled engine state against exposed Mod snapshot/state families.
  - `node gates/stardew/check-stardew-geometry-coverage.mjs` — checks spatial/geometry derivations (e.g. sprinkler/scarecrow coverage) against engine rules.
  - `node gates/stardew/check-stardew-native-source-closure.mjs` — checks native engine-member/mechanism closure across decompiled references.
- **Mod build** (0 warnings, 0 errors; `TreatWarningsAsErrors`):
  `dotnet build integrations/stardew/GameBuddy.Stardew.csproj -c Release`
- **Action package & runner contract gates**:
  `pnpm --dir integrations/stardew/action-development action:ci`
  `pnpm audit:stardew-native-local-runner-contract`
  `pnpm test:stardew-native-local-runner-fixture-contract`
- **Single-action live slice** (replaces retired `action:preflight` / `action:run-live`):
  `node tools/live-action.mjs --action <actionId>`

# Luanti second-implementation probe

Minimal real-game reference probe for the `gamebuddy.adapter/v1` NDJSON stdio contract. It proves a non-Stardew game can declare a capability subset, receive observations, execute native node/entity actions with receipts and postconditions, deliver speech, and settle a STOP without the Stardew Farmhand/LAN/Cabin topology.

This is a probe, not a production Adapter or public SDK.

## Requirements

- Node 24.
- A local Luanti 5.18.1 Windows x64 installation with the official `minetest_game` game present under `games/`.
- Set `GAMEBUDDY_LUANTI_ROOT` to the Luanti installation root (the directory containing `bin/luanti.exe` and `games/`).
- For the Host-path probe: Windows PowerShell 5.1 and Host test artifacts built with `node host/scripts/build-test-artifact.mjs` (or `pnpm --dir host build:test`).

The probes create their disposable worlds, channels, and evidence under `.tmp/luanti-second-implementation/`. They only install their own worldmods (`worldmods/gamebuddy_probe` or `worldmods/gamebuddy_lua_adapter`) and write a minimal `world.mt`; no game assets are committed.

## Adapter-path probe

```sh
GAMEBUDDY_LUANTI_ROOT="/path/to/luanti-5.18.1-win64" node tools/luanti-second-implementation/run-adapter-probe.mjs --variant=headless
GAMEBUDDY_LUANTI_ROOT="/path/to/luanti-5.18.1-win64" node tools/luanti-second-implementation/run-adapter-probe.mjs --variant=client
```

Overrides: `GAMEBUDDY_WORLD`, `GAMEBUDDY_EVIDENCE_DIR`, `GAMEBUDDY_PORT`, `GAMEBUDDY_LUANTI_EXE`, `GAMEBUDDY_CONTRACT_INDEX`.

The `client` variant launches a real Luanti client (`probe_player`), observes join and formspec exposure, and runs speech with recipient count 1. Both variants validate every protocol frame with the compiled contract, clean up only PIDs the probe started, and fail if residual Adapter/server/client processes remain.

## Host-path probe (Lua adapter mod)

`run-host-probe.mjs` drives the production Host path explicitly:

- `GameAdapterProcessHost` launches the Windows stdio helper (`windows-player-launched-ai-client-job.ps1`), which launches `bridge/stdio-file-bridge.ps1`.
- The PowerShell 5.1 bridge carries Host NDJSON from stdin into `world/gb_channel/inbox.ndjson` and starts the real Luanti server.
- `worldmods/gamebuddy_lua_adapter/init.lua` reads the inbox, answers on stdout, records `world/gb_channel/transcript.ndjson`, and writes `world/gb_channel/state/lua-adapter.json`.
- The probe scans upward from `y=24` in five columns for a registered non-`default:stone` node, because a fresh world's mapgen surface height varies by seed; it places `default:stone` there and verifies the native `set_node` postcondition and revision bump.
- `createExternalAdapterGameIntegrationAdapter` projects the Host process host as a `GameIntegrationAdapter`; `probe-descriptors.mjs` is the single source for the declared catalog and claim tuple.
- `gate-c-schema.mjs` validates the real Lua transcript frames with Ajv 2020 against `host/contracts/game-adapter.schema.v1.json` and derives illegal mutations from the same schema artifact.

Run it on Windows with Luanti 5.18.1 assets available:

```sh
GAMEBUDDY_LUANTI_ROOT="/path/to/luanti-5.18.1-win64" node tools/luanti-second-implementation/run-host-probe.mjs
```

Overrides: `GAMEBUDDY_LUANTI_EXE`, `GAMEBUDDY_PORT`, `GAMEBUDDY_CONTRACT_INDEX`, `GAMEBUDDY_ADAPTER_PROCESS_MODULE`, `GAMEBUDDY_ADAPTER_INTEGRATION_MODULE`.

Evidence is written under `.tmp/luanti-second-implementation/host-probe/`:

- `evidence/host-probe-adapter-path.json` — full checks, receipts, observations, admission, residual processes, and status.
- `evidence/server.log` — real Luanti server log.
- `evidence/adapter-runtime.json` — PIDs and exit code for the bridge and Luanti processes.
- `evidence/gate-c-ajv.json` — Gate C Ajv schema summary for the real transcript.
- `world/gb_channel/transcript.ndjson` — real bidirectional Lua/Host transcript.
- `world/gb_channel/state/lua-adapter.json` — final Lua adapter runtime state.

The probe exits `0` only when every check passes, Gate C accepts every real frame and rejects every schema-derived mutation, no owned bridge/Luanti PID remains alive, and the Luanti server log shows a real world startup and shutdown. When required assets or artifacts are absent (for example on a non-Windows platform, missing Luanti 5.18.1, or unbuilt `host/dist-test`), it exits `2` with `status: "blocked"` and a named `reason` such as `luanti_assets_missing` instead of a pass.

### Deterministic Gate C host test

`host/src/game-adapter-contract/gate-c-schema-artifact.test.ts` is the deterministic Gate C test and does not need Luanti:

```sh
node --test host/dist-test/game-adapter-contract/gate-c-schema-artifact.test.js
```

It reads the single-source `host/contracts/game-adapter.schema.v1.json` and production `validateGameAdapterMessage`, validates the committed real transcript fixture `host/src/test-fixtures/luanti-lua-host-probe-transcript.ndjson` captured from a passing live Host-path probe run, and validates synthetic legal frames for `session.reject` and `error` (the two schemas not exercised by that transcript). It derives schema mutations from every one of the 16 message schemas and requires both Ajv and the production validator to reject every mutation.

## Declared capabilities

`{ "session": 1, "action": 1, "observation": 1, "speech": 1 }` — deliberately omits `install`, `settings`, and `presentation`; the Lua mods are installed manually.

## Not proven

- Formspec button press is not UI-automated; the adapter-path probe proves formspec display and handler registration, not a real submit.
- `deadlineMs` and `actionIdempotencyKey` are transported but not enforced or deduplicated by the probe mods; `stopEpoch` is echoed in stop settlement.
- Speech is proven at the mod call and connected recipient count, not captured client chat text.
- Cross-restart `worldRevision` continuity is not claimed; each probe wipes its disposable world at startup.
- The Host-path Lua adapter is a probe implementation; the production bootstrap does not mount it.
- A Windows PowerShell stdio-file bridge is required because Luanti's Lua sandbox has no stdin reader.
- Not a production Adapter, authentication/install/presentation surface, or published SDK.

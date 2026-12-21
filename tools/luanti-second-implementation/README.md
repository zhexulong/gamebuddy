# Luanti second-implementation probe

Minimal real-game reference probe for the `gamebuddy.adapter/v1` NDJSON stdio contract. It proves a non-Stardew game can declare a capability subset, receive observations, execute native node/entity actions with receipts and postconditions, deliver speech, and settle a STOP without the Stardew Farmhand/LAN/Cabin topology.

This is a probe, not a production Adapter or public SDK.

## Requirements

- Node 24 with Host contract artifacts built (`pnpm --dir host build:test`).
- A local Luanti 5.18.1 Windows x64 installation with the official `minetest_game` game present under `games/`.
- Set `GAMEBUDDY_LUANTI_ROOT` to the Luanti installation root (the directory containing `bin/luanti.exe` and `games/`).

The probe creates its disposable world, channel, and evidence under `.tmp/luanti-second-implementation/`. It only installs `worldmods/gamebuddy_probe` and writes a minimal `world.mt`; no game assets are committed.

## Run

```sh
GAMEBUDDY_LUANTI_ROOT="/path/to/luanti-5.18.1-win64" node tools/luanti-second-implementation/run-adapter-probe.mjs --variant=headless
GAMEBUDDY_LUANTI_ROOT="/path/to/luanti-5.18.1-win64" node tools/luanti-second-implementation/run-adapter-probe.mjs --variant=client
```

Overrides: `GAMEBUDDY_WORLD`, `GAMEBUDDY_EVIDENCE_DIR`, `GAMEBUDDY_PORT`, `GAMEBUDDY_LUANTI_EXE`, `GAMEBUDDY_CONTRACT_INDEX`.

The `client` variant launches a real Luanti client (`probe_player`), observes join and formspec exposure, and runs speech with recipient count 1. Both variants validate every protocol frame with the compiled contract, clean up only PIDs the probe started, and fail if residual Adapter/server/client processes remain.

## Declared capabilities

`{ "session": 1, "action": 1, "observation": 1, "speech": 1 }` — deliberately omits `install`, `settings`, and `presentation`; the Lua mod is installed manually.

## Not proven

- Formspec button press is not UI-automated; the probe proves formspec display and handler registration, not a real submit.
- `deadlineMs`, `stopEpoch`, and `actionIdempotencyKey` are transported but not enforced or deduplicated by the probe mod.
- Speech is proven at the mod call and connected recipient count, not captured client chat text.
- World revision is not persisted across server restarts.
- Not a production Adapter, authentication/install/presentation surface, or published SDK.

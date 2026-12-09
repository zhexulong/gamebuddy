# The multiplayer live run (Stardew)

Everything below is what an actual run of this machine used; the numbers and paths are the ones that worked, not
illustrative ones. One run means: two Stardew processes (the player's world and the AI farmhand's), the Host, the AI
client, the probe, and a run root that owns every artifact.

## 1. The world is a single shared resource

Only one run can hold the game at a time. Before starting, count the world:

```powershell
(Get-CimInstance Win32_Process -Filter "Name='StardewModdingAPI.exe'" | Measure-Object).Count
```

`0` means free. Anything else means **another lane owns the world** - do not kill it, do not start a second one, and do
not "clean up" by image name (`PROJECT_RULES` #6299: only ever kill a PID you can prove is yours, by its own command
line). Wait, or do work that needs no world.

## 2. The game and the Mod

| what | where |
| --- | --- |
| the game | `D:/Steam/steamapps/common/Stardew Valley` |
| the Mod project | `integrations/stardew/GameBuddy.Stardew.csproj` |
| a Release build | `dotnet build integrations/stardew/GameBuddy.Stardew.csproj -c Release -p:GamePath="D:\Steam\steamapps\common\Stardew Valley"` |
| the built DLL | `integrations/stardew/bin/Release/net6.0/GameBuddy.Stardew.dll` |

**Four** directories load the Mod, and a run is only honest when all four hold the same build:

```
C:\Users\long\AppData\Local\GameBuddy\stardew-fixtures\mods\GameBuddy
C:\Users\long\AppData\Local\GameBuddy\stardew-profiles\A-host\Mods\GameBuddy
C:\Users\long\AppData\Local\GameBuddy\stardew-profiles\A-ai-client\Mods\GameBuddy
C:\Users\long\AppData\Local\GameBuddy\stardew-profiles\A-ai-probe\Mods\GameBuddy
```

Deploy, then compare the SHA-256 prefix of the built DLL against the deployed copy - the run itself checks this and
refuses with `deployed_mod_is_not_the_built_one:<deployed12>:<built12>` when they differ. A run that started anyway is a
run whose readings belong to somebody else's code.

## 3. The command

```powershell
node tools/run-stardew-multiplayer-live-loop.mjs `
  --game-path "D:/Steam/steamapps/common/Stardew Valley" `
  --save-name GameBuddyFixtureNavigation `
  --runner run-stardew-native-local-player-paired-companion-live-run.mjs `
  --days 2 `
  --release-dir "E:/projects/ai-game-companion/integrations/stardew/bin/Release/net6.0"
```

- `--save-name GameBuddyFixtureNavigation` is the fixture world both roles load; it must already be provisioned.
- `--runner` is the paired runner: one player Host, one AI farmhand, the probe, and the paired slices.
- `--days` controls how many in-game days the paired runner runs (defaults to `4`; `--duration-seconds` is refused on paired runs so a wall-clock cap never starves late slices such as `s4_memory`; use `--timeout-seconds` as the hang guard, default `3600`).
- `--release-dir` must be the directory the four copies came from, because the identity check reads it.

Redirect the output to a file; never pipe a long child's output into `Select-Object -First N`, which closes the pipe
under the running game (`0x800700e8`, `PROJECT_RULES` #7110):

```powershell
node tools/run-stardew-multiplayer-live-loop.mjs ... > .tmp/live-r35-run.log 2>&1
```

## 4. Where the artifacts land

| artifact | path |
| --- | --- |
| run root | `C:\Users\long\AppData\Local\GameBuddy\multiplayer-loop-<uuid>` |
| the world timeline | `<run root>\trace\timeline.jsonl` |
| the Host/AI client logs | `<run root>\probe\logs\{host,ai-client}.{stdout,stderr}.log` |
| model transcripts | `<run root>\runtime-root\contexts\<64 hex>\surface-sessions\<surface>\sessions\*.jsonl` |
| the Mod's span trace | `C:\Users\long\AppData\Roaming\StardewValley\ErrorLogs\gamebuddy-trace-<stamp>.json` |
| the run's own report | the last JSON line of the redirected log |

The transcript path is deeper than `MAX_PATH`; a reader that walks it must use the extended-length prefix or it will
report "no session files" for a run whose transcripts are right there (`cb8559421`).

## 5. What to read afterwards

```powershell
node gates/data/check-live-run-tool-loop.mjs --run-dir <run root>
node gates/data/check-live-run-tool-refusals.mjs --run-dir <run root>
node gates/data/check-live-run-stalled-execution.mjs --run-dir <run root>
node gates/data/check-live-run-observe-bill.mjs <run root> --trace-dir "C:/Users/long/AppData/Roaming/StardewValley/ErrorLogs"
node gates/data/check-live-run-held-tool.mjs --run-dir <run root>
```

The per-day verdicts come from the same timeline:

```powershell
node .tmp/read-days.mjs <run root>     # if you have one; otherwise read the day_report events yourself
```

Three things a run can say that are not the same thing, and must not be collapsed:

- `passed` - measured, inside the budget;
- `failed` - measured, outside it, and the line names the day, the tool or the payer;
- `not_measured` - no artifact to measure (no trace, no transcript, no snapshot). This is not a pass and not a failure.

## 6. What has gone wrong here, so you recognise it

| symptom | what it was |
| --- | --- |
| `ai_player_control_pipe_reader_ended:EndOfStreamException` in the first minute | the Mod refused a frame; an undeclared wire member is a protocol change (declare it, then send it) |
| `invalid_multiplayer_loop_release_dir` at start | the release directory was being rebuilt under you |
| `live_run_host_build_missing` | another lane was rebuilding `host/dist-test`; the run needs the emitted files present |
| `live_run_artifact_stale_after_rebuild:artifact_content_mismatch` | `host/dist-test` is older than the committed source; rebuild before running |
| `invalid_snapshot:activeExecution:<clause>` | the Mod published an active execution the Host's validator rejects; the clause names the field |
| a run that stays alive with no receipts for minutes | the body is idle with an execution still registered - the stalled-execution gate names it |

## 7. Proving one action in the real game (the `use_bomb` case)

An action that is not yet `published` cannot be reached by a slice contract, so its live proof runs through a native-local
smoke instead. `use_bomb` is the worked example:

| piece | where |
| --- | --- |
| the world it needs | `native_use_bomb_v1` — one Cherry Bomb `(O)286` in the pack, the actor warped to the Farm tile whose radius-1 stand point `playerCanPlaceItemHere` admits, and a cleared square around the target |
| the Given | `integrations/stardew/ModEntry.Fixtures.UseBomb.cs` |
| the proof | `tools/run-stardew-native-local-player-use-bomb-smoke.mjs` |
| its unit suite | `tools/run-stardew-native-local-player-use-bomb-smoke.test.mjs` (12 cases, no game needed) |

The smoke needs a `--client-config <json>` whose `PipeName` is the bridge of a world somebody already launched; it does not
start the game itself. Redirect the whole session to a file (section 3 applies: never pipe a running game's output into
`Select-Object -First N`).

What it asserts, and why each one is needed: the bomb comes from `inventoryItemFacts` (a real slot and a real id); the
tile's blast radius is clear of `otherFarmers`, `farmBuildingTargets` and `machineTargets`, which are the three refusals
`BombBlastPolicy` makes; the terminal is `succeeded` with `bomb_detonated` and all nine evidence keys
(`location, tile, qualified_item_id, fuse_ms, blast_radius_tiles, destroyed_objects, stamina_before, stamina_after,
settled_by`); `fuse_ms` is positive, because a bomb is proven by a fuse that BURNED, not by a sprite that left; and a slot
holding something other than a bomb is refused by name rather than silently placing a turnip.

The scenario names a fact instead of faking a world: when no 7×7 square on the Farm is clear it throws
`fixture_native_use_bomb_clear_square_missing` rather than arming one it cannot clear.

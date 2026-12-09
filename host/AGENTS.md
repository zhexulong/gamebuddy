# Host — generic kernel vs `games/<gameId>/`

## The one red line

`host/src/` outside `games/` and `composition/` is the **generic kernel**: it may not name a game's tools, snapshot families
or reason codes, and it may not import a game's modules. Everything a game owns reaches the kernel through
`GameIntegrationProvider`. `host/src/composition/` is the one place allowed to know which games exist, and only to assemble
them.

`host/src/games/<gameId>/` is where a game's own code lives: its `lifecycle/`, `launch/`, `bridge/` and `tools/`. Two games
in `host/src/games/` never import each other.

`.dependency-cruiser.host-production.cjs` enforces both directions. If a rule is not in that file, the compiler does not
know about it either, so write the rule before you write the exception.

## Changing a game tool

A game tool lives in `host/src/games/<gameId>/tools/` and is compiled into `host/dist-test` for the harnesses that drive it.
So, after touching one:

1. `pnpm --dir host build:test` — the emitted `host/dist-test` is what every runner, eval and probe loads; a stale build is
   the usual reason a change appears to do nothing.
2. Run the no-game LLM eval for that game: `node tools/eval/stardew/probe-stardew-host-tool-friction.mjs` (about 20–40 s per
   scenario, no game process). A tool description, argument schema or refusal code change is exactly what it measures, and it
   costs a minute instead of a night.
3. `pnpm prelive` before the commit that claims the change is finished.

**No game eval or blind-eval probe belongs in `host/`.** The Host is the product; the probe that measures it is a tool. The
red suite `tools/migrations/stardew-decoupling-red.test.mjs` fails if one appears here.

# Mutation experiments

Two measurement runs, each reproducible by one command and each refusing to report a score it did not measure.

| script | target | tool |
|---|---|---|
| `pnpm mutate:core` | `integrations/stardew/src/Core/BuildingContact.cs` | `dotnet-stryker` (global tool) |
| `pnpm mutate:host-protocol` | `host/dist-test/protocol-frame-diagnostics.js` | `@stryker-mutator/core`, installed OUT of tree |

## Why these live outside the product dependencies

`@stryker-mutator/core` is a measurement tool. Adding it to `host/package.json` would make every `pnpm install` in this
workspace heavier so that one experiment can run, so the runner looks for it where the experiment installed it
(`.tmp/stryker/node_modules`, or `STRYKER_CORE`) and exits 2 with the install command when it is absent. `dotnet-stryker`
is a global .NET tool for the same reason: `Directory.Packages.props` is a product file.

## The two configuration errors these files exist to not repeat

1. **`mutate` paths are relative to the mutated project's directory.** `"mutate": ["src/Core/BuildingContact.cs"]` with
   `"project": "GameBuddy.Stardew.Core.csproj"` resolves to `src/Core/src/Core/BuildingContact.cs`, so every mutant of the
   target is dropped by the filter while the rest of the project fails to compile in safe mode - 0 mutants executed, and
   the run reads as an environment problem. It is `["BuildingContact.cs"]`.
2. **A blacklist `ignorePatterns` copies the world.** Leaving `.claude`, `.live-runs` and `node_modules` out of a
   directory list made Stryker copy 59,100 files into its sandbox and hit `EPERM` on an NTFS directory junction. The
   config here is a WHITELIST (`["**", "!host/dist-test/*.js", …]`), and it must include every file the tests read at run
   time - the first attempt omitted `protocol/bridge-v1.schema.json` and the dry run failed with `ENOENT`.

## Reading the numbers

`StringLiteral` is excluded for the Host target: `protocol-frame-diagnostics.ts` is a validator whose branches each
produce a diagnostic, so every message is a mutant, and a suite that asserts the diagnostic CODE rather than the sentence
cannot kill them. What remains is the behavioural score - the part a test can actually pin.

A surviving mutant is a question, not automatically a defect: a capacity hint (`new List<T>(width * height)`) or a
`{}`-block removal cannot change behaviour, and those are the ones this repository records as equivalent rather than
paying them with an assertion that pins nothing.

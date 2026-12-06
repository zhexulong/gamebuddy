// red-proof: inject  a partial C# enum switch expression/statement without throwing fallback or annotation -> fails RED (`csharp_enum_switch_partial_no_default` / `csharp_enum_switch_silent_catchall`), while exhaustive or throwing switches pass cleanly and empty C# trees block.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkCsharpSwitchExhaustiveness } from "./check-csharp-switch-exhaustiveness.mjs";

function makeFixture(files, recorded = []) {
  const root = mkdtempSync(join(tmpdir(), "cs-switch-"));
  const stardew = join(root, "integrations", "stardew");
  mkdirSync(stardew, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    writeFileSync(join(stardew, rel), body, "utf8");
  }
  const baselinePath = join(root, "baseline.json");
  writeFileSync(baselinePath, JSON.stringify({ recorded }), "utf8");
  return { root, baselinePath };
}

test("empty integrations/stardew blocks with population_empty rather than passing vacuously", async () => {
  const { root, baselinePath } = makeFixture({});
  try {
    const verdict = await checkCsharpSwitchExhaustiveness({ root, baselinePath });
    assert.equal(verdict.status, "blocked");
    assert.equal(verdict.reason, "population_empty");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches both partial switch without default and silent discard catch-all RED", async () => {
  const { root, baselinePath } = makeFixture({
    "Sample.cs": `
      enum Mode { Alpha, Beta, Gamma }
      class Runner {
        int NoDefault(Mode m) {
          switch (m) {
            case Mode.Alpha: return 1;
            case Mode.Beta: return 2;
          }
          return 0;
        }
        int SilentDiscard(Mode m) => m switch {
          Mode.Alpha => 1,
          Mode.Beta => 2,
          _ => 0,
        };
      }
    `,
  });
  try {
    const verdict = await checkCsharpSwitchExhaustiveness({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.deepEqual(verdict.findings.map((f) => f.rule).sort(), [
      "csharp_enum_switch_partial_no_default",
      "csharp_enum_switch_silent_catchall",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("passes cleanly for exhaustive enum switches, throwing fallbacks (including switch statements), string switches with enum results, and annotated partial switches", async () => {
  const { root, baselinePath } = makeFixture({
    "Sample.cs": `
      enum Mode { Alpha, Beta, Gamma }
      class Runner {
        int Exhaustive(Mode m) => m switch {
          Mode.Alpha => 1,
          Mode.Beta => 2,
          Mode.Gamma => 3,
        };
        int Throwing(Mode m) => m switch {
          Mode.Alpha => 1,
          _ => throw new InvalidOperationException(),
        };
        int ThrowingStatement(Mode m) {
          switch (m) {
            case Mode.Alpha: return 1;
            default: throw new ArgumentOutOfRangeException();
          }
        }
        Mode StringSwitchNotEnum(string k, Mode guard) {
          switch (k) {
            case "a" when guard == Mode.Alpha: return Mode.Beta;
            case "b": return Mode.Gamma;
            default: return Mode.Alpha;
          }
        }
        // switch-partial: only Alpha needs special handling here
        int Annotated(Mode m) => m switch {
          Mode.Alpha => 1,
          _ => 0,
        };
      }
    `,
  });
  try {
    const verdict = await checkCsharpSwitchExhaustiveness({ root, baselinePath });
    assert.equal(verdict.status, "passed");
    assert.equal(verdict.findings.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects stale baseline entries once resolved", async () => {
  const { root, baselinePath } = makeFixture(
    {
      "Sample.cs": `
        enum Mode { Alpha, Beta }
        class Runner {
          int Run(Mode m) => m switch { Mode.Alpha => 1, Mode.Beta => 2 };
        }
      `,
    },
    ["integrations/stardew/Sample.cs::Runner.Run::Mode::csharp_enum_switch_silent_catchall"],
  );
  try {
    const verdict = await checkCsharpSwitchExhaustiveness({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.equal(verdict.findings[0].rule, "stale_csharp_switch_baseline");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("real repository passes cleanly against the checked-in baseline", async () => {
  const verdict = await checkCsharpSwitchExhaustiveness();
  assert.equal(verdict.status, "passed");
  assert.ok(verdict.switches >= 90);
});

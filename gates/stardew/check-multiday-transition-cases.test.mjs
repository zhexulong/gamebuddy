// red-proof: inject  a DayStarted handler or IClockedGameState with no behavioral multi-day test (or only MethodBody source pin) -> fails RED (`multiday_handler_untested` / `multiday_clocked_untested`), while multi-day behavioral tests pass and empty C# trees block.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkMultidayTransitionCases } from "./check-multiday-transition-cases.mjs";

function makeFixture(runtimeFiles, testFiles, recorded = []) {
  const root = mkdtempSync(join(tmpdir(), "multiday-cases-"));
  const runtimeDir = join(root, "integrations", "stardew");
  const testDir = join(root, "integrations", "stardew", "tests", "Suite");
  mkdirSync(runtimeDir, { recursive: true });
  mkdirSync(testDir, { recursive: true });
  for (const [rel, body] of Object.entries(runtimeFiles)) {
    writeFileSync(join(runtimeDir, rel), body, "utf8");
  }
  for (const [rel, body] of Object.entries(testFiles)) {
    writeFileSync(join(testDir, rel), body, "utf8");
  }
  const baselinePath = join(root, "baseline.json");
  writeFileSync(baselinePath, JSON.stringify({ recorded }), "utf8");
  return { root, baselinePath };
}

test("empty integrations/stardew blocks with population_empty rather than passing vacuously", async () => {
  const { root, baselinePath } = makeFixture({}, {});
  try {
    const verdict = await checkMultidayTransitionCases({ root, baselinePath });
    assert.equal(verdict.status, "blocked");
    assert.equal(verdict.reason, "population_empty");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches DayStarted handler checked only by MethodBody() string pin and untested IClockedGameState RED", async () => {
  const { root, baselinePath } = makeFixture(
    {
      "Mod.cs": `
        class ModEntry {
          void Init() { events.GameLoop.DayStarted += this.OnDayStarted; }
          void OnDayStarted(object? s, DayStartedEventArgs e) { this.ResetDailyState(2); }
          void ResetDailyState(int day) {}
        }
        class SampleClock : IClockedGameState {
          public void Tick(long nowMs) {}
        }
      `,
    },
    {
      "ModTests.cs": `
        public class ModTests {
          [Fact]
          public void OnlyPinsSourceText() {
            string body = MethodBody("OnDayStarted");
            body.Should().Contain("ResetDailyState(");
          }
        }
      `,
    },
  );
  try {
    const verdict = await checkMultidayTransitionCases({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.deepEqual(verdict.findings.map((f) => f.rule).sort(), [
      "multiday_clocked_untested",
      "multiday_handler_untested",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("passes cleanly when DayStarted callee and IClockedGameState have multi-day/multi-tick behavioral tests", async () => {
  const { root, baselinePath } = makeFixture(
    {
      "Mod.cs": `
        class ModEntry {
          void Init() { events.GameLoop.DayStarted += this.OnDayStarted; }
          void OnDayStarted(object? s, DayStartedEventArgs e) { this.ResetDailyState(2); }
          void ResetDailyState(int day) {}
        }
        class SampleClock : IClockedGameState {
          public void Tick(long nowMs) {}
        }
      `,
    },
    {
      "ModTests.cs": `
        public class ModTests {
          [Fact]
          public void ResetDailyState_RunsAcrossDayOneAndDayTwo() {
            var m = new ModEntry();
            m.ResetDailyState(1);
            m.ResetDailyState(2);
          }
          [Fact]
          public void SampleClock_ExpiresAcrossTicks() {
            var c = new SampleClock();
            c.Tick(100);
            c.Tick(2000);
          }
        }
      `,
    },
  );
  try {
    const verdict = await checkMultidayTransitionCases({ root, baselinePath });
    assert.equal(verdict.status, "passed");
    assert.equal(verdict.findings.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects stale baseline entry once multi-day test coverage is added", async () => {
  const { root, baselinePath } = makeFixture(
    {
      "Mod.cs": `
        class ModEntry {
          void OnDayStarted(object? s, DayStartedEventArgs e) { this.ResetDailyState(2); }
        }
      `,
    },
    {
      "ModTests.cs": `
        public class ModTests {
          [Fact]
          public void ResetDailyState_AcrossDays() {
            var m = new ModEntry();
            m.ResetDailyState(1);
            m.ResetDailyState(2);
          }
        }
      `,
    },
    ["integrations/stardew/Mod.cs::OnDayStarted->ResetDailyState::multiday_handler_untested"],
  );
  try {
    const verdict = await checkMultidayTransitionCases({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.equal(verdict.findings[0].rule, "stale_multiday_transition_baseline");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("real repository passes cleanly against checked-in baseline", async () => {
  const verdict = await checkMultidayTransitionCases();
  assert.equal(verdict.status, "passed");
  assert.ok(verdict.examined >= 5);
  assert.ok(verdict.covered >= 2);
});

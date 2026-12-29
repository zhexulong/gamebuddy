import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runPairedLiveRun } from "./run-stardew-native-local-player-paired-companion-live-run.mjs";

const scratch = () => mkdtempSync(join(tmpdir(), "gb-paired-verdict-"));

const placementRows = () => [
  {
    action: "placement",
    state: "published",
    reasonCode: "paired_companion_placement_published",
    location: "Farm",
    x: 33,
    y: 16,
    requestedX: 33,
    requestedY: 16,
    detail: "generation=gen-paired-1",
    cropX: 39,
    cropY: 18,
    cropItem: "(O)256",
    cropItemName: "Tomato",
    chestX: 30,
    chestY: 20,
    chestId: "chest_0123456789abcdef",
    chestItem: "(O)24",
    chestItemName: "Ruby",
    separationMin: 7,
    separationMax: 15,
  },
  {
    action: "placement",
    state: "placed",
    reasonCode: "paired_companion_placement_reported",
    location: "Farm",
    x: 34,
    y: 17,
    requestedX: 33,
    requestedY: 16,
    detail: "generation=gen-paired-1",
  },
];

/**
 * A DAY WHOSE LAST SEED LANDS AFTER THE CURFEW REPORT IS JUDGED ONCE, OVER ITS OWN SPAN.
 *
 * Measured `paired-verify-9cd663e6`: day one closed at the 23:00 curfew with 59 of 60 planted seeds and froze its
 * day report as `accepted: false`; 12.6 seconds later the 60th `plant_seed` succeeded before the overnight transition.
 * `judgeDaysOverTheirSpans` then re-judged day one over its whole span as `achieved`, while the top-level verdict had
 * already been composed from the pre-curfew report and published `state: "failed"` beside `days[0].accepted: true`.
 */
test("the run verdict follows the reconciled day when the last tile completes after the curfew report", async () => {
  const dir = scratch();
  const scriptPath = join(dir, "host-player-script.json");
  const recordsPath = join(dir, "host-player-records.jsonl");
  const printed = [];
  const original = console.log;
  let sessionOnFact = null;
  let observeCalls = 0;
  let sentPreCurfew = false;
  let sentLateFinish = false;
  const tileOf = (index) => ({ x: 44 + (index % 3), y: 21 + Math.floor(index / 3) });
  const tillPayload = (index) => {
    const tile = tileOf(index);
    return {
      actionId: "till_soil",
      state: "succeeded",
      reasonCode: "soil_already_tilled",
      evidence: {
        detail: `location=Farm;target=${tile.x},${tile.y};before=HoeDirt;settled_by=engine_flag:hoedirt=present`,
      },
    };
  };
  const seedPayload = (index) => {
    const tile = tileOf(index);
    return {
      actionId: "plant_seed",
      state: "succeeded",
      reasonCode: "seed_planted",
      evidence: {
        detail:
          `location=Farm;target=soil_01;tile=${tile.x},${tile.y};item=(O)472;crop=Parsnip;` +
          "inventory_before=2;inventory_after=1",
      },
    };
  };
  const preCurfewReceipts = [];
  for (let index = 0; index < 59; index += 1) {
    preCurfewReceipts.push(tillPayload(index), seedPayload(index));
  }
  preCurfewReceipts.push(tillPayload(59));
  try {
    writeFileSync(
      recordsPath,
      placementRows()
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
    console.log = (line) => {
      const text = String(line);
      printed.push(text);
      if (!sentLateFinish && text.startsWith("PAIRED_DAY ") && text.includes("day=1 ")) {
        sentLateFinish = true;
        sessionOnFact({ type: "execution_receipt", payload: seedPayload(59) });
      }
    };
    const report = await runPairedLiveRun({
      config: {},
      traceDir: dir,
      hostPlayerScript: scriptPath,
      hostPlayerScriptRecords: recordsPath,
      speakTheDaysTask: true,
      slices: [],
      days: 1,
      stopOnDayFail: true,
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async ({ onFact }) => {
        sessionOnFact = onFact;
        let answered = 0;
        const watcher = setInterval(() => {
          let steps = [];
          try {
            steps = JSON.parse(readFileSync(scriptPath, "utf8")).steps ?? [];
          } catch {
            return;
          }
          const voices = steps.filter((step) => String(step.stepId ?? "").startsWith("voice_"));
          while (answered < voices.length) {
            answered += 1;
            onFact({
              type: "execution_receipt",
              payload: {
                actionId: "send_multiplayer_chat",
                state: "succeeded",
                reasonCode: "chat_sent",
                evidence: { detail: "text=我在。" },
              },
            });
          }
        }, 2);
        return {
          client: { close: () => {} },
          runTurn: async () => {
            throw new Error("the runner injected text instead of speaking");
          },
          dispose: () => clearInterval(watcher),
        };
      },
      observe: async () => {
        observeCalls += 1;
        if (!sentPreCurfew && observeCalls >= 2 && sessionOnFact !== null) {
          sentPreCurfew = true;
          for (const payload of preCurfewReceipts) sessionOnFact({ type: "execution_receipt", payload });
        }
        return {
          revision: 41,
          dayOfMonth: 1,
          location: "Farm",
          cropTargets: [],
          chests: [],
          timeOfDay: 2_300,
        };
      },
      now: (() => {
        let clock = 0;
        return () => (clock += 1_000);
      })(),
      pollMs: 0,
      dayWindowMs: 10_000,
    });
    assert.equal(sentLateFinish, true, `the day report was printed before the late seed landed: ${printed.join("\n")}`);
    assert.equal(report.days[0].purpose.state, "achieved", JSON.stringify(report.days[0].purpose));
    assert.equal(report.days[0].accepted, true, "day one is accepted over its own span, not its curfew snapshot");
    assert.equal(
      report.state,
      "passed",
      `the top-level state follows the reconciled day: ${String(report.reasonCode)}`,
    );
    assert.equal(
      report.reasonCode,
      "all_four_slices_passed",
      `the top-level reason cannot name a day failure beside accepted=true: ${String(report.reasonCode)}`,
    );
  } finally {
    console.log = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

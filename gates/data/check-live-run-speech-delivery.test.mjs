/**
 * The directions `check-live-run-speech-delivery.mjs` grades a finished run's own capture by.
 *
 * MEASURED 2026-12-06 (`multiplayer-loop-7773bb92`): eleven turn-delivery records in the driver's own `actionResult`, two
 * of them `textParts > 0 && presented === 0` with `suppressed {no_presentation_lease}`, three parts her player never
 * saw. This suite rebuilds that shape in a throwaway run root and asserts both directions, the two zeroes, an unreadable
 * capture, the console copy of one capture, and the encoding the driver's console logs are written in - because the gate
 * watches the speech nobody presented, which is the one thing a run's verdict could not see.
 */
// red-proof: inject  a synthetic run whose capture holds one `textParts 1 presented 0` record -> `failed` naming
//   `speech_produced_and_never_presented` and `no_presentation_lease` over the parts it took; the same run with every
//   part presented -> `passed`; a run root with no log of any kind and one whose logs carry no delivery line ->
//   `not_measured`, two different reasons; an unparsable capture -> `unreadable`; one capture copied into two artifacts
//   counted once (the cases in this suite)
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  auditSpeechDelivery,
  NO_RUN_LOG,
  NO_TURN_DELIVERY_RECORD,
  RESULT_SOURCE,
  withheldSpelling,
} from "./check-live-run-speech-delivery.mjs";

/** One `NATIVE_COMPANION_TURN_DELIVERY` line exactly as `host/src/companion-loop.ts` prints it. */
const turn = ({ textParts, presented, suppressed = {}, bubbles = presented, ...rest }) =>
  `NATIVE_COMPANION_TURN_DELIVERY ${JSON.stringify({ textParts, presented, suppressed, bubbles, ...rest })}`;

/** The driver's own record, with the capture in the field it persists it under. */
const driverResult = (capture) => JSON.stringify({ state: "action_failed", actionResult: capture }, null, 2);

function throwawayRoot(files) {
  const root = mkdtempSync(join(tmpdir(), "speech-delivery-"));
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

test("a turn that produced speech and presented none is red, naming the reason and the parts it took", () => {
  const root = throwawayRoot({
    "driver-result.json": driverResult(
      [
        turn({ textParts: 1, presented: 1 }),
        turn({
          textParts: 2,
          presented: 0,
          suppressed: { no_presentation_lease: 2 },
          withheld: "no_presentation_lease",
          lease: { admitted: false },
        }),
        turn({ textParts: 1, presented: 1 }),
      ].join("\n"),
    ),
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "failed");
  assert.equal(reading.examined, 3);
  assert.equal(reading.lost, 1);
  assert.equal(reading.reason, "speech_produced_and_never_presented:no_presentation_lease:x2");
  // WHICH ARTIFACT ANSWERED. A reader of a `not_measured` run and of this one has to see where the records came from.
  assert.equal(reading.sources.length, 1);
  assert.equal(reading.sources[0].source, RESULT_SOURCE);
  assert.equal(reading.sources[0].records, 3);
  rmSync(root, { recursive: true, force: true });
});

test("the measured shape - two withheld turns and three parts - is one failure naming three", () => {
  const root = throwawayRoot({
    "driver-result.json": driverResult(
      [
        turn({ textParts: 1, presented: 1 }),
        turn({
          textParts: 2,
          presented: 0,
          suppressed: { no_presentation_lease: 2 },
          suppressedBubbles: { no_presentation_lease: 1 },
          withheld: "no_presentation_lease",
          carried: ["execution_receipt", "semantic_event", "snapshot"],
        }),
        turn({ textParts: 1, presented: 1 }),
        turn({
          textParts: 1,
          presented: 0,
          suppressed: { no_presentation_lease: 1 },
          suppressedBubbles: { no_presentation_lease: 1 },
          withheld: "no_presentation_lease",
          carried: ["execution_receipt", "semantic_event", "snapshot", "world_fact"],
        }),
      ].join("\n"),
    ),
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "failed");
  assert.equal(reading.lost, 2);
  assert.equal(reading.spoke, 2);
  assert.equal(reading.reason, "speech_produced_and_never_presented:no_presentation_lease:x3");
  rmSync(root, { recursive: true, force: true });
});

test("a run whose every part reached the player is green", () => {
  const root = throwawayRoot({
    "driver-result.json": driverResult(
      [turn({ textParts: 1, presented: 1 }), turn({ textParts: 2, presented: 2 })].join("\n"),
    ),
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "passed");
  assert.equal(reading.examined, 2);
  assert.equal(reading.lost, 0);
  assert.equal(reading.reason, "every_turn_that_produced_text_presented_it");
  rmSync(root, { recursive: true, force: true });
});

test("a run root with no log of any kind measured nothing, and names what it looked for", () => {
  const root = throwawayRoot({});
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "not_measured");
  assert.equal(reading.examined, 0);
  assert.deepEqual(reading.sources, []);
  assert.equal(reading.reason, NO_RUN_LOG);
  rmSync(root, { recursive: true, force: true });
});

test("a run whose logs carry no delivery line is not_measured, and not the same answer as no log at all", () => {
  const root = throwawayRoot({
    "probe/logs/host.stderr.log": "",
    "probe/logs/host.stdout.log": "[SMAPI] Waiting for game to launch...\n[SMAPI] Loaded 1 mods:\n",
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "not_measured");
  assert.equal(reading.reason, NO_TURN_DELIVERY_RECORD);
  assert.notEqual(reading.reason, NO_RUN_LOG);
  assert.equal(reading.sources.length, 2);
  assert.deepEqual(
    reading.sources.map((entry) => entry.source),
    ["probe/logs/host.stderr.log", "probe/logs/host.stdout.log"],
  );
  assert.equal(reading.sources[1].records, 0);
  rmSync(root, { recursive: true, force: true });
});

test("a driver-result.json that will not parse is unreadable, naming the artifact and why", () => {
  const root = throwawayRoot({ "driver-result.json": '{"state":"action_failed","actionResult":"NATIVE_COMP' });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "unreadable");
  assert.ok(reading.reason.startsWith(`unreadable:${RESULT_SOURCE}:`), reading.reason);
  assert.notEqual(reading.reason, NO_RUN_LOG);
  rmSync(root, { recursive: true, force: true });
});

test("the game console capture is decoded as the driver writes it", () => {
  const root = throwawayRoot({});
  const occupied = join(root, "probe", "logs");
  mkdirSync(occupied, { recursive: true });
  const line = turn({ textParts: 1, presented: 0, suppressed: { no_presentation_lease: 1 } });
  writeFileSync(join(occupied, "host.stderr.log"), Buffer.from(line, "utf16le"));
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "failed");
  assert.equal(reading.examined, 1);
  assert.equal(reading.lost, 1);
  assert.equal(reading.sources[0].source, "probe/logs/host.stderr.log");
  rmSync(root, { recursive: true, force: true });
});

test("the driver's console copy of one capture is counted once, and says which artifact it repeats", () => {
  const capture = [turn({ textParts: 1, presented: 1 }), turn({ textParts: 2, presented: 2 })].join("\n");
  const root = throwawayRoot({
    "driver-result.json": driverResult(capture),
    "driver.stdout.txt": `[driver-phase] action_smoke\n${JSON.stringify({ state: "action_passed", actionResult: capture })}\n`,
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "passed");
  assert.equal(reading.examined, 2);
  assert.equal(reading.sources[1].source, "driver.stdout.txt");
  assert.equal(reading.sources[1].duplicateOf, RESULT_SOURCE);
  assert.equal(reading.sources[1].note, "console_result_line");
  rmSync(root, { recursive: true, force: true });
});

test("a truncated console copy is a note about the console, not a defect of the run", () => {
  const root = throwawayRoot({
    "driver-result.json": driverResult(turn({ textParts: 1, presented: 1 })),
    "driver.stdout.txt": `[driver-phase] action_smoke\n{"state":"action_failed","actionResult":"NATIVE_COMP`,
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "passed");
  assert.equal(reading.examined, 1);
  assert.equal(reading.sources[1].records, 0);
  assert.equal(reading.sources[1].note, "console_result_line_unreadable");
  rmSync(root, { recursive: true, force: true });
});

test("a turn whose record names no reason is still red, and the reading says unnamed", () => {
  const root = throwawayRoot({
    "driver-result.json": driverResult(turn({ textParts: 1, presented: 0 })),
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "failed");
  assert.equal(reading.reason, "speech_produced_and_never_presented:unnamed:x1");
  rmSync(root, { recursive: true, force: true });
});

test("a record that will not parse is not a measurement of a clean run", () => {
  const root = throwawayRoot({
    "driver-result.json": driverResult(
      [turn({ textParts: 1, presented: 1 }), 'NATIVE_COMPANION_TURN_DELIVERY {"textParts":2,'].join("\n"),
    ),
  });
  const reading = auditSpeechDelivery({ root });
  assert.equal(reading.verdict, "not_measured");
  assert.equal(reading.examined, 1);
  assert.equal(reading.reason, "turn_delivery_record_unreadable:x1");
  rmSync(root, { recursive: true, force: true });
});

test("the spelling names one reason per entry with the parts it took", () => {
  assert.equal(withheldSpelling({ no_presentation_lease: 3 }), "no_presentation_lease:x3");
  assert.equal(
    withheldSpelling({ no_presentation_lease: 3, blank_text: 1 }),
    "blank_text:x1 · no_presentation_lease:x3",
  );
  assert.equal(withheldSpelling({}), "unnamed");
});

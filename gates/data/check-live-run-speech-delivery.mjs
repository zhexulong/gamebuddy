// red-proof: history  the real run `multiplayer-loop-7773bb92-87c3-4af8-9336-546754c8f8c0`, whose own capture (the
//   `actionResult` the driver persisted in `driver-result.json`) holds eleven turn-delivery records of which two produced
//   text and presented none - `textParts 2 presented 0` and `textParts 1 presented 0`, both `suppressed
//   {no_native_presenter}` - so this gate exits 1 naming `speech_produced_and_never_presented` over
//   `no_native_presenter`, three parts her player never saw.
// red-proof: inject  a synthetic run whose capture holds one `textParts 1 presented 0` record -> `failed` naming
//   `speech_produced_and_never_presented` and `no_native_presenter`; the same run with every part presented ->
//   `passed`; a run root holding no log of any kind, and a run whose logs carry no delivery line -> `not_measured`, two
//   different reasons; an unparsable `driver-result.json` -> `unreadable` (gates/data/check-live-run-speech-delivery.test.mjs)
// source-invariant: the population is the run's OWN capture as the driver left it - the `*.log` files under
//   `<runRoot>/probe/logs`, the `actionResult` text persisted in `<runRoot>/driver-result.json`, and the driver's console
//   copy in `<runRoot>/driver.stdout.txt` - decoded with the UTF-16LE detection the driver's console logs need; the
//   records are parsed and counted by `readTurnDeliveryRecords` / `summarizeDeliveryAccount`
//   (tools/lib/presentation-delivery-account.mjs), so the graded fields are the Host's own `textParts`, `presented` and
//   `suppressed` and not a vocabulary written here.
// source-expiry: when the driver redirects the Host companion's stderr into `<runRoot>/probe/logs` itself, the driver
//   capture becomes a second copy of one population and the per-artifact census has nothing left to distinguish.
/**
 * THE SPEECH SHE PRODUCED AND THE PLAYER NEVER SAW.
 *
 * <p>
 * The companion loop prints one `NATIVE_COMPANION_TURN_DELIVERY` line per turn that had anything to say
 * (`host/src/companion-loop.ts`): the text PARTS the turn produced, how many of them the turn's bubble presented, and
 * every withheld part with the reason it was withheld. A turn with `textParts > 0` and `presented === 0` is speech the
 * model wrote, the run paid for, and no player ever heard - `no_native_presenter` is the layer that withholds it,
 * because the composition installed no Game presenter for that turn.
 *
 * <p>
 * MEASURED 2026-12-06 (`multiplayer-loop-7773bb92`): two such turns, three parts, one of them right after she watered her
 * last crop. Nothing in that run's report said a word about it.
 * </p>
 *
 * WHERE THE RECORDS ARE, AND WHY IT IS NOT ONE FILE. The companion Host runs inside the loop runner's own process
 * (`tools/lib/stardew-multiplayer-agent-runtime.mjs`), so its stderr never reaches the game consoles the driver redirects
 * into `probe/logs` - it reaches the driver's capture of that runner, which the driver echoes as its own result. So the
 * population is three artifacts of the same run, each read where it is written and each counted apart:
 *
 *   `driver-result.actionResult`  the capture the driver persisted (`driver-result.json`), the one that carries the lines
 *   `driver.stdout.txt`           the driver's console copy of that capture, or the records it printed itself
 *   `probe/logs/*.log`            the two game consoles, where a Host that IS a separate process would write
 *
 * A console copy of one capture is the same capture: an artifact whose records are identical to one already read is
 * printed as `= <the artifact it repeats>` and not counted twice. The driver echoes its whole result, so a console copy
 * is that whole capture or nothing - never a prefix of it.
 *
 * THREE ZEROES, TOLD APART. No artifact at all is `no_run_log_under_this_run_root`; artifacts that were read and carry no
 * delivery line are `no_turn_delivery_record_in_the_run_logs` - the Host's stderr is not captured in this run, which a
 * reader has to be able to tell from a Host that produced no turn; records that were found and all presented are
 * `every_turn_that_produced_text_presented_it`. A `driver-result.json` that will not parse is `unreadable`, never
 * `not_measured`: the capture exists and this gate could not read it.
 *
 * WHAT IT DOES NOT DO. It does not reconcile the run's bubble total against its pieces - that account needs
 * `presentation.pieceCount`, a bundle fact a log does not carry, and it is `check-presentation-delivery-account.mjs`
 * already. Here the question is narrower and cannot be answered from a bundle alone: did a turn produce player text that
 * landed nowhere.
 *
 * Usage:
 *   node gates/data/check-live-run-speech-delivery.mjs --self-check      # the gate's own directions, no run
 *   node gates/data/check-live-run-speech-delivery.mjs <run-root>        # a finished run, exit 1 on withheld speech
 *
 * Exits 0 passed, 1 failed, and 2 for both `not_measured` and `unreadable`: a measurement that did not happen is not a
 * pass, and the printed verdict always names which of the two it was.
 */

export const gateDeclaration = {
  id: "check-live-run-speech-delivery",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  readTurnDeliveryRecords,
  summarizeDeliveryAccount,
  TURN_DELIVERY_PREFIX,
} from "../../tools/lib/presentation-delivery-account.mjs";

/** The artifact a driver's persisted capture is filed under, in every reading and every message this gate prints. */
export const RESULT_SOURCE = "driver-result.actionResult";

/** The driver's own console, the second place its capture may survive. */
export const CONSOLE_SOURCE = "driver.stdout.txt";

/** Why nothing was measured: the run root holds none of the three artifacts this gate reads. */
export const NO_RUN_LOG =
  "no_run_log_under_this_run_root: this run left none of probe/logs/*.log, driver-result.json or driver.stdout.txt";

/** Why nothing was measured the second way: the artifacts were read and carry no turn-delivery line at all. */
export const NO_TURN_DELIVERY_RECORD =
  "no_turn_delivery_record_in_the_run_logs: the run's artifacts were read and none carried a " +
  `${TURN_DELIVERY_PREFIX.trim()} line, so this run's capture does not hold her turns`;

/** Every `*.log` the driver redirected under `<runRoot>/probe/logs`, sorted - the two game consoles it captures. */
export function probeLogFiles(root) {
  const directory = join(root, "probe", "logs");
  let names;
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".log"))
    .sort()
    .map((name) => join(directory, name));
}

/**
 * The driver writes both game consoles as UTF-16LE and its own captures as UTF-8; a UTF-8 read of the first finds
 * nothing and would report a false zero (`decodeConsoleLog`, `tools/run-stardew-multiplayer-live-loop.mjs`).
 */
export function decodeCapture(bytes) {
  const utf16 = bytes.length % 2 === 0 && bytes.includes(0);
  return bytes.toString(utf16 ? "utf16le" : "utf8");
}

/**
 * What the driver's console adds: the capture it echoes as its own last JSON line, when that line survives, else the
 * console text itself, whose lines can carry records the child printed unprefixed.
 *
 * Two notes are answers rather than failures: `console_result_line_unreadable` is the normal shape of a console copy cut
 * short (measured `7773bb92`: the echoed line stops mid-string at 1,384,195 characters while `driver-result.json` holds
 * the whole 1,356,147-character capture), and `console_carries_no_result_line` is a console that printed phases only.
 */
export function consoleCapture(text) {
  const normalized = text.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  // A LINE THAT BEGINS WITH THE PREFIX, not one that mentions it: the echoed result line carries the whole capture as an
  // escaped string, so a substring test would read its own copy of the records as records the console printed.
  const carriesRecords = lines.some((line) => line.startsWith(TURN_DELIVERY_PREFIX));
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith("{")) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { capture: normalized, note: "console_result_line_unreadable" };
    }
    if (typeof parsed?.actionResult !== "string")
      return { capture: normalized, note: "console_result_line_without_actionResult" };
    return carriesRecords
      ? { capture: normalized, note: "console_carries_the_records_itself" }
      : { capture: parsed.actionResult, note: "console_result_line" };
  }
  return { capture: normalized, note: carriesRecords ? null : "console_carries_no_result_line" };
}

/** A file's size in bytes, or 0 when it cannot be read: the census prints what was there. */
function sizeOf(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** A path as the run names it (`probe/logs/host.stderr.log`), so a reading is quotable outside this machine's tree. */
function relativeSource(root, path) {
  const relative = path.startsWith(root) ? path.slice(root.length + 1) : path;
  return relative.replaceAll("\\", "/");
}

/**
 * The run's own capture, as the artifacts that carry it: what was read with the text it contributed, and what exists and
 * could not be read with why.
 */
export function runLogArtifacts(root) {
  const artifacts = [];
  const unreadable = [];
  const resultPath = join(root, "driver-result.json");
  if (existsSync(resultPath)) {
    const bytes = sizeOf(resultPath);
    const text = decodeCapture(readFileSync(resultPath));
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      parsed = undefined;
      unreadable.push({ source: RESULT_SOURCE, bytes, problem: messageOf(error) });
    }
    if (parsed !== undefined) {
      const capture = typeof parsed?.actionResult === "string" ? parsed.actionResult : "";
      artifacts.push({
        source: RESULT_SOURCE,
        bytes,
        capture,
        note: capture.length > 0 ? null : "no_actionResult",
      });
    }
  }
  const consolePath = join(root, "driver.stdout.txt");
  if (existsSync(consolePath)) {
    const captured = consoleCapture(decodeCapture(readFileSync(consolePath)));
    artifacts.push({
      source: CONSOLE_SOURCE,
      bytes: sizeOf(consolePath),
      capture: captured.capture,
      note: captured.note,
    });
  }
  for (const path of probeLogFiles(root))
    artifacts.push({
      source: relativeSource(root, path),
      bytes: sizeOf(path),
      capture: decodeCapture(readFileSync(path)),
      note: null,
    });
  return { artifacts, unreadable };
}

/**
 * Each withholding reason with the number of PARTS it took, as the failure line names them.
 *
 * `unnamed` is a TURN count rather than a part count, and only when a turn's record names no reason: `suppressed {}` is
 * a part the Host withheld without saying why, so the turn is still the defect and the reading must not print `{}` as if
 * nothing had been withheld.
 */
export function withheldSpelling(lostReasons) {
  const entries = Object.entries(lostReasons ?? {}).sort((left, right) => left[0].localeCompare(right[0]));
  return entries.length === 0 ? "unnamed" : entries.map(([reason, count]) => `${reason}:x${String(count)}`).join(" · ");
}

/** The artifacts read, each with its size and the records it carried: the census a `not_measured` has to state. */
export function describeSources(sources) {
  return sources
    .map((entry) => {
      const bytes = entry.bytes < 1024 ? `${String(entry.bytes)} B` : `${(entry.bytes / 1024).toFixed(0)} kB`;
      const repeated = entry.duplicateOf === undefined ? "" : ` = ${entry.duplicateOf}`;
      const note = entry.note === undefined || entry.note === null ? "" : ` (${entry.note})`;
      return `${entry.source} ${bytes} -> ${String(entry.records)} records${repeated}${note}`;
    })
    .join(" · ");
}

/**
 * The verdict over the artifacts of one run: every record counted once, every turn graded.
 *
 * `unreadable` is checked first: a capture that exists and will not parse is not a run whose turns were all delivered,
 * and it is not a run that measured nothing either. The three zeroes follow, then the defect.
 */
export function gradeArtifacts({ artifacts, unreadable = [] }) {
  const sources = [];
  const records = [];
  const counted = new Map();
  let unparsable = 0;
  for (const artifact of artifacts) {
    const read = readTurnDeliveryRecords(artifact.capture);
    const identity = JSON.stringify(read.records);
    const repeated = read.records.length > 0 ? counted.get(identity) : undefined;
    if (repeated !== undefined) {
      sources.push({
        source: artifact.source,
        bytes: artifact.bytes,
        records: read.records.length,
        duplicateOf: repeated,
        note: artifact.note ?? null,
      });
      continue;
    }
    if (read.records.length > 0) counted.set(identity, artifact.source);
    records.push(...read.records);
    unparsable += read.unparsable;
    sources.push({
      source: artifact.source,
      bytes: artifact.bytes,
      records: read.records.length,
      note: artifact.note ?? null,
    });
  }
  const account = summarizeDeliveryAccount({ records, unparsable });
  const reading = {
    examined: records.length,
    turns: account.turns,
    spoke: account.bubbles.spoke,
    lost: account.bubbles.lost,
    lostReasons: account.bubbles.lostReasons,
    unparsable: account.unreadableTurns,
    sources: Object.freeze(sources),
  };
  if (unreadable.length > 0)
    return Object.freeze({
      ...reading,
      verdict: "unreadable",
      reason: unreadable.map((entry) => `unreadable:${entry.source}:${entry.problem}`).join(" · "),
    });
  if (sources.length === 0) return Object.freeze({ ...reading, verdict: "not_measured", reason: NO_RUN_LOG });
  if (account.unreadableTurns > 0)
    return Object.freeze({
      ...reading,
      verdict: "not_measured",
      reason: `turn_delivery_record_unreadable:x${String(account.unreadableTurns)}`,
    });
  if (records.length === 0)
    return Object.freeze({ ...reading, verdict: "not_measured", reason: NO_TURN_DELIVERY_RECORD });
  if (account.bubbles.lost > 0)
    return Object.freeze({
      ...reading,
      verdict: "failed",
      reason: `speech_produced_and_never_presented:${withheldSpelling(account.bubbles.lostReasons)}`,
    });
  return Object.freeze({ ...reading, verdict: "passed", reason: "every_turn_that_produced_text_presented_it" });
}

/** One finished run root, read for the speech its turns produced and nobody presented. */
export function auditSpeechDelivery({ root }) {
  const { artifacts, unreadable } = runLogArtifacts(root);
  return gradeArtifacts({ artifacts, unreadable });
}

/** One synthetic turn-delivery line, for the directions this gate exercises without a run. */
function turnLine({ textParts, presented, suppressed }) {
  return `${TURN_DELIVERY_PREFIX}${JSON.stringify({ textParts, presented, suppressed, bubbles: presented > 0 ? 1 : 0 })}`;
}

if (process.argv[1]?.endsWith("check-live-run-speech-delivery.mjs")) {
  if (process.argv.includes("--self-check")) {
    // THE GATE'S OWN DIRECTIONS, exercised without a run: one withheld turn is red and names its reason and its parts, a
    // run that presented everything is green, the two zeroes are told apart, an unreadable capture is not a measurement,
    // and one capture copied into two artifacts is counted once.
    const withheld = gradeArtifacts({
      artifacts: [
        {
          source: RESULT_SOURCE,
          bytes: 4096,
          capture: [
            turnLine({ textParts: 1, presented: 1, suppressed: {} }),
            turnLine({ textParts: 2, presented: 0, suppressed: { no_native_presenter: 2 } }),
          ].join("\n"),
          note: null,
        },
      ],
    });
    const delivered = gradeArtifacts({
      artifacts: [
        {
          source: RESULT_SOURCE,
          bytes: 4096,
          capture: [
            turnLine({ textParts: 1, presented: 1, suppressed: {} }),
            turnLine({ textParts: 2, presented: 2, suppressed: {} }),
          ].join("\n"),
          note: null,
        },
      ],
    });
    const noLog = gradeArtifacts({ artifacts: [] });
    const noRecords = gradeArtifacts({
      artifacts: [
        {
          source: "probe/logs/host.stderr.log",
          bytes: 128,
          capture: "[SMAPI] Waiting for game to launch...",
          note: null,
        },
      ],
    });
    const unreadable = gradeArtifacts({
      artifacts: [],
      unreadable: [{ source: RESULT_SOURCE, bytes: 64, problem: "Unexpected end of JSON input" }],
    });
    const copied = gradeArtifacts({
      artifacts: [
        {
          source: RESULT_SOURCE,
          bytes: 4096,
          capture: turnLine({ textParts: 1, presented: 1, suppressed: {} }),
          note: null,
        },
        {
          source: CONSOLE_SOURCE,
          bytes: 4096,
          capture: turnLine({ textParts: 1, presented: 1, suppressed: {} }),
          note: "console_result_line",
        },
      ],
    });
    const unnamed = gradeArtifacts({
      artifacts: [
        {
          source: RESULT_SOURCE,
          bytes: 64,
          capture: turnLine({ textParts: 1, presented: 0, suppressed: {} }),
          note: null,
        },
      ],
    });
    const checks = [
      ["a turn that produced text and presented none is red", withheld.verdict === "failed"],
      [
        "the failure names the reason and the parts it took",
        withheld.reason === "speech_produced_and_never_presented:no_native_presenter:x2",
      ],
      ["a turn whose every part was presented is green", delivered.verdict === "passed" && delivered.lost === 0],
      [
        "a run root with no log of any kind measured nothing",
        noLog.verdict === "not_measured" && noLog.reason === NO_RUN_LOG,
      ],
      [
        "a log that carries no delivery line measured nothing, and says so differently",
        noRecords.verdict === "not_measured" &&
          noRecords.reason === NO_TURN_DELIVERY_RECORD &&
          noRecords.examined === 0,
      ],
      [
        "a capture that will not parse is unreadable, not a measurement",
        unreadable.verdict === "unreadable" && unreadable.reason.startsWith("unreadable:driver-result.actionResult:"),
      ],
      [
        "one capture copied into two artifacts is counted once",
        copied.examined === 1 && copied.sources[1].duplicateOf === RESULT_SOURCE,
      ],
      [
        "a turn that names no reason is still red, and the reading says unnamed",
        unnamed.verdict === "failed" && unnamed.reason === "speech_produced_and_never_presented:unnamed:x1",
      ],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    for (const [name, ok] of checks) process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${name}\n`);
    process.stdout.write(
      failed.length === 0
        ? `self-check passed · examined ${String(checks.length)} directions\n`
        : `self-check failed · ${String(failed.length)} of ${String(checks.length)} directions\n`,
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }
  const root = process.argv[2];
  if (typeof root !== "string" || root.length === 0) {
    process.stdout.write("usage: node gates/data/check-live-run-speech-delivery.mjs <run-root> | --self-check\n");
    process.exit(2);
  }
  const reading = auditSpeechDelivery({ root });
  const block = Object.keys(reading.lostReasons).length === 0 ? "{}" : `{${withheldSpelling(reading.lostReasons)}}`;
  process.stdout.write(
    `${reading.verdict} · examined ${String(reading.examined)} turn-delivery records · spoke ${String(reading.spoke)} · ` +
      `lost ${String(reading.lost)} ${block}\n`,
  );
  process.stdout.write(`  ${reading.reason}\n`);
  process.stdout.write(`  sources: ${describeSources(reading.sources)}\n`);
  process.exit(reading.verdict === "failed" ? 1 : reading.verdict === "passed" ? 0 : 2);
}

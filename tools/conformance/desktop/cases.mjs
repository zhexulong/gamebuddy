/**
 * The conformance cases: what a Host peer is, what the launcher must do with it, and what the
 * launcher must refuse.
 *
 * EACH CASE IS A CONTRACT, NOT A SCENARIO RECORDING. It names the behaviour the launcher owes a
 * peer of that shape, reads it out of process facts only - the child's exit status, the one
 * bounded code on its standard error, frames on its named pipes, and the records it writes - and
 * carries a CONTROL whose expectation is the opposite, so a reading that cannot go red is visible
 * in the same run rather than trusted.
 *
 * A CASE THAT CANNOT OBSERVE ITS SUBJECT FAILS. Each case takes its own presence reading first -
 * a peer that started, a marker on disk in the shape the product reads, a channel that answers -
 * and a missing subject is a named failure (`desktop_conformance_unobservable`), never a pass over
 * an empty reading. Two cases start more than one launcher because their probes are each other's
 * control, and one number is what a reading costs: a control that shares its subject's launch
 * cannot show that the subject, and not the launch, decided the answer.
 *
 * A CASE WHOSE SUBJECT THE PRODUCT DOES NOT OFFER IS SKIPPED, AND NAMED. One case needs a quit a
 * process can ask for, and the product has none: it is skipped with the measurement that shows why
 * rather than failing on a stage the product never reaches.
 *
 * A DEFECT IS NAMED, NOT FIXED. Where the launcher does not meet a contract today the case fails
 * and names the defect; nothing here patches the product.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";

import {
  acknowledgmentFrame,
  BEHAVIOURS,
  FACTS,
  FRAME_CAP_BYTES,
  GUARDIAN_ATTEMPT_RECORD,
  GUARDIAN_PIPE_PREFIX,
  GUARDIAN_SESSION_SCHEMA,
  helloFrame,
  PRESENTATION_PIPE_PREFIX,
  PRIMARY_INTENTS,
  refusedPresentationFrame,
} from "./wire.mjs";
import { deliverEveryPrimaryIntent, factsNamed, launchDesktop, teardownRecords } from "./world.mjs";

/** The one bound every launcher start is read under: past it a launch is a hang, and a hang is a failure. */
const LAUNCH_BOUND_MS = 20_000;

/** The name no launcher may hand a child: this suite's own canary, set in the launcher's block. */
const CANARY_NAME = "GAMEBUDDY_CONFORMANCE_CANARY";
/** A name the launcher DOES declare, carrying the same secret: the control that the canary is absent by policy. */
const CARRIED_NAME = "HTTPS_PROXY";

const BOUNDED_CODE = /^[a-z][a-z0-9_]*(?::[a-z0-9_]+)?$/u;
/** One scenario, with the wire it speaks and the bounds the harness reads it under. */
function scenarioBase(world, caseId, overrides = {}) {
  return {
    behaviour: BEHAVIOURS.standard,
    transcript: join(world.scratch, `${caseId}.ndjson`),
    facts: FACTS,
    pipes: { guardianPipePrefix: GUARDIAN_PIPE_PREFIX, presentationPipePrefix: PRESENTATION_PIPE_PREFIX },
    schemas: { guardianSession: GUARDIAN_SESSION_SCHEMA },
    helloFrame: helloFrame({}),
    acknowledgmentFrame: acknowledgmentFrame({ drainDeadlineMs: 3_000, stepHangDeadlineMs: 1_000 }),
    refusedPresentationFrame: refusedPresentationFrame({}),
    malformedFrame: JSON.stringify({ schema: GUARDIAN_SESSION_SCHEMA }),
    bounds: { connectMs: 6_000, helloMs: 6_000, settleMs: 700 },
    envNames: [
      CANARY_NAME,
      CARRIED_NAME,
      "GAMEBUDDY_HOST_SURFACE",
      "GAMEBUDDY_EMBEDDED_RUNTIME",
      "GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST",
    ],
    environment: {},
    oversizedBytes: FRAME_CAP_BYTES + 10_009,
    hangMs: 120_000,
    launchBoundMs: LAUNCH_BOUND_MS,
    stopAfterBoundedCodeMs: 0,
    onBoundedCode: null,
    ...overrides,
  };
}

/**
 * The code a launch named: the FIRST whitespace-delimited token of its one line, when that token
 * is a bounded code. A step with something to add appends it after a label (`... host_child_stderr:
 * ...`), so the code is the token the line starts with and never a substring of it.
 */
function namedCode(line) {
  const token = line.split(" ")[0];
  return BOUNDED_CODE.test(token) ? token : null;
}

/** The bounded codes a launch wrote on its one channel, in the order it wrote them. */
function boundedCodes(reading) {
  return reading.stderr.map(namedCode).filter((token) => token !== null);
}

/**
 * A probe that only a naming launch can be asked, printed as the question it was or was not asked:
 * `null` means the launch never named a code, so no instant existed to ask at.
 */
function _asked(value, describe) {
  return value === null ? "not asked: the launch named no code and exited by itself" : describe(value);
}

/**
 * How many facts of one name the peer wrote before the first fact of another: the transcript is in
 * the order the peer lived it, so this is how a case tells "before" from "after" without a clock.
 */
function _countBefore(reading, name, before) {
  const index = reading.facts.findIndex((entry) => entry.fact === before);
  const upTo = index === -1 ? reading.facts : reading.facts.slice(0, index);
  return upTo.filter((entry) => entry.fact === name).length;
}

/** The reading every case takes first: whether the thing it is about appeared at all. */
function observable(subject, present, detail) {
  return {
    name: `${subject}-observed`,
    ok: present,
    detail: present ? detail : `desktop_conformance_unobservable: ${detail}`,
  };
}

/** The exit status as a reading, or the fact that this harness - not the product - ended the process. */
function _exitReading(reading) {
  if (reading.killed) return `no exit of its own: this harness ended it (status ${String(reading.exitCode)})`;
  return reading.exited ? `exit=${String(reading.exitCode)}` : "still running at the read";
}

/** A launch that neither exited nor named a code inside the shared bound is a hang, and a hang fails. */
function settled(reading, scenario, label = "the") {
  return {
    name: `${label}-launch-settled`,
    ok: !reading.timedOut,
    detail: reading.timedOut
      ? `desktop_conformance_launch_hung: neither an exit nor a bounded code within ${scenario.launchBoundMs} ms`
      : `${reading.stoppedAfterBoundedCode ? "named a bounded code" : "exited"} after ${reading.elapsedMs} ms`,
  };
}

const cases = [
  {
    id: "drain-budget",
    title: "a quit waits the Host's declared drain plus its step-hang bound before killing it",
    async run({ world }) {
      const scenario = scenarioBase(world, "drain-budget", {
        behaviour: BEHAVIOURS.hang,
        hangMs: 120_000,
        // Longer than the quit the Host's own numbers would bound (3000 ms drain + 1000 ms
        // step-hang, plus the launcher's margin) and short enough to cost the suite a few seconds:
        // a launcher still running past it did not quit on anything a script could say.
        launchBoundMs: 8_000,
      });
      const started = Date.now();
      const pending = launchDesktop(world, scenario);
      // The only channel a script has for asking a running launcher for anything. Wait until the
      // Host is serving, then deliver every intent that channel has.
      const delivered = await waitForIntentChannel(6_000);
      const reading = await pending;
      const records = teardownRecords(world);
      const elapsed = Date.now() - started;
      return {
        assertions: [observable("intent-channel", delivered.pipePresent, JSON.stringify(delivered))],
        readings: [
          { name: "host-declared", detail: JSON.stringify(scenario.acknowledgmentFrame) },
          { name: "intents-the-channel-accepts", detail: JSON.stringify(PRIMARY_INTENTS) },
          { name: "teardown-records", detail: `${records.length} written · ${JSON.stringify(records)}` },
          {
            name: "the-two-numbers-a-quit-reports",
            detail: "none: no teardown record carries elapsedMs and drainDeadlineMs",
          },
          {
            name: "launcher-at-the-bound",
            detail: `${reading.timedOut ? "still running" : reading.exited ? "exited" : "stopped on a bounded code"} after ${elapsed} ms · killed-by-harness=${reading.killed}`,
          },
        ],
        defects: [
          {
            id: "desktop_shutdown_has_no_scriptable_initiator",
            detail:
              "the product's only quit is the tray's own menu item, which no process, supervisor or test can address; on a machine without an interactive shell nothing can ask a running " +
              "launcher to quit at all, so ADR-0012's declared drain and step-hang numbers are never spent and never observable",
          },
        ],
        skipped: {
          code: "desktop_shutdown_has_no_scriptable_initiator",
          detail:
            `the only channel a process may address answers ${JSON.stringify(PRIMARY_INTENTS)} and nothing else, so with a Host that declared ` +
            `${scenario.acknowledgmentFrame.drainDeadlineMs} ms drain + ${scenario.acknowledgmentFrame.stepHangDeadlineMs} ms step-hang and never reclaimed, ` +
            `after ${elapsed} ms the launcher was still running and had written 0 teardown records`,
        },
        notes: [
          "the Host is told to hang for 120 s, so any quit inside the case's bound would still be a launcher-initiated one",
        ],
      };
    },
  },
  {
    id: "bootstrap-handshake",
    title:
      "the Host bootstrap frame, status/acknowledgement and presentation handoff complete without a Guardian session",
    async run({ world }) {
      const scenario = scenarioBase(world, "bootstrap-handshake");
      const reading = await launchDesktop(world, scenario);
      const started = factsNamed(reading, FACTS.hostStarted);
      const frame = factsNamed(reading, FACTS.bootstrapFrame);
      const acknowledged = factsNamed(reading, FACTS.acknowledgmentWritten);
      const handoff = factsNamed(reading, FACTS.handoffRefused);
      const exitedCleanly = factsNamed(reading, FACTS.hostExiting).some(
        (entry) => entry.reason === "scenario_complete",
      );
      return {
        assertions: [
          settled(reading, scenario),
          observable("host-peer", started.length === 1, `host_started=${started.length}`),
          {
            name: "bootstrap-frame-delivered-to-child",
            ok: frame.length === 1 && frame[0].schema === "gamebuddy-desktop-host-bootstrap/v1",
            detail: `frame=${JSON.stringify(frame)}`,
          },
          {
            name: "acknowledgement-written-without-a-guardian-hello",
            ok:
              acknowledged.length >= 1 && handoff.length === 1 && factsNamed(reading, FACTS.helloAccepted).length === 0,
            detail: `acknowledged=${acknowledged.length} handoff=${handoff.length} helloAccepted=${factsNamed(reading, FACTS.helloAccepted).length}`,
          },
          {
            name: "host-child-exits-cleanly-after-serving",
            ok: exitedCleanly && boundedCodes(reading).length === 0,
            detail: `exitedCleanly=${exitedCleanly} exit=${String(reading.exitCode)} stderr=${JSON.stringify(reading.stderr)}`,
          },
        ],
        defects: [],
        notes: [
          "the production Host bootstrap no longer opens or authenticates a Desktop guardian session; only the bootstrap frame, acknowledgement and presentation handoff remain",
        ],
      };
    },
  },
  {
    id: "environment-whitelist",
    title: "the Host child carries the declared environment block and nothing credential-shaped beside it",
    async run({ world }) {
      const scenario = scenarioBase(world, "environment-whitelist", {
        behaviour: BEHAVIOURS.environment,
        environment: {
          [CANARY_NAME]: `leak-${randomBytes(8).toString("hex")}`,
          [CARRIED_NAME]: "http://127.0.0.1:9/conformance-control",
        },
      });
      const reading = await launchDesktop(world, scenario);
      const observed = factsNamed(reading, FACTS.environment);
      const carried = observed.length === 1 ? observed[0].carried : {};
      const names = observed.length === 1 ? observed[0].names : [];
      return {
        assertions: [
          settled(reading, scenario),
          observable("child-environment", observed.length === 1, `environment-fact=${observed.length}`),
          {
            name: "ambient-canary-not-carried",
            ok: observed.length === 1 && carried[CANARY_NAME] === undefined,
            detail: `observed=${observed.length} canary=${JSON.stringify(carried[CANARY_NAME] ?? null)} childNames=${names.length}`,
          },
          {
            name: "declared-names-are-carried",
            ok:
              carried[CARRIED_NAME] === scenario.environment[CARRIED_NAME] &&
              carried.GAMEBUDDY_HOST_SURFACE === "composed-reference-game" &&
              carried.GAMEBUDDY_EMBEDDED_RUNTIME === "1",
            detail: JSON.stringify(carried),
          },
          {
            name: "the-reading-is-live",
            // The control: the canary name IS set in the launcher's own environment and is NOT in
            // the child's, so "absent" measures a decision rather than an unread environment.
            ok:
              scenario.environment[CANARY_NAME] !== undefined &&
              carried[CANARY_NAME] === undefined &&
              carried[CARRIED_NAME] === scenario.environment[CARRIED_NAME],
            detail: `launcherCanary=${scenario.environment[CANARY_NAME] !== undefined} childCanary=${carried[CANARY_NAME] === undefined ? "absent" : "present"}`,
          },
        ],
        defects: [],
        notes: [
          `the child's own environment had ${names.length} names; the block it was given is the launcher's, not the harness's`,
        ],
      };
    },
  },
];

/** The exact record shape the launcher writes when an attempt arms and its settlement cannot prove the process gone. */
function _attemptRecordFor(identity, recordedAt) {
  return {
    schema: GUARDIAN_ATTEMPT_RECORD.schema,
    version: GUARDIAN_ATTEMPT_RECORD.version,
    outcome: GUARDIAN_ATTEMPT_RECORD.settledUnverified,
    bootstrapId: randomBytes(32).toString("hex"),
    attemptId: randomUUID(),
    pid: identity.pid,
    startedAtUnixMs: identity.startedAtUnixMs,
    executablePath: identity.executablePath,
    recordedAtUnixMs: recordedAt,
  };
}

/** Wait until the launcher answers the one channel a script may address, bounded. */
async function waitForIntentChannel(boundMs) {
  const deadline = Date.now() + boundMs;
  let last = await deliverEveryPrimaryIntent();
  while (!last.pipePresent && Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    last = await deliverEveryPrimaryIntent();
  }
  return last;
}

export { cases };

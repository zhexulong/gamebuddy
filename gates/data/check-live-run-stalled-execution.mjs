#!/usr/bin/env node
/**
 * A LIVE RUN DOES NOT HOLD AN EXECUTION THAT IS NOT MOVING.
 *
 * <p>
 * source-invariant: the population is a finished run's own `trace/timeline.jsonl` - the `snapshot` events and the
 * `execution_receipt` events the Mod published. An execution is "held" while every snapshot names the same
 * `activeExecution.executionId` and no receipt arrives; the reading is the gap between the first and last such snapshot.
 * source-expiry: delete this gate when the controller can no longer leave a settled program's native execution registered
 * (the Mod-side fix named below), because then the state it measures cannot exist.
 * </p>
 *
 * <p>
 * red-proof: history  MEASURED `multiplayer-loop-2c047365` 2026-12-07: the run froze at 133 225 ms with
 * `actorDispositionKind: "idle"`, `actionable: true`, and `activeExecution { action: move_to_tile, executionId
 * 799650d288e84ab7b13e6dc15143aecc, ownerKind: body_owned_by_movement }` still in flight - and `stall wakes 0` for the next
 * twelve minutes, because `shouldSendPairedStallWake` refuses while `activeExecution != null`. A body nobody is moving, owned by
 * a movement that will never settle: one condition silently owns another's guard.
 * </p>
 *
 * <p>
 * WHY A GATE AND NOT ONLY A FIX: the fix is in the controller (a program whose nodes are all terminal must release the native
 * execution it owns), and that fix can only be proven by another live round. This reads the failure the moment it happens, in
 * the artifact the run already writes, so the next occurrence is named instead of being described as a slow game.
 * </p>
 */
// source-invariant: the population is a finished run's own `trace/timeline.jsonl` - the `snapshot` events and the
// `execution_receipt` events the Mod published. An execution is held while consecutive snapshots name the same
// `activeExecution.executionId` and no receipt arrives, and "held at end" when the last snapshot names one that no receipt
// ever followed.
// source-expiry: delete this gate when the controller can no longer leave a settled program's native execution registered -
// then the state it measures cannot exist, and the compiler or that controller owns the invariant instead.
export const gateDeclaration = {
  id: "check-live-run-stalled-execution",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const HELD_EXECUTION_MS = 120_000;

/**
 * Every stretch in which one execution id was named by consecutive snapshots while no receipt arrived.
 *
 * `silentForMs` is how long this run's own timeline has been quiet, and it decides whether "the last snapshot still names an
 * execution" is a verdict or just the moment somebody looked: MEASURED 2026-12-07, taking this reading from the LIVE run
 * `multiplayer-loop-f5394a31` reported `ended holding move_to_tile:ffd48470` while she was mid-move and the timeline was still
 * growing - a failure invented from the instant of measurement, which is the same lie as a pass invented from one. Only a run
 * whose world has stopped answering can be holding something.
 *
 * Returns `null` when the run published no snapshot at all, which is "not measured" and never a pass.
 */
export function heldExecutions(text, { heldMs = HELD_EXECUTION_MS, silentForMs = Number.POSITIVE_INFINITY } = {}) {
  let first = null;
  let last = null;
  let receipts = 0;
  const stretches = [];
  let open = null;
  let openModal = null;
  const closeOpenExecution = () => {
    if (open !== null) {
      stretches.push(close(open, heldMs));
      open = null;
    }
  };
  const closeOpenModal = () => {
    if (openModal !== null) {
      stretches.push(close(openModal, heldMs));
      openModal = null;
    }
  };
  for (const line of text.split(/\r?\n/u)) {
    if (line.trim().length === 0) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === "execution_receipt") {
      receipts += 1;
      closeOpenExecution();
      closeOpenModal();
      continue;
    }
    if (event.type !== "snapshot") continue;
    const at = typeof event.atMs === "number" ? event.atMs : null;
    if (at === null) continue;
    if (first === null) first = at;
    last = at;

    const modalDetail =
      typeof event.payload?.actorDispositionDetail === "string" ? event.payload.actorDispositionDetail : "modal";
    const modalDay = typeof event.payload?.dayOfMonth === "number" ? event.payload.dayOfMonth : null;
    const unownedModalHeld =
      event.payload?.actorDispositionKind === "modal" &&
      event.payload?.actorDispositionActionOwned !== true &&
      modalDetail !== "ReadyCheckDialog";
    if (!unownedModalHeld) {
      closeOpenModal();
    } else if (openModal !== null && openModal.action === modalDetail && openModal.dayOfMonth === modalDay) {
      openModal.lastMs = at;
      openModal.snapshots += 1;
    } else {
      closeOpenModal();
      openModal = {
        executionId: "modal",
        action: modalDetail,
        ownerKind: "modal_hold",
        dayOfMonth: modalDay,
        firstMs: at,
        lastMs: at,
        snapshots: 1,
      };
    }

    const active = event.payload?.activeExecution ?? null;
    const id = typeof active?.executionId === "string" ? active.executionId : null;
    if (id === null) {
      closeOpenExecution();
      continue;
    }
    if (open !== null && open.executionId === id) {
      open.lastMs = at;
      open.snapshots += 1;
      continue;
    }
    closeOpenExecution();
    open = {
      executionId: id,
      action: typeof active?.action === "string" ? active.action : null,
      ownerKind: typeof active?.ownerKind === "string" ? active.ownerKind : null,
      firstMs: at,
      lastMs: at,
      snapshots: 1,
    };
  }
  closeOpenExecution();
  closeOpenModal();
  if (first === null) return null;
  // THE RUN ENDED STILL HOLDING ONE. MEASURED `multiplayer-loop-2c047365`: the last snapshot (133 225 ms) named
  // `move_to_tile`/`799650d2…` and no receipt ever followed it, because the timeline simply stopped - the twelve silent minutes
  // have no snapshots at all, so a "same execution across consecutive snapshots" reading sees nothing. Holding an execution when
  // the world stops answering IS the failure, whatever the last stretch measured.
  const lastStretch = stretches.at(-1) ?? null;
  const heldAtEnd =
    lastStretch !== null &&
    lastStretch.ownerKind !== "modal_hold" &&
    lastStretch.executionId !== undefined &&
    lastStretch.lastMs === last &&
    lastStretch.snapshots >= 1 &&
    silentForMs >= heldMs;
  return Object.freeze({ firstMs: first, lastMs: last, receipts, stretches: Object.freeze(stretches), heldAtEnd });
}

function close(open, heldMs) {
  const heldForMs = open.lastMs - open.firstMs;
  return Object.freeze({ ...open, heldForMs, held: heldForMs >= heldMs });
}

/** The one line a caller prints: verdict, what was examined, and each held execution by name. */
export function describeHeldExecutions(root, reading, { silentForMs = Number.POSITIVE_INFINITY } = {}) {
  if (reading === null) return "not_measured (this run published no snapshot)";
  const held = reading.stretches.filter((stretch) => stretch.held);
  const pop = `snapshots examined ${String(reading.stretches.length)} execution stretch(es) · receipts ${String(reading.receipts)}`;
  const last = reading.stretches.at(-1) ?? null;
  const endedHolding = reading.heldAtEnd === true && last !== null ? last : null;
  if (endedHolding !== null && !endedHolding.held) {
    return `failed · ${pop} · ended holding ${String(endedHolding.action)}:${endedHolding.executionId.slice(0, 12)}:${String(
      endedHolding.ownerKind,
    )} with no receipt after it · ${joinHint(root)}`;
  }
  if (held.length === 0) {
    // A live run says WHICH reading this is: the timeline is still moving, so the last snapshot naming an execution is the
    // moment somebody looked, not a body abandoned mid-move.
    const live =
      last !== null && last.executionId !== undefined && silentForMs < HELD_EXECUTION_MS
        ? ` · still live, a move in flight at ${String(Math.round(silentForMs / 1000))} s of silence is not a hold`
        : "";
    return `passed · ${pop} · none held longer than ${String(HELD_EXECUTION_MS / 1000)} s${live}`;
  }
  const named = held
    .map(
      (stretch) =>
        `${String(stretch.action)}:${stretch.executionId.slice(0, 12)}:${String(stretch.ownerKind)}:${String(
          Math.round(stretch.heldForMs / 1000),
        )}s:${String(stretch.snapshots)} snapshots`,
    )
    .join(" · ");
  return `failed · ${pop} · held ${named} · ${joinHint(root)}`;
}

function joinHint(root) {
  return `${root}: a body nobody is moving, owned by an execution that never settled - the wake guard reads this as progress`;
}

const isMain = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"));

if (isMain) {
  const args = process.argv.slice(2);
  const selfCheck = args.includes("--self-check");
  const runIndex = args.indexOf("--run-dir");
  const runDir = runIndex >= 0 ? args[runIndex + 1] : undefined;
  if (selfCheck) {
    const stalled = [
      JSON.stringify({
        atMs: 1_000,
        type: "snapshot",
        payload: { activeExecution: { executionId: "e1", action: "move_to_tile" } },
      }),
      JSON.stringify({
        atMs: 200_000,
        type: "snapshot",
        payload: { activeExecution: { executionId: "e1", action: "move_to_tile" } },
      }),
    ].join("\n");
    const moving = [
      JSON.stringify({
        atMs: 1_000,
        type: "snapshot",
        payload: { activeExecution: { executionId: "e1", action: "move_to_tile" } },
      }),
      JSON.stringify({ atMs: 5_000, type: "execution_receipt", payload: { actionId: "move_to_tile" } }),
      JSON.stringify({ atMs: 200_000, type: "snapshot", payload: { activeExecution: null } }),
    ].join("\n");
    const modalStalled = [
      JSON.stringify({
        atMs: 1_000,
        type: "snapshot",
        payload: {
          activeExecution: null,
          dayOfMonth: 6,
          actorDispositionKind: "modal",
          actorDispositionDetail: "LevelUpMenu",
          actorDispositionActionOwned: false,
        },
      }),
      JSON.stringify({
        atMs: 200_000,
        type: "snapshot",
        payload: {
          activeExecution: null,
          dayOfMonth: 6,
          actorDispositionKind: "modal",
          actorDispositionDetail: "LevelUpMenu",
          actorDispositionActionOwned: false,
        },
      }),
    ].join("\n");
    const readyCheck = [
      JSON.stringify({
        atMs: 1_000,
        type: "snapshot",
        payload: {
          activeExecution: null,
          dayOfMonth: 7,
          actorDispositionKind: "modal",
          actorDispositionDetail: "ReadyCheckDialog",
          actorDispositionActionOwned: false,
        },
      }),
      JSON.stringify({
        atMs: 200_000,
        type: "snapshot",
        payload: {
          activeExecution: null,
          dayOfMonth: 7,
          actorDispositionKind: "modal",
          actorDispositionDetail: "ReadyCheckDialog",
          actorDispositionActionOwned: false,
        },
      }),
    ].join("\n");
    const cases = [
      ["stalled", heldExecutions(stalled)?.stretches.filter((s) => s.held).length === 1],
      ["modal_stalled", heldExecutions(modalStalled)?.stretches.filter((s) => s.held).length === 1],
      ["ready_check_exempt", heldExecutions(readyCheck)?.stretches.filter((s) => s.held).length === 0],
      ["moving", heldExecutions(moving)?.stretches.filter((s) => s.held).length === 0],
      ["empty", heldExecutions("") === null],
    ];
    for (const [name, ok] of cases) process.stdout.write(`${name}: ${ok ? "ok" : "DEVIATION"}\n`);
    process.exit(cases.every(([, ok]) => ok) ? 0 : 1);
  }
  if (runDir === undefined) {
    process.stderr.write("usage: node gates/data/check-live-run-stalled-execution.mjs --run-dir <finished run>\n");
    process.exit(2);
  }
  const path = join(runDir, "trace", "timeline.jsonl");
  if (!existsSync(path)) {
    process.stdout.write(`not_measured (no timeline at ${path})\n`);
    process.exit(0);
  }
  const reading = heldExecutions(readFileSync(path, "utf8"), { silentForMs: Date.now() - statSync(path).mtimeMs });
  const line = describeHeldExecutions(runDir, reading, { silentForMs: Date.now() - statSync(path).mtimeMs });
  process.stdout.write(`${line}\n`);
  process.exit(line.startsWith("failed") ? 1 : 0);
}

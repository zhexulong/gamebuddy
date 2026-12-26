/**
 * Multi-day schedule and co-op night-crossing helpers for `run-stardew-native-local-player-paired-companion-live-run.mjs`.
 */

import { judgeUncrossedNight, SLEEP_BARRIER_LOCKED_STALLED } from "./live-run-night-verdict.mjs";
import { sleepWitnessesFromReceipts } from "./live-run-night-witness.mjs";
import { dayTaskSchedule } from "./multiday-daily-tasks.mjs";

export const PAIRED_DEFAULT_DAYS = 4;

export function parsePairedDaysOption(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return PAIRED_DEFAULT_DAYS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`invalid_paired_days:${String(raw)}`);
  return parsed;
}

/**
 * Selects the daily task for a paired multi-day run.
 * Days 1-2 keep the standard `dayTaskSchedule` openings (farm, then water); when the run covers >= 4 days,
 * Day 3 schedules `mine_ladder_to_depth` (Save Day 6, after Day 5's landslide clears).
 *
 * DAY 4 IS `craft_and_place_machine`, NOT `run_the_machines`, AND THAT IS A FACT ABOUT THE WORLD. `run_the_machines`
 * needs a machine to stand somewhere; measured 2026-12-04 on the paired fixture save, `machineTargets` was empty in all
 * 3864 snapshots of a four-day run, so the day could not be done by anyone - the companion said so herself ("我在地里转
 * 了两圈，小桶和熔炉的影儿都没瞅见，你昨天把它们搁哪片了？") and the day was judged `not_achieved` with
 * `never attempted machine_load, machine_collect_output`. `craft_and_place_machine` asks for the same machine work out
 * of material the world DOES hold - its criterion is craft, then place, then LOAD - and it leaves a machine standing, so
 * `run_the_machines` becomes achievable on the day after it (day 5, when the run is long enough to have one).
 */
export function pairedTaskForDay({ dayOf, runOffset = 0, totalDays = PAIRED_DEFAULT_DAYS }) {
  const schedule = dayTaskSchedule({ runOffset, judgesAPublishedFact: () => true });
  if (totalDays >= 4 && dayOf === 3) return "mine_ladder_to_depth";
  if (totalDays >= 4 && dayOf === 4) return "craft_and_place_machine";
  if (totalDays >= 5 && dayOf === 5) return "run_the_machines";
  return schedule(dayOf);
}

/**
 * Coordinates one co-op night crossing where the Host player waits for the companion to begin sleeping,
 * then goes to bed on the Host script channel and waits for both sides' night settlement records.
 */
function hasOpenReadyCheckDialog(facts) {
  let open = false;
  for (const fact of Array.isArray(facts) ? facts : []) {
    const text = JSON.stringify(fact ?? null);
    if (!/ReadyCheck/u.test(text)) continue;
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    if (kind === "modal_dismissed") open = false;
    else if (kind === "modal_presented" || kind === "ReadyCheckDialog") open = true;
  }
  return open;
}

function hasNightTerminationFact(facts) {
  return (Array.isArray(facts) ? facts : []).some((fact) =>
    /night_ended|day_start_pending/u.test(String(fact?.semanticKind ?? fact?.kind ?? "")),
  );
}

export async function awaitMorningRolloverIfLate({
  observeFn,
  clockOf,
  gameClockHhmmFromMs,
  timeoutMs = 60_000,
  now = Date.now,
  pollMs = 500,
}) {
  const deadline = now() + timeoutMs;
  let lastReading = null;
  let lastClock = null;
  while (now() < deadline) {
    lastReading = await observeFn().catch(() => null);
    lastClock = lastReading === null ? null : clockOf(lastReading);
    const hhmm = Number.isFinite(lastClock?.tGameMs) ? Number(gameClockHhmmFromMs(lastClock.tGameMs)) : null;
    if (
      hhmm !== null &&
      hhmm < 2400 &&
      lastReading?.actorDispositionKind !== "pass_out" &&
      lastReading?.actorDispositionDetail !== "ReadyCheckDialog"
    ) {
      return { dayOfMonth: lastClock?.dayOfMonth ?? null, timeOfDay: hhmm };
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(pollMs, 10)));
  }
  const fallbackHhmm = Number.isFinite(lastClock?.tGameMs) ? Number(gameClockHhmmFromMs(lastClock.tGameMs)) : null;
  return { dayOfMonth: lastClock?.dayOfMonth ?? null, timeOfDay: fallbackHhmm };
}

async function resolveCompanionBedtime({
  before,
  factScope,
  worldFacts,
  receiptScope,
  sleepSettlementReceipts,
  mergedSleepReceipts,
  readProgramSleepReceipts,
  askCompanion,
  sleepPromptLines,
  silenceWaitMs,
  receipts,
  mark,
  factMark,
  minFactIndex,
  waitForCompanionBedtime,
  shouldArmHostNightAfterBedtime,
  onBedtime,
  budgetMs,
  bedtimeWaitMs,
  withBudget,
  now,
  pollMs,
  preCrossingClock,
}) {
  if (before?.actorDispositionDetail === "ReadyCheckDialog" || hasOpenReadyCheckDialog(factScope(worldFacts))) {
    const herBedtime = Object.freeze({
      ready: true,
      seenBy: "world_fact",
      semanticKind: "ReadyCheckDialog",
      atMs: now(),
    });
    onBedtime?.(herBedtime);
    return { turnPromise: null, herBedtime, earlyFailure: null };
  }
  const hasAnySleepActivity = async () => {
    if (receipts.length > mark) return true;
    if (hasOpenReadyCheckDialog(factScope(worldFacts)) || hasNightTerminationFact(factScope(worldFacts))) return true;
    if (typeof readProgramSleepReceipts === "function") {
      const extra = await readProgramSleepReceipts().catch(() => []);
      if (Array.isArray(extra) && extra.length > 0) return true;
    }
    return false;
  };
  const turnPromise = askCompanion(sleepPromptLines);
  const silenceDeadline = now() + silenceWaitMs;
  while (now() < silenceDeadline && !(await hasAnySleepActivity())) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
  }
  if (!(await hasAnySleepActivity())) {
    await withBudget(turnPromise, budgetMs).catch(() => null);
    return {
      turnPromise,
      herBedtime: null,
      earlyFailure: Object.freeze({
        outcome: "not_measured",
        reasonCode: "companion_dispatched_nothing",
        herBedtime: null,
        hostSlept: false,
        hostNight: null,
        companionNight: null,
        hostSleepStep: null,
        preCrossingClock,
        receiptsDelta: receipts.length - mark,
        observesDelta: worldFacts.slice(factMark).filter((f) => String(f?.semanticKind ?? "") === "navigation_observe")
          .length,
        sleepReceipts: await mergedSleepReceipts(),
        factMark,
      }),
    };
  }
  const herBedtime = await waitForCompanionBedtime({
    receipts,
    worldFacts,
    fromIndex: mark,
    fromFactIndex: minFactIndex,
    timeoutMs: Math.min(budgetMs, bedtimeWaitMs),
    now,
    pollMs,
    ...(typeof readProgramSleepReceipts === "function" ? { readProgramSleepReceipts } : {}),
  });
  onBedtime?.(herBedtime);
  if (!shouldArmHostNightAfterBedtime(herBedtime)) {
    await withBudget(turnPromise, Math.min(budgetMs, 5_000)).catch(() => null);
    return {
      turnPromise,
      herBedtime,
      earlyFailure: Object.freeze({
        outcome: "failed",
        reasonCode: "companion_never_slept",
        herBedtime,
        hostSlept: false,
        hostNight: null,
        companionNight: null,
        hostSleepStep: null,
        preCrossingClock,
        receiptsDelta: receipts.length - mark,
        observesDelta: 0,
        sleepReceipts: await mergedSleepReceipts(),
        factMark,
      }),
    };
  }
  return { turnPromise, herBedtime, earlyFailure: null };
}

async function raceHostSleepWithRollover({
  armed,
  hostPlayerScriptRecords,
  awaitHostPlayerRecords,
  readHostPlayerRecords,
  readCompanionNightRecord,
  newFacts,
  newSleepReceipts,
  preCrossingClock,
  budgetMs,
  now,
  pollMs,
}) {
  const seqSet = new Set(armed.seqs ?? []);
  const hostWaitPromise = awaitHostPlayerRecords({
    path: hostPlayerScriptRecords,
    seqs: armed.seqs,
    timeoutMs: budgetMs,
    now,
    pollMs,
  });
  if (pollMs <= 0) return hostWaitPromise;
  let stopWatch = false;
  const rolloverPromise = (async () => {
    let rolloverGraceDeadline = null;
    const deadline = now() + budgetMs;
    while (!stopWatch && now() < deadline) {
      const recs = readHostPlayerRecords(hostPlayerScriptRecords);
      if (recs.some((r) => seqSet.has(r.seq)) || recs.some((r) => r.action === "script" && r.state === "rejected")) {
        return null;
      }
      const nightEnded =
        readCompanionNightRecord({ worldFacts: newFacts(), receipts: newSleepReceipts(), preCrossingClock }) !== null;
      if (nightEnded && rolloverGraceDeadline === null) rolloverGraceDeadline = now() + 8_000;
      if (rolloverGraceDeadline !== null && now() >= rolloverGraceDeadline) {
        return { records: recs.filter((r) => seqSet.has(r.seq)), timedOut: true };
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.min(pollMs, 500)));
    }
    return null;
  })();
  const winner = await Promise.race([hostWaitPromise, rolloverPromise.then((v) => v ?? hostWaitPromise)]);
  stopWatch = true;
  return winner;
}

async function awaitHostRejectionFallback({
  hostSleepStep,
  hostSlept,
  companionNight,
  readCompanionNightRecord,
  newFacts,
  mergedSleepReceipts,
  preCrossingClock,
  hostDayHint,
  observeFn,
  clockOf,
  beforeDay,
  budgetMs,
  now,
  pollMs,
}) {
  if (!(hostSleepStep?.state === "rejected" && !hostSlept && companionNight === null)) {
    return { companionNight, dayDidNotAdvance: false };
  }
  const fallbackDeadline = now() + Math.min(budgetMs, 180_000);
  let settledNight = companionNight;
  while (now() < fallbackDeadline) {
    settledNight = readCompanionNightRecord({
      worldFacts: newFacts(),
      receipts: await mergedSleepReceipts(),
      preCrossingClock,
      hostDayHint,
    });
    if (settledNight !== null) break;
    const latest = await observeFn().catch(() => null);
    const latestDay = latest === null ? null : (clockOf(latest)?.dayOfMonth ?? null);
    if (Number.isInteger(beforeDay) && Number.isInteger(latestDay) && latestDay !== beforeDay) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(pollMs, 10)));
  }
  const afterWait = await observeFn().catch(() => null);
  const afterWaitDay = afterWait === null ? null : (clockOf(afterWait)?.dayOfMonth ?? null);
  const dayAdvanced = Number.isInteger(beforeDay) && Number.isInteger(afterWaitDay) && afterWaitDay !== beforeDay;
  return { companionNight: settledNight, dayDidNotAdvance: settledNight === null && !dayAdvanced };
}

export async function crossCoopNight({
  budgetMs,
  askCompanion,
  sleepPromptLines,
  hostPlayerScript,
  hostPlayerScriptRecords,
  appendHostPlayerScript,
  planHostNightScript,
  awaitHostPlayerRecords,
  readHostPlayerRecords,
  readHostNightFromSleepRecord,
  waitForCompanionBedtime,
  shouldArmHostNightAfterBedtime,
  readCompanionNightRecord,
  sleepSettlementReceipts,
  receipts,
  worldFacts,
  observeFn,
  clockOf,
  gameClockHhmmFromMs = (ms) => ms,
  withBudget,
  now,
  pollMs,
  silenceWaitMs,
  bedtimeWaitMs,
  minSleepReceiptIndex = 0,
  minFactIndex = 0,
  onBedtime = null,
  readProgramSleepReceipts = null,
}) {
  const before = await observeFn().catch(() => null);
  const preCrossingClock = before === null ? null : clockOf(before).tGameMs;
  const beforeDay = before === null ? null : (clockOf(before)?.dayOfMonth ?? null);
  const mark = receipts.length;
  const factMark = worldFacts.length;
  const receiptScope = (all) => all.slice(minSleepReceiptIndex);
  const factScope = (all) => all.slice(minFactIndex);
  const newSleepReceipts = () => receiptScope(sleepSettlementReceipts());
  const mergedSleepReceipts = async () => {
    const base = newSleepReceipts();
    if (typeof readProgramSleepReceipts !== "function") return base;
    const extra = await readProgramSleepReceipts().catch(() => []);
    return Array.isArray(extra) && extra.length > 0 ? [...base, ...extra] : base;
  };
  const { turnPromise, herBedtime, earlyFailure } = await resolveCompanionBedtime({
    before,
    factScope,
    worldFacts,
    receiptScope,
    sleepSettlementReceipts,
    mergedSleepReceipts,
    readProgramSleepReceipts,
    askCompanion,
    sleepPromptLines,
    silenceWaitMs,
    receipts,
    mark,
    factMark,
    minFactIndex,
    waitForCompanionBedtime,
    shouldArmHostNightAfterBedtime,
    onBedtime,
    budgetMs,
    bedtimeWaitMs,
    withBudget,
    now,
    pollMs,
    preCrossingClock,
  });
  if (earlyFailure !== null) {
    if (earlyFailure.outcome === "failed") {
      await awaitMorningRolloverIfLate({ observeFn, clockOf, gameClockHhmmFromMs, now, pollMs });
    }
    return earlyFailure;
  }
  const armed = appendHostPlayerScript(hostPlayerScript, planHostNightScript());
  // A REFUSED APPEND IS ITS OWN ANSWER, NOT A TIMEOUT. `seqs` is empty when the Mod will take no further step - a sealed
  // document is the usual reason - and racing the sleep then waits out the whole budget to report that two bodies were
  // unavailable, naming the wrong subject. Measured `multiplayer-loop-6cf666b0`: the document was already sealed when the
  // night script was armed, and the slice spent its budget saying so indirectly.
  if (armed?.ok !== true) {
    const reasonCode = `host_night_script_not_armed:${String(armed?.reason ?? "unknown")}`;
    return Object.freeze({
      outcome: "not_measured",
      reasonCode,
      detail: `the night script could not be armed (${String(armed?.reason ?? "unknown")}), so no sleep step was ever executed`,
      hostSleepStep: Object.freeze({ settled: false, state: null, reasonCode, detail: null }),
    });
  }
  const allHostRecords = () => readHostPlayerRecords(hostPlayerScriptRecords);
  const newFacts = () => factScope(worldFacts);
  const step = await raceHostSleepWithRollover({
    armed,
    hostPlayerScriptRecords,
    awaitHostPlayerRecords,
    readHostPlayerRecords,
    readCompanionNightRecord,
    newFacts,
    newSleepReceipts,
    preCrossingClock,
    budgetMs,
    now,
    pollMs,
  });
  const matchingSeq = armed.seqs[0];
  const sleepRecord =
    step.records.find((record) => record.seq === matchingSeq) ??
    allHostRecords().find(
      (record) => record.seq === matchingSeq && (record.stepId === "sleep" || record.action === "sleep"),
    ) ??
    null;
  const hostSlept = sleepRecord?.state === "succeeded";
  const hostSleepStep = Object.freeze({
    settled: hostSlept,
    state: sleepRecord?.state ?? null,
    reasonCode: sleepRecord?.reasonCode ?? (step.timedOut ? "host_sleep_step_never_settled" : null),
    detail: sleepRecord?.detail ?? null,
  });
  if (turnPromise !== null) await withBudget(turnPromise, budgetMs);
  const hostNight = sleepRecord ? (readHostNightFromSleepRecord(sleepRecord) ?? null) : null;
  const hostDayHint = Number.isInteger(hostNight?.day) ? hostNight.day : null;
  if (hostSlept) {
    const nightDeadline = now() + budgetMs;
    const sleepReceiptGraceMs = 10_000;
    let firstDayRolloverSeenAtMs = null;
    while (now() < nightDeadline) {
      const merged = await mergedSleepReceipts();
      if (readCompanionNightRecord({ worldFacts: newFacts(), receipts: merged, hostDayHint }) !== null) {
        const hasSettledReceipt = merged.some(
          (receipt) =>
            String(receipt?.actionId ?? receipt?.action ?? receipt?.stepId ?? "").includes("sleep") &&
            (receipt?.state === "succeeded" || receipt?.state === "settled") &&
            Number.isFinite(receipt?.atMs),
        );
        if (hasSettledReceipt) break;
        // `day_started` can land ~0.5s before the companion's dated `sleep` receipt (measured 304886e4).
        if (firstDayRolloverSeenAtMs === null) firstDayRolloverSeenAtMs = now();
        if (now() >= firstDayRolloverSeenAtMs + sleepReceiptGraceMs) break;
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
    }
  }
  const initialCompanionNight = readCompanionNightRecord({
    worldFacts: newFacts(),
    receipts: await mergedSleepReceipts(),
    preCrossingClock,
    hostDayHint,
  });
  const { companionNight, dayDidNotAdvance } = await awaitHostRejectionFallback({
    hostSleepStep,
    hostSlept,
    companionNight: initialCompanionNight,
    readCompanionNightRecord,
    newFacts,
    mergedSleepReceipts,
    preCrossingClock,
    hostDayHint,
    observeFn,
    clockOf,
    beforeDay,
    budgetMs,
    now,
    pollMs,
  });
  if (dayDidNotAdvance) {
    const mergedForFailure = await mergedSleepReceipts();
    const stall = barrierStallOfNight(mergedForFailure);
    if (stall !== null) {
      return Object.freeze({
        outcome: "failed",
        reasonCode:
          `${SLEEP_BARRIER_LOCKED_STALLED}:ready=${String(stall.ready ?? "not_published")}/` +
          String(stall.required ?? "not_published"),
        detail:
          "her ready flag could not be withdrawn (" +
          String(stall.releasedBy) +
          "), so the barrier stayed up and the " +
          "body could not leave the bed: the night cannot cross and no later action can run",
        herBedtime,
        hostSlept,
        hostNight,
        companionNight: null,
        hostSleepStep,
        preCrossingClock,
        receiptsDelta: receipts.length - mark,
        observesDelta: 0,
        sleepReceipts: mergedForFailure,
        factMark,
      });
    }
    return Object.freeze({
      outcome: "failed",
      reasonCode: hostSleepStep?.reasonCode ?? "night_did_not_cross",
      herBedtime,
      hostSlept,
      hostNight,
      companionNight: null,
      hostSleepStep,
      preCrossingClock,
      receiptsDelta: receipts.length - mark,
      observesDelta: 0,
      sleepReceipts: await mergedSleepReceipts(),
      factMark,
    });
  }
  return Object.freeze({
    outcome: "crossed",
    reasonCode: null,
    herBedtime,
    hostSlept,
    hostNight,
    companionNight,
    hostSleepStep,
    preCrossingClock,
    receiptsDelta: receipts.length - mark,
    observesDelta: 0,
    sleepReceipts: await mergedSleepReceipts(),
    factMark,
  });
}

/**
 * The locked barrier among the night's own sleep receipts, or `null` when there is none.
 *
 * <p>
 * THE JUDGEMENT IS NOT REPEATED HERE. What a night means is `judgeUncrossedNight`'s answer, tested in one place; this
 * only asks it whether the family is the stall and hands the counts back so the reason code can name them.
 * </p>
 */
function barrierStallOfNight(receipts) {
  const verdict = judgeUncrossedNight({ witnesses: sleepWitnessesFromReceipts(receipts) });
  if (verdict.reasonCode !== SLEEP_BARRIER_LOCKED_STALLED) return null;
  return verdict.stall ?? Object.freeze({ releasedBy: null, ready: null, required: null });
}

/**
 * Where a run-day's receipt WINDOW opens.
 *
 * <p>
 * THE SENTENCE'S OWN DISPATCH, when the day spoke its task. Measured 2026-12-04 (`multiplayer-loop-daac2b6a`, day 4): the
 * morning line went out while the clock still read the previous day, she crafted a furnace, placed it and loaded the copper
 * at once, and the delivery wait was still pending when the run read `receipts.length` - so her three receipts fell before
 * the mark and the day was judged `never attempted craft_item, place_owned_object, machine_load` while all three had
 * succeeded. A day is what her task set off, not what arrived after we stopped listening.
 * </p>
 * <p>
 * Without a dispatched mark (day one, spoken by the opening scene) the window opens where the day does.
 * </p>
 */
export function dayWindowStart(taskSpoken, receiptCount) {
  if (Number.isSafeInteger(taskSpoken?.mark) && taskSpoken.mark >= 0) return taskSpoken.mark;
  return Number.isSafeInteger(receiptCount) ? receiptCount : 0;
}

/**
 * Multi-day schedule and co-op night-crossing helpers for `run-stardew-native-local-player-paired-companion-live-run.mjs`.
 */

import { dayTaskSchedule } from "./multiday-daily-tasks.mjs";

export const PAIRED_DEFAULT_DAYS = 4;
const PAIRED_MAX_DAYS = 7;

export function parsePairedDaysOption(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return PAIRED_DEFAULT_DAYS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > PAIRED_MAX_DAYS)
    throw new Error(`invalid_paired_days:${String(raw)}`);
  return parsed;
}

/**
 * Selects the daily task for a paired multi-day run.
 * Days 1-2 keep the standard `dayTaskSchedule` openings (farm, then water); when the run covers >= 4 days,
 * Day 3 schedules `mine_ladder_to_depth` (Save Day 6, after Day 5's landslide clears) and Day 4 schedules
 * `run_the_machines` (Keg coffee brewing + Furnace smelting).
 */
export function pairedTaskForDay({ dayOf, runOffset = 0, totalDays = PAIRED_DEFAULT_DAYS }) {
  const schedule = dayTaskSchedule({ runOffset, judgesAPublishedFact: () => true });
  if (totalDays >= 4 && dayOf === 3) return "mine_ladder_to_depth";
  if (totalDays >= 4 && dayOf === 4) return "run_the_machines";
  return schedule(dayOf);
}

/**
 * Coordinates one co-op night crossing where the Host player waits for the companion to begin sleeping,
 * then goes to bed on the Host script channel and waits for both sides' night settlement records.
 */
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
  withBudget,
  now,
  pollMs,
  silenceWaitMs,
  bedtimeWaitMs,
  minSleepReceiptIndex = 0,
  minFactIndex = 0,
  onBedtime = null,
}) {
  const before = await observeFn().catch(() => null);
  const preCrossingClock = before === null ? null : clockOf(before).tGameMs;
  const beforeDay = before === null ? null : (clockOf(before)?.dayOfMonth ?? null);
  const mark = receipts.length;
  const factMark = worldFacts.length;
  const receiptScope = (all) => all.slice(minSleepReceiptIndex);
  const factScope = (all) => all.slice(minFactIndex);
  const turnPromise = askCompanion(sleepPromptLines);
  const silenceDeadline = now() + silenceWaitMs;
  while (now() < silenceDeadline && receipts.length <= mark) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
  }
  if (receipts.length <= mark) {
    await withBudget(turnPromise, budgetMs).catch(() => null);
    return Object.freeze({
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
      sleepReceipts: receiptScope(sleepSettlementReceipts()),
      factMark,
    });
  }
  const herBedtime = await waitForCompanionBedtime({
    receipts,
    worldFacts,
    fromIndex: mark,
    fromFactIndex: factMark,
    timeoutMs: Math.min(budgetMs, bedtimeWaitMs),
    now,
    pollMs,
  });
  onBedtime?.(herBedtime);
  if (!shouldArmHostNightAfterBedtime(herBedtime)) {
    await withBudget(turnPromise, Math.min(budgetMs, 5_000)).catch(() => null);
    return Object.freeze({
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
      sleepReceipts: receiptScope(sleepSettlementReceipts()),
      factMark,
    });
  }
  const armed = appendHostPlayerScript(hostPlayerScript, planHostNightScript());
  const allHostRecords = () => readHostPlayerRecords(hostPlayerScriptRecords);
  const newSleepReceipts = () => receiptScope(sleepSettlementReceipts());
  const newFacts = () => factScope(worldFacts);
  const raceHostWaitWithRollover = async () => {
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
        const recs = allHostRecords();
        if (recs.some((r) => seqSet.has(r.seq)) || recs.some((r) => r.action === "script" && r.state === "rejected")) {
          return null;
        }
        const nightEnded =
          readCompanionNightRecord({ worldFacts: newFacts(), receipts: newSleepReceipts(), preCrossingClock }) !== null;
        if (nightEnded && rolloverGraceDeadline === null) {
          rolloverGraceDeadline = now() + 8_000;
        }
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
  };
  const step = await raceHostWaitWithRollover();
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
  await withBudget(turnPromise, budgetMs);
  const hostNight = sleepRecord ? (readHostNightFromSleepRecord(sleepRecord) ?? null) : null;
  const hostDayHint = Number.isInteger(hostNight?.day) ? hostNight.day : null;
  if (hostSlept) {
    const nightDeadline = now() + budgetMs;
    while (now() < nightDeadline) {
      if (readCompanionNightRecord({ worldFacts: newFacts(), receipts: newSleepReceipts(), hostDayHint }) !== null)
        break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
    }
  }
  let companionNight = readCompanionNightRecord({
    worldFacts: newFacts(),
    receipts: newSleepReceipts(),
    preCrossingClock,
    hostDayHint,
  });
  if (hostSleepStep?.state === "rejected" && !hostSlept && companionNight === null) {
    const fallbackDeadline = now() + Math.min(budgetMs, 180_000);
    while (now() < fallbackDeadline) {
      companionNight = readCompanionNightRecord({
        worldFacts: newFacts(),
        receipts: newSleepReceipts(),
        preCrossingClock,
        hostDayHint,
      });
      if (companionNight !== null) break;
      const latest = await observeFn().catch(() => null);
      const latestDay = latest === null ? null : (clockOf(latest)?.dayOfMonth ?? null);
      if (Number.isInteger(beforeDay) && Number.isInteger(latestDay) && latestDay !== beforeDay) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(pollMs, 10)));
    }
    const afterWait = await observeFn().catch(() => null);
    const afterWaitDay = afterWait === null ? null : (clockOf(afterWait)?.dayOfMonth ?? null);
    const dayAdvanced = Number.isInteger(beforeDay) && Number.isInteger(afterWaitDay) && afterWaitDay !== beforeDay;
    if (companionNight === null && !dayAdvanced) {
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
        sleepReceipts: newSleepReceipts(),
        factMark,
      });
    }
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
    sleepReceipts: newSleepReceipts(),
    factMark,
  });
}

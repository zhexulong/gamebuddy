/**
 * THE DOORWAY CHORE: WHETHER A SCHEDULED INTERRUPTION MAY BE SPOKEN, AND HOW MUCH OF THE DAY ONE MAY COST.
 *
 * <p>
 * MEASURED `multiplayer-loop-9a06f074` day 1, user-verified against the receipts: 09:00 she picked a 3x20 strip and
 * felled the two trees standing in it first; 12:00 she bought 45 seed; at 13:50 the paired harness spoke
 * `coop_live_interrupt_d1` - 「先停一下！先别管远处那片了，先把门口最挡道的那块清出来」 - and she cleared the doorway until
 * 18:40: 290 game minutes and her whole stamina bar (her own words: 「体力也见底了，挥一下都挡回来」). At 20:50, with 12 seed
 * left, she planted the last ten free tiles and went to bed with the 2 untilled tiles of her own field still empty.
 * Nothing that day was a tool, judgement or model error: the harness took five hours of her day at the exact moment she
 * was going back to her own task.
 * </p>
 *
 * <p>
 * SO AN INTERRUPTION IS ADMITTED ON TWO CONDITIONS, and both are facts about the world rather than about her pace. It
 * must not be taking the day from her - a chore spoken to a companion mid-plan on a day that has not reached its
 * purpose is the five hours above - and it must be spoken early enough that one chore and a return to her own work both
 * fit before the day closes. What the inherited rules already answer (not on the farm, still on the errand a purchase
 * started) stays where it is in `lib/paired-companion-coop-interaction.mjs`; this module answers the two facts that
 * rule cannot see, plus the one that only the run can measure: whether this day has already heard its interruption.
 * </p>
 *
 * <p>
 * A REFUSAL IS A DEFERRAL. The chore is a chore, so a moment that would cost the day is not a cancellation - it is the
 * wrong moment, and the runner releases the item again so a later, cheaper hour can still hear it. What ends it is the
 * clock: no handover after {@link coopInterruptLastHandoverHhmm}, and no interruption longer than
 * {@link COOP_INTERRUPT_MINUTE_BUDGET} once it is spoken.
 * </p>
 *
 * <p>
 * NOTHING HERE SPEAKS. This module decides and measures; the line the hand-back says is composed beside the sink that
 * delivers it, in the runner, from the day's own shortfall facts.
 * </p>
 */
import { DAILY_TASK_ACTION_HINTS } from "../../lib/multiday-daily-tasks.mjs";

/**
 * WHAT ONE INTERRUPTION MAY COST: one game hour, and the number is about what a chore IS.
 *
 * <p>
 * The doorway line asks for 「门口最挡道的那块」 - the one tile in the way, not the field behind it - and a game hour is
 * roughly three tool cycles with the walk to them (one game hour is about 42 real seconds; a chop or a swing with the
 * walk between tiles is a third of that). Below an hour the hand-back would land before she had finished walking to the
 * gate and back; above it, the harness is arranging her afternoon rather than asking a favour. MEASURED cost of the
 * unbounded ask: 290 minutes - this budget is a fifth of it.
 * </p>
 */
export const COOP_INTERRUPT_MINUTE_BUDGET = 60;

/**
 * HOW MUCH OF THE DAY SHE MUST GET BACK AFTERWARDS: one game hour.
 *
 * <p>
 * A chore that ends with the day ends the day. The hour is what makes the hand-back a hand-back: whatever the doorway
 * cost, an hour of her own work still fits before the close, and that is also what moves the last admissible handover
 * from 23:00 to 21:00 - the deadline is derived from these two numbers rather than chosen beside them.
 * </p>
 */
export const COOP_INTERRUPT_RETURN_MINUTES = 60;

/** The one purpose state that says the day has work owed on it (`judgeTaskPurpose`'s own word for it). */
const DAY_PURPOSE_UNACHIEVED = "not_achieved";

/** `HHMM` as minutes after midnight - the arithmetic the day's own clock is spoken in, engine tail included. */
function gameMinutesOfHhmm(hhmm) {
  const digits = Number(hhmm);
  if (!Number.isFinite(digits) || digits <= 0) return null;
  const hour = Math.trunc(digits / 100);
  const minute = Math.trunc(digits % 100);
  if (hour > 26 || minute > 59) return null;
  return hour * 60 + minute;
}

/** The same reading back as `HHMM`, so a deadline computed in minutes is published in the world's own vocabulary. */
function hhmmOfGameMinutes(minutes) {
  return Math.trunc(minutes / 60) * 100 + (minutes % 60);
}

/**
 * THE LAST HOUR A HANDOVER STILL FITS: the day's close, less one chore, less the hour handed back after it.
 *
 * <p>
 * PASSED THE CLOSE RATHER THAN HOLDING A COPY OF IT. The runner's `PAIRED_DAY_CLOSE_HHMM` is the day's own end, and a
 * second spelling of 23:00 in this file would be a constant that drifts the first time a day closes elsewhere. A close
 * that cannot be read answers `null`, and admission then refuses no hour rather than every hour: an unreadable clock is
 * evidence of nothing.
 * </p>
 */
export function coopInterruptLastHandoverHhmm({ dayCloseHhmm } = {}) {
  const close = gameMinutesOfHhmm(dayCloseHhmm);
  if (close === null) return null;
  return hhmmOfGameMinutes(close - COOP_INTERRUPT_MINUTE_BUDGET - COOP_INTERRUPT_RETURN_MINUTES);
}

/**
 * WHY THE DOORWAY CHORE MUST NOT BE SPOKEN NOW, or `null` when it may.
 *
 * <p>
 * THE ORDER IS THE ORDER OF THE FACTS, because each one is a different answer to a reader. A day that already heard its
 * interruption has nothing to decide; a day inside its last handover hours has nothing to hand over; and a companion
 * mid-plan on a day that still owes its purpose is the measured five hours. The first is a fact about the run, the
 * second about the clock, the third about her hands.
 * </p>
 *
 * <p>
 * `purposeState` IS `judgeTaskPurpose(...).state`, and only `not_achieved` refuses anything: `unproven` and `unjudged`
 * are days the evidence cannot decide, and the inherited rules already hold that a reading nobody took must not delete
 * the experiment a run was armed for.
 * </p>
 */
export function coopInterruptAdmission({
  hhmm,
  dayCloseHhmm,
  activeExecution = null,
  purposeState = null,
  spokenToday = false,
  location = null,
  choreLocation = null,
} = {}) {
  if (spokenToday === true) return Object.freeze({ reasonCode: "coop_interrupt_skipped_already_spoken" });
  // SHE HAS TO BE ABLE TO HEAR IT. The chore is a thing a player standing at the farmhouse door can ask for, and a player there
  // cannot ask it of someone shopping in town. MEASURED `multiplayer-loop-c0483a92` day one: the 13:45 interruption was
  // admitted while she was away from the farm, so the line reached her as a change of plan from nowhere. An unreadable
  // location is not evidence against admission - the rules below still apply - only a READ location that differs from the
  // chore's.
  if (typeof location === "string" && typeof choreLocation === "string" && location !== choreLocation)
    return Object.freeze({ reasonCode: "coop_interrupt_skipped_elsewhere", location, choreLocation });
  const nowMinutes = gameMinutesOfHhmm(hhmm);
  const handoverLastHhmm = coopInterruptLastHandoverHhmm({ dayCloseHhmm });
  if (nowMinutes === null || handoverLastHhmm === null) return null;
  const handoverLastMinutes = gameMinutesOfHhmm(handoverLastHhmm);
  if (nowMinutes > handoverLastMinutes)
    return Object.freeze({
      reasonCode: "coop_interrupt_skipped_last_hours",
      handoverLastHhmm,
      dayCloseHhmm,
    });
  if (activeExecution !== null && activeExecution !== undefined && purposeState === DAY_PURPOSE_UNACHIEVED)
    return Object.freeze({
      reasonCode: "coop_interrupt_skipped_mid_plan",
      activeExecutionActionId: activeExecution?.actionId ?? null,
      purposeState,
    });
  return null;
}

/**
 * WHAT THE INTERRUPTION HAS COST SINCE IT WAS SPOKEN: minutes of the day, and the hour control is owed back.
 *
 * <p>
 * MINUTES DECIDE, AND THE CLEARS ARE COUNTED BECAUSE THEY ARE THE COST. A clear-count cap would fire on her own field:
 * `chop_tree` and `cut_weeds` are in both the doorway and the strip this day is for (`DAILY_TASK_ACTION_HINTS`'
 * `clear_ground_clutter`), and no receipt says which tile was the gate. So the budget is the chore's WINDOW - what the
 * harness may hold her for - and `clears` is published beside it as what the window actually cost.
 * </p>
 *
 * <p>
 * AN UNREADABLE CLOCK NEVER ENDS A CHORE: `measured: false` with `capReached: false` is the honest answer to "how long
 * has she been at it" when no clock was published, and the hand-back needs the read to be real before it says the hour
 * is gone.
 * </p>
 */
export function coopInterruptSpend({ firedAtHhmm, hhmm, receipts = [], from = 0 } = {}) {
  const firedAtMinutes = gameMinutesOfHhmm(firedAtHhmm);
  const nowMinutes = gameMinutesOfHhmm(hhmm);
  const rows = Array.isArray(receipts) ? receipts.slice(Math.max(0, Number(from) || 0)) : [];
  const clears = rows.filter((receipt) =>
    DAILY_TASK_ACTION_HINTS.clear_ground_clutter.includes(receipt?.actionId),
  ).length;
  if (firedAtMinutes === null || nowMinutes === null)
    return Object.freeze({
      measured: false,
      minutes: null,
      clears,
      budgetMinutes: COOP_INTERRUPT_MINUTE_BUDGET,
      handbackAtHhmm: null,
      capReached: false,
      reasonCode: null,
    });
  const minutes = Math.max(0, nowMinutes - firedAtMinutes);
  const capReached = nowMinutes >= firedAtMinutes + COOP_INTERRUPT_MINUTE_BUDGET;
  return Object.freeze({
    measured: true,
    minutes,
    clears,
    budgetMinutes: COOP_INTERRUPT_MINUTE_BUDGET,
    handbackAtHhmm: hhmmOfGameMinutes(firedAtMinutes + COOP_INTERRUPT_MINUTE_BUDGET),
    capReached,
    reasonCode: capReached ? "coop_interrupt_budget_minutes_spent" : null,
  });
}

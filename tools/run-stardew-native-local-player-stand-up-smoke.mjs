import { runSitSeatSmoke } from "./run-stardew-native-local-player-sit-seat-smoke.mjs";

const ACTION = "stand_up";

/**
 * `stand_up`'s gate, which is the SECOND HALF of the seat run and nothing else.
 *
 * <p>
 * WHY IT DELEGATES INSTEAD OF REPEATING. Standing up needs a body that is sitting, so the Given is the seat - and the seat's
 * runner already walks her to the farmhouse bed, sits, reads `seated`, stands, and reads `stood_up`. A second runner that
 * re-implemented that would be a second spelling of one world, and the two would drift the first time the seat Given moves.
 * What differs is only which half is the subject: this one reports the stand terminal as its own verdict.
 * </p>
 *
 * <p>
 * `live-action` judges a run by looking for a terminal whose reasonCode IS the value returned here, so the value is the Mod's
 * own success word for the stand (`stood_up`) and never a name invented in this file.
 * </p>
 */
export async function runStandUpSmoke(client, receipts, config, options = {}) {
  const seat = await runSitSeatSmoke(client, receipts, config, options);
  const stand = seat.stand ?? null;
  const reasonCode = stand?.terminalReasonCode ?? null;
  if (reasonCode !== "stood_up") {
    return {
      state: "failed",
      topology: seat.topology,
      reasonCode: reasonCode ?? "stand_up_half_missing",
      schema: "stardew-native-local-stand-up-smoke/v1",
      action: ACTION,
      scenario: seat.scenario,
      seat: seat.seat,
      stand,
    };
  }
  return {
    state: "passed",
    topology: seat.topology,
    reasonCode: "stood_up",
    schema: "stardew-native-local-stand-up-smoke/v1",
    action: ACTION,
    scenario: seat.scenario,
    seat: seat.seat,
    stand,
  };
}

import test from "node:test";
import assert from "node:assert/strict";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { runRespondLevelUpSmoke } from "./run-stardew-native-local-player-respond-level-up-smoke.mjs";

const BASE_CONFIG = Object.freeze({
  DeniedActions: Object.freeze([]),
  DeniedActionFamilies: Object.freeze([]),
  ExperimentalActions: Object.freeze([]),
  NativeLocalPlayerFixture: Object.freeze({
    Enable: true,
    FixtureScenario: "native_respond_level_up_v1",
    ExpectedActions: Object.freeze(["sleep", "respond_level_up", "dismiss_modal", "move_to_tile", "observe_scene"]),
  }),
});

test("runRespondLevelUpSmoke rejects dismiss_modal cleanly on standing LevelUpMenu then recovers with respond_level_up", async () => {
  const calls = [];
  const receipts = [];
  let levelUpOpen = false;
  let clearedLevelUp = false;
  let dayAdvanced = false;
  let rev = 10;

  const caps = ["sleep", "respond_level_up", "dismiss_modal", "move_to_tile", "observe_scene"];
  const client = {
    state: {
      catalogRegistrations: publishedActionRegistrations(),
    },
    async observe() {
      rev += 1;
      if (!levelUpOpen && !dayAdvanced) {
        return {
          revision: rev,
          location: "FarmHouse",
          actionable: true,
          capabilities: caps,
        };
      }
      if (levelUpOpen && !clearedLevelUp) {
        return {
          revision: rev,
          location: "FarmHouse",
          actionable: false,
          actorDispositionKind: "modal",
          actorDispositionDetail: "LevelUpMenu",
          pendingLevelUps: ["4@6"],
          capabilities: caps,
        };
      }
      if (clearedLevelUp && !dayAdvanced) {
        dayAdvanced = true;
        return {
          revision: rev,
          location: "FarmHouse",
          actionable: false,
          actorDispositionKind: "modal",
          actorDispositionDetail: "ShippingMenu",
          capabilities: caps,
        };
      }
      return {
        revision: rev,
        location: "FarmHouse",
        actionable: true,
        actorDispositionKind: "idle",
        pendingLevelUps: [],
        activeExecution: null,
        capabilities: caps,
      };
    },
    async execute({ action, requestId }) {
      calls.push(action);
      rev += 1;
      if (action === "sleep") {
        levelUpOpen = true;
        receipts.push({
          actionId: "sleep",
          requestId,
          executionId: "exec_sleep",
          state: "succeeded",
          reasonCode: "day_advanced",
          revision: rev,
        });
        return {
          actionId: "sleep",
          requestId,
          executionId: "exec_sleep",
          state: "accepted",
          reasonCode: "accepted",
          revision: rev,
        };
      }
      if (action === "dismiss_modal" && levelUpOpen && !clearedLevelUp) {
        return {
          actionId: "dismiss_modal",
          requestId,
          executionId: "exec_wrong_dismiss",
          state: "rejected",
          reasonCode: "modal_not_dismissible",
          evidence: "modal_type=LevelUpMenu;answer_it=respond_level_up;pending_level_ups=4@6",
          hint: "respond_level_up",
          revision: rev,
        };
      }
      if (action === "respond_level_up") {
        clearedLevelUp = true;
        return {
          actionId: "respond_level_up",
          requestId,
          executionId: "exec_lvl",
          state: "succeeded",
          reasonCode: "level_up_resolved",
          evidence:
            "modal_type=LevelUpMenu;skill=4;level=6;is_profession=false;chosen_profession=none;menu_closed=true;pair_settled=true;profession_settled=true;remaining_new_levels=0",
          revision: rev,
        };
      }
      if (action === "dismiss_modal") {
        dayAdvanced = true;
        return {
          actionId: "dismiss_modal",
          requestId,
          executionId: "exec_settle",
          state: "succeeded",
          reasonCode: "modal_dismissed",
          revision: rev,
        };
      }
      throw new Error(`unexpected_action:${action}`);
    },
  };

  const verdict = await runRespondLevelUpSmoke(client, receipts, BASE_CONFIG, {
    terminalTimeoutMs: 2_000,
    nightTimeoutMs: 2_000,
    postconditionTimeoutMs: 2_000,
    stabilizeTimeoutMs: 2_000,
  });

  assert.equal(verdict.state, "passed", JSON.stringify(verdict));
  assert.ok(
    calls.indexOf("dismiss_modal") !== -1 && calls.indexOf("dismiss_modal") < calls.indexOf("respond_level_up"),
    `expected negative dismiss_modal probe before respond_level_up recovery; calls=${JSON.stringify(calls)}`,
  );
});

test("runRespondLevelUpSmoke fails blocked if dismiss_modal silently succeeds on LevelUpMenu", async () => {
  const receipts = [];
  let levelUpOpen = false;
  let rev = 10;
  const caps = ["sleep", "respond_level_up", "dismiss_modal", "move_to_tile", "observe_scene"];
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations() },
    async observe() {
      rev += 1;
      if (!levelUpOpen) return { revision: rev, location: "FarmHouse", actionable: true, capabilities: caps };
      return {
        revision: rev,
        location: "FarmHouse",
        actionable: true,
        actorDispositionKind: "modal",
        actorDispositionDetail: "LevelUpMenu",
        pendingLevelUps: ["4@6"],
        capabilities: caps,
      };
    },
    async execute({ action, requestId }) {
      rev += 1;
      if (action === "sleep") {
        levelUpOpen = true;
        return {
          actionId: "sleep",
          requestId,
          executionId: "exec_sleep",
          state: "accepted",
          reasonCode: "accepted",
          revision: rev,
        };
      }
      return {
        actionId: "dismiss_modal",
        requestId,
        executionId: "exec_bad",
        state: "succeeded",
        reasonCode: "modal_dismissed",
        revision: rev,
      };
    },
  };
  const verdict = await runRespondLevelUpSmoke(client, receipts, BASE_CONFIG, {
    terminalTimeoutMs: 1_000,
    nightTimeoutMs: 1_000,
    postconditionTimeoutMs: 1_000,
    stabilizeTimeoutMs: 1_000,
  });
  assert.equal(verdict.state, "blocked");
  assert.match(String(verdict.reasonCode), /^wrong_dismiss_did_not_reject_cleanly:/);
});

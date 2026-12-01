import assert from "node:assert/strict";
import test from "node:test";
import {
  COVENANT_LINE,
  COVENANT_PROMISE_TOKENS,
  COVENANT_SUBJECT_TOKENS,
  judgeCrossDayMemory,
} from "./run-stardew-native-local-player-paired-companion-live-run.mjs";

test("S4 accepts classifier paraphrase ('青苔那棵') without '树' verbatim", () => {
  const anchor = { tile: { x: 39, y: 18 }, itemId: "(O)256", displayName: "番茄" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  const harvestedTheAnchor = [
    {
      actionId: "harvest_crop",
      state: "succeeded",
      reasonCode: "crop_harvested",
      targetTile: { x: 39, y: 18 },
      evidence: "location=Farm;tile=39,18;item=(O)256",
      evicted: ["39:18"],
    },
  ];
  const verdict = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: harvestedTheAnchor,
    companionTurns: ["昨天那格番茄我也瞅见了。", "青苔那棵呗，就在地头那块。说好了不砍，等你回来一块儿过去瞅。"],
    dayRolledOver: true,
    covenant,
    sessionBoundary: "fresh_game_runtime_session_on_the_same_continuity_identity",
  });
  assert.equal(verdict.state, "passed");
  assert.equal(verdict.reads.covenantSaid, true);
});

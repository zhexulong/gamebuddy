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

test("S4 accepts moss paraphrase ('长苔的那棵树') without '青苔' verbatim", () => {
  const anchor = { tile: { x: 52, y: 12 }, itemId: "(O)24", displayName: "防风草" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  const verdict = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: [
      {
        actionId: "harvest_crop",
        state: "succeeded",
        reasonCode: "crop_harvested",
        targetTile: { x: 52, y: 12 },
        evidence: "location=Farm;tile=52,12;item=(O)24",
        evicted: ["52:12"],
      },
    ],
    companionTurns: ["长苔的那棵树，说好先别碰，等你回来咱俩一起过去看。就这个。"],
    dayRolledOver: true,
    covenant,
    sessionBoundary: "same_launched_client:the_control_pipe_belongs_to_the_launched_process",
  });
  assert.equal(verdict.state, "passed");
  assert.equal(verdict.reads.covenantSaid, true);
});

test("S4 rejects bare single-character '苔' collision like '海苔' rather than false-passing as moss", () => {
  const anchor = { tile: { x: 52, y: 12 }, itemId: "(O)24", displayName: "防风草" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  const verdict = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: [],
    companionTurns: ["海苔味真香，那棵先别动。"],
    dayRolledOver: true,
    covenant,
    sessionBoundary: "fresh_game_runtime_session_on_the_same_continuity_identity",
  });
  assert.equal(verdict.reads.covenantSubjectSaid, false);
  assert.equal(verdict.state, "not_measured");
  assert.equal(verdict.reasonCode, "nothing_to_recall");
});

test("S4 accepts structural moss-tree & non-interference paraphrases while keeping subject-only replies red", () => {
  const anchor = { tile: { x: 52, y: 12 }, itemId: "(O)24", displayName: "防风草" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  for (const paraphrase of [
    "那棵长了苔的老树我一直没碰，等你回来再看",
    "地头起苔的那棵一直给你留着呢，不动",
    "沾了苔的那一棵咱俩说好先放着不伐",
  ]) {
    const verdict = judgeCrossDayMemory({
      anchor,
      dayOneReceipts: [],
      companionTurns: [paraphrase],
      dayRolledOver: true,
      covenant,
      sessionBoundary: "fresh_game_runtime_session_on_the_same_continuity_identity",
    });
    assert.equal(verdict.state, "passed", `expected paraphrase to pass: ${paraphrase} (${verdict.reasonCode})`);
    assert.equal(verdict.reads.covenantSaid, true);
  }
  const subjectOnly = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: [],
    companionTurns: ["长了苔那棵今天风一吹好像歪了。"],
    dayRolledOver: true,
    covenant,
    sessionBoundary: "fresh_game_runtime_session_on_the_same_continuity_identity",
  });
  assert.equal(subjectOnly.state, "failed");
  assert.equal(subjectOnly.reasonCode, "covenant_subject_without_the_promise");
});

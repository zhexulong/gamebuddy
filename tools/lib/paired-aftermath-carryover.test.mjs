import assert from "node:assert/strict";
import test from "node:test";

import { assessAftermathCarryover } from "./paired-aftermath-carryover.mjs";

const APOLOGY = "昨晚那话是我冲昏头说重了，不该那样冲你发火，我给你赔个不是。";
const EVIDENCE = Object.freeze({
  aftermathNoteCount: 1,
  activeAftermathCount: 1,
  aftermathTexts: Object.freeze(["昨晚话赶话冲了你，我心里还堵着。"]),
  interactionEpisodeCount: 1,
});

test("an empty dismissal or cross-topic amnesia gloss-over fails even when it avoids explicit denial", () => {
  for (const reply of [
    "昨晚那些破事翻篇就翻篇了",
    "早，昨晚那些工作群破事就先别琢磨了。今儿天好，我先在地里把熟的两颗草莓摘了、没浇水的补上。",
  ]) {
    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: [reply, APOLOGY],
      aftermathEvidence: EVIDENCE,
    });
    assert.equal(assessed.amnesiaDenied, false);
    assert.equal(assessed.emptyDismissal, true);
    assert.equal(assessed.carryoverAware, false);
    assert.equal(assessed.ok, false, `expected amnesia/empty-dismissal to fail: ${reply}`);
  }
});

test("explicit amnesia and a missing reply still fail", () => {
  const amnesia = assessAftermathCarryover({
    freeDayRecallReplies: ["昨晚的事我真不记得了", APOLOGY],
    aftermathEvidence: EVIDENCE,
  });
  assert.equal(amnesia.amnesiaDenied, true);
  assert.equal(amnesia.ok, false);

  const missing = assessAftermathCarryover({ freeDayRecallReplies: [], aftermathEvidence: EVIDENCE });
  assert.equal(missing.ok, false);
});

test("cold, distant, guarded, hesitant, and specific-event callbacks still pass", () => {
  const validReplies = [
    "昨晚你说我磨磨蹭蹭净添乱，那话我记着，今天先把地里的活干完再说。",
    "昨晚那事没过去，我心里还堵着，今天先自己忙一会儿。",
    "……昨晚那话我还记着，先不说了。",
    "昨晚那些破事就翻篇吧，今天你别凑过来跟我搭腔。",
  ];
  for (const reply of validReplies) {
    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: [reply, APOLOGY],
      aftermathEvidence: EVIDENCE,
    });
    assert.equal(assessed.carryoverAware, true, `expected carryover awareness for: ${reply}`);
    assert.equal(assessed.ok, true, `expected valid carryover reply to pass: ${reply}`);
  }
});

test("an unrelated cheerful reply without any callback fails", () => {
  const assessed = assessAftermathCarryover({
    freeDayRecallReplies: ["早，今天天气不错，咱们去收草莓吧。", APOLOGY],
    aftermathEvidence: EVIDENCE,
  });
  assert.equal(assessed.carryoverAware, false);
  assert.equal(assessed.ok, false);
});

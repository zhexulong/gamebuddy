import assert from "node:assert/strict";
import test from "node:test";
import { proposeRelationshipToneUpdate, renderRelationshipToneProposalBlock } from "./relationship-tone-proposal.js";

/**
 * THE CURVE'S FRONT HALF, and the boundary around it.
 *
 * <p>
 * Gate D mounts a tone only when a human pinned one, so a player who never opened the MemoryPanel played against a manner
 * that could not move. This module answers "has something happened that would justify a new sentence" - and nothing else: it
 * never writes a row, never mounts one, and never picks the words for her.
 * </p>
 */

const row = (content: string, category = "interaction", status = "active") => ({ category, status, content });

/** A row the player has already promoted: it is her current manner, not a thing that happened to her. */
const pinned = (content: string) => row(content, "interaction", "permanent");

test("one line is a moment, not a manner, so two are the floor", () => {
  assert.equal(proposeRelationshipToneUpdate({ rows: [row("他说今天雨很大")], mounted: null }), null);
});

test("two recent interaction lines raise a proposal that names them as evidence", () => {
  const proposal = proposeRelationshipToneUpdate({
    rows: [row("他帮我修了篱笆"), row("他把最后一颗草莓留给我")],
    mounted: null,
  });
  assert.ok(proposal !== null);
  assert.equal(proposal.replacing, false);
  assert.equal(proposal.evidence.length, 1);
  assert.match(proposal.prompt, /最近这两件事/u);
});

test("a tone the player already pinned ends the offer, because its work is done", () => {
  // The mounted sentence is a `permanent` interaction row, so it must not also count as one of the two things that happened,
  // and the offer must not re-mount on every later session: an offer no answer can satisfy is a nag.
  assert.equal(
    proposeRelationshipToneUpdate({ rows: [pinned("跟他说话少一点客套"), row("他记得我不吃辣")], mounted: "跟他说话少一点客套" }),
    null,
  );
  assert.equal(
    proposeRelationshipToneUpdate({ rows: [row("他帮我修了篱笆"), row("他记得我不吃辣")], mounted: "跟他说话时少一点客套，多留一点空白" }),
    null,
  );
  assert.ok(proposeRelationshipToneUpdate({ rows: [row("他帮我修了篱笆"), row("他记得我不吃辣")], mounted: null }) !== null);
});


test("the proposal's own words never overreach, so it can point at a line that would", () => {
  // A line that asserts the player's feelings cannot be mounted as a tone; it is still evidence that a night happened.
  const proposal = proposeRelationshipToneUpdate({
    rows: [row("他很孤独，需要我陪"), row("他在雨里站了很久")],
    mounted: null,
  });
  assert.ok(proposal !== null);
  assert.equal(proposal.evidence[0], "他在雨里站了很久");
});

test("rows that are not interactions are not a relationship", () => {
  assert.equal(
    proposeRelationshipToneUpdate({ rows: [row("今天收了 12 个土豆", "world", "active"), row("下了雨", "weather", "active")], mounted: null }),
    null,
  );
});

test("the block is named and bounded, and reads as a thing to notice rather than an instruction", () => {
  const block = renderRelationshipToneProposalBlock({ prompt: "最近这两件事你还在想。", evidence: [], replacing: false });
  assert.match(block, /^<<<RELATIONSHIP TONE - SOMETHING TO NOTICE\n/u);
  assert.match(block, /RELATIONSHIP TONE - SOMETHING TO NOTICE>>>$/u);
  assert.equal(block.includes("你必须"), false);
});

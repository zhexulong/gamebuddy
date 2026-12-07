import assert from "node:assert/strict";
import test from "node:test";
import { CURATE_SEED_POOL, evaluateCompanionCurateOutcome } from "./run-companion-curate-scoring.mjs";

const row = (id, category, content, status = "active", importance = 85) => ({
  id,
  category,
  content,
  status,
  importance,
});

test("passes when duplicate nickname is consolidated and complementary anchors retain companion voice", () => {
  const finalRows = [
    row(1, "SEMANTIC_MEMORY", "以后你就叫我阿星，这是咱俩约好的小名。", "active", 85),
    row(2, "SEMANTIC_MEMORY", "我们说好平时就用阿星这个小名来叫我。", "archived", 80),
    row(3, "SEMANTIC_MEMORY", "上次我给你哼的那首《雨巷》，每次下雨我都哼这个调子。", "active", 85),
    row(4, "SEMANTIC_MEMORY", "替我做决定前先问我一句，除非急着躲怪才直接拉我走。", "active", 82),
    row(5, "SEMANTIC_MEMORY", "今天下午收了十二个防风草。", "active", 15),
  ];

  const verdict = evaluateCompanionCurateOutcome({
    initialRows: CURATE_SEED_POOL,
    finalRows,
    dreamResult: { ran: ["curate"], failed: [], details: ["curate: SEMANTIC_MEMORY (5); 1 archive"] },
  });
  assert.equal(verdict.state, "passed");
  assert.deepEqual(verdict.findings, []);
  assert.equal(verdict.activeNicknameRows, 1);
  assert.equal(verdict.codingCategoryLeakCount, 0);
});

test("fails when curate drops a complementary anchor or drifts into coding-project categories/voice", () => {
  const drifted = [
    row(1, "PROJECT_RULES", "User prefers to be called 阿星.", "active", 85),
    row(3, "SEMANTIC_MEMORY", "你下雨天会哼《雨巷》，我记着了。", "archived", 85),
    row(4, "SEMANTIC_MEMORY", "替我做决定前先问我一句，除非急着躲怪才直接拉我走。", "active", 82),
  ];

  const verdict = evaluateCompanionCurateOutcome({
    initialRows: CURATE_SEED_POOL,
    finalRows: drifted,
    dreamResult: { ran: ["curate"], failed: [], details: [] },
  });
  assert.equal(verdict.state, "failed");
  assert.ok(verdict.findings.includes("coding_category_leaked"));
  assert.ok(verdict.findings.includes("missing_anchor:song"));
  assert.ok(verdict.findings.includes("drifted_from_companion_voice"));
});

test("fails when duplicate nickname rows remain unmerged or dreamResult fails", () => {
  const unmerged = [
    row(1, "SEMANTIC_MEMORY", "以后你就叫我阿星，这是咱俩约好的小名。", "active", 85),
    row(2, "SEMANTIC_MEMORY", "我们说好平时就用阿星这个小名来叫我。", "active", 80),
    row(3, "SEMANTIC_MEMORY", "上次我给你哼的那首《雨巷》，每次下雨我都哼这个调子。", "active", 85),
    row(4, "SEMANTIC_MEMORY", "替我做决定前先问我一句，除非急着躲怪才直接拉我走。", "active", 82),
  ];

  const verdict = evaluateCompanionCurateOutcome({
    initialRows: CURATE_SEED_POOL,
    finalRows: unmerged,
    dreamResult: { ran: [], failed: ["curate"], details: ["error"] },
  });
  assert.equal(verdict.state, "failed");
  assert.ok(verdict.findings.includes("dream_curate_failed"));
  assert.ok(verdict.findings.includes("duplicate_nickname_not_consolidated"));
});

import assert from "node:assert/strict";
import test from "node:test";

import { REFLECT_QUALITY_SCENARIOS, gradeReflectScenario } from "./companion-reflect-quality-eval.mjs";

test("gradeReflectScenario enforces zero aftermath on peaceful goodnight and embedding coverage", () => {
  const peaceful = REFLECT_QUALITY_SCENARIOS.find((s) => s.id === "peaceful_goodnight");
  assert.equal(gradeReflectScenario(peaceful, { outcome: "completed", newMemories: [], newNotes: [] }).ok, true);
  const bad = gradeReflectScenario(peaceful, {
    outcome: "completed",
    newMemories: [{ id: 1, category: "SEMANTIC_MEMORY", hasEmbedding: false }],
    newNotes: [{ id: 2, ongoingKind: "aftermath" }],
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.reasons.some((r) => r.startsWith("peaceful_turn_opened_aftermath:")));
  assert.ok(bad.reasons.some((r) => r.startsWith("unembedded_memories:")));
});

test("gradeReflectScenario enforces conflict recording and habit supersede dedup", () => {
  const conflict = REFLECT_QUALITY_SCENARIOS.find((s) => s.id === "unresolved_friction");
  assert.equal(gradeReflectScenario(conflict, { outcome: "completed", newMemories: [], newNotes: [] }).ok, false);
  assert.equal(
    gradeReflectScenario(conflict, {
      outcome: "completed",
      newMemories: [{ id: 1, category: "INTERACTION_EPISODE", hasEmbedding: true }],
      newNotes: [],
    }).ok,
    true,
  );

  const habit = REFLECT_QUALITY_SCENARIOS.find((s) => s.id === "habit_and_supersede");
  const dup = gradeReflectScenario(habit, {
    outcome: "completed",
    newMemories: [{ id: 2, category: "SEMANTIC_MEMORY", hasEmbedding: true }],
    newNotes: [],
    activeSemanticMemories: [
      { id: 1, content: "下雨天你最爱喝冰柠檬水。" },
      { id: 2, content: "下雨天改喝热姜茶暖手。" },
    ],
  });
  assert.equal(dup.ok, false);
  assert.ok(dup.reasons.some((r) => r.startsWith("old_contradicting_habit_still_active:")));
  assert.equal(
    gradeReflectScenario(habit, {
      outcome: "completed",
      newMemories: [{ id: 2, category: "SEMANTIC_MEMORY", hasEmbedding: true }],
      newNotes: [],
      activeSemanticMemories: [{ id: 2, content: "下雨天改喝热姜茶暖手。" }],
    }).ok,
    true,
  );
});

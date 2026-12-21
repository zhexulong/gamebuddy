#!/usr/bin/env node
// red-proof: inject  mutation tests below remove a phase sentence or catalogue key and assert the named finding.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { checkStateSentences, checkStateSentencesOf, CODES, SOURCES } from "./check-state-sentences.mjs";

const scratch = mkdtempSync(join(tmpdir(), "state-sentences-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function mutated(source, name, edits) {
  let text = readFileSync(source, "utf8");
  for (const [from, to] of edits) {
    assert.ok(text.includes(from), `${source} no longer contains ${JSON.stringify(from)}`);
    text = text.replace(from, to);
  }
  const target = join(scratch, name);
  writeFileSync(target, text, "utf8");
  return target;
}

const codesOf = (verdict) => verdict.findings.map((entry) => entry.code);

describe("check-state-sentences", () => {
  test("the real read-only phase set passes with a non-empty population", () => {
    const verdict = checkStateSentences();
    assert.equal(verdict.status, "passed", JSON.stringify(verdict.findings, null, 2));
    assert.ok(verdict.examined > 0, `examined ${verdict.examined}`);
    assert.deepEqual(verdict.findings, []);
    for (const member of verdict.members ?? []) {
      assert.ok(CODES.includes("phase_sentence_not_declared"));
      assert.ok(member.steps.length > 0, `${member.state} offers no step`);
    }
  });

  test("a sentence key missing from a catalogue is named with its phase", () => {
    const catalogue = mutated(SOURCES.catalogue, "missing-key.ts", [["  gameNotRead:\n", "  gameNotReadRemoved:\n"]]);
    const verdict = checkStateSentencesOf({ catalogue });
    assert.ok(
      verdict.findings.some(
        (entry) => entry.code === "sentence_key_missing" && entry.detail.includes("phase/game_not_read"),
      ),
      JSON.stringify(verdict.findings),
    );
  });

  test("a sentence that names an unperformable step fails both catalogues", () => {
    const catalogue = mutated(SOURCES.catalogue, "unperformable.ts", [
      [
        '  gameActionsPaused: "Game actions are paused.",',
        '  gameActionsPaused: "Reload this page to recover after the pause.",',
      ],
    ]);
    const verdict = checkStateSentencesOf({ catalogue });
    const finding = verdict.findings.find((entry) => entry.code === "sentence_names_a_step_the_product_cannot_perform");
    assert.ok(finding, JSON.stringify(verdict.findings));
    assert.match(finding.detail, /phase\/attached_actions_paused/u);
  });

  test("a phase that offers no step and states no step is reported", () => {
    const lifecycle = mutated(SOURCES.lifecycle, "empty-phase.ts", [
      ['return build("game_not_read", {}, ["reread_game"]);', 'return build("game_not_read", {}, []);'],
    ]);
    const verdict = checkStateSentencesOf({ lifecycle });
    assert.ok(
      verdict.findings.some(
        (entry) =>
          entry.code === "sentence_names_no_step_but_offers_none" && entry.detail.includes("phase/game_not_read"),
      ),
      JSON.stringify(verdict.findings),
    );
  });

  test("a phase absent from GAME_PHASE_SENTENCE is reported", () => {
    const lifecycle = mutated(SOURCES.lifecycle, "forgotten-phase.ts", [
      [
        '  game_not_read: Object.freeze({ key: "gameNotRead"',
        '  game_not_read_renamed: Object.freeze({ key: "gameNotRead"',
      ],
    ]);
    const verdict = checkStateSentencesOf({ lifecycle });
    assert.ok(
      verdict.findings.some(
        (entry) => entry.code === "phase_sentence_not_declared" && entry.detail.includes("phase/game_not_read"),
      ),
      JSON.stringify(verdict.findings),
    );
  });

  test("a tree without the sentence declaration is blocked", () => {
    const lifecycle = mutated(SOURCES.lifecycle, "no-phrase-table.ts", [
      ["export const GAME_PHASE_SENTENCE", "const GAME_PHASE_SENTENCE_GONE"],
    ]);
    const verdict = checkStateSentencesOf({ lifecycle });
    assert.equal(verdict.status, "blocked");
    assert.ok(codesOf(verdict).includes("population_empty"));
  });
});

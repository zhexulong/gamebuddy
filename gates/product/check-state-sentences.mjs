// red-proof: inject  mutation tests below remove a phase sentence or catalogue key and assert the named finding.
export const gateDeclaration = {
  id: "check-state-sentences",
  domain: "product",
  tier: "l0",
  kind: "totality",
};

import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { blockedOnEmptyPopulation } from "../../tools/lib/gate-population.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import {
  constantsOf,
  SOURCES as FORWARD_PATH_SOURCES,
  objectProperties,
  parseFile,
  phaseMembers,
  stringArray,
  stringLiterals,
  unwrap,
} from "./check-fail-closed-forward-path.mjs";

const ROOT = repositoryRoot(import.meta.url);
const WEB_ROOT = join(ROOT, "dialogue-web");
const typescript = createRequire(join(WEB_ROOT, "package.json"))("typescript");

export const SOURCES = {
  lifecycle: join(WEB_ROOT, "src", "game-lifecycle-controls.ts"),
  catalogue: join(WEB_ROOT, "src", "i18n.ts"),
};

export const UNPERFORMABLE_STEPS = Object.freeze([
  Object.freeze({
    step: "reload the page to recover",
    en: /reload(?:ing)? (?:this |the )?page[^.]{0,40}(?:recover|restore)/iu,
    zh: /重新加载(?:这一|本)?(?:页面|页)[^。]{0,20}(?:恢复|修复)/u,
    why: "a reload talks to the same GameBuddy, and the read it would replace is answered by the Host itself",
  }),
  Object.freeze({
    step: "wait for recovery",
    en: /\bwait(?:ing)? for recovery\b/iu,
    zh: /等待恢复/u,
    why: "no recovery path runs on this read-only surface, so nothing arrives for the player to wait on",
  }),
]);

export const CODES = Object.freeze([
  "sentence_key_missing",
  "sentence_names_a_step_the_phase_does_not_offer",
  "sentence_names_a_step_the_product_cannot_perform",
  "sentence_names_no_step_but_offers_none",
  "phase_sentence_not_declared",
  "population_empty",
]);

export function checkStateSentencesOf(overrides) {
  const saved = { ...SOURCES, lifecycle: FORWARD_PATH_SOURCES.lifecycle };
  Object.assign(SOURCES, overrides);
  FORWARD_PATH_SOURCES.lifecycle = SOURCES.lifecycle;
  try {
    return checkStateSentences();
  } finally {
    Object.assign(SOURCES, {
      lifecycle: saved.lifecycle,
      catalogue: saved.catalogue,
    });
    FORWARD_PATH_SOURCES.lifecycle = saved.lifecycle;
  }
}

function catalogueTexts(path) {
  const file = parseFile(path);
  const texts = new Map();
  for (const [name, initializer] of constantsOf(file)) {
    const properties = objectProperties(initializer);
    if (properties === null) continue;
    const values = new Map();
    for (const [key, value] of properties) {
      const unwrapped = unwrap(value);
      if (typescript.isStringLiteral(unwrapped)) values.set(key, unwrapped.text);
    }
    if (values.size > 0) texts.set(name, values);
  }
  return texts;
}

function sentenceKeyOf(node, constants) {
  const properties = sentenceFieldsOf(node, constants);
  const key = properties?.get("key");
  return key === undefined ? null : (stringLiterals(key).find((text) => text.length > 0) ?? null);
}

function sentenceFieldsOf(node, constants) {
  let value = unwrap(node);
  for (let hops = 0; hops < 8 && typescript.isIdentifier(value); hops += 1) {
    const declaration = constants.get(value.text);
    if (declaration === undefined) break;
    value = unwrap(declaration);
  }
  return objectProperties(value);
}

function declaredPhaseSentences(file) {
  const constants = constantsOf(file);
  const declaration = constants.get("GAME_PHASE_SENTENCE");
  const table = declaration === undefined ? null : objectProperties(declaration);
  if (table === null) return null;
  const sentences = new Map();
  for (const [phase, node] of table) sentences.set(phase, sentenceKeyOf(node, constants));
  return sentences;
}

function declaredStepLabels(file, catalogues) {
  const declaration = constantsOf(file).get("STEP_LABELS");
  const properties = declaration === undefined ? null : objectProperties(declaration);
  if (properties === null) return null;
  const labels = new Map();
  for (const [step, node] of properties) {
    const value = unwrap(node);
    const fields = objectProperties(value);
    const labelKey = fields?.get("labelKey");
    const phrase = fields?.get("phrase");
    if (labelKey !== undefined) {
      const key = stringLiterals(labelKey)[0];
      labels.set(
        step,
        key === undefined
          ? []
          : [...catalogues.values()].map((texts) => texts.get(key)).filter((text) => typeof text === "string"),
      );
    } else if (phrase !== undefined) {
      const text = stringLiterals(phrase)[0];
      labels.set(step, text === undefined ? [] : [text]);
    } else {
      labels.set(step, []);
    }
  }
  return labels;
}

const finding = (code, detail) => ({ code, detail });

function sentenceTexts(catalogues, key) {
  const texts = [];
  for (const [name, values] of catalogues) {
    const text = values.get(key);
    if (text !== undefined) texts.push({ locale: name, text });
  }
  return texts;
}

export function checkStateSentences() {
  const findings = [];
  const file = parseFile(SOURCES.lifecycle);
  const phases = stringArray(file, "GAME_SESSION_PHASES") ?? [];
  const phaseSentences = declaredPhaseSentences(file);
  const catalogues = catalogueTexts(SOURCES.catalogue);
  const labels = declaredStepLabels(file, catalogues);

  const blocked = [];
  if (phaseSentences === null)
    blocked.push(finding("population_empty", "GAME_PHASE_SENTENCE was not read from the lifecycle module"));
  if (labels === null) blocked.push(finding("population_empty", "STEP_LABELS was not read, so no step can be named"));
  if (catalogues.size === 0)
    blocked.push(finding("population_empty", "no catalogue was read, so no sentence has any words"));
  if (blocked.length > 0) return { status: "blocked", findings: blocked, examined: 0, naming: 0, cannotWork: 0 };

  const phaseSteps = new Map(phaseMembers().members.map((member) => [member.member, member.actions]));
  const members = [];
  for (const phase of phases) {
    const key = phaseSentences.get(phase) ?? null;
    if (key === null) continue;
    members.push({ axis: "phase", state: phase, steps: phaseSteps.get(phase) ?? [], key });
  }

  const declared = new Set([...phaseSentences.keys()]);
  for (const phase of phases)
    if (!declared.has(phase))
      findings.push(
        finding(
          "phase_sentence_not_declared",
          `phase/${phase} is a phase this surface can be in and states no sentence`,
        ),
      );

  let naming = 0;
  let cannotWork = 0;
  for (const member of members) {
    const label = `${member.axis}/${member.state}`;
    const texts = sentenceTexts(catalogues, member.key);
    if (texts.length !== catalogues.size) {
      const missing = [...catalogues]
        .filter(([, values]) => values.get(member.key) === undefined)
        .map(([name]) => name);
      findings.push(
        finding(
          "sentence_key_missing",
          `${label} names ${member.key}, and catalogue(s) ${missing.join(", ")} declare no such sentence`,
        ),
      );
      continue;
    }
    const named = [];
    for (const [step, words] of labels)
      if (
        texts.some(({ text }) =>
          words.some((word) => word.length > 0 && text.toLowerCase().includes(word.toLowerCase())),
        )
      )
        named.push(step);
    if (named.length > 0) naming += 1;
    for (const step of named)
      if (!member.steps.includes(step)) {
        cannotWork += 1;
        findings.push(
          finding(
            "sentence_names_a_step_the_phase_does_not_offer",
            `${label} states ${member.key}, which names "${step}", and this state offers ` +
              `${member.steps.length === 0 ? "nothing" : member.steps.join("/")}`,
          ),
        );
      }
    for (const entry of UNPERFORMABLE_STEPS) {
      const carried = texts.filter(({ locale, text }) =>
        locale.startsWith("zh") ? entry.zh.test(text) : entry.en.test(text),
      );
      if (carried.length === 0) continue;
      cannotWork += 1;
      findings.push(
        finding(
          "sentence_names_a_step_the_product_cannot_perform",
          `${label} states ${member.key}, which asks the player to "${entry.step}" (${carried.map(({ locale }) => locale).join(", ")}): ${entry.why}`,
        ),
      );
    }
    if (member.steps.length === 0 && named.length === 0)
      findings.push(
        finding(
          "sentence_names_no_step_but_offers_none",
          `${label} offers no step at all, and ${member.key} names none either: a dead end stated as if it were a choice`,
        ),
      );
  }

  if (members.length === 0)
    blocked.push(
      finding(
        "population_empty",
        `examined ${phases.length} phase(s) and found no declared sentence, so this gate agreed with itself`,
      ),
    );
  if (blocked.length > 0)
    return { status: "blocked", findings: [...blocked, ...findings], examined: members.length, naming, cannotWork };

  return {
    status: findings.length === 0 ? "passed" : "failed",
    findings,
    examined: members.length,
    naming,
    cannotWork,
    members,
  };
}

function main() {
  const verdict = checkStateSentences();
  console.log(
    `[state-sentences] sentences examined ${verdict.examined} · naming a step ${verdict.naming} · naming a step that ` +
      `cannot work ${verdict.cannotWork}`,
  );
  for (const member of verdict.members ?? [])
    console.log(
      `[state-sentences] ${member.axis}/${member.state} -> ${member.key} (steps: ${member.steps.join("/") || "none"})`,
    );
  for (const entry of UNPERFORMABLE_STEPS)
    console.log(`[state-sentences] unperformable step declared: "${entry.step}" - ${entry.why}`);
  for (const entry of verdict.findings) console.log(`[state-sentences] ${entry.code}: ${entry.detail}`);
  const failed = (code) => verdict.findings.some((entry) => entry.code === code);
  console.log(
    JSON.stringify({
      gate: "state-sentences",
      status: verdict.status,
      examined: verdict.examined,
      counts: { naming: verdict.naming, cannotWork: verdict.cannotWork },
      checks: [
        { id: "sentence_declared", status: failed("sentence_key_missing") ? "failed" : "passed" },
        {
          id: "sentence_names_a_step_the_state_offers",
          status: failed("sentence_names_a_step_the_phase_does_not_offer") ? "failed" : "passed",
        },
        {
          id: "sentence_names_no_unperformable_step",
          status: failed("sentence_names_a_step_the_product_cannot_perform") ? "failed" : "passed",
        },
        {
          id: "no_dead_end_stated_as_a_choice",
          status: failed("sentence_names_no_step_but_offers_none") ? "failed" : "passed",
        },
        {
          id: "every_phase_states_its_sentence",
          status: failed("phase_sentence_not_declared") ? "failed" : "passed",
        },
      ],
      findings: verdict.findings,
    }),
  );
  if (verdict.status === "blocked")
    process.exit(blockedOnEmptyPopulation("state-sentences", "this gate examined nothing"));
  process.exit(verdict.findings.length === 0 ? 0 : 1);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();

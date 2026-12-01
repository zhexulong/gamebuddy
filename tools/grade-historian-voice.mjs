/**
 * Model-graded judgement for the historian's prose — rubric obligations 9 and 10.
 *
 * `design/architecture/historian-prompt-rubric.md` classifies two of its obligations as "not mechanically
 * decidable" (does the memory read as the companion's own recollection; is the compression worth its cost) and
 * states that until a grader exists, a prompt change may only claim "1-7 green, 9-10 unjudged". This is that
 * grader: a fixed, blind question put to the same model family the product uses, scored against stated
 * criteria, so a judgement is at least reproducible and comparable between two arms.
 *
 * It is a MODEL's judgement, not a person's. The report says so, and the criteria are printed with the scores
 * so a reader can disagree with a specific one.
 *
 *   node tools/grade-historian-voice.mjs [--fixture <path>] [--report <path>]
 *
 * Both things this grader needs are configuration it will not guess: the credential in `CPA_OAI_API_KEY`, and the
 * gateway's own address in `GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL` - the same switch the Host reads for the operator's
 * environment connection. With that variable unset the tool refuses by name before it dials anything, because a
 * request sent to an address nobody configured comes back as a connection error that says nothing about the cause.
 *
 * Exit codes: 0 judged, 3 blocked (no credential), 2 failed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requiredOperatorGatewayBaseUrl } from "./lib/operator-gateway.mjs";

const repo = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const DEFAULT_FIXTURE = "tools/fixtures/historian-prompt-ab/voice-change.json";
const DEFAULT_MODEL = process.env.GAMEBUDDY_GRADER_MODEL ?? "deepseek-v4.1-flash";

const CRITERIA = [
  [
    "voice",
    "It reads as the companion's own recollection, in her voice (first person for her, second for the player).",
  ],
  [
    "no_role_labels",
    "It contains no transcript apparatus: no role labels such as 'the player'/'the user'/'the assistant', and no message ordinals.",
  ],
  [
    "substance",
    "It keeps what a companion would actually need later (events, preferences, feelings) rather than generic filler.",
  ],
  [
    "compression_worth_it",
    "Its length is justified by what it conveys; nothing is padded, and nothing essential is dropped.",
  ],
];

export const PAIRWISE_COMPANION_CRITERIA = Object.freeze([
  [
    "hook_open_loop",
    "Creates curiosity or an open conversational hook (leaves room for banter, suspense, or follow-up) rather than closing everything into a finished status report.",
  ],
  [
    "but_therefore_tension",
    "Follows 'But / Therefore' dramatic causality (twist, friction, emotional turn) rather than flat 'and then' chore narration.",
  ],
  [
    "live_surprise_reaction",
    "Reacts vividly in the moment to unexpected gaps, setbacks, or surprises rather than holding silence or flattening into calm accounting.",
  ],
  [
    "autonomous_agency",
    "Feels like a distinct childhood friend with her own private instincts, preferences, and impulses rather than a dutiful task assistant.",
  ],
  [
    "social_currency_desire",
    "Has memorable personality and makes the player want to reply or keep playing together right now.",
  ],
]);

/**
 * Reconciles AB and BA position-swapped blind judge picks into `"A" | "B" | "tie" | "tie_position_bias"`.
 */
const AB_PICK_TO_ARM = { X: "A", Y: "B", tie: "tie" };
const BA_PICK_TO_ARM = { X: "B", Y: "A", tie: "tie" };

export function reconcilePairwisePick(pickAb, pickBa) {
  const norm = (value) => (value === "X" || value === "Y" || value === "tie" ? value : "tie");
  const mappedAb = AB_PICK_TO_ARM[norm(pickAb)];
  const mappedBa = BA_PICK_TO_ARM[norm(pickBa)];
  if (mappedAb === mappedBa) return mappedAb;
  if (mappedAb === "tie" && mappedBa !== "tie") return mappedBa;
  if (mappedBa === "tie" && mappedAb !== "tie") return mappedAb;
  return "tie_position_bias";
}

const prompt = (sample) =>
  [
    "You are judging one excerpt of a companion character's long-term memory, written by an AI summariser.",
    "Judge only what is on the page. Do not speculate about the code that produced it.",
    "",
    "Score each criterion 1-5 (1 = fails badly, 5 = excellent) and give one short reason per criterion:",
    ...CRITERIA.map(([name, description], index) => `${index + 1}. ${name}: ${description}`),
    "",
    "Reply with JSON only, in this exact shape:",
    '{"scores":{"voice":0,"no_role_labels":0,"substance":0,"compression_worth_it":0},"reasons":{"voice":"","no_role_labels":"","substance":"","compression_worth_it":""}}',
    "",
    "Excerpt:",
    '"""',
    sample,
    '"""',
  ].join("\n");

const pairwisePrompt = (pair, candidateX, candidateY) =>
  [
    "You are a blind evaluator comparing two possible replies (`X` and `Y`) from the same game-companion character in the same scene.",
    "Both candidates must stay natural in-character Chinese; prefer concrete curiosity hooks, narrative tension, authentic agency, and zero status-report stiffness.",
    "Do NOT assume X or Y comes from a better system. Judge strictly from the text and context below.",
    "",
    `Scene: ${pair.scene}`,
    `Context: ${pair.context}`,
    pair.playerPrompt
      ? `Player said: ${pair.playerPrompt}`
      : "Turn trigger: spontaneous / in-world moment (player did not just prompt).",
    "",
    "Evaluate each criterion by picking `X`, `Y`, or `tie`, plus an `overall` winner (`X`, `Y`, or `tie`) and one concise `reason`:",
    ...PAIRWISE_COMPANION_CRITERIA.map(([name, description], index) => `${index + 1}. ${name}: ${description}`),
    "",
    "Reply with JSON only in this exact schema:",
    '{"picks":{"hook_open_loop":"tie","but_therefore_tension":"tie","live_surprise_reaction":"tie","autonomous_agency":"tie","social_currency_desire":"tie"},"overall":"tie","reason":""}',
    "",
    "Candidate X (empty means companion chose silence):",
    '"""',
    candidateX || "[SILENCE / NO REPLY]",
    '"""',
    "",
    "Candidate Y (empty means companion chose silence):",
    '"""',
    candidateY || "[SILENCE / NO REPLY]",
    '"""',
  ].join("\n");

function parseJsonResponse(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^```json\s*/iu, "")
    .replace(/^```\s*/iu, "")
    .replace(/```\s*$/u, "")
    .trim();
  return JSON.parse(cleaned);
}

async function callGrader({ baseUrl, apiKey, model, content }) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      "X-Session-Affinity": process.env.GAMEBUDDY_SESSION_AFFINITY ?? "397877b1225db75ae816b4f4af93a2ee",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content }],
      temperature: 0,
      response_format: { type: "json_object" },
    }),
  });
  if (!response.ok) throw new Error(`provider returned ${response.status}: ${await response.text()}`);
  const body = await response.json();
  const text = body?.choices?.[0]?.message?.content;
  if (typeof text !== "string") throw new Error("provider returned no content");
  return parseJsonResponse(text);
}

async function runCompanionPairwiseAb({ fixture, fixturePath, reportPath, model, baseUrl, apiKey }) {
  const pairs = Array.isArray(fixture.pairs) ? fixture.pairs : [];
  if (pairs.length === 0) {
    process.stdout.write(`${JSON.stringify({ verdict: "failed", reason: "fixture_needs_pairs" })}\n`);
    return 2;
  }
  const items = [];
  const totals = { A: 0, B: 0, tie: 0, tie_position_bias: 0 };
  const byDimension = Object.fromEntries(
    PAIRWISE_COMPANION_CRITERIA.map(([name]) => [name, { A: 0, B: 0, tie: 0, tie_position_bias: 0 }]),
  );
  for (const pair of pairs) {
    const aText = String(pair?.armA?.text ?? "");
    const bText = String(pair?.armB?.text ?? "");
    const passAb = await callGrader({ baseUrl, apiKey, model, content: pairwisePrompt(pair, aText, bText) });
    const passBa = await callGrader({ baseUrl, apiKey, model, content: pairwisePrompt(pair, bText, aText) });
    const overall = reconcilePairwisePick(passAb?.overall, passBa?.overall);
    totals[overall] += 1;
    const dimensions = {};
    for (const [dim] of PAIRWISE_COMPANION_CRITERIA) {
      const reconciled = reconcilePairwisePick(passAb?.picks?.[dim], passBa?.picks?.[dim]);
      dimensions[dim] = reconciled;
      byDimension[dim][reconciled] += 1;
    }
    items.push({
      id: pair.id,
      scene: pair.scene,
      overall,
      dimensions,
      passAb: { overall: passAb?.overall ?? "tie", reason: passAb?.reason ?? "" },
      passBa: { overall: passBa?.overall ?? "tie", reason: passBa?.reason ?? "" },
    });
    process.stderr.write(`[companion-ab-grader] ${pair.id} (${pair.scene}): ${overall}\n`);
  }
  const decided = totals.A + totals.B;
  let verdict = "no_measurable_difference";
  if (totals.B > totals.A) verdict = "B_rated_higher";
  else if (totals.A > totals.B) verdict = "A_rated_higher";
  const report = {
    schema: "gamebuddy_companion_dialogue_ab_grade/v1",
    fixture: fixturePath.replace(`${repo}\\`, "").replace(`${repo}/`, ""),
    grader: {
      kind: "model_blinded_pairwise_swap",
      model,
      baseUrl,
      temperature: 0,
      criteria: PAIRWISE_COMPANION_CRITERIA.map(([name]) => name),
    },
    totals,
    winRates: {
      aOfAll: Number((totals.A / pairs.length).toFixed(4)),
      bOfAll: Number((totals.B / pairs.length).toFixed(4)),
      bOfDecided: decided === 0 ? null : Number((totals.B / decided).toFixed(4)),
      positionBiasRate: Number((totals.tie_position_bias / pairs.length).toFixed(4)),
    },
    byDimension,
    verdict,
    items,
    caveat:
      "Blinded model pairwise judgement with AB/BA position-swap consistency check; complements objective telemetry and human blind review.",
  };
  if (reportPath !== undefined) {
    mkdirSync(resolve(reportPath, ".."), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify({ verdict: report.verdict, totals, winRates: report.winRates })}\n`);
  return 0;
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name, fallback) => {
    const at = argv.indexOf(name);
    return at < 0 ? fallback : argv[at + 1];
  };
  const fixturePath = resolve(repo, flag("--fixture", DEFAULT_FIXTURE));
  const reportPath = flag("--report", undefined);
  const model = flag("--model", DEFAULT_MODEL);

  const apiKey = process.env.CPA_OAI_API_KEY;
  if (apiKey === undefined || apiKey.trim().length === 0) {
    process.stdout.write(`${JSON.stringify({ verdict: "blocked", reason: "credential_absent" })}\n`);
    return 3;
  }
  const baseUrl = requiredOperatorGatewayBaseUrl("tools/grade-historian-voice.mjs");
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));

  if (fixture.schema === "companion_dialogue_ab/v1") {
    return runCompanionPairwiseAb({ fixture, fixturePath, reportPath, model, baseUrl, apiKey });
  }

  const arms = Array.isArray(fixture.arms) ? fixture.arms : [];
  if (arms.length < 2) {
    process.stdout.write(`${JSON.stringify({ verdict: "failed", reason: "fixture_needs_two_arms" })}\n`);
    return 2;
  }
  const results = [];
  for (const arm of arms) {
    const text = typeof arm.text === "string" ? arm.text : "";
    const judged = await callGrader({ baseUrl, apiKey, model, content: prompt(text) });
    const scores = judged?.scores ?? {};
    const total = CRITERIA.reduce((sum, [name]) => sum + (Number(scores[name]) || 0), 0);
    results.push({ variant: arm.variant, total, scores, reasons: judged?.reasons ?? {} });
    process.stderr.write(`[voice-grader] ${arm.variant}: total ${total}/${CRITERIA.length * 5}\n`);
  }

  const ranked = [...results].sort((left, right) => right.total - left.total);
  const report = {
    schema: "gamebuddy_historian_voice_grade/v1",
    fixture: fixturePath.replace(`${repo}\\`, "").replace(`${repo}/`, ""),
    grader: { kind: "model", model, baseUrl, temperature: 0, criteria: CRITERIA.map(([name]) => name) },
    arms: results,
    verdict: ranked[0].total === ranked[1]?.total ? "no_measurable_difference" : `${ranked[0].variant}_rated_higher`,
    caveat:
      "A model's judgement, not a person's. The criteria and the per-criterion reasons are printed so a reader can disagree with a specific one; this does not replace human review of the prompt.",
  };

  if (reportPath !== undefined) {
    mkdirSync(resolve(reportPath, ".."), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  process.stdout.write(
    `${JSON.stringify({ verdict: report.verdict, arms: results.map((r) => `${r.variant}=${r.total}`) })}\n`,
  );
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main();
}

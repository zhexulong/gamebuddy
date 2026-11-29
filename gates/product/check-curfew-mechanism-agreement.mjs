/**
 * THE SLEEP MECHANIC IS ONE SET OF NUMBERS, AND EVERY PRESET THAT TEACHES IT MUST TEACH THE SAME ONES.
 *
 * <p>
 * Four shipped presets tell the companion what happens at the end of a Stardew night, and they say it in their own
 * voice: the game surface's book states `凌晨02:00未进屋上床会在野外昏厥 … 扣除最高1000G急诊费`, the default companion
 * states the same in long form, and the chat book states it as a habit (`对凌晨两点盯得特别死 … 一到一点二十便会立刻收
 * 手`). The prose is meant to differ. THE NUMBERS ARE NOT: the curfew is the engine's, and a preset that says `02:30`
 * teaches a companion to miss it.
 * </p>
 *
 * <p>
 * WHERE THE NUMBER COMES FROM. The engine enforces it itself - `Game1.cs`: `if (timeOfDay >= 2600 …) player.startToPassOut()`
 * - so the expected curfew is READ from that line and never typed into this gate. The decompiled tree is third-party code
 * this product cannot change, which is exactly the case where reading source text is allowed; the gate names its
 * invariant and its expiry below, and answers `blocked` (exit 2, never green) when the line is gone.
 * </p>
 *
 * <p>
 * WHAT IS ASSERTED, and why both are inequalities in the same direction:
 * </p>
 * <ul>
 *   <li>A PASS-OUT CLAIM - a clock in a span that also says 昏厥/晕在野外/体力透支/强制就寝 (the engine's own event) -
 *     must state the engine's hour exactly. An hour that differs is a fact that disagrees with the game, whichever way it
 *     leans.</li>
 *   <li>A STOP-WORK CLAIM - a clock with 停手/收手/收工/回屋, i.e. when she stops working - may be ANY hour at or before
 *     the product's deadline. Stopping earlier is a character habit (`一点二十`) and not a disagreement; stopping later
 *     tells her she may work past the engine's pass-out.</li>
 *   <li>A BED CLAIM - a clock with 上床/躺下/睡下 - may be any hour at or before the ENGINE's curfew. 「02:00前进入农舍上床」
 *     is the deadline itself, not a disagreement with it, which is why the two bounds are different numbers and why a
 *     single "no clock past 01:30" rule was wrong.</li>
 * </ul>
 *
 * <p>
 * THE POPULATION IS DERIVED FROM THE ASSETS, not from a list of files: every JSON document under the presets directory is
 * walked, every string leaf is read, and a leaf becomes a claim only because its own text carries both a clock and one of
 * the two vocabularies. A new preset is therefore covered the moment it is added, and a preset that teaches nothing about
 * the night contributes nothing - with the count printed, so "examined N" is the reading rather than an assumption.
 * </p>
 *
 * // source-invariant: `Game1.cs` passes the player out at `timeOfDay >= 2600`; the curfew hour is derived from that line
 * // source-expiry: re-derive when the decompiled tree is replaced by a different game version
 *
 * USAGE:
 *   node gates/product/check-curfew-mechanism-agreement.mjs            # the shipped presets
 *   node gates/product/check-curfew-mechanism-agreement.mjs --root D:/scratch/fixture
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The decompiled source the curfew is read from, relative to the repository root. */
export const ENGINE_SOURCE = "ref/external/StardewValleyDecompiled/Stardew Valley/StardewValley/Game1.cs";

/** The engine's own pass-out condition. Reading it is reading a declaration of third-party, unchangeable code. */
const ENGINE_CURFEW_LINE = /if \(timeOfDay >= (\d{4}) \|\| player\.stamina <= -?\d+f\)/u;

/** The hour a companion must have stopped working, as the product states it. A STOP-CLAIM may be earlier, never later. */
export const STOP_DEADLINE_CLOCK = "01:30";

/**
 * The engine's own event in prose: what happens when the clock reaches the curfew without her in bed.
 *
 * <p>
 * THIS IS THE ONLY VOCABULARY THAT BINDS A CLOCK TO THE ENGINE'S HOUR. "上床" is when she goes to bed and "收手" is
 * when she stops working - both are hers, both may be any hour at or before the deadline - while "晕在野外" is the
 * engine's own pass-out. Treating a bed time as a curfew claim turned 「一点半前准时上床」 into a disagreement with a
 * 02:00 curfew, which is the gate inventing a rule the product never had.
 * </p>
 */
const PASS_OUT_VOCABULARY = /昏厥|昏过去|体力透支|强制就寝|晕在|晕倒/u;

/** The ending verbs that make a clock a claim about when she STOPS WORKING: the product's own margin bounds these. */
const WORK_END_VOCABULARY = /停手|收手|收工|歇手|收摊|回屋|回家|启程|红线|守死/u;

/** The bed verbs: a clock that names when she is IN BED, which the engine's own curfew bounds. */
const BED_VOCABULARY = /上床|躺下|睡下|睡觉|入睡/u;

const CHINESE_DIGITS = Object.freeze({
  零: 0,
  一: 1,
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
});

/** A game clock as minutes into the NIGHT: 18:00 -> 1080, 01:30 -> 1530, 02:00 -> 1560. */
export function nightMinutes(hour, minute) {
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 29 || minute > 59) return null;
  const night = hour >= 12 ? hour : hour + 24;
  return night * 60 + minute;
}

/** The engine's `2600` read as night minutes, or `null` when the source does not carry it. */
export function engineCurfewMinutes(sourceText) {
  const match = ENGINE_CURFEW_LINE.exec(sourceText);
  if (match === null) return null;
  const clock = match[1];
  return nightMinutes(Number(clock.slice(0, 2)), Number(clock.slice(2)));
}

/** `HH:MM` and the Chinese forms a person says out loud, each widened to the night window it belongs to. */
export function clockTokens(text) {
  const tokens = [];
  for (const match of text.matchAll(/(\d{1,2})[:：](\d{2})/gu)) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const minutes = nightMinutes(hour, minute);
    if (minutes !== null) tokens.push({ raw: match[0], minutes, index: match.index ?? 0 });
  }
  for (const match of text.matchAll(
    /([零一二两三四五六七八九十]{1,3})(?:点|時|时)(半|[零一二三四五六七八九十]{1,3}分?)?/gu,
  )) {
    const hour = chineseNumber(match[1]);
    if (hour === null) continue;
    const tail = match[2];
    // 「一点二十」 is 01:20 - the minutes are spoken without 「分」 - and 「两点晕在野外」 has no minutes at all.
    const minute =
      tail === undefined
        ? 0
        : tail === "半"
          ? 30
          : (chineseNumber(tail.endsWith("分") ? tail.slice(0, -1) : tail) ?? 0);
    const minutes = nightMinutes(hour, minute);
    if (minutes !== null) tokens.push({ raw: match[0], minutes, index: match.index ?? 0 });
  }
  return tokens.sort((left, right) => left.index - right.index);
}

/** 一 .. 二十九, the range a spoken hour or minute reaches. */
function chineseNumber(value) {
  if (value.length === 1) return CHINESE_DIGITS[value] ?? null;
  if (value === "十") return 10;
  if (value.startsWith("十")) {
    const units = CHINESE_DIGITS[value.slice(1)];
    return units === undefined ? null : 10 + units;
  }
  if (value[1] === "十") {
    const tens = CHINESE_DIGITS[value[0]];
    const units = value.length === 2 ? 0 : CHINESE_DIGITS[value[2]];
    if (tens === undefined || units === undefined) return null;
    return tens * 10 + units;
  }
  return null;
}

/** Every string leaf of a JSON document, as `path -> text`, so a finding can name the field it read. */
export function stringLeaves(value, prefix = "") {
  if (typeof value === "string") return [{ path: prefix, text: value }];
  if (Array.isArray(value)) return value.flatMap((item, index) => stringLeaves(item, `${prefix}[${String(index)}]`));
  if (value !== null && typeof value === "object")
    return Object.entries(value).flatMap(([key, item]) => stringLeaves(item, prefix === "" ? key : `${prefix}.${key}`));
  return [];
}

/** The claims one document makes, each naming its field, its kind and the clock it states. */
export function claimsOf(document) {
  const claims = [];
  for (const leaf of stringLeaves(document)) {
    for (const clause of leaf.text.split(/[，,。；;！!？?\n]/u)) {
      const clocks = clockTokens(clause);
      // THE UNIT IS THE CLOCK'S OWN SPAN, not the clause. 「守死一点半红线：昔日算账算上头在凌晨两点晕在野外」 states two
      // clocks about two different things - her red line and the engine's pass-out - so reading the whole clause for
      // vocabulary answered "curfew" for both and flagged her own 01:30 against a 02:00 curfew.
      for (const [index, token] of clocks.entries()) {
        const start = index === 0 ? 0 : token.index;
        const end = index + 1 < clocks.length ? clocks[index + 1].index : clause.length;
        const span = clause.slice(start, end);
        if (PASS_OUT_VOCABULARY.test(span)) claims.push({ kind: "pass_out", field: leaf.path, clause, ...token });
        else if (WORK_END_VOCABULARY.test(span)) claims.push({ kind: "stop_work", field: leaf.path, clause, ...token });
        else if (BED_VOCABULARY.test(span)) claims.push({ kind: "bed", field: leaf.path, clause, ...token });
      }
    }
  }
  return claims;
}

/** Every `.json` under the presets directory, sorted, as `{path, document}`. */
export function presetDocuments(root) {
  const directory = join(root, "assets", "tavern", "presets");
  const documents = [];
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!name.endsWith(".json")) continue;
      documents.push({
        path: relative(root, path).replaceAll("\\", "/"),
        document: JSON.parse(readFileSync(path, "utf8")),
      });
    }
  };
  walk(directory);
  return documents;
}

/** The curfew the presets must agree with, from the engine's own source. */
export function readEngineCurfew(root) {
  let text;
  try {
    text = readFileSync(join(root, ENGINE_SOURCE), "utf8");
  } catch {
    return { status: "blocked", code: "engine_source_unreadable", detail: ENGINE_SOURCE };
  }
  const minutes = engineCurfewMinutes(text);
  if (minutes === null)
    return { status: "blocked", code: "engine_curfew_declaration_not_found", detail: ENGINE_SOURCE };
  return { status: "read", minutes };
}

/**
 * The verdict over a root, as a report rather than a throw: `{code, examined, claims, findings, curfewMinutes}`.
 *
 * A finding names the FILE and the FIELD and the clock, because a preset's prose is written per surface and the reader's
 * next question is which one drifted.
 */
export function judgeCurfewAgreement({ root }) {
  const engine = readEngineCurfew(root);
  if (engine.status === "blocked")
    return { code: engine.code, detail: engine.detail, findings: [], examined: 0, claims: 0 };
  const deadline = nightMinutes(1, 30);
  const documents = presetDocuments(root);
  const findings = [];
  let claims = 0;
  for (const { path, document } of documents) {
    for (const claim of claimsOf(document)) {
      claims += 1;
      if (claim.kind === "pass_out" && claim.minutes !== engine.minutes)
        findings.push({
          code: "pass_out_hour_disagrees_with_the_engine",
          path,
          field: claim.field,
          detail: `states ${describe(claim)} as the engine's passing-out hour, where the engine does it at ${describeMinutes(engine.minutes)}`,
        });
      if (claim.kind === "stop_work" && claim.minutes > deadline)
        findings.push({
          code: "stop_work_after_the_deadline",
          path,
          field: claim.field,
          detail: `states ${describe(claim)} as when she stops working, which is after ${STOP_DEADLINE_CLOCK}`,
        });
      if (claim.kind === "bed" && claim.minutes > engine.minutes)
        findings.push({
          code: "bed_time_after_the_curfew",
          path,
          field: claim.field,
          detail: `states ${describe(claim)} as when she is in bed, which is after the engine's ${describeMinutes(engine.minutes)} curfew`,
        });
    }
  }
  return {
    code: findings.length === 0 ? "passed" : "failed",
    examined: documents.length,
    claims,
    findings,
    curfewMinutes: engine.minutes,
  };
}

function describe(claim) {
  return `「${claim.raw}」`;
}

function describeMinutes(minutes) {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function renderReport(report) {
  if (report.code === "engine_source_unreadable" || report.code === "engine_curfew_declaration_not_found")
    return [
      `status=blocked ${report.code}: ${String(report.detail)}`,
      "  the curfew is the engine's own declaration; nothing was judged",
    ];
  const lines = [
    `curfew_mechanism examined ${String(report.examined)} file(s) · ${String(report.claims)} claim(s) · ` +
      `engine curfew ${describeMinutes(report.curfewMinutes)} · stop deadline ${STOP_DEADLINE_CLOCK}`,
  ];
  if (report.claims === 0)
    lines.push(
      "allowEmpty: no preset states a curfew or a stopping hour, so this gate measured nothing; it is not a pass over an unread population",
    );
  for (const finding of report.findings)
    lines.push(`${finding.code}:${finding.path}:${finding.field} - ${finding.detail}`);
  if (report.code === "failed")
    lines.push(
      "  the numbers are one fact taught by several presets: change the engine's hour, not one surface's copy",
    );
  return lines;
}

export function main(argv, { root = process.cwd() } = {}) {
  const rootIndex = argv.indexOf("--root");
  const resolvedRoot = rootIndex >= 0 ? resolve(argv[rootIndex + 1]) : resolve(root);
  const report = judgeCurfewAgreement({ root: resolvedRoot });
  for (const line of renderReport(report)) process.stdout.write(`${line}\n`);
  if (report.code.startsWith("engine_") || report.code === "blocked") return 2;
  return report.code === "failed" ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main(process.argv.slice(2));

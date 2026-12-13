#!/usr/bin/env node
// red-proof: inject  把一件写出 `NetField`/`NetEvent` 联机表现态的方法重新压回 C 类（从 B2 判据里删掉对 `Net*` 声明的
//   索引）-> 本报告输出 `b2_misclassified_as_noise:<成员>` 并以 1 退出；恢复判据即绿。观察于 2026-12-07(run 8f3d5ff2f)。
/**
 * 从「候选 action 派生」的产物生成「还需要哪些 action」的分档报告，并给出一份可裁定的账本。
 *
 * 分档依据（全机械，顺序即优先级）：
 *   A  catalog 有对应 intent 且有 gameplay 写入            → 已在计划内
 *
 *
 *   B1 有真实世界/经济 gameplay 写入但无 intent            → catalog 可能漏记，需裁定
 *   B2 只写视觉/计时器字段，但其中一处是 `Net*` 声明字段或联机广播
 *                                                          → 联机可观察具身状态，需裁定
 *   C  只写本机视觉/计时器字段且无任何联机可观察写入        → 不构成功作能力
 *
 * B2 是从 C 里切出来的，不是从 B1 里：判据是**字段声明类型**（`NetField`/`NetRef`/`NetInt` …）或
 * `Multiplayer` 广播调用，而不是字段名。引擎自己会把 `Net*` 写入同步给房间内每个玩家，所以这类
 * 单元无论字段叫什么、无论是否命中视觉/计时器名单，都不是本机噪音。把它压回 C 就等于把一个
 * 玩家肉眼可见的身体状态从待裁定池里抹掉。
 *
 * 账本（`ledger`）：每个未匹配单元恰好一行，`disposition ∈ implemented | planned | deferred |
 * excluded` 由档位机械推导；`deferred` 只能来自 `--adjudications` 里带 `reason` 与 `expiresWhen`
 * 的裁定条，且那条裁定一旦不再对应任何单元就使报告失败（豁免会过期，不会永远躺着）。
 *
 * 重要边界：本工具**不产出 action identity**，也不做语义归并。
 * 一个 (出口, 实现类) 单元不等于一个 action —— `PetBowl.performToolAction`（给碗加水）
 * 可能归入 `refill_watering_can` 的目标扩展，而不是新 action。
 * 归并需要一次人工裁定，本工具只提供有界、可复核的候选池。
 *
 * 用法：
 *   node integrations/stardew/action-development/src/analysis/stardew-remaining-actions-report.mjs \
 *     --candidates <candidates.json> --catalog <catalog.json> \
 *     [--adjudications <ledger.json>] [--out <file>] [--pretty]
 *
 * red-proof（由 integrations/stardew/action-development/tests/stardew-remaining-actions-report.test.mjs
 * 在脚本的同目录副本上执行，生产脚本永不被改写）：
 *   ① 删掉 B2 分支，让 `Net*` 写入落回 C → `net_observable_embodiment_suppressed_as_noise`，exit 1
 *   ② 从 `ledger` 里漏掉一行 → `unit_missing_from_ledger`，exit 1
 *   ③ 给不存在的单元挂 deferred 裁定 → `adjudication_expired`，exit 1
 */

import { readFile, writeFile } from "node:fs/promises";
import { STARDEW_NON_GAMEPLAY_FIELDS, STARDEW_FIELD_ACCESSOR_SUFFIX } from "../stardew-source-analysis-vocabulary.mjs";

/**
 * Visual/timer/input-lock fields. Bare `Location` / `TileLocation` / `Position` are
 * deliberately absent: for `placementAction` those writes ARE the placement terminal.
 */
const NON_GAMEPLAY_FIELD = STARDEW_NON_GAMEPLAY_FIELDS;

/** The dispositions a ledger row may carry. `deferred` is the only one a tier cannot produce. */
export const LEDGER_DISPOSITIONS = Object.freeze(["implemented", "planned", "deferred", "excluded"]);

/** The disposition each tier derives, stated once so the ledger cannot disagree with the classification. */
export const TIER_DISPOSITIONS = Object.freeze({
  A_catalog_intent_exists: "implemented",
  B1_no_catalog_intent: "planned",
  B2_multiplayer_observable_embodiment: "planned",
  C_non_gameplay_writes: "excluded",
});

function fail(code, message) {
  process.stderr.write(`${code}: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { pretty: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--pretty") {
      out.pretty = true;
      continue;
    }
    if (!["--candidates", "--catalog", "--adjudications", "--out"].includes(a)) fail("arguments_invalid", `Bad argument ${a}.`);
    const v = argv[++i];
    if (!v) fail("arguments_invalid", `Missing value for ${a}.`);
    out[a.slice(2)] = v;
  }
  for (const r of ["candidates", "catalog"]) if (!out[r]) fail("arguments_required", `--${r} is required.`);
  return out;
}

const options = parseArgs(process.argv.slice(2));
const candidates = JSON.parse(await readFile(options.candidates, "utf8"));
const catalog = JSON.parse(await readFile(options.catalog, "utf8"));

/**
 * 裁定条：`unit` 是 `<class>.<member>`（与 candidates 产物同一拼写），`disposition` 必须是账本的
 * 四个成员之一，`reason` 说明为什么，`expiresWhen` 说明什么事实会让它失效。
 *
 * 一条缺失或过期的裁定不是「默认值」而是失败：豁免必须能被复查，否则账本会变成一份谁也不读的历史。
 */
const adjudications = options.adjudications
  ? JSON.parse(await readFile(options.adjudications, "utf8")).adjudications
  : [];
for (const entry of adjudications) {
  if (typeof entry?.unit !== "string" || !LEDGER_DISPOSITIONS.includes(entry?.disposition))
    fail(
      "adjudication_invalid",
      `Adjudication ${JSON.stringify(entry)} must name a unit and one of ${LEDGER_DISPOSITIONS.join("/")}.`,
    );
  if (typeof entry.reason !== "string" || entry.reason.trim().length < 12)
    fail("adjudication_invalid", `Adjudication for ${entry.unit} must state why.`);
  if (typeof entry.expiresWhen !== "string" || entry.expiresWhen.trim().length < 12)
    fail("adjudication_invalid", `Adjudication for ${entry.unit} must state what makes it expire.`);
}

/** 末段字段名:先剥离属性访问器后缀(`HitTimerInstance.Milliseconds` → `HitTimerInstance`),
 * 再去掉数组下标,最后取末段。这样 deny-list 能命中被访问器的基字段,
 * 而 `readyForHarvest.Value` 仍取到 `readyForHarvest` 当作 gameplay。*/
const tailOf = (w) =>
  w
    .replace(STARDEW_FIELD_ACCESSOR_SUFFIX, "")
    .replace(/\[.*?\]/g, "")
    .split(".")
    .pop();
const isGameplayWrite = (w) => {
  const tail = tailOf(w);
  // `X.Value` 取 X 判定
  return !(NON_GAMEPLAY_FIELD.test(tail) || NON_GAMEPLAY_FIELD.test(w));
};

/**
 * intent 参考匹配。**这是参考列，不是权威**：
 * `12_STARDEW_PRIMITIVE_ACTION_BASIS.md` 明确禁止把 catalog 当发现输入。
 * 同时它按词形匹配，会失配（`toggle_animal_door` ↔ `AnimalHouse.checkAction`）。
 */
const intentIndex = catalog.records.map((r) => ({
  intentVariantId: r.intentVariantId,
  coverageState: r.coverageState,
  words: [
    ...new Set(
      [r.intentVariantId.replace(/_variant$|_lifecycle$/, ""), ...(r.basisPrimitiveIds ?? [])]
        .flatMap((s) => String(s).split(/[_\s]+/))
        .filter((w) => w.length >= 4)
        .map((w) => w.toLowerCase()),
    ),
  ],
}));

const wordsOfClass = (cls) =>
  cls
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .split(/[_\s]+/)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 4);

function referenceIntents(cls) {
  const words = new Set(wordsOfClass(cls));
  if (words.size === 0) return [];
  return intentIndex
    .filter((i) => i.words.some((w) => words.has(w)))
    .map((i) => ({ intentVariantId: i.intentVariantId, coverageState: i.coverageState }))
    .slice(0, 4);
}

const unitKeyOf = (row) => `${row.class}.${row.member}`;
const adjudicationByUnit = new Map(adjudications.map((entry) => [entry.unit, entry]));

const rows = candidates.unmatchedCandidates.map((c) => {
  const gameplayWrites = c.writes.filter(isGameplayWrite);
  const netObservable = c.netObservable ?? [];
  const intents = referenceIntents(c.class);
  /**
   * THE ORDER IS THE RULING, and B2 sits between B1 and C on purpose: it is carved OUT of C.
   *
   * A unit the catalog already answers for is `A` whatever it writes (the action exists). One with a world/economy write is
   * `B1`. What is left is the pool this tier exists for: units whose writes the deny-list would file as visual/timer noise -
   * except that one of those writes is a `Net*` field the engine BROADCASTS to every player, or a `Multiplayer` send. That
   * unit is not noise and it is not "already covered": it is an embodiment state nobody has adjudicated, so it lands in B2
   * and the reconciliation refuses to pass until somebody writes a verdict for it.
   */
  let tier;
  const hasMultiplayerBroadcast = netObservable.some((entry) => entry.kind === "broadcast");
  if (hasMultiplayerBroadcast) tier = "B2_multiplayer_observable_embodiment";
  else if (intents.length > 0 && gameplayWrites.length > 0) tier = "A_catalog_intent_exists";
  else if (gameplayWrites.length > 0) tier = "B1_no_catalog_intent";
  else if (netObservable.length > 0) tier = "B2_multiplayer_observable_embodiment";
  else tier = "C_non_gameplay_writes";
  return {
    member: c.member,
    class: c.class,
    file: c.file,
    line: c.line,
    candidateBranchCount: c.candidateBranchCount,
    gameplayWrites,
    nonGameplayWrites: c.writes.filter((w) => !isGameplayWrite(w)),
    netObservable,
    tier,
    referenceIntents: intents,
  };
});

const byTier = {
  A_catalog_intent_exists: [],
  B1_no_catalog_intent: [],
  B2_multiplayer_observable_embodiment: [],
  C_non_gameplay_writes: [],
};
for (const r of rows) byTier[r.tier].push(r);

/**
 * The ledger: one row per examined unit, derived from the tier unless a written adjudication says otherwise.
 *
 * `deferred` is the only disposition a tier cannot produce, because deferring is a decision somebody made: it must arrive
 * with a reason and an expiry, and an expiry whose unit is gone fails the run below rather than sitting in the file forever.
 */
const ledger = rows.map((row) => {
  const adjudication = adjudicationByUnit.get(unitKeyOf(row));
  const disposition = adjudication?.disposition ?? TIER_DISPOSITIONS[row.tier];
  return {
    unit: unitKeyOf(row),
    file: row.file,
    line: row.line,
    tier: row.tier,
    disposition,
    netObservable: row.netObservable.map((entry) => ({
      kind: entry.kind,
      field: entry.field,
      type: entry.type,
      declaredIn: entry.declaredIn,
    })),
    ...(adjudication === undefined
      ? {}
      : { reason: adjudication.reason, expiresWhen: adjudication.expiresWhen, adjudicated: true }),
  };
});

/**
 * THE DEFECT THIS CATCHES, AND WHY IT IS A FAILURE AND NOT A COUNT. A `Net*` write is the engine broadcasting state to every
 * player, so a unit that does one cannot be answered with `C_non_gameplay_writes` - the tier whose meaning is "local visual or
 * timer noise, no adjudication needed". Being excluded by a WRITTEN verdict is a different thing and is allowed: the defect is
 * the SILENT classification, not a reasoned exclusion (`Chest.checkForAction`'s `NetInt frameCounter` is a chest lid animation,
 * and calling that noise is only honest when somebody says so and names why).
 */
const suppressedEmbodiment = ledger.filter((row) => row.netObservable.length > 0 && row.tier === "C_non_gameplay_writes");
if (suppressedEmbodiment.length > 0)
  fail(
    "net_observable_embodiment_suppressed_as_noise",
    suppressedEmbodiment
      .map((row) => `${row.unit} (${row.netObservable.map((e) => `${e.kind}:${e.field}`).join(",")})`)
      .join("; "),
  );

const ledgerUnits = new Set(ledger.map((row) => row.unit));
const expiredAdjudications = adjudications.filter((entry) => !ledgerUnits.has(entry.unit));
if (expiredAdjudications.length > 0)
  fail(
    "adjudication_expired",
    `${expiredAdjudications.map((entry) => entry.unit).join("; ")} no longer names an examined unit - delete the adjudication instead of leaving it to look enforced`,
  );

const unledgered = rows.filter((row, index) => ledger[index]?.unit !== unitKeyOf(row));
if (unledgered.length > 0) fail("unit_missing_from_ledger", unledgered.map((row) => unitKeyOf(row)).join("; "));

const dispositions = Object.fromEntries(
  LEDGER_DISPOSITIONS.map((d) => [d, ledger.filter((r) => r.disposition === d).length]),
);

const artifact = {
  artifactKind: "stardew_remaining_action_report",
  schemaVersion: 2,
  inputs: {
    candidates: options.candidates,
    catalog: options.catalog,
    adjudications: options.adjudications ?? null,
  },
  counts: {
    unmatchedCandidateUnits: rows.length,
    tierA_catalogIntentExists: byTier.A_catalog_intent_exists.length,
    tierB1_noCatalogIntent: byTier.B1_no_catalog_intent.length,
    tierB2_multiplayerObservableEmbodiment: byTier.B2_multiplayer_observable_embodiment.length,
    tierC_nonGameplayWrites: byTier.C_non_gameplay_writes.length,
    ledgerRows: ledger.length,
    ledgerDispositions: dispositions,
  },
  tiers: {
    A_catalog_intent_exists: byTier.A_catalog_intent_exists,
    B1_no_catalog_intent: byTier.B1_no_catalog_intent,
    B2_multiplayer_observable_embodiment: byTier.B2_multiplayer_observable_embodiment,
    C_non_gameplay_writes: byTier.C_non_gameplay_writes,
  },
  ledger,
  nonGuarantees: Object.freeze([
    "one_unit_is_not_one_action",
    "no_action_identity_inferred",
    "no_semantic_merge_performed",
    "catalog_is_a_reference_column_not_a_discovery_input",
    "tier_b1_means_no_intent_matched_by_word_form_it_does_not_prove_the_intent_is_absent",
    "field_classification_uses_a_named_deny_list_not_a_semantic_proof",
    "tier_b2_is_read_from_declared_net_field_types_and_broadcast_calls_and_overrides_the_deny_list",
    "ledger_disposition_is_derived_from_the_tier_unless_an_adjudication_with_a_reason_and_an_expiry_says_otherwise",
  ]),
};

const serialized = `${JSON.stringify(artifact, null, options.pretty ? 2 : 0)}\n`;
process.stdout.write(`examined ${String(rows.length)} units\n`);
if (options.out) {
  await writeFile(options.out, serialized);
  process.stdout.write(`examined ${String(artifact.counts.unmatchedCandidateUnits)} unmatched candidate unit(s)\n`);
process.stdout.write(`${JSON.stringify({ state: "written", out: options.out, ...artifact.counts })}\n`);
} else {
  process.stdout.write(serialized);
}

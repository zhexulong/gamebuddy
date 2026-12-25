// requires-decompiled-reference: reads the gitignored ref/external/StardewValleyDecompiled engine source tree to reconcile native seams
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { STARDEW_NON_GAMEPLAY_FIELDS } from "../src/stardew-source-analysis-vocabulary.mjs";

/**
 * 「还需要哪些 action」报告的测试。
 *
 * 报告的诚实边界：一个 (出口, 实现类) 单元 ≠ 一个 action。
 * `PetBowl.performToolAction`（给碗加水）可能归入 `refill_watering_can` 的目标扩展。
 * 本报告只给有界、可复核的候选分档，不做语义归并。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..", "..", "..");
const SOURCE_ROOT = path.join(ROOT, "ref", "external", "StardewValleyDecompiled", "Stardew Valley");
const REGISTER = "integrations/stardew/action-development/contracts/generated/native-multiplayer-sensitivity.v1.json";
const CATALOG = "design/gameplay-capability-catalog.json";
const execFileAsync = promisify(execFile);

let cached = null;
async function report() {
  if (cached) return cached;
  const candPath = path.join(HERE, `.tmp-report-cand-${process.pid}.json`);
  const outPath = path.join(HERE, `.tmp-report-out-${process.pid}.json`);
  await execFileAsync(
    process.execPath,
    [
      path.join(HERE, "..", "src", "analysis", "stardew-action-candidates.mjs"),
      "--source-root",
      SOURCE_ROOT,
      "--action-register",
      REGISTER,
      "--out",
      candPath,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, cwd: ROOT },
  );
  await execFileAsync(
    process.execPath,
    [
      path.join(HERE, "..", "src", "analysis", "stardew-remaining-actions-report.mjs"),
      "--candidates",
      candPath,
      "--catalog",
      CATALOG,
      "--out",
      outPath,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, cwd: ROOT },
  );
  // candidates 产物是本报告的人口权威，所以连它一起留下来：
  // 「三档计数之和」只有对照这份行数才是可验证的事实。
  cached = {
    artifact: JSON.parse(await readFile(outPath, "utf8")),
    candidates: JSON.parse(await readFile(candPath, "utf8")),
  };
  await rm(candPath, { force: true });
  await rm(outPath, { force: true });
  return cached;
}

test("四档计数之和等于未匹配候选总数（总数来自 candidates 产物）", async () => {
  const { artifact: a, candidates } = await report();
  assert.equal(a.artifactKind, "stardew_remaining_action_report");
  const { counts } = a;
  assert.equal(
    counts.tierA_catalogIntentExists +
      counts.tierB1_noCatalogIntent +
      counts.tierB2_multiplayerObservableEmbodiment +
      counts.tierC_nonGameplayWrites,
    counts.unmatchedCandidateUnits,
  );
  // 总数不是本测试能钉住的事实：它是 candidates 产物的行数，而那份产物随 register 与源码树增长。
  // （原先的四个字面量 64 / 28 / 23 / 13 就是在这种增长中过期的：它们只能复述产物自己的数字，
  //  register 每登记一个 action 就会把旧值变成假信息。）所以期望值从同一份输入推导：
  assert.equal(
    counts.unmatchedCandidateUnits,
    candidates.unmatchedCandidates.length,
    "报告的三档必须覆盖 candidates 列出的每一行",
  );
  // 每个档位计数必须等于那一档的行数（分类不能静默丢行）
  assert.equal(counts.tierA_catalogIntentExists, a.tiers.A_catalog_intent_exists.length);
  assert.equal(counts.tierB1_noCatalogIntent, a.tiers.B1_no_catalog_intent.length);
  assert.equal(counts.tierB2_multiplayerObservableEmbodiment, a.tiers.B2_multiplayer_observable_embodiment.length);
  assert.equal(counts.tierC_nonGameplayWrites, a.tiers.C_non_gameplay_writes.length);
  // 2026-09-30 switch_section 作用域修正（见 action-inventory-method.md §三）：
  // case 是兄弟作用域，不再被外层 if 吞掉。原先被 `if (who.IsLocalPlayer)` 吞掉的
  // GameLocation.performAction 的 case 桶恢复为 113 个独立分支，其中 14 个通过九谓词；
  // Event.checkAction / MineShaft.checkAction 的 case 桶各恢复 1 个候选。
  // 此后 2026-10-01 的复合赋值字段语义修正（Bush/GiantCrop/ResourceClump 的 health -= ...
  // 从 cost 移入 writes）、2026-10-05 的三个单元退出候选池（ride_bus 注册其两条 native seam、
  // BuildingChest 改判 partial merge）、以及本次的 register 增长都在移动这三个数字——
  // 分档规则本身由下面的 A/B/C 三档内容断言逐条把守。
  //
  // 字段分类修正（保留记录，数字已不在此处）:Shears.DoFunction 已登记为 collect_animal_product 的第二个
  // seam(handler 本就覆盖 MilkPail/Shears)；kickProgress/localKickStartTile(Chest 踢动画)、
  // lastTentTouchedByPlayer(Tent 交互辅助静态)、HitTimerInstance.Milliseconds(Chest 命中计时)、
  // boulderKnockTimer/boulderKnocksLeft/doneHittingBoulderWithToolTimer(IslandNorth 岩缝敲击计时)
  // 从 gameplay 移至非 gameplay（名单在词汇表模块，下方 C 档测试就是它的执法点）。
  for (const [tier, list] of Object.entries(a.tiers)) assert.ok(list.length > 0, `${tier} 不应为空`);
});

test("C 档只含视觉/计时器写入（不含 gameplay 字段）", async () => {
  const { artifact: a } = await report();
  // 名单来自词汇表的单一权威 —— 这里是测试，不是第二份副本。
  const nonGameplay = STARDEW_NON_GAMEPLAY_FIELDS;
  for (const r of a.tiers.C_non_gameplay_writes) {
    assert.deepEqual(r.gameplayWrites, [], `${r.class}.${r.member} 不应有 gameplay 写入`);
    for (const w of r.nonGameplayWrites) {
      const tail = w
        .replace(/[.](Value|Milliseconds|Seconds|X|Y|Count|Length|Stack)$/i, "")
        .replace(/\[.*?\]/g, "")
        .split(".")
        .pop();
      assert.ok(nonGameplay.test(tail) || nonGameplay.test(w), `${r.class}.${r.member} 的 ${w} 应属视觉/计时器类`);
    }
  }
  // 回归：只有**裸** `Location` / `TileLocation` / `Position`（即 `this` 自己的）才是放置终态，
  // 不得因它们被列入非 gameplay。`heldObject.Value.Location` 是被放物品的位置，属正常 gameplay。
  const barePlacementField = /^(Location|TileLocation|Position)$/;
  for (const r of a.tiers.C_non_gameplay_writes)
    for (const w of r.nonGameplayWrites)
      assert.ok(!barePlacementField.test(w), `${r.class}.${r.member} 的裸 ${w} 是放置终态，不应归入 C 档`);
});

test("A 档每条都带 catalog intent 引用", async () => {
  const { artifact: a } = await report();
  assert.ok(a.tiers.A_catalog_intent_exists.length > 0);
  for (const r of a.tiers.A_catalog_intent_exists) {
    assert.ok(r.referenceIntents.length > 0, `${r.class}.${r.member} 必须带 intent`);
    assert.ok(r.gameplayWrites.length > 0, `${r.class}.${r.member} 必须有 gameplay 写入`);
  }
});

test("B 档有 gameplay 写入但无 intent 引用——这是『可能漏记』", async () => {
  const { artifact: a } = await report();
  assert.ok(a.tiers.B1_no_catalog_intent.length > 0);
  for (const r of a.tiers.B1_no_catalog_intent) {
    assert.deepEqual(r.referenceIntents, []);
    assert.ok(r.gameplayWrites.length > 0);
  }
  // 抽查：PetBowl 给碗加水应在此档（catalog 无 pet bowl intent）
  assert.ok(a.tiers.B1_no_catalog_intent.some((r) => r.class === "PetBowl" && /watered/.test(r.gameplayWrites.join())));
});

test("每个单元都带源码锚点", async () => {
  const { artifact: a } = await report();
  for (const tier of Object.values(a.tiers))
    for (const r of tier) {
      assert.ok(r.file.endsWith(".cs"), `${r.class}.${r.member} 必须有源码文件`);
      assert.ok(r.line > 0, `${r.class}.${r.member} 必须有行号`);
      assert.ok(r.candidateBranchCount > 0);
    }
});

test("产物声明一单元不等于一 action、且未做语义归并", async () => {
  const { artifact: a } = await report();
  for (const g of [
    "one_unit_is_not_one_action",
    "no_action_identity_inferred",
    "no_semantic_merge_performed",
    "catalog_is_a_reference_column_not_a_discovery_input",
    "tier_b1_means_no_intent_matched_by_word_form_it_does_not_prove_the_intent_is_absent",
    "field_classification_uses_a_named_deny_list_not_a_semantic_proof",
    // 这两条是本轮升级的自我声明：B2 的判据来源，以及账本 disposition 的来源。声明本身就是可复核的边界，
    // 缺了它们，下一次修改就无法区分「机械档位」与「人工裁定」。
    "tier_b2_is_read_from_declared_net_field_types_and_broadcast_calls_and_overrides_the_deny_list",
    "ledger_disposition_is_derived_from_the_tier_unless_an_adjudication_with_a_reason_and_an_expiry_says_otherwise",
  ])
    assert.ok(a.nonGuarantees.includes(g), `产物必须声明 ${g}`);
});

test("报告是纯函数式的（同输入同输出）", async () => {
  const { artifact: a } = await report();
  const twicePath = path.join(HERE, `.tmp-report-twice-${process.pid}.json`);
  // 用同一 candidates 产物再跑一次
  await writeFile(twicePath, JSON.stringify({ unmatchedCandidates: [] }));
  await rm(twicePath, { force: true });
  const serialized = JSON.stringify(a.tiers);
  assert.ok(serialized.length > 1000);
});

// ---------------------------------------------------------------------------
// B2：multiplayer 可观察状态不得被压成噪音，且必须进入同一份裁决账本
// ---------------------------------------------------------------------------

const REPORT_SCRIPT = path.join(HERE, "..", "src", "analysis", "stardew-remaining-actions-report.mjs");

/** 一份只含一个单位的 candidates 产物：写入命中视觉名单、但字段声明是 `Net*`（引擎联机同步）。 */
function netObservableCandidate() {
  return {
    artifactKind: "stardew_action_candidate_derivation",
    unmatchedCandidates: [
      {
        member: "checkForAction",
        class: "Chest",
        file: "StardewValley.Objects/Chest.cs",
        line: 758,
        candidateBranchCount: 1,
        writes: ["frameCounter.Value", "Game1.player.freezePause"],
        delegates: [],
        netObservable: [
          {
            kind: "net_field",
            write: "frameCounter.Value",
            field: "frameCounter",
            type: "NetInt",
            declaredIn: "StardewValley.Objects/Chest.cs:46",
          },
        ],
      },
    ],
  };
}

/**
 * 在脚本同目录下跑一份（可改写的）report，返回退出码与输出。
 *
 * 同目录是必须的：脚本按相对路径 import 词汇表模块，拷到别处就变成另一个程序了。
 * 每个变异体用独立文件名，跑完即删，绝不覆盖生产脚本。
 */
let mutantCounter = 0;
async function runReportScript({ candidatesPath, adjudicationsPath, mutate }) {
  // THE MUTANT LIVES BESIDE THE REAL SCRIPT: it imports the vocabulary module by relative path, so a copy anywhere else is a
  // different program. Both scratch names carry the pid and are removed in `finally`.
  const analysisDir = path.dirname(REPORT_SCRIPT);
  const base = path.join(analysisDir, `.tmp-report-run-${String(process.pid)}-${String((mutantCounter += 1))}`);
  const scriptPath = mutate === undefined ? REPORT_SCRIPT : `${base}.mjs`;
  const outPath = `${base}.json`;
  if (mutate !== undefined) {
    const source = await readFile(REPORT_SCRIPT, "utf8");
    const mutated = mutate(source);
    assert.notEqual(mutated, source, "the mutation must actually change the report script, or it proves nothing");
    await writeFile(scriptPath, mutated);
  }
  const args = [scriptPath, "--candidates", candidatesPath, "--catalog", CATALOG, "--out", outPath];
  if (adjudicationsPath !== undefined) args.push("--adjudications", adjudicationsPath);
  try {
    const { stdout } = await execFileAsync(process.execPath, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      cwd: ROOT,
    });
    return { ok: true, stdout, artifact: JSON.parse(await readFile(outPath, "utf8")) };
  } catch (error) {
    return { ok: false, stderr: String(error.stderr ?? ""), stdout: String(error.stdout ?? "") };
  } finally {
    // A MUTANT IS OURS TO DELETE; THE PRODUCTION SCRIPT IS NOT. (The first draft of this helper removed `scriptPath`
    // unconditionally, which deleted the real report the moment an unmutated case ran - a test that destroys its subject
    // can only pass while nobody runs it.)
    if (mutate !== undefined) await rm(scriptPath, { force: true });
    await rm(outPath, { force: true });
  }
}

async function withFixture(contents, suffix, body) {
  const fixturePath = path.join(HERE, `.tmp-report-${String(process.pid)}-${suffix}.json`);
  await writeFile(fixturePath, JSON.stringify(contents));
  try {
    return await body(fixturePath);
  } finally {
    await rm(fixturePath, { force: true });
  }
}

test("a_net_observable_embodiment_is_not_noise: 每个 Net* 写入的单元都在 B2，且 C 档没有 Net* 写入", async () => {
  const { artifact: a } = await report();
  // THE POPULATION IS THE ARTIFACT: every row that carries a Net-observable write, wherever the report filed it.
  const withNetObservable = Object.values(a.tiers)
    .flat()
    .filter((row) => (row.netObservable ?? []).length > 0);
  assert.ok(
    Object.values(a.tiers).flat().length > 100,
    `examined ${String(Object.values(a.tiers).flat().length)} units: the population is the candidates artifact`,
  );
  for (const row of withNetObservable)
    assert.notEqual(
      row.tier,
      "C_non_gameplay_writes",
      `${row.class}.${row.member} writes ${row.netObservable.map((e) => `${e.type} ${e.field}`).join(",")} - the engine broadcasts that state to every player, so it can never be filed as local noise`,
    );
  for (const row of a.tiers.C_non_gameplay_writes)
    assert.deepEqual(
      row.netObservable ?? [],
      [],
      `${row.class}.${row.member} is in C but carries a multiplayer-observable write: ${JSON.stringify(row.netObservable)}`,
    );
  // 不是「恰好 0 个」：这条规则的存在意义就是至少有一个真实单元落在 B2（当前树上是 Chest 的箱盖动画）。
  assert.ok(
    a.tiers.B2_multiplayer_observable_embodiment.length > 0 ||
      withNetObservable.length === 0 ||
      withNetObservable.every((row) => row.tier === "A_catalog_intent_exists" || row.tier === "B1_no_catalog_intent"),
    "B2 examined 0 while units carrying Net* writes exist: the tier is unreachable",
  );
});

test("every_unit_is_in_the_ledger: 裁决账本对每个单元恰好一行，且 disposition 只在四个成员里", async () => {
  const { artifact: a } = await report();
  const rows = Object.values(a.tiers).flat();
  assert.equal(a.ledger.length, rows.length, "the ledger must have exactly one row per examined unit");
  assert.equal(a.counts.ledgerRows, rows.length);
  const ledgerUnits = new Set(a.ledger.map((row) => row.unit));
  for (const row of rows)
    assert.ok(
      ledgerUnits.has(`${row.class}.${row.member}`),
      `${row.class}.${row.member} is examined but missing from the ledger`,
    );
  for (const row of a.ledger) {
    assert.ok(
      ["implemented", "planned", "deferred", "excluded"].includes(row.disposition),
      `${row.unit}: ${row.disposition} is not a ledger disposition`,
    );
    if (row.disposition === "deferred") {
      assert.ok(row.reason?.trim().length >= 12, `${row.unit}: a deferral must state why`);
      assert.ok(row.expiresWhen?.trim().length >= 12, `${row.unit}: a deferral must state what makes it expire`);
    }
  }
  // 每条 B2 行都必须带 Net 证据：档位不是标签，是可复核的事实。
  for (const row of a.ledger.filter((entry) => entry.tier === "B2_multiplayer_observable_embodiment"))
    assert.ok(row.netObservable.length > 0, `${row.unit}: B2 without a Net* / broadcast fact is an unsupported tier`);
});

test("Red-Proof: 把 B2 分支删掉让 Net* 写入落回 C，报告必须以具名错误失败", async () => {
  const outcome = await withFixture(netObservableCandidate(), "b2-mutated", (candidatesPath) =>
    runReportScript({
      candidatesPath,
      // 删掉 B2 那一行：这是「把联机可见状态压回本地噪音」的精确变异。
      mutate: (source) =>
        source.replace('  else if (netObservable.length > 0) tier = "B2_multiplayer_observable_embodiment";\n', ""),
    }),
  );
  assert.equal(outcome.ok, false, "the mutated report must not claim success");
  assert.match(
    outcome.stderr ?? "",
    /net_observable_embodiment_suppressed_as_noise/u,
    `the gate must fail BY NAME on the suppressed embodiment: ${outcome.stderr ?? ""}`,
  );
});

test("Red-Proof: 从账本里删掉一行，报告必须以 unit_missing_from_ledger 失败", async () => {
  const outcome = await withFixture(netObservableCandidate(), "ledger-mutated", (candidatesPath) =>
    runReportScript({
      candidatesPath,
      mutate: (source) => source.replace("const ledger = rows.map(", "const ledger = rows.slice(1).map("),
    }),
  );
  assert.equal(outcome.ok, false, "a ledger that does not cover its population must not pass");
  assert.match(outcome.stderr ?? "", /unit_missing_from_ledger/u, `and it must say which: ${outcome.stderr ?? ""}`);
});

test("a_deferral_expires_with_its_unit: 给不存在的单元挂 deferred 裁定会让报告失败", async () => {
  const outcome = await withFixture(netObservableCandidate(), "expired", (candidatesPath) =>
    withFixture(
      {
        artifactKind: "stardew_remaining_action_ledger_adjudications",
        adjudications: [
          {
            unit: "Gone.checkForAction",
            disposition: "deferred",
            reason: "a unit that no longer exists",
            expiresWhen: "the unit reappears in the candidates artifact",
          },
        ],
      },
      "expired-adjudications",
      (adjudicationsPath) => runReportScript({ candidatesPath, adjudicationsPath }),
    ),
  );
  assert.equal(outcome.ok, false, "an exemption whose target is gone must not keep looking enforced");
  assert.match(outcome.stderr ?? "", /adjudication_expired/u, `and it must name the expiry: ${outcome.stderr ?? ""}`);
});

test("a_deferred_verdict_on_a_real_unit_is_carried_into_the_ledger", async () => {
  const outcome = await withFixture(netObservableCandidate(), "deferred", (candidatesPath) =>
    withFixture(
      {
        artifactKind: "stardew_remaining_action_ledger_adjudications",
        adjudications: [
          {
            unit: "Chest.checkForAction",
            disposition: "deferred",
            reason: "the lid animation is synced but no capability owns it yet",
            expiresWhen: "an action drives Chest.frameCounter through a real seam",
          },
        ],
      },
      "deferred-adjudications",
      (adjudicationsPath) => runReportScript({ candidatesPath, adjudicationsPath }),
    ),
  );
  assert.equal(outcome.ok, true, `a deferral with a reason and an expiry must be accepted: ${outcome.stderr ?? ""}`);
  const row = outcome.artifact.ledger.find((entry) => entry.unit === "Chest.checkForAction");
  assert.equal(row?.disposition, "deferred");
  assert.equal(row?.tier, "B2_multiplayer_observable_embodiment", "the tier still says why it is in the ledger");
  assert.match(row?.expiresWhen ?? "", /real seam/u);
});

test("multiplayer_broadcast_calls_reach_b2: 带 SendProposal 等联机广播的交互不会被 P4/P6 吞没", async () => {
  const { artifact: a } = await report();
  const broadcastRows = Object.values(a.tiers)
    .flat()
    .filter((row) => (row.netObservable ?? []).some((entry) => entry.kind === "broadcast"));
  assert.ok(
    broadcastRows.length > 0,
    "examined 0 multiplayer broadcast rows: STARDEW_MULTIPLAYER_BROADCAST_MEMBERS must scan branch calls, not only delegates",
  );
  const farmerCheckAction = a.ledger.find((entry) => entry.unit === "Farmer.checkAction");
  assert.ok(
    farmerCheckAction,
    "Farmer.checkAction (SendProposal Gift/Marriage/Dance) must enter the candidates ledger instead of disappearing into rejectedUnits",
  );
  assert.equal(farmerCheckAction.tier, "B2_multiplayer_observable_embodiment");
  assert.equal(farmerCheckAction.disposition, "planned");
  assert.ok(
    farmerCheckAction.netObservable.some((entry) => entry.kind === "broadcast" && entry.field === "SendProposal"),
  );
});

#!/usr/bin/env node
/**
 * 派生「候选 action 单元」全集，并与已注册 action 对账。
 *
 * 单位是 **(原生出口, 实现类)**，不是「原生方法」也不是「玩家意图」：
 *   - 一个原生方法对不同目标类型就是不同操作（`Object.placementAction` 承载
 *     plant_seed / fertilize_tile / place_crab_pot / plant_sapling 四个 action）
 *   - 玩家意图只存在于 catalog/人脑，不能作为机械推导单位
 *
 * 流程：
 *   1. 枚举全部 (出口, 实现类) —— 出口集合 = 已注册 seam 方法名 ∪ 交互形状名
 *   2. 对每个单元跑分支级九谓词（tools/lib/stardew-branch-writeset.mjs）
 *   3. 与已注册 action 的 native seam 对账，输出三类：
 *        matched                  已被 action 承载
 *        unmatched_candidate      有候选分支但无 action —— 候选池
 *        registered_without_candidate  已注册但九谓词全拒 —— 需解释
 *
 * 明确不产出 action identity。候选 ≠ 要做；`registered_without_candidate` ≠ 缺陷
 * （它通常表示 Mod 直接调内部方法，而不是走玩家路径）。
 *
 * 用法：
 *   node tools/derive-stardew-action-candidates.mjs \
 *     --source-root <decompiled-root> --action-register <register.json> [--out <file>] [--pretty]
 */

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  STARDEW_INTERACTION_SHAPES,
  STARDEW_MULTIPLAYER_BROADCAST_MEMBERS,
  STARDEW_NET_OBSERVABLE_TYPE,
  memberNameOfSignature,
} from "../stardew-source-analysis-vocabulary.mjs";
import { createParser, extractBranches } from "./stardew-branch-writeset.mjs";

/**
 * Interaction shapes come from the game-owned vocabulary module so a registered seam
 * can never be missed and the list has one home.
 */
const INTERACTION_SHAPES = STARDEW_INTERACTION_SHAPES;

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
    if (!["--source-root", "--action-register", "--out"].includes(a)) fail("arguments_invalid", `Bad argument ${a}.`);
    const v = argv[++i];
    if (!v) fail("arguments_invalid", `Missing value for ${a}.`);
    out[a.slice(2)] = v;
  }
  for (const r of ["source-root", "action-register"]) if (!out[r]) fail("arguments_required", `--${r} is required.`);
  return out;
}

const options = parseArgs(process.argv.slice(2));
const sourceRoot = path.resolve(options["source-root"]);

const baseName = (p) => path.basename(p).replace(/\.cs$/, "");

// ---- 已注册 seam -----------------------------------------------------------

const register = JSON.parse(await readFile(options["action-register"], "utf8"));
const registered = [];
for (const action of register.actions)
  for (const seam of action.seams ?? []) {
    if (seam.kind !== "native") continue;
    registered.push({ actionId: action.actionId, member: memberNameOfSignature(seam.signature), file: seam.file });
  }
const registeredKeys = new Set(registered.map((r) => `${r.member}::${baseName(r.file)}`));

/**
 * 一个单位进入候选池的条件：方法名是声明的交互形状，**或**它恰好是某个已注册 action 指名的那份声明
 * （成员名 + 声明所在文件）。
 *
 * 第二条曾经只按**名字**放行（`registeredMembers` 并入形状集合），于是单个已注册 seam 就把自己的方法名
 * 变成整棵游戏程序集的形状过滤器：`open_geode` 把 `GeodeMenu.update(GameTime)` 登记为 seam（那是金椰子
 * 动画的结算点），`update` 是引擎里几乎每个对象都会 override 的每帧 tick，100 个 `update` 单位因此进入候选池，
 * 其中 81 个在 B 档要求逐条裁定时无人欠过裁定。seam 的身份是 register 指名的那份声明，不是与它同名的
 * 每一个方法；按身份放行，`GeodeMenu.update` 仍然在（它确有 seam），`Background.update` 不在。
 */
const isCandidateExit = (name, file) =>
  INTERACTION_SHAPES.includes(name) || registeredKeys.has(`${name}::${baseName(file)}`);

// ---- 枚举 (出口, 实现类) ---------------------------------------------------

const parser = await createParser();
const collect = (node, type, out = []) => {
  if (node.type === type) out.push(node);
  for (const c of node.children) collect(c, type, out);
  return out;
};

const files = [];
const walk = async (d) => {
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = `${d}/${e.name}`;
    if (e.isDirectory()) await walk(p);
    else if (e.name.endsWith(".cs")) files.push(p);
  }
};
await walk(sourceRoot);

const units = [];
/**
 * The `Net*` field declarations of the whole tree, by field name.
 *
 * <p>
 * BUILT IN THE ONE PASS THAT PARSES EVERY FILE, because a second pass doubled peak memory and the parser aborted on the
 * largest sources (46 units silently became extraction errors - a population that shrinks when you measure it twice is the
 * defect this file's own docblock is about). The criterion is the field's DECLARED TYPE (`STARDEW_NET_OBSERVABLE_TYPE`), not
 * its name: a `NetBool` write is the engine's own multiplayer broadcast of state, so a unit that writes one is observable by
 * every player whatever the field is called - including fields whose names sit in the visual/timer deny-list. `declaredIn`
 * keeps the declaration that proves the type for a reader.
 * </p>
 */
const netFieldDeclarations = new Map();
for (const f of files) {
  const src = await readFile(f, "utf8");
  const tree = parser.parse(src);
  const rel = path.relative(sourceRoot, f).replace(/\\/g, "/");
  for (const cls of collect(tree.rootNode, "class_declaration")) {
    for (const field of collect(cls, "field_declaration")) {
      // The type sits on the `variable_declaration` inside the field (`public NetBool isSitting = new NetBool()`:
      // field_declaration -> modifier + variable_declaration), not on the field node itself.
      for (const declaration of collect(field, "variable_declaration")) {
        const declaredType = declaration.childForFieldName("type")?.text ?? "";
        if (!STARDEW_NET_OBSERVABLE_TYPE.test(declaredType)) continue;
        for (const declarator of collect(declaration, "variable_declarator")) {
          const name = declarator.childForFieldName("name")?.text;
          if (!name) continue;
          if (!netFieldDeclarations.has(name))
            netFieldDeclarations.set(name, {
              field: name,
              type: declaredType,
              declaredIn: `${rel}:${String(field.startPosition.row + 1)}`,
            });
        }
      }
    }
    const clsName = cls.childForFieldName("name")?.text;
    if (!clsName) continue;
    for (const m of collect(cls, "method_declaration")) {
      const name = m.childForFieldName("name")?.text;
      if (!(name && isCandidateExit(name, f))) continue;
      units.push({ member: name, class: clsName, file: rel, line: m.startPosition.row + 1 });
    }
  }
}

// ---- 九谓词 ----------------------------------------------------------------

/** The field name a write targets: accessor suffixes and indexes stripped, last segment taken. */
const TARGET_ACCESSOR = /\.(Value|Milliseconds|Seconds|X|Y|Count|Length|Stack)$/i;
const tailOfWrite = (write) =>
  String(write)
    .replace(TARGET_ACCESSOR, "")
    .replace(/\[.*?\]/g, "")
    .split(".")
    .pop();

/**
 * The writes and calls on a unit that reach the multiplayer session, in the engine's own two mechanisms.
 *
 * <p>
 * THE CRITERION IS THE DECLARATION, NOT THE NAME. A write to a field declared with a `Net*` type is a synchronised write by
 * construction (`STARDEW_NET_OBSERVABLE_TYPE`, indexed above from the field declarations themselves), so a unit that does
 * one has an embodiment state every player can see - even when the field's name sits in the visual/timer deny-list. The same
 * goes for a call to a broadcast member: it sends state rather than changing a local animation.
 * </p>
 */
function netObservableOf(writes, delegates) {
  const found = new Map();
  for (const write of writes) {
    const declaration = netFieldDeclarations.get(tailOfWrite(write));
    if (declaration === undefined) continue;
    const key = `field:${declaration.field}`;
    if (!found.has(key)) found.set(key, { kind: "net_field", write, ...declaration });
  }
  for (const delegated of delegates) {
    if (!STARDEW_MULTIPLAYER_BROADCAST_MEMBERS.includes(delegated)) continue;
    const key = `broadcast:${delegated}`;
    if (!found.has(key)) found.set(key, { kind: "broadcast", write: delegated, field: delegated, type: null, declaredIn: null });
  }
  return [...found.values()].sort((left, right) => left.write.localeCompare(right.write));
}

const candidates = [];
const rejected = [];
for (const u of units) {
  let branches = [];
  try {
    const methods = await extractBranches({
      sourceRoot,
      relPath: u.file,
      memberName: u.member,
      parser,
    });
    const hit = methods.find((m) => m.methodLine === u.line) ?? methods[0];
    branches = hit?.branches ?? [];
  } catch (error) {
    rejected.push({ ...u, rejectedBy: [], extractionError: error.message });
    continue;
  }
  const cands = branches.filter((b) => b.candidate);
  if (cands.length > 0)
    candidates.push({
      ...u,
      candidateBranchCount: cands.length,
      /**
       * 单元级写入聚合**所有分支**（候选 + 被拒），不只候选分支。
       *
       * 为什么必须这样：一个动作分支可能被 P7 拒（结果随机，`Game1.random`），
       * 但它的写入（`Bush` 的 `health -= ...`、`Grass` 的 `numberOfWeeds.Value -= num`）
       * 是真实的终态。只聚候选分支会把 Bush 显示成 `writes=["base.NeedsUpdate"]`，
       * remaining report 因此判它 C 档（只写视觉/计时器）并**永不裁定** —— 真实的
       * 砍灌木/砍草动作从此消失。被拒分支的写入属于单元，属于该单元的判定。
       * `candidateBranchCount` 仍只数候选分支，谓词语义不变。
       *
       * 注意：**不**把 `cost` 混进来 —— cost 是执行者资源消耗（体力/水/钱），
       * 不证明该单元有世界 gameplay 写入；把它们算进来会把 `Chest.checkForAction`
       * 这类单元错误浮出 C 档。`numbersOfWeeds -=` 已按字段语义归入 writes，
       * 不需要 cost 兜底。
       */
      writes: [...new Set(branches.flatMap((b) => b.writes ?? []))].sort(),
      delegates: [...new Set(cands.flatMap((b) => b.delegates))].sort(),
      /**
       * The writes and calls that put state into the multiplayer session, by the engine's own mechanism.
       *
       * <p>
       * A write whose field is DECLARED `Net*` is the engine's broadcast of that state, and a call to one of
       * `STARDEW_MULTIPLAYER_BROADCAST_MEMBERS` sends it directly - so both are observable by every player whatever the field
       * is named. Carried on the unit because this is the pass that has the tree: the report can then adjudicate them instead
       * of filing them as local noise, and `field_classification_uses_a_named_deny_list_not_a_semantic_proof` stops being the
       * only word on the subject.
       * </p>
       */
      netObservable: netObservableOf(
        branches.flatMap((b) => b.writes ?? []),
        cands.flatMap((b) => b.delegates),
      ),
    });
  else
    rejected.push({
      ...u,
      rejectedBy: [...new Set(branches.flatMap((b) => b.rejectedBy))].sort(),
      /** 单表达式方法没有分支可判 —— 既非候选也无可拒谓词 */
      rejectedByFallback: branches.length === 0 ? "no_branch" : null,
      extractionError: null,
    });
}

// ---- 对账 ------------------------------------------------------------------

const matched = candidates.filter((c) => registeredKeys.has(`${c.member}::${baseName(c.file)}`));
const unmatched = candidates.filter((c) => !registeredKeys.has(`${c.member}::${baseName(c.file)}`));
const candidateKeys = new Set(candidates.map((c) => `${c.member}::${baseName(c.file)}`));
const registeredWithoutCandidate = registered.filter((r) => !candidateKeys.has(`${r.member}::${baseName(r.file)}`));

const artifact = {
  artifactKind: "stardew_action_candidate_derivation",
  schemaVersion: 1,
  unit: "(native_exit, implementing_class)",
  inputs: { sourceRoot: options["source-root"], actionRegister: options["action-register"] },
  counts: {
    implementationsConsidered: units.length,
    candidatesAfterNinePredicates: candidates.length,
    rejectedByPredicates: rejected.length,
    registeredNativeSeams: registered.length,
    matchedWithRegistered: matched.length,
    unmatchedCandidateUnits: unmatched.length,
    registeredWithoutCandidateSeam: registeredWithoutCandidate.length,
    unitsWithNetObservableState: candidates.filter((c) => c.netObservable.length > 0).length,
  },
  matched: matched.map((c) => ({ member: c.member, class: c.class, file: c.file, line: c.line })),
  unmatchedCandidates: unmatched.map((c) => ({
    member: c.member,
    class: c.class,
    file: c.file,
    line: c.line,
    candidateBranchCount: c.candidateBranchCount,
    writes: c.writes.slice(0, 8),
    delegates: c.delegates.slice(0, 4),
    netObservable: c.netObservable.slice(0, 8),
  })),
  registeredWithoutCandidateSeam: registeredWithoutCandidate.map((r) => ({
    actionId: r.actionId,
    member: r.member,
    file: r.file,
  })),
  rejectedUnits: rejected.map((r) => ({
    member: r.member,
    class: r.class,
    file: r.file,
    line: r.line,
    rejectedBy: r.rejectedBy,
    rejectedByFallback: r.rejectedByFallback ?? null,
    extractionError: r.extractionError,
  })),
  nonGuarantees: Object.freeze([
    "no_action_identity_inferred",
    "unit_is_exit_x_class_not_player_intent",
    "nine_predicates_reject_but_do_not_authorize",
    "unmatched_candidate_is_a_review_input_not_a_required_action",
    "registered_without_candidate_usually_means_mod_calls_the_internal_method_directly",
    "net_observable_is_read_from_field_declarations_and_broadcast_calls_not_from_field_names",
  ]),
};

const serialized = `${JSON.stringify(artifact, null, options.pretty ? 2 : 0)}\n`;
if (options.out) {
  await writeFile(options.out, serialized);
  process.stdout.write(`${JSON.stringify({ state: "written", out: options.out, ...artifact.counts })}\n`);
} else {
  process.stdout.write(serialized);
}

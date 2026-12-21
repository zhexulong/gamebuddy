/**
 * 复杂度棘轮：仓库里每一个源码文件都按扩展名有自己的上限，只有"比记录的基准更大"才失败。
 *
 * 2026-10-03 冻结的五个绝对上限在 HEAD 已被四个文件突破（ModEntry.cs 2926/2800、ModEntry.Fixtures.cs
 * 5083/4500、continuity-semantic-production-store.ts 5178/4400、protocol.ts 5786/4400）。只要上限本身是
 * 判定依据，这四行永远红，"这次改动有没有让文件变大"就没人读得到 - 门禁越红越没人读。所以判定分成两件事，
 * 这是本文件唯一的分工：
 *
 *   - CEILINGS_BY_EXTENSION 是目标：一个文件大到该拆开的界线；
 *   - file-complexity-baseline.json 是判定：已在上限之上的文件被记录在当前行数，只有比记录更大才失败。
 *
 * 被测文件集不再是一张手写清单。旧版把五个文件写进 CEILINGS 并且只读那五个，作者没想到的文件永远不被量：
 * integrations/stardew/farmhandexecutioncontroller*.cs 是 46 个分片、29,080 行，一行都没进过这个门禁。
 * 现在的文件集是 git 自己的回答 - `git ls-files --cached --others --exclude-standard`：已跟踪的文件，
 * 加上还没提交的新文件（旧清单最容易漏掉的正是这个），减去 .gitignore 排除的临时/生成/依赖目录；submodule
 * （vendor/）是别的仓库的源码，git 只给一个 gitlink，不是文件，因此不进样本。
 *
 * 为什么按扩展名分上限，而不是一个数字：`.cs` 的一行是声明加括号，`.ts` 的一行可以是一整条链式调用，
 * 同一个数字要么把 C# 逼到不可能，要么把 TypeScript 放到没人需要拆。每个数字都取自这棵树自己的分布：该扩展名
 * 文件行数的第 99 百分位，向上取整到百位（2026-11-11 实测，逐行注明）。百分位就是"这棵树里 1% 的文件已经在
 * 这条线之上"，所以它把今天的债务原样交出来，而不是发明一个没人达得到的圆整数。样本很小的扩展名（.mts 2 个、
 * .py 12 个文件）百分位就是样本的最大值本身，300 行地板接住它们：任何语言 300 行都还不到必须拆的程度。
 *
 * `.css` 是唯一一个只有一份样本的扩展名（2026-11-17 实测：整个文件集里 1 个样式表，dialogue-web/src/style.css
 * 7432 行；.scss/.less/.sass 各 0 个）。一份样本的百分位就是它自己，拿它当上限（7432 取整到 7500）等于把今天的
 * 数字抄进常量：判定永远绿，读者也看不出那是一笔债。所以这一格用 300 行地板当上限 - 任何样式表 300 行都还不到
 * 必须拆的程度 - 于是 7432 行是「超过上限的已知债务」，记进 file-complexity-baseline.json，只有再变大才失败；
 * 文件瘦回 300 行之内时那条记录必须删掉。这正是本文件的分工：上限说目标，基准说今天。
 *
 * 这一格同时解释了 hotspot reading 的盲区：那个报告的文件集就是本文件的文件集，没有上限的扩展名不进样本，所以
 * 90 天窗口里 185 次提交、15,348 行改动的 dialogue-web/src/style.css 此前连一行都没进过那个报告。
 *
 * 判定与失败码：
 *   file_over_ceiling:<path>:<lines>:<ceiling>          未登记，且超过本扩展名上限
 *   baselined_file_grew:<path>:<lines>:<recorded>       已登记，且比记录的行数更大
 *   stale_file_ceiling_baseline:<path>                  已登记，但文件已删除或已回到上限之内 - 基准只许收紧
 *   record_probably_moved:<from>-><to>                  记录的那条路径没了，而同一个行数出现在没登记的超限文件上 - 记录没失效，
 *                                                      它需要换个路径（按路径记账看不见移动）
 *   expired_file_ceiling_extension:<ext>                上限还在，树里已经没有这种文件
 *   baseline_revision_mismatch:<path>:<recorded>:<at>:<rev> 记录的行数在它自己的 `revision` 里重读不出来
 *   status=blocked baseline_revision_missing:<path>     基准没有 `revision`，任何数字的出处都不存在
 *   status=blocked baseline_revision_unreadable:<rev>   读不到 revision（不是失败，是没量到）
 *   status=blocked file_complexity_population_empty     一个文件都没量到（exit 2，绝不当通过）
 *
 * 一份基准是**某棵树的读数**，`revision` 是那棵树的句柄，所以每个数字必须能在那里重读出来。只比较工作树与记录、
 * 不比较记录与 `revision` 的话，这个句柄什么也没承诺：2026-11-29 实测，`8cc90fca7` 的基准写 `revision:
 * bb9fee71d`，却把十六行记成另一条 lane 的未提交工作树的数字（例如
 * `tools/run-stardew-native-local-player-paired-companion-live-run.mjs` 记为 3259 行，而那个 revision 的 tree
 * 里是 2678 行，包含基准的提交里是 3156 行）。棘轮从此允许那个文件静默长 581 行。所以：判定时重读 revision；
 * `--update` 只记那些「工作树与 HEAD 一致」的行，未提交的行走 `baseline_update_skipped_uncommitted:...` 不记，
 * 它们继续以 `file_over_ceiling` 红着，直到这次改动提交后再单独重新记录。
 *
 * 用法：
 *   node tools/scripts/check-file-complexity-gate.mjs              # 棘轮
 *   node tools/scripts/check-file-complexity-gate.mjs --update     # 单独提交里重新记录基准
 *   node tools/scripts/check-file-complexity-gate.mjs --root <dir> # 门禁自己的 fixture（必须是一个 git 工作树）
 *
 * `reasons`：一条记录可以带自己的算法（`sizes` 里的数字从哪里来：`HEAD 的值 + 本次改动`），写在记录里而不是只写在
 * 提交信息里，因为读这个数字的下一双眼睛看的是文件。`--update` 会保住仍然被记录的那些理由（行消失则理由一起过期），
 * 否则一次重新记录就把“为什么是这个数字”抹掉了，剩下的只是一个没人能审的数字。
 *
 * red-proof: history  `8cc90fca7` 的基准叠回当前门禁 ->
 *                    `baseline_revision_mismatch:tools/run-stardew-native-local-player-paired-companion-live-run.mjs:3259:2678:bb9fee71d`
 *                    等十六行，exit 1；按当前提交重新记录后 exit 0（真树，2026-11-29）
 * red-proof: inject  一个 351 行的 `.py` 新文件（上限 300）进 git 工作树 ->
 *                    `file_over_ceiling:src/wide.py:351:300`、`files examined 9 · over ceiling 1 · baselined 0`，exit 1；
 *                    同一工作树在加这个文件之前打印「复杂度棘轮通过」，exit 0（tools/scripts/check-file-complexity-gate.mjs）
 *            `.css` 取走 file-complexity-baseline.json 里 style.css 那条记录（上限 300，文件 7432 行）->
 *                    `file_over_ceiling:dialogue-web/src/style.css:7432:300`、债务表 `7432 / 300`，exit 1；
 *                    那条记录写回来 -> 该行消失、债务表打印「7432 / 300 ...（已登记）」（真树，2026-11-17）
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runWhenEntry } from "./cli-entry.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 单一文件的物理行数（含尾行）上限，每个扩展名一个，理由见文件头。 */
export const CEILINGS_BY_EXTENSION = new Map([
  [".ts", 4900], // 837 个文件，p99 4828
  [".mjs", 1700], // 1293 个文件，p99 1677
  [".cs", 2000], // 682 个文件，p99 1926
  [".tsx", 2100], // 37 个文件，p99 2080
  [".ps1", 800], // 57 个文件，p99 738
  [".cjs", 900], // 28 个文件，p99 801
  [".py", 300], // 12 个文件，p99 206（地板）
  [".mts", 300], // 2 个文件，p99 33（地板）
  [".css", 300], // 1 个文件，7432 行 - 百分位就是它自己，所以这一格取地板不取百分位（见文件头）
]);

const baselineFor = (root) => join(root, "tools", "scripts", "file-complexity-baseline.json");

/**
 * `revision:path` 的行数，交给 git 自己回答。
 *
 * 基准里的每个数字都声称是「从某棵树读来的」，而 `revision` 就是那棵树的句柄。只比较工作树与记录、不比较记录与
 * `revision` 的话，这个句柄什么也没承诺：2026-11-29 实测，`8cc90fca7` 的基准写 `revision: bb9fee71d`，却把
 * `tools/run-stardew-native-local-player-paired-companion-live-run.mjs` 记成 3259 行 - 那个 revision 的 tree
 * 里它是 2594 行，包含基准的那个提交里它是 3156 行。3259 只可能来自另一条 lane 的未提交工作树，而棘轮从此就
 * 允许这个文件静默长 103 行。数字的出处必须能被重读，否则它只是一个没人能审的数字。
 */
export function committedSizes(root, revision, paths) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`], {
      cwd: root,
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true,
    });
  } catch {
    throw new Error(`baseline_revision_unreadable:${revision}`);
  }
  if (paths.length === 0) return new Map();
  const batch = execFileSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: `${paths.map((path) => `${revision}:${path}`).join("\n")}\n`,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  const sizes = new Map();
  let offset = 0;
  for (const path of paths) {
    const headerEnd = batch.indexOf(0x0a, offset);
    if (headerEnd < 0) throw new Error(`baseline_revision_unreadable:${revision}:${path}`);
    const header = batch.toString("utf8", offset, headerEnd);
    if (header.endsWith(" missing")) {
      sizes.set(path, null);
      offset = headerEnd + 1;
      continue;
    }
    const size = Number(header.split(" ")[2]);
    if (!Number.isFinite(size)) throw new Error(`baseline_revision_unreadable:${revision}:${path}`);
    const start = headerEnd + 1;
    const end = start + size;
    let lines = 1;
    for (let index = start; index < end; index += 1) if (batch[index] === 0x0a) lines += 1;
    sizes.set(path, lines);
    offset = end + 1;
  }
  return sizes;
}

/** The sizes a baseline document already holds, for the rows `--update` may not overwrite. */
export function recordedSizes(baselinePath) {
  try {
    const document = JSON.parse(readFileSync(baselinePath, "utf8"));
    return document !== null && typeof document.sizes === "object" && document.sizes !== null ? document.sizes : {};
  } catch {
    return {};
  }
}

/**
 * 记录与它自己的 `revision` 对不上的那些行。
 *
 * 只判「那棵树里有这个文件」的行：一个在 `revision` 里根本不存在的路径已经是 `stale_file_ceiling_baseline`，
 * 归 stale 管，不在这里重复报一次。
 */
export function revisionDrift({ recorded, atRevision }) {
  const drift = [];
  for (const [file, lines] of Object.entries(recorded)) {
    const at = atRevision.get(file);
    if (at === undefined || at === null) continue;
    if (at !== lines) drift.push({ file, recorded: lines, at });
  }
  return drift.sort(byPath);
}

const valueOf = (argv, name) => {
  const index = argv.indexOf(name);
  return index < 0 ? undefined : argv[index + 1];
};

/** git 回答"这个工作树里哪些文件属于本仓库"：已跟踪 + 未忽略的未跟踪文件。 */
function ownedFiles(root) {
  try {
    return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
      .split("\0")
      .filter((file) => file !== "");
  } catch (error) {
    throw new Error(
      `file_complexity_population_unreadable:${root}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * 被扫描文件的当前行数，外加两笔清点：每个扩展名各贡献了多少个文件，以及树里有文件却没有上限的扩展名
 * （后者每次运行都打印出来 - 新语言出现时，缺失的上限必须是看得见的，而不是悄无声息地不参与判定）。
 */
export function measure(root, { ceilings = CEILINGS_BY_EXTENSION } = {}) {
  const sizes = new Map();
  const extensions = new Map();
  const unmeasured = new Map();
  for (const file of ownedFiles(root)) {
    const extension = extname(file);
    if (!ceilings.has(extension)) {
      unmeasured.set(extension, (unmeasured.get(extension) ?? 0) + 1);
      continue;
    }
    let stat;
    try {
      stat = statSync(join(root, file));
    } catch (error) {
      if (error?.code === "ENOENT") continue; // 已删除但仍在索引里
      throw error;
    }
    if (!stat.isFile()) continue;
    sizes.set(file, readFileSync(join(root, file), "utf8").split("\n").length);
    extensions.set(extension, (extensions.get(extension) ?? 0) + 1);
  }
  return { sizes, extensions, unmeasured };
}

/** 按路径排：一条记录的两端是文件路径，不是文件本身。 */
const byPath = (left, right) => left.file.localeCompare(right.file);
const byMovedFrom = (left, right) => left.from.localeCompare(right.from);

/**
 * 四类判定，每类只报它自己。
 *
 * `recorded` 里的文件以记录值为上限（它已经在上限之上，那正是它被记录的原因），其余文件以本扩展名上限为准；
 * `stale` 是反方向：记录还在，但文件没了或已经回到上限之内，基准必须删掉这一条。
 *
 * `moved` 是 `stale` 里的一种：记录的那条路径消失了，而同一个行数出现在一个没登记的超限文件上。记录本身没失效，它失去了
 * 路径 - 这个仓库经常移动文件（2026-11-18：`tools/audit-totality.mjs` → `gates/meta/audit-totality.mjs`，3252 行），
 * 而按路径记账的基准看不见移动，于是同一笔债会变成两条互不相干的判定。判成「大概是移动」并点名两端，比让人自己拼起来好。
 */
export function verdict({ recorded, sizes, ceilings = CEILINGS_BY_EXTENSION }) {
  const overCeiling = [];
  const grew = [];
  const stale = [];
  for (const [file, lines] of sizes) {
    const ceiling = ceilings.get(extname(file));
    const baseline = recorded[file];
    if (baseline === undefined) {
      if (lines > ceiling) overCeiling.push({ file, lines, ceiling });
    } else if (lines > baseline) {
      grew.push({ file, lines, recorded: baseline, ceiling });
    }
  }
  for (const [file, baseline] of Object.entries(recorded)) {
    const lines = sizes.get(file);
    if (lines === undefined || lines <= ceilings.get(extname(file)))
      stale.push({ file, lines, ceiling: ceilings.get(extname(file)), recorded: baseline });
  }
  const moved = [];
  for (const entry of stale) {
    // 只有「文件没了」才可能是移动：回到上限之内的那条记录，文件还在原处。
    if (entry.lines !== undefined) continue;
    const candidate = overCeiling.find((row) => row.lines === entry.recorded);
    if (candidate === undefined) continue;
    moved.push({ from: entry.file, to: candidate.file, lines: entry.recorded });
  }
  const isMoved = (value) => moved.some((entry) => entry.from === value || entry.to === value);
  return {
    overCeiling: overCeiling.filter((entry) => !isMoved(entry.file)).sort(byPath),
    grew: grew.sort(byPath),
    stale: stale.filter((entry) => !isMoved(entry.file)).sort(byPath),
    moved: moved.sort(byMovedFrom),
  };
}

/** `reasons` 里仍然被记录的那些行，作为要写进基准的字段（没有就什么也不加）。 */
function reasonsOf(reasons, recorded) {
  const kept = Object.fromEntries(Object.entries(reasons).filter(([file]) => file in recorded));
  return Object.keys(kept).length === 0 ? {} : { reasons: kept };
}

/** 记录里一行自己的算法（`reasons`），或 `{}`：旧记录没有它就什么也不用保留。 */
function recordedReasons(path) {
  try {
    const reasons = JSON.parse(readFileSync(path, "utf8")).reasons;
    return reasons !== null && typeof reasons === "object" && !Array.isArray(reasons) ? reasons : {};
  } catch {
    return {};
  }
}

/** 上限还在、树里已经没有这种文件的扩展名。 */
export function expired({ extensions, ceilings = CEILINGS_BY_EXTENSION }) {
  return [...ceilings].filter(([extension]) => !extensions.has(extension)).map(([extension]) => extension);
}

function main(argv) {
  const root = resolve(valueOf(argv, "--root") ?? repositoryRoot);
  const update = argv.includes("--update");
  const { sizes, extensions, unmeasured } = measure(root);

  if (sizes.size === 0) {
    console.error(`status=blocked file_complexity_population_empty:${root}`);
    console.error("  什么也没量到的运行不是通过：样本来自 git ls-files，先确认 root 是一个工作树。");
    return 2;
  }

  if (update) {
    const revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    const overCeiling = [...sizes]
      .filter(([file, lines]) => lines > CEILINGS_BY_EXTENSION.get(extname(file)))
      .sort(([left], [right]) => left.localeCompare(right));
    // 一份基准是某棵树的读数，所以它只能记那棵树里已经有的行数。改了文件还没提交就 `--update`，记录下来的是工作树的
    // 数字加一个不相干的 `revision` - 上面写的那次 3259 事故就是这么来的（十六行全部来自另一条 lane 的未提交工作树，
    // `revision` 是它自己的 HEAD）。未提交的行因此不记：它们在 `file_over_ceiling` 下继续是红的，直到这次改动提交
    // 后再单独重新记录。不直接拒绝整个运行，是因为别条 lane 的 WIP 不该让本 lane 的记录一步也走不了。
    const committed = committedSizes(
      root,
      "HEAD",
      overCeiling.map(([file]) => file),
    );
    const previousSizes = recordedSizes(baselineFor(root));
    const recorded = {};
    const skipped = [];
    for (const [file, lines] of overCeiling) {
      if (committed.get(file) === lines) {
        recorded[file] = lines;
        continue;
      }
      // 一个已经登记的文件，其未提交改动不应把那条已提交的上限抹掉：跳过的是「这次的新读数」，不是这条记录。
      // 实测 2026-11-29：另一条 lane 正在改 `run-stardew-native-local-agent-ab-live.mjs`（工作树 6752，HEAD 6681），
      // 只记 HEAD 一致的行的做法把它那一行删了，于是这个文件从一个有上限的文件变成一个没上限的文件 - 未提交的增长
      // 把闸门抹掉了，方向正好反了。保留已提交的读数，未提交的读数不写。
      if (typeof previousSizes[file] === "number") recorded[file] = previousSizes[file];
      skipped.push({ file, lines, at: committed.get(file), kept: previousSizes[file] });
    }
    const baseline = {
      note: "已在上限之上的文件及其当前行数，记录自提交树。棘轮以它作为比较基准：只有比记录更大才失败；文件回到上限之内或消失时必须删掉对应条目。扩展名上限见 check-file-complexity-gate.mjs 的 CEILINGS_BY_EXTENSION。请在单独提交里重新记录。",
      revision,
      sizes: recorded,
      // 一行自己的算法必须跟着这一行走：`--update` 重写 `sizes`，如果它顺手抹掉 `reasons`，"为什么是这个
      // 数字"就只剩提交信息里的一句，而下次重新记录的人看不到它。仍然被记录的行保留，行消失则理由一起过期。
      ...reasonsOf(recordedReasons(baselineFor(root)), recorded),
    };
    writeFileSync(baselineFor(root), `${JSON.stringify(baseline, null, 2)}\n`);
    for (const entry of skipped)
      process.stderr.write(
        `baseline_update_skipped_uncommitted:${entry.file}:${entry.lines}:${entry.at ?? "absent"}:kept=${entry.kept ?? "none"}\n`,
      );
    process.stdout.write(
      `complexity_ratchet_recorded files=${Object.keys(recorded).length} skipped=${skipped.length} revision=${revision}\n`,
    );
    return 0;
  }

  const baseline = JSON.parse(readFileSync(baselineFor(root), "utf8"));
  const recorded = baseline.sizes;
  const { overCeiling, grew, stale, moved } = verdict({ recorded, sizes });
  // 记录与它自己的 `revision` 对不对得上：这是「数字从哪棵树读的」唯一能被重读的地方。
  if (typeof baseline.revision !== "string" || baseline.revision.trim() === "") {
    console.error(`status=blocked baseline_revision_missing:${baselineFor(root)}`);
    console.error("  没有 revision 的基准不说明任何数字的出处；请在当前提交上重新记录。");
    return 2;
  }
  let drift;
  try {
    drift = revisionDrift({ recorded, atRevision: committedSizes(root, baseline.revision, Object.keys(recorded)) });
  } catch (error) {
    console.error(`status=blocked ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  // 失效的上限只有本仓库自己的树能判：fixture 是仓库的一个样本，它没有 .cs 文件不代表这个仓库不再写 C#。
  const expiredExtensions = root === repositoryRoot ? expired({ extensions }) : [];

  for (const [extension, count] of [...extensions].sort((left, right) => right[1] - left[1]))
    console.log(`${extension} ${count} 个文件 · 上限 ${CEILINGS_BY_EXTENSION.get(extension)} 行`);
  if (unmeasured.size > 0)
    console.log(
      `未设上限（不参与判定）：${[...unmeasured]
        .sort((left, right) => right[1] - left[1])
        .map(([extension, count]) => `${extension === "" ? "(无扩展名)" : extension} ${count}`)
        .join(" · ")}`,
    );

  const debt = [...sizes]
    .filter(([file, lines]) => lines > CEILINGS_BY_EXTENSION.get(extname(file)))
    .sort((left, right) => right[1] - left[1]);
  const [largestFile, largestLines] = [...sizes].sort((left, right) => right[1] - left[1])[0];
  console.log(
    `\nfiles examined ${sizes.size} · over ceiling ${debt.length} · baselined ${Object.keys(recorded).length} · largest ${largestFile} @ ${largestLines}`,
  );
  for (const [file, lines] of debt) {
    const ceiling = CEILINGS_BY_EXTENSION.get(extname(file));
    console.log(`  ${lines} / ${ceiling} ${file}${recorded[file] === undefined ? "" : "（已登记）"}`);
  }

  for (const { file, lines, ceiling } of overCeiling) console.error(`file_over_ceiling:${file}:${lines}:${ceiling}`);
  for (const { file, lines, recorded: baseline } of grew)
    console.error(`baselined_file_grew:${file}:${lines}:${baseline}`);
  for (const { file } of stale) console.error(`stale_file_ceiling_baseline:${file}`);
  for (const { from, to } of moved) console.error(`record_probably_moved:${from}->${to}`);
  for (const extension of expiredExtensions) console.error(`expired_file_ceiling_extension:${extension}`);
  for (const { file, recorded: atRecord, at } of drift)
    console.error(`baseline_revision_mismatch:${file}:${atRecord}:${at}:${baseline.revision}`);
  if (drift.length > 0)
    console.error(
      `  以上 ${drift.length} 条记录与它自己的 revision 对不上：基准是某棵树的读数，数字必须能在那里重读出来。`,
    );

  if (overCeiling.length + grew.length + stale.length + moved.length + expiredExtensions.length + drift.length > 0) {
    console.error(
      "\n复杂度棘轮失败：只允许瘦身。新文件超上限请拆开；已登记文件回到上限之内请删掉该条目；文件移动了请把那条记录换到新路径。",
    );
    return 1;
  }
  console.log("\n复杂度棘轮通过：没有文件超过判定上限，也没有失效的基准条目。");
  return 0;
}

await runWhenEntry(import.meta.url, main);

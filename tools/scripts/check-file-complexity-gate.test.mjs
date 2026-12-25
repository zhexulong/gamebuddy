/**
 * 复杂度棘轮的判定，用植入用例试出来。
 *
 * 这个门禁只有在两件事上都试红过才值得存在：一是"文件本来就大"和"你让它变大"分得清，二是它的样本来自扫描 -
 * 一个基准清单从没听说过的文件也必须被量到。纯判定用例覆盖分类本身，fixture 用例跑真实脚本确认失败码与退出码。
 */
// red-proof: inject  `lines > ceiling` widened to `lines >= ceiling` in verdict -> a file exactly at its
//                    extension's ceiling is reported over it and the suite answers `✖ verdict.2:` (11 pass,
//                    1 fail), exit 1; the unmodified suite answers 13 passing
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanOutputLines } from "../lib/subprocess-output.mjs";
import { CEILINGS_BY_EXTENSION, measure, verdict } from "./check-file-complexity-gate.mjs";

const SCRIPTS_ROOT = dirname(fileURLToPath(import.meta.url));
const GATE = join(SCRIPTS_ROOT, "check-file-complexity-gate.mjs");
const MJS_CEILING = CEILINGS_BY_EXTENSION.get(".mjs");
const TS_CEILING = CEILINGS_BY_EXTENSION.get(".ts");
const CSS_CEILING = CEILINGS_BY_EXTENSION.get(".css");
const BASELINE = ["tools", "scripts", "file-complexity-baseline.json"];

const sizesOf = (entries) => new Map(Object.entries(entries));

test("verdict.1: 基准从没听说过的文件超过本扩展名上限，失败码点名路径、行数和上限", () => {
  const result = verdict({ recorded: {}, sizes: sizesOf({ "src/giant.mjs": 3000 }) });
  assert.deepEqual(result.overCeiling, [{ file: "src/giant.mjs", lines: 3000, ceiling: MJS_CEILING }]);
  assert.deepEqual(result.grew, []);
  assert.deepEqual(result.stale, []);
});

test("verdict.2: 界在扩展名上 - 正好等于上限不算超，多一行才算，且同一行数在 .ts 里不算超", () => {
  const sizes = sizesOf({ "src/exactly.mjs": MJS_CEILING, "src/long.ts": MJS_CEILING });
  assert.deepEqual(verdict({ recorded: {}, sizes }).overCeiling, []);
  assert.ok(MJS_CEILING < TS_CEILING, "两个扩展名的上限必须不同，否则按扩展名分上限没有意义");
  sizes.set("src/exactly.mjs", MJS_CEILING + 1);
  assert.deepEqual(
    verdict({ recorded: {}, sizes }).overCeiling.map((entry) => entry.file),
    ["src/exactly.mjs"],
  );
});

test("verdict.3: 已登记的文件本来就大不算失败 - 只有变大才失败", () => {
  const sizes = sizesOf({ "src/giant.mjs": 3000 });
  assert.deepEqual(verdict({ recorded: { "src/giant.mjs": 3000 }, sizes }).grew, []);
  assert.deepEqual(verdict({ recorded: { "src/giant.mjs": 3000 }, sizes }).overCeiling, []);
});

test("verdict.4: 已登记的文件加一行，失败的就是它，并报出记录值", () => {
  const result = verdict({ recorded: { "src/giant.mjs": 3000 }, sizes: sizesOf({ "src/giant.mjs": 3001 }) });
  assert.deepEqual(result.grew, [{ file: "src/giant.mjs", lines: 3001, recorded: 3000, ceiling: MJS_CEILING }]);
  assert.deepEqual(result.overCeiling, [], "已登记的文件报 grew，不重复报 over_ceiling");
});

test("verdict.5: 已登记的文件回到上限之内是 stale - 基准只许收紧", () => {
  const result = verdict({ recorded: { "src/giant.mjs": 3000 }, sizes: sizesOf({ "src/giant.mjs": MJS_CEILING }) });
  assert.deepEqual(
    result.stale.map((entry) => entry.file),
    ["src/giant.mjs"],
  );
});

test("verdict.6: 已登记的文件消失也是 stale，不是通过", () => {
  const result = verdict({ recorded: { "src/gone.mjs": 3000 }, sizes: sizesOf({ "src/other.ts": 10 }) });
  assert.deepEqual(
    result.stale.map((entry) => entry.file),
    ["src/gone.mjs"],
  );
});

test("verdict.7: 记录的路径消失、同一行数出现在没登记的文件上，是「大概移动」而不是两条无关判定", () => {
  const sizes = sizesOf({ "gates/meta/moved.mjs": 3000 });
  const result = verdict({ recorded: { "tools/moved.mjs": 3000 }, sizes });
  assert.deepEqual(result.moved, [{ from: "tools/moved.mjs", to: "gates/meta/moved.mjs", lines: 3000 }]);
  assert.deepEqual(result.stale, [], "记录没失效，它需要换个路径");
  assert.deepEqual(result.overCeiling, [], "同一笔债不报两次");
  // 行数不同就不是移动：那是「少了一笔债，多了一个新文件」，两条都说。
  const aside = verdict({ recorded: { "tools/moved.mjs": 3000 }, sizes: sizesOf({ "gates/meta/other.mjs": 2900 }) });
  assert.deepEqual(aside.moved, []);
  assert.equal(aside.stale.length, 1);
  assert.equal(aside.overCeiling.length, 1);
});

const writeLines = (path, count) => writeFileSync(path, "// line\n".repeat(count - 1));

const commit = (root) => {
  const identity = ["-c", "user.name=complexity-ratchet", "-c", "user.email=complexity-ratchet@example.invalid"];
  execFileSync("git", [...identity, "add", "-A"], { cwd: root, windowsHide: true, stdio: "ignore" });
  execFileSync("git", [...identity, "commit", "-m", "fixture"], {
    cwd: root,
    windowsHide: true,
    stdio: "ignore",
  });
};

/** 一个 git 工作树：样本由 git 自己回答，所以 fixture 必须是一个仓库。 */
const fixture = ({ files = {}, baseline = {}, reasons = null, revision = "HEAD" } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "gb-complexity-ratchet-"));
  for (const [file, path] of Object.entries({ "src/keep.ts": 10, ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeLines(join(root, file), path);
  }
  mkdirSync(dirname(join(root, ...BASELINE)), { recursive: true });
  writeFileSync(
    join(root, ...BASELINE),
    `${JSON.stringify({ note: "fixture", revision, sizes: baseline, ...(reasons === null ? {} : { reasons }) }, null, 2)}\n`,
  );
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: root, windowsHide: true, stdio: "ignore" });
  commit(root);
  return root;
};

const withFixture = (run, options) => {
  const root = fixture(options);
  try {
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
};

const runGate = (root, ...args) =>
  spawnSync(process.execPath, [GATE, "--root", root, ...args], { encoding: "utf8", windowsHide: true });

test("planted.A: 一个基准从没听说过的 3000 行文件 - 未提交也要被量到，并被点名", () => {
  withFixture((root) => {
    writeLines(join(root, "src", "giant.mjs"), 3000);
    const result = runGate(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(
      result.stdout.includes(`files examined 2 · over ceiling 1 · baselined 0 · largest src/giant.mjs @ 3000`),
      result.stdout,
    );
    assert.ok(result.stderr.includes(`file_over_ceiling:src/giant.mjs:3000:${MJS_CEILING}`), result.stderr);
    process.stdout.write(
      `planted.A: 3000/${MJS_CEILING} unknown to the baseline -> ${cleanOutputLines(result.stderr).find((line) => line.startsWith("file_over_ceiling"))}\n`,
    );
  });
});

test("planted.B: --update 记下它之后通过，再长一行就红在 baselined_file_grew", () => {
  withFixture((root) => {
    writeLines(join(root, "src", "giant.mjs"), 3000);
    assert.equal(runGate(root).status, 1);
    // 一份基准是某棵树的读数：没提交的行不记，而且它仍以 `file_over_ceiling` 红着，不会被静默地“通过了”。
    const premature = runGate(root, "--update");
    assert.equal(premature.status, 0, premature.stdout + premature.stderr);
    assert.match(premature.stderr, /baseline_update_skipped_uncommitted:src\/giant\.mjs:3000:absent/u);
    assert.equal(runGate(root).status, 1, "没提交的行不记，于是它仍然超限且未登记");
    commit(root);
    const updated = runGate(root, "--update");
    assert.equal(updated.status, 0, updated.stdout + updated.stderr);
    assert.match(updated.stdout, /complexity_ratchet_recorded files=1 skipped=0/u);
    commit(root);
    assert.equal(runGate(root).status, 0);
    writeFileSync(join(root, "src", "giant.mjs"), `${readFileSync(join(root, "src", "giant.mjs"), "utf8")}// grows\n`);
    const grown = runGate(root);
    assert.equal(grown.status, 1);
    assert.match(grown.stderr, /baselined_file_grew:src\/giant\.mjs:3001:3000/u);
    process.stdout.write(
      `planted.B: recorded 3000 -> 3001 -> ${cleanOutputLines(grown.stderr).find((line) => line.startsWith("baselined_file_grew"))}\n`,
    );
  });
});

test("planted.H: 重新记录保住仍被记录的那一行的算法，行消失时理由一起过期", () => {
  withFixture(
    (root) => {
      assert.equal(runGate(root).status, 1, "planted 的文件超过上限且没登记");
      assert.equal(runGate(root, "--update").status, 0);
      const written = JSON.parse(readFileSync(join(root, ...BASELINE), "utf8"));
      assert.equal(written.sizes["src/giant.mjs"], 3000, "行数由量到的树写，不是由旧记录写");
      assert.deepEqual(
        written.reasons,
        { "src/giant.mjs": "3000 = 2900 + 100: planted growth" },
        "这一行的算法跟着这一行走，而记录被删掉的那一行不能留下一条没人看的理由",
      );
    },
    {
      files: { "src/giant.mjs": 3000 },
      // `src/gone.mjs` 不存在于树中，所以它的记录（和理由）在重新记录时一起过期。
      baseline: { "src/giant.mjs": 2900, "src/gone.mjs": 3000 },
      reasons: {
        "src/giant.mjs": "3000 = 2900 + 100: planted growth",
        "src/gone.mjs": "3000 = 2900 + 100: the file this fixture does not hold",
      },
    },
  );
});

test("planted.C: 已登记的文件瘦身回到上限之内，基准条目必须删掉（stale，exit 1）", () => {
  withFixture(
    (root) => {
      const result = runGate(root);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /stale_file_ceiling_baseline:src\/giant\.mjs/u);
      assert.equal(runGate(root, "--update").status, 0);
      assert.equal(runGate(root).status, 0, "重新记录后清空该条目");
    },
    { baseline: { "src/giant.mjs": 3000 } },
  );
});

test("planted.D: 一个文件都没量到是 BLOCKED（exit 2），不是通过", () => {
  withFixture((root) => {
    rmSync(join(root, "src"), { recursive: true, force: true });
    writeFileSync(join(root, "notes.md"), "# 没有可量的源码\n");
    const result = runGate(root);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /status=blocked file_complexity_population_empty/u);
    process.stdout.write(`planted.D: 0 examined -> exit 2\n`);
  });
});

test("planted.E: 每个扩展名的贡献与上限都打印出来，未设上限的扩展名也点名", () => {
  withFixture((root) => {
    writeFileSync(join(root, "notes.json"), "{}\n");
    const result = runGate(root);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stdout.includes(`.ts 1 个文件 · 上限 ${TS_CEILING} 行`), result.stdout);
    // 两处：刚写的 notes.json 和 fixture 自己的基准文件。
    assert.match(result.stdout, /未设上限（不参与判定）：\.json 2/u);
  });
});

test("planted.F: 门禁的默认 root 是本仓库，扫描读到真实源码而不是一张清单", () => {
  const repositoryRoot = resolve(SCRIPTS_ROOT, "..", "..");
  const { sizes, extensions } = measure(repositoryRoot);
  assert.ok(sizes.size > 1000, `扫描应读到整个仓库的源码，实际 ${sizes.size} 个文件`);
  for (const [, count] of extensions) assert.ok(count > 0);
  for (const file of sizes.keys())
    assert.ok(CEILINGS_BY_EXTENSION.has(file.slice(file.lastIndexOf("."))), `${file} 的扩展名没有上限`);
  assert.ok(extensions.size >= 5, `上限表里至少五种扩展名应在树里出现，实际 ${[...extensions.keys()].join(",")}`);
});

test("planted.G: 样式表也有上限 - .css 不再落在「未设上限」那一行，超限的文件被点名", () => {
  assert.ok(CSS_CEILING > 0, ".css 必须有上限，否则样式表不进样本也不进 hotspot reading");
  withFixture((root) => {
    writeLines(join(root, "src", "wide.css"), 400);
    const result = runGate(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp(`\\.css 1 个文件 · 上限 ${CSS_CEILING} 行`, "u"));
    assert.ok(result.stderr.includes(`file_over_ceiling:src/wide.css:400:${CSS_CEILING}`), result.stderr);
    process.stdout.write(
      `planted.G: 400/${CSS_CEILING} .css -> ${cleanOutputLines(result.stderr).find((line) => line.startsWith("file_over_ceiling"))}\n`,
    );
  });
});

test("planted.I: 记录的数字与它自己的 revision 对不上就红 - 基准是某棵树的读数", () => {
  withFixture(
    (root) => {
      const drift = runGate(root);
      assert.equal(drift.status, 1, drift.stdout + drift.stderr);
      assert.match(drift.stderr, /baseline_revision_mismatch:src\/giant\.mjs:3000:2999:HEAD/u);
      // 同一棵树、同一个数字：绿。
      const baseline = JSON.parse(readFileSync(join(root, ...BASELINE), "utf8"));
      writeFileSync(
        join(root, ...BASELINE),
        `${JSON.stringify({ ...baseline, sizes: { "src/giant.mjs": 2999 } }, null, 2)}\n`,
      );
      const agreed = runGate(root);
      assert.equal(agreed.status, 0, agreed.stdout + agreed.stderr);
      process.stdout.write(
        `planted.I: recorded 3000 vs tree 2999 -> ${cleanOutputLines(drift.stderr).find((line) => line.startsWith("baseline_revision_mismatch"))}\n`,
      );
    },
    { files: { "src/giant.mjs": 2999 }, baseline: { "src/giant.mjs": 3000 } },
  );
});

test("planted.J: 读不到的 revision 是 blocked，不是通过也不是失败", () => {
  withFixture(
    (root) => {
      const result = runGate(root);
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /status=blocked baseline_revision_unreadable:0000000/u);
    },
    { files: { "src/giant.mjs": 3000 }, baseline: { "src/giant.mjs": 3000 }, revision: "0000000" },
  );
});

test("planted.K: 只记录已提交的读数，但已登记的文件不因未提交增长而丢掉自己那条上限", () => {
  // 两条规则在同一次 `--update` 里：一个新超限的、未提交的文件不记（否则基准会把另一条 lane 的 WIP 当成读数）；
  // 一个**已经登记**的文件，其未提交改动也不能把那条已提交的上限删掉 - 那是把闸门自己抹了，方向正好反了。
  withFixture((root) => {
    writeLines(join(root, "src", "giant.mjs"), 3000);
    commit(root);
    assert.equal(runGate(root, "--update").status, 0);
    commit(root);
    assert.equal(runGate(root).status, 0);
    // 已登记，然后在工作树里再长 2 行但**不提交**。
    const path = join(root, "src", "giant.mjs");
    writeFileSync(path, `${readFileSync(path, "utf8")}// grows\n// grows again\n`);
    const grown = runGate(root);
    assert.equal(grown.status, 1);
    assert.match(grown.stderr, /baselined_file_grew:src\/giant\.mjs:3002:3000/u);
    const updated = runGate(root, "--update");
    assert.equal(updated.status, 0, updated.stdout + updated.stderr);
    assert.match(updated.stderr, /baseline_update_skipped_uncommitted:src\/giant\.mjs:3002:3000:kept=3000/u);
    const baseline = JSON.parse(readFileSync(join(root, ...BASELINE), "utf8"));
    assert.equal(baseline.sizes["src/giant.mjs"], 3000, "已提交的上限必须留在基准里");
    // 而未提交的增长仍旧红着：记录没有把它吸收掉。
    assert.equal(runGate(root).status, 1);
    process.stdout.write("planted.K: uncommitted growth keeps the committed ceiling and stays red\n");
  });
});

/** The jobs in a workflow file whose steps run this gate, derived from the workflow text itself. */
function jobsRunningComplexityGate(workflowText) {
  const jobs = new Map();
  let current = null;
  for (const line of workflowText.split(/\r?\n/u)) {
    const header = /^  ([A-Za-z0-9_-]+):\s*$/u.exec(line);
    if (header !== null) {
      current = header[1];
      jobs.set(current, []);
      continue;
    }
    if (/^\S/u.test(line)) current = null;
    else if (current !== null) jobs.get(current).push(line);
  }
  const commands =
    /(?:^|\s)(?:pnpm\s+(?:run\s+)?check:complexity-gate|node\s+tools\/scripts\/check-file-complexity-gate\.mjs)(?:\s|$)/u;
  return [...jobs].filter(([, lines]) => lines.some((line) => commands.test(line))).map(([name]) => name);
}

/** Why a job running this gate cannot read its baseline `revision` from its checkout, or `[]` when it can. */
function checkoutHistoryFindings(workflowText, jobName) {
  const lines = workflowText.split(/\r?\n/u);
  const byJob = new Map();
  let current = null;
  for (const line of lines) {
    const header = /^  ([A-Za-z0-9_-]+):\s*$/u.exec(line);
    if (header !== null) {
      current = header[1];
      byJob.set(current, []);
      continue;
    }
    if (/^\S/u.test(line)) current = null;
    else if (current !== null) byJob.get(current).push(line);
  }
  const jobLines = byJob.get(jobName) ?? [];
  const findings = [];
  let checkouts = 0;
  for (let index = 0; index < jobLines.length; index += 1) {
    if (!/uses:\s*actions\/checkout@/u.test(jobLines[index])) continue;
    checkouts += 1;
    const indent = jobLines[index].length - jobLines[index].trimStart().length;
    let fetchDepth = null;
    for (let next = index + 1; next < jobLines.length; next += 1) {
      const line = jobLines[next];
      if (line.trim() === "") continue;
      const lineIndent = line.length - line.trimStart().length;
      if (lineIndent <= indent && /^\s*-\s/u.test(line)) break;
      const depth = /^\s*fetch-depth:\s*(\S+)/u.exec(line);
      if (depth !== null) fetchDepth = depth[1];
    }
    if (fetchDepth !== "0")
      findings.push(
        `job ${jobName} checks out actions/checkout with fetch-depth: ${fetchDepth ?? "default (1)"}, so the baseline revision is unreadable`,
      );
  }
  if (checkouts === 0) findings.push(`job ${jobName} runs the complexity gate without an actions/checkout step`);
  return findings;
}

test("planted.L: the workflow job that runs this gate checks out the baseline revision's history", () => {
  const workflow = readFileSync(join(SCRIPTS_ROOT, "..", "..", ".github", "workflows", "ci.yml"), "utf8");
  const jobs = jobsRunningComplexityGate(workflow);
  assert.ok(
    jobs.length > 0,
    "no workflow job runs the complexity gate, so the baseline revision is never re-read in CI",
  );
  for (const job of jobs) {
    const findings = checkoutHistoryFindings(workflow, job);
    assert.deepEqual(findings, [], `the baseline revision cannot be read in CI:\n${findings.join("\n")}`);
  }
  const shallow = [
    "jobs:",
    "  host:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          submodules: recursive",
    "      - run: pnpm check:complexity-gate",
  ].join("\n");
  assert.deepEqual(jobsRunningComplexityGate(shallow), ["host"]);
  assert.match(
    checkoutHistoryFindings(shallow, "host").join("\n"),
    /fetch-depth: default \(1\).*baseline revision is unreadable/u,
    "a shallow checkout must be refused by the same rule",
  );
  const deep = shallow.replace("submodules: recursive", "submodules: recursive\n          fetch-depth: 0");
  assert.deepEqual(checkoutHistoryFindings(deep, "host"), []);
});

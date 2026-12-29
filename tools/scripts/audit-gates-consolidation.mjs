/**
 * Live gate consolidation and retirement audit, derived from `gates/registry.mjs`,
 * the filesystem, `package.json` and the CI coverage derivation. No second ledger.
 *
 * Usage:
 *   node tools/scripts/audit-gates-consolidation.mjs            # markdown summary
 *   node tools/scripts/audit-gates-consolidation.mjs --json     # machine report
 *   node tools/scripts/audit-gates-consolidation.mjs --root DIR
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { EXEMPTIONS, UNSCANNED_GATES } from "../../gates/meta/prelive-register-tables.mjs";
import { deriveCiCoverage, stripYamlComments } from "../../gates/meta/check-ci-coverage.mjs";
import { GATE_DOMAINS, gateFiles, isGateName, readDeclarations } from "../../gates/registry.mjs";
import { deriveGatePopulation } from "../lib/gate-population.mjs";
import { PRELUDE_RUNGS } from "../prelive-rungs.mjs";
import { runWhenEntry } from "./cli-entry.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OWNER_BY_DOMAIN = Object.freeze({
  product: "Product + Experience Owner",
  data: "Data + Evidence Owner",
  arch: "Architecture Owner",
  stardew: "Stardew Runtime Owner",
  meta: "Release-Engineering + Host Runtime Owner",
});
const FALSIFIER = /\.(?:test|mutation)\.mjs$/u;
const BASELINE_FILE = /(?:gate|source-reading).*baseline\.json$/iu;

const normalize = (path) => String(path).replaceAll("\\", "/").replace(/^\.\//u, "");

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function readScripts(root) {
  return readJson(join(root, "package.json"), { scripts: {} }).scripts ?? {};
}

function readWorkflowText(root) {
  const directory = join(root, ".github", "workflows");
  if (!existsSync(directory)) return "";
  return readdirSync(directory)
    .filter((name) => name.endsWith(".yml"))
    .sort()
    .map((name) => readFileSync(join(directory, name), "utf8"))
    .join("\n");
}

function walkMjs(root, relativeDirectory, collected = []) {
  const directory = join(root, relativeDirectory);
  if (!existsSync(directory)) return collected;
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    const path = `${relativeDirectory}/${entry.name}`;
    if (entry.isDirectory()) walkMjs(root, path, collected);
    else if (entry.isFile() && entry.name.endsWith(".mjs")) collected.push(path);
  }
  return collected;
}

function collectStrings(value, values) {
  if (typeof value === "string") values.add(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, values);
  else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      values.add(key);
      collectStrings(item, values);
    }
  }
}

function baselineDocuments(root) {
  const documents = [];
  const errors = [];
  for (const directory of ["tools", "tools/scripts"]) {
    const absolute = join(root, directory);
    if (!existsSync(absolute)) continue;
    for (const entry of readdirSync(absolute, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      if (!entry.isFile() || !BASELINE_FILE.test(entry.name)) continue;
      const file = `${directory}/${entry.name}`;
      try {
        const values = new Set();
        collectStrings(JSON.parse(readFileSync(join(root, file), "utf8")), values);
        documents.push({ file, values });
      } catch (error) {
        errors.push({ file, detail: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return { documents, errors };
}

function baselinedBy(path, documents, exemptions, unscannedGates) {
  const sources = [];
  for (const document of documents) {
    if ([...document.values].some((value) => value === path || value.startsWith(`${path}::`)))
      sources.push(document.file);
  }
  if (exemptions.some((entry) => entry.path === path)) sources.push("prelive:EXEMPTIONS");
  if (unscannedGates.some((entry) => entry.path === path)) sources.push("prelive:UNSCANNED_GATES");
  return sources;
}

function reasonClass(reason) {
  return typeof reason === "string" ? (reason.split(":")[0] ?? "").trim() : "";
}

/** The arguments a package script passes after its gate entry file: distinct modes of one gate are not duplicate scripts. */
function invocationMode(command, file) {
  const normalized = String(command).replaceAll("\\", "/").replace(/\s+/gu, " ").trim();
  const at = normalized.indexOf(file);
  return at < 0 ? normalized : normalized.slice(at + file.length).trim();
}

export async function auditGatesConsolidation({
  root = REPOSITORY_ROOT,
  scripts = readScripts(root),
  workflowText = readWorkflowText(root),
  preludeRungs = PRELUDE_RUNGS,
  exemptions = EXEMPTIONS,
  unscannedGates = UNSCANNED_GATES,
  baseline = baselineDocuments(root),
} = {}) {
  const files = gateFiles({ root });
  if (files.length === 0) {
    return {
      audit: "gates_consolidation/v1",
      status: "blocked",
      findings: [{ code: "gate_population_empty", detail: "no registered gate file under the authority directories" }],
      population: 0,
      examined: 0,
    };
  }

  const declarations = await readDeclarations({ root, files });
  const declaredByPath = new Map(declarations.declared.map((gate) => [gate.path, gate]));
  const coverage = deriveCiCoverage({ scripts, workflowText });
  const workflowSet = new Set(coverage.workflow);
  const derivedSet = new Set(coverage.derived);
  const registeredByScript = new Map(coverage.register.map((entry) => [entry.script, entry]));
  const gateScripts = new Set(coverage.gateScripts);
  const strippedWorkflow = stripYamlComments(workflowText);
  const workflowTokens = new Set(strippedWorkflow.split(/[^A-Za-z0-9_.@:/-]+/u).filter((token) => token.length > 0));
  const preludeByPath = new Map();
  for (const rung of preludeRungs) for (const gate of rung.gates) preludeByPath.set(gate, rung.id);
  const exemptionByPath = new Map(exemptions.map((entry) => [entry.path, entry]));

  const population = deriveGatePopulation({ root });
  const scriptsByFile = new Map();
  const filesByScript = new Map();
  const commandByScript = new Map(population.scripts.map((script) => [script.id, script.command]));
  for (const script of population.scripts) {
    if (!gateScripts.has(script.id)) continue;
    for (const entryFile of script.entryFiles) {
      const file = normalize(entryFile);
      if (!filesByScript.has(script.id)) filesByScript.set(script.id, []);
      filesByScript.get(script.id).push(file);
      if (!scriptsByFile.has(file)) scriptsByFile.set(file, []);
      scriptsByFile.get(file).push(script.id);
    }
  }
  for (const list of scriptsByFile.values()) list.sort();
  for (const list of filesByScript.values()) list.sort();

  const registeredSet = new Set(files);
  const unregisteredFiles = walkMjs(root, "gates").filter((path) => !registeredSet.has(path));
  const unregisteredGateScripts = unregisteredFiles.filter((path) => !FALSIFIER.test(path) && isGateName(path));
  const supportModules = unregisteredFiles.filter((path) => !FALSIFIER.test(path) && !isGateName(path));
  const gateScriptRecords = unregisteredGateScripts.map((path) => {
    const sources = baselinedBy(path, baseline.documents, exemptions, unscannedGates);
    return { path, baselinedBy: sources, unbaselined: sources.length === 0 };
  });
  const unbaselinedUnregisteredScripts = gateScriptRecords
    .filter((entry) => entry.unbaselined)
    .map((entry) => entry.path);

  const findings = [];
  for (const finding of declarations.findings) findings.push({ ...finding, source: "registry" });
  for (const path of unbaselinedUnregisteredScripts)
    findings.push({
      code: "unbaselined_unregistered_gate_script",
      path,
      detail:
        "gate-shaped .mjs under gates/ is absent from gates/registry.mjs and from every live gate baseline or prelive register table",
    });

  const gates = [];
  for (const file of files) {
    const declaration = declaredByPath.get(file);
    const pathScripts = scriptsByFile.get(file) ?? [];
    const channels = [];
    for (const script of pathScripts) {
      if (workflowSet.has(script)) channels.push(`workflow:${script}`);
      else if (derivedSet.has(script)) channels.push(`gates_job:${script}`);
      else if (registeredByScript.has(script))
        channels.push(`registered:${registeredByScript.get(script).reason}:${script}`);
      else channels.push(`unclassified:${script}`);
    }
    const directWorkflow = strippedWorkflow.includes(file);
    if (directWorkflow) channels.push("workflow_direct");
    const reasons = [
      ...new Set(
        channels.filter((channel) => channel.startsWith("registered:")).map((channel) => channel.split(":")[1]),
      ),
    ].sort();
    const ciCoverage = channels.some((channel) => channel.startsWith("workflow:") || channel === "workflow_direct")
      ? "workflow"
      : channels.some((channel) => channel.startsWith("gates_job:"))
        ? "gates_job"
        : reasons.length > 0
          ? `registered:${reasons.join("+")}`
          : "uncovered";
    const preludeRung = preludeByPath.get(file) ?? null;
    const exemption = exemptionByPath.get(file) ?? null;
    const explicitWorkflowScripts = pathScripts.filter((script) => workflowTokens.has(script));
    const sharedScripts = pathScripts.filter((script) => (filesByScript.get(script)?.length ?? 0) > 1);
    const evidence = [];
    let disposition = "keep";

    if (declaration === undefined) {
      disposition = "retire_candidate";
      evidence.push("gate_declaration_missing_or_invalid");
    } else if (ciCoverage === "uncovered" && preludeRung === null && exemption === null && pathScripts.length === 0) {
      disposition = "retire_candidate";
      evidence.push("no_runner: no CI coverage, no prelive rung and no exemption");
    } else if (exemption !== null && (exemption.runsIn === "on-demand" || reasonClass(exemption.reason) === "unrun")) {
      disposition = "retire_candidate";
      evidence.push(`prelive_no_scheduled_home:${exemption.runsIn ?? "missing"}`);
    } else if (channels.some((channel) => channel.startsWith("registered:debt:"))) {
      disposition = "retire_candidate";
      evidence.push(
        `ci_registered_debt:${channels.filter((channel) => channel.startsWith("registered:debt:")).join(",")}`,
      );
    } else if (pathScripts.length > 1) {
      const modes = pathScripts.map((script) => invocationMode(commandByScript.get(script) ?? "", file));
      if (new Set(modes).size === 1) {
        disposition = "merge_candidate";
        evidence.push(`multiple_package_scripts:${pathScripts.join(",")}`);
      }
    } else if (directWorkflow && explicitWorkflowScripts.length > 0) {
      disposition = "merge_candidate";
      evidence.push(`duplicate_ci_channels:${explicitWorkflowScripts.join(",")};workflow_direct`);
    } else if (sharedScripts.length > 0) {
      disposition = "merge_candidate";
      evidence.push(
        `shared_package_script:${sharedScripts
          .map(
            (script) => `${script}->${(filesByScript.get(script) ?? []).filter((other) => other !== file).join(",")}`,
          )
          .join(";")}`,
      );
    }

    gates.push({
      path: file,
      id: declaration?.id ?? null,
      domain: declaration?.domain ?? null,
      tier: declaration?.tier ?? null,
      kind: declaration?.kind ?? null,
      owner:
        declaration === undefined
          ? "unassigned"
          : (OWNER_BY_DOMAIN[declaration.domain] ?? `unassigned:${declaration.domain}`),
      ciCoverage,
      ciChannels: channels,
      packageScripts: pathScripts,
      preludeRung,
      preliveExemption:
        exemption === null ? null : { runsIn: exemption.runsIn, reasonClass: reasonClass(exemption.reason) },
      disposition,
      evidence,
    });
  }
  gates.sort((left, right) => left.path.localeCompare(right.path));

  const dispositionCounts = { keep: 0, merge_candidate: 0, retire_candidate: 0 };
  const coverageCounts = {};
  const ownerCounts = {};
  for (const gate of gates) {
    dispositionCounts[gate.disposition] += 1;
    const coverageKey = gate.ciCoverage.startsWith("registered:") ? "registered" : gate.ciCoverage;
    coverageCounts[coverageKey] = (coverageCounts[coverageKey] ?? 0) + 1;
    ownerCounts[gate.owner] = (ownerCounts[gate.owner] ?? 0) + 1;
  }

  const unregisteredExamined = unregisteredFiles.length;
  return {
    audit: "gates_consolidation/v1",
    status: findings.length === 0 ? "passed" : "failed",
    population: files.length,
    examined: {
      gateFiles: files.length,
      registeredGates: declarations.declared.length,
      undeclaredGates: declarations.undeclared.length,
      unregisteredGateDirectoryFiles: unregisteredExamined,
      unregisteredFalsifiers: unregisteredExamined - supportModules.length - gateScriptRecords.length,
      unregisteredSupportModules: supportModules.length,
      unregisteredGateScripts: gateScriptRecords.length,
      unbaselinedUnregisteredScripts: unbaselinedUnregisteredScripts.length,
      ciGateScripts: coverage.gateScripts.length,
    },
    counts: {
      disposition: dispositionCounts,
      ciCoverage: {
        workflow: coverageCounts.workflow ?? 0,
        gates_job: coverageCounts.gates_job ?? 0,
        registered: coverageCounts.registered ?? 0,
        uncovered: coverageCounts.uncovered ?? 0,
      },
      owners: ownerCounts,
    },
    zeroes: {
      unbaselinedUnregisteredScripts:
        unbaselinedUnregisteredScripts.length === 0
          ? `genuine_zero: examined ${unregisteredExamined} unregistered .mjs file(s) under gates/ (${supportModules.length} support module(s) + ${unregisteredExamined - supportModules.length - gateScriptRecords.length} falsifier(s) + ${gateScriptRecords.length} gate-shaped script(s), all baselined or none present)`
          : `defect: ${unbaselinedUnregisteredScripts.length} unbaselined unregistered gate-shaped script(s)`,
    },
    gates,
    candidates: {
      merge: gates.filter((gate) => gate.disposition === "merge_candidate").map((gate) => gate.path),
      retire: gates.filter((gate) => gate.disposition === "retire_candidate").map((gate) => gate.path),
    },
    unregistered: {
      examined: unregisteredExamined,
      supportModules,
      gateScripts: gateScriptRecords,
      unbaselinedGateScripts: unbaselinedUnregisteredScripts,
    },
    findings,
    registryFindings: declarations.findings,
    ciCoverageProblems: coverage.problems,
    baselineReadErrors: baseline.errors,
    domains: GATE_DOMAINS,
    allowEmpty:
      unbaselinedUnregisteredScripts.length === 0
        ? "every gate-shaped .mjs under gates/ is either a registered gate, a sibling falsifier, a support module, or named in a live baseline"
        : undefined,
  };
}

export function renderMarkdown(report) {
  const lines = [];
  if (report.status === "blocked") {
    lines.push("# Gate Consolidation Audit");
    lines.push(`blocked: ${report.findings[0]?.detail ?? "empty population"}`);
    return lines.join("\n");
  }
  lines.push("# Gate Consolidation & Retirement Audit");
  lines.push(
    `gates examined ${report.examined.gateFiles} · registered ${report.examined.registeredGates} · undeclared ${report.examined.undeclaredGates} · unregistered gate-directory .mjs ${report.examined.unregisteredGateDirectoryFiles} (falsifiers ${report.examined.unregisteredFalsifiers}, support modules ${report.examined.unregisteredSupportModules}, gate-shaped scripts ${report.examined.unregisteredGateScripts}) · unbaselined unregistered scripts ${report.examined.unbaselinedUnregisteredScripts}`,
  );
  lines.push(
    `disposition: keep ${report.counts.disposition.keep} · merge_candidate ${report.counts.disposition.merge_candidate} · retire_candidate ${report.counts.disposition.retire_candidate}`,
  );
  lines.push(
    `ci coverage: workflow ${report.counts.ciCoverage.workflow} · gates_job ${report.counts.ciCoverage.gates_job} · registered ${report.counts.ciCoverage.registered} · uncovered ${report.counts.ciCoverage.uncovered} · ci gate scripts ${report.examined.ciGateScripts}`,
  );
  lines.push(
    `owners: ${Object.entries(report.counts.owners)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([owner, count]) => `${owner} ${count}`)
      .join(" · ")}`,
  );

  const candidateRows = (disposition) => {
    const rows = report.gates.filter((gate) => gate.disposition === disposition);
    lines.push(`## ${disposition} (${rows.length})`);
    if (rows.length === 0) {
      lines.push("none — measured over the full registered population.");
      return;
    }
    lines.push("| gate | owner | CI coverage | evidence |");
    lines.push("| :--- | :--- | :--- | :--- |");
    for (const gate of rows)
      lines.push(`| \`${gate.path}\` | ${gate.owner} | ${gate.ciCoverage} | ${gate.evidence.join("; ")} |`);
  };
  candidateRows("merge_candidate");
  candidateRows("retire_candidate");

  lines.push("## unbaselined unregistered scripts");
  lines.push(report.zeroes.unbaselinedUnregisteredScripts);
  if (report.unregistered.gateScripts.length > 0) {
    lines.push("");
    lines.push("| script | baselined by |");
    lines.push("| :--- | :--- |");
    for (const entry of report.unregistered.gateScripts)
      lines.push(
        `| \`${entry.path}\` | ${entry.baselinedBy.length === 0 ? "(unbaselined)" : entry.baselinedBy.join(", ")} |`,
      );
  }
  if (report.unregistered.supportModules.length > 0) {
    lines.push("");
    lines.push(
      `support modules under gates/: ${report.unregistered.supportModules.map((path) => `\`${path}\``).join(", ")}`,
    );
  }
  if (report.findings.length > 0) {
    lines.push("## findings");
    for (const finding of report.findings)
      lines.push(`- \`${finding.code}\` ${finding.path ?? finding.id ?? ""}: ${finding.detail ?? ""}`);
  }
  lines.push("");
  lines.push(
    `keep summary: ${report.counts.disposition.keep} gate(s) classified keep across ${Object.keys(report.counts.owners).length} owner group(s); full classification in --json.`,
  );
  return lines.join("\n");
}

async function main(argv) {
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 ? resolve(argv[rootIndex + 1] ?? "") : REPOSITORY_ROOT;
  const report = await auditGatesConsolidation({ root });
  if (argv.includes("--json")) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(`${renderMarkdown(report)}\n`);
  return report.status === "blocked" ? 2 : report.status === "failed" ? 1 : 0;
}

await runWhenEntry(import.meta.url, main);

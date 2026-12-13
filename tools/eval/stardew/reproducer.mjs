import { argumentCheck } from "./argument-check.mjs";
import { TOOL_ARGUMENTS_REJECTED_BY_SCHEMA } from "../../lib/host-tool-friction.mjs";

function scrub(value, schema, depth = 0) {
  if (depth > 6) return null;
  if (typeof value === "string") return value.length ? "redacted" : "";
  if (Array.isArray(value)) return value.slice(0, 16).map((item) => scrub(item, schema?.items, depth + 1));
  if (!value || typeof value !== "object") return typeof value === "number" ? Math.sign(value) : value;
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 20)
      .map(([key, item]) => {
        const field = Object.hasOwn(schema?.properties ?? {}, key) ? schema.properties[key] : null;
        return [field ? key : "extra", scrub(item, field, depth + 1)];
      }),
  );
}

async function emptyReadWitness(surface, { action, args, reasonCode, evidence }) {
  const match = /^plan_script_empty_no_builder_call:rows=([a-zA-Z]+Targets):0$/.exec(reasonCode);
  if (!match || evidence !== "snapshotReads=" + match[1] + "[0]") return { status: "missing_snapshot" };
  const field = match[1];
  const script = "for (const row of snapshot." + field + ") {}";
  const reduced = { intent: "replay", script };
  const start = performance.now();
  for (const input of [{ intent: "replay", script: args.script }, reduced]) {
    const { details } = await surface.executeTool(action, input);
    if (details.reasonCode !== reasonCode) return { status: "not_reproduced" };
  }
  const elapsedMs = Math.ceil(performance.now() - start);
  return {
    status: "reproduced",
    action,
    args: reduced,
    reasonCode,
    snapshot: { [field]: [] },
    elapsedMs,
    withinSecond: elapsedMs <= 1000,
  };
}

async function syntheticWitness(surface, action, args, reasonCode) {
  const absent =
    reasonCode === "plan_script_threw:TypeError" &&
    /\bsnapshot\.(cropTargets|waterTargets|weedTargets|grassTargets|rockSourceTargets|debrisTargets)\s*\[0\]\.(x|y|watered|targetId)\b/.exec(
      args.script,
    );
  const argument = /^plan_script_unknown_argument:([a-z_]+)\.([a-zA-Z]+):allowed:/.exec(reasonCode);
  if (!absent && !argument) return null;
  const script = absent
    ? "snapshot." + absent[1] + "[0]." + absent[2] + ";"
    : "builder." + argument[1] + "({" + argument[2] + ":1});";
  const reduced = { intent: "replay", script };
  const original = await surface.executeTool(action, { intent: "replay", script: args.script });
  if (original.details.reasonCode !== reasonCode) return null;
  const verified = await surface.executeTool(action, reduced);
  if (verified.details.reasonCode !== reasonCode) return null;
  return { status: "synthetic", action, args: reduced, reasonCode, snapshot: absent ? { [absent[1]]: [] } : {} };
}

export async function makeReproducer(surface, { action, args, reasonCode, evidence }) {
  const tool = surface.tools.find((t) => t.name === action);
  if (!tool || !args) return { status: "not_mounted" };
  if (reasonCode === TOOL_ARGUMENTS_REJECTED_BY_SCHEMA) {
    const diagnose = argumentCheck([tool]);
    const diagnostic = diagnose(action, args);
    const cleaned = scrub(args, tool.parameters);
    if (!diagnostic || diagnose(action, cleaned) !== diagnostic) return { status: "not_reproduced" };
    for (const key of Object.keys(cleaned ?? {})) {
      const reduced = { ...cleaned };
      delete reduced[key];
      if (diagnose(action, reduced) === diagnostic) delete cleaned[key];
    }
    return {
      status: "schema_mismatch",
      diagnostic,
      validator: "ajv_surface_not_pi",
      action,
      args: cleaned,
      reasonCode,
    };
  }
  if (action !== "stardew_plan_work" || !/^plan_script_[a-z_]+(?:$|:)/.test(reasonCode))
    return { status: "unsupported" };
  const script = args.script;
  if (typeof script !== "string" || script.length > 8192 || !script.trim()) return { status: "invalid_script" };
  if (reasonCode.startsWith("plan_script_empty_no_builder_call:rows="))
    return emptyReadWitness(surface, { action, args, reasonCode, evidence });
  const synthetic = await syntheticWitness(surface, action, args, reasonCode);
  if (synthetic) return synthetic;
  if (/\bsnapshot\b/.test(script)) return { status: "missing_snapshot" };
  if (reasonCode.includes(":")) return { status: "redaction_required" };
  if (!/^[\w\s;=()+.,{}:<>!-]+$/.test(script) || /--|\+\+/.test(script)) return { status: "redaction_required" };
  const names = new Map();
  const safe = script.replace(/[a-zA-Z_]\w*|\d+/g, (word) =>
    ["const", "let", "var", "true", "false", "if", "else", "return", "null", "undefined", "builder"].includes(word)
      ? word
      : /^\d/.test(word)
        ? "1"
        : (names.get(word) ?? names.set(word, "v" + names.size).get(word)),
  );
  const start = performance.now();
  const input = (script) => ({ intent: "replay", script });
  const matches = async (s) =>
    s.trim() !== "" && (await surface.executeTool(action, input(s))).details.reasonCode === reasonCode;
  if (!(await matches(script)) || !(await matches(safe))) return { status: "not_reproduced" };
  const pieces = safe.split(/(?<=;|\n)/);
  for (let i = pieces.length - 1; i >= 0 && performance.now() - start < 1000; i--) {
    const candidate = pieces.toSpliced(i, 1).join("");
    if (await matches(candidate)) pieces.splice(i, 1);
  }
  const elapsedMs = Math.ceil(performance.now() - start);
  return {
    status: "reproduced",
    action,
    args: input(pieces.join("")),
    reasonCode,
    elapsedMs,
    withinSecond: elapsedMs <= 1000,
  };
}

import { writeFileSync } from "node:fs";
import { summarizeHostToolFriction } from "../../lib/host-tool-friction.mjs";
import { buildBlindEvalToolSurface } from "./host-tool-blind-eval.mjs";

export async function exportReproducers({ head, rows, sessionFiles, exportPath }) {
  const wanted = new Set(
    rows
      .filter(
        (row) =>
          ["new", "grown"].includes(row.verdict) &&
          (row.code.startsWith("plan_script_") || row.code === TOOL_ARGUMENTS_REJECTED_BY_SCHEMA),
      )
      .map((row) => row.code),
  );
  const records = [];
  const counts = {};
  let surface;
  for (const { root } of head)
    for (const file of sessionFiles(root)) {
      const reading = summarizeHostToolFriction(file);
      for (const event of reading.events ?? []) {
        if (!wanted.has(event.reasonCode)) continue;
        surface ??= await buildBlindEvalToolSurface({ scenario: { rectangleRows: [] } });
        const record = await makeReproducer(surface, event);
        counts[record.status] = (counts[record.status] ?? 0) + 1;
        if (record.args) records.push(record);
      }
    }
  const summary = { families: wanted.size, exported: records.length, counts };
  writeFileSync(exportPath, JSON.stringify({ ...summary, records }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return summary;
}

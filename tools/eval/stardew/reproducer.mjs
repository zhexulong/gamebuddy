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

function collectionInput(reasonCode, evidence) {
  const entries = reasonCode.slice(reasonCode.indexOf("rows=") + 5).split(",");
  if (entries.length > 8) return null;
  const snapshot = {};
  const names = [];
  for (const entry of entries) {
    const match = /^([a-zA-Z]{1,32}Targets):(\d{1,2})$/.exec(entry);
    if (!match || Object.hasOwn(snapshot, match[1])) return null;
    const name = match[1];
    const count = Number(match[2]);
    names.push(name + "[" + count + "]");
    snapshot[name] = Array.from({ length: count }, (_, i) => ({ x: i, y: 1 }));
  }
  if (evidence !== "snapshotReads=" + names.join(",")) return null;
  return {
    snapshot,
    script: Object.keys(snapshot)
      .map((key) => "for(const row of snapshot." + key + "){}")
      .join(" "),
  };
}
function caseInput(code, evidence) {
  if (code.startsWith("plan_script_empty_no_builder_call:rows=")) return collectionInput(code, evidence);
  const water = /^plan_script_not_enough_water:planned=(\d{1,2}):held=(\d{1,3})(?::can_max=(\d{1,3}))?$/.exec(code);
  if (water) {
    const planned = Number(water[1]),
      held = Number(water[2]);
    const max = Number(water[3] ?? Math.max(held, planned));
    if (held >= planned || held > max) return null;
    return {
      snapshot: {
        toolSlots: [{ slot: 4, label: "Watering Can", category: "watering_can", upgradeLevel: 0 }],
        wateringCanFacts: [
          {
            slot: 4,
            water: held,
            max,
            qualifiedItemId: "(T)WateringCan",
            displayName: "Watering Can",
            label: "Watering Can",
          },
        ],
      },
      script: "for(let x=0;x<" + planned + ";x+=1) builder.water_crop({x,y:18,charge:0});",
      match: water[3] ? undefined : code + ":can_max=",
    };
  }
  const wrong =
    /^plan_script_argument_not_canonical:([a-z_]+)\.([a-zA-Z]+):resolvedAtExecution:omit_this_argument:got:/.exec(code);
  if (wrong)
    return { snapshot: {}, script: "builder." + wrong[1] + "({x:44,y:8," + wrong[2] + ":1});", match: wrong[0] };
  const navigation = /^plan_script_unknown_argument:navigate_to_destination.kind:allowed:/.exec(code);
  if (navigation) return { snapshot: {}, script: "builder.navigate_to_destination({kind:1});", match: navigation[0] };
  return null;
}
async function verifyCase(action, code, input) {
  const { snapshot, script, match } = input;
  const fresh = await buildBlindEvalToolSurface({ scenario: { rectangleRows: [], snapshotOverrides: snapshot } });
  const args = { intent: "replay", script };
  const { details } = await fresh.executeTool(action, args);
  if (
    details.planStatus !== "refused" ||
    !(match ? details.reasonCode?.startsWith(match) : details.reasonCode === code)
  )
    return { status: "not_reproduced" };
  return {
    status: details.reasonCode === code ? "synthetic" : "family_only",
    action,
    args,
    snapshot,
    reasonCode: details.reasonCode,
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
  if (/^plan_script_empty_no_builder_call:rows=[a-zA-Z]+Targets:0$/.test(reasonCode))
    return emptyReadWitness(surface, { action, args, reasonCode, evidence });
  const inputCase = caseInput(reasonCode, evidence);
  if (inputCase) return verifyCase(action, reasonCode, inputCase);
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

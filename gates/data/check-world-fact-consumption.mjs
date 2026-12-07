/**
 * EVERY WORLD FACT THE MOD CAN SEND IS READ BY SOMEBODY ON THE HOST.
 *
 * <p>
 * source-invariant: the population is the Mod's own kind declarations - `Kind = "<name>"` and `ActionId =&gt; "<name>"` inside
 * `integrations/stardew/Sensory/*.cs`, which is where a salient event names the fact it publishes. Consumption is the kind
 * string appearing anywhere under `host/src/**` outside `*.test.ts`, i.e. a Host reader compiled into production.
 * source-expiry: delete this gate the day the Mod's kinds and the Host's readers are generated from one manifest, because
 * then the compiler carries this invariant and a text scan would be a second spelling of it.
 * </p>
 *
 * <p>
 * red-proof: history  MEASURED 2026-12-07: `crop_field_ledger` (shipped in `3018bea5a`) and `noticed_critter` (shipped in
 * `7dbd15c43`) were both published by the Mod and named by NO Host file - two facts that reached the bridge and then
 * nothing. `--self-check` reproduces the finding on a synthetic population.
 * </p>
 *
 * <p>
 * WHY THIS IS NOT "SPEND BUDGET ON NOISE": publishing a fact nobody reads costs the model nothing directly; it costs the
 * SYSTEM a silent no-op that looks like a working feature. Twice in one session a unit reported "the Mod publishes it" as
 * done, and both times the fact had no consumer at all.
 * </p>
 *
 *   node gates/data/check-world-fact-consumption.mjs
 *   node gates/data/check-world-fact-consumption.mjs --self-check
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const MOD_SENSORY = join(ROOT, "integrations", "stardew", "Sensory");
const HOST_SRC = join(ROOT, "host", "src");

const KIND_DECLARATION = /\b(?:Kind\s*=\s*|ActionId\s*=>\s*)"([a-z][a-z0-9_]*)"/gu;

const filesUnder = (dir, suffix) => {
  const found = [];
  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith(suffix)) found.push(path);
    }
  };
  walk(dir);
  return found.sort();
};

/** The kinds the Mod declares, as `name -> file` so a failure can say which declaration published it. */
export function modKinds(sensoryDir = MOD_SENSORY) {
  const kinds = new Map();
  for (const path of filesUnder(sensoryDir, ".cs")) {
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(KIND_DECLARATION)) {
      const kind = match[1];
      if (!kinds.has(kind)) kinds.set(kind, relative(ROOT, path));
    }
  }
  return kinds;
}

/** Every kind string the Host's production sources mention. */
export function hostMentions(hostDir = HOST_SRC) {
  const mentions = new Set();
  for (const path of filesUnder(hostDir, ".ts")) {
    if (path.endsWith(".test.ts") || path.endsWith(".d.ts")) continue;
    const text = readFileSync(path, "utf8");
    for (const kind of text.matchAll(/"([a-z][a-z0-9_]*)"/gu)) mentions.add(kind[1]);
  }
  return mentions;
}

/**
 * ONE KIND, THREE QUESTIONS: is it MENTIONED by production code at all, is it RENDERED into the line the model reads
 * (`fact-brief.ts`), and can it WAKE a turn (`event-pump.ts`)? A comment that quotes the kind satisfies the first and
 * neither of the other two, which is exactly the pass this gate must not hand out.
 */
export function auditConsumption({ kinds, mentions, rendered, woke }) {
  const rows = [...kinds]
    .map(([kind, file]) => ({
      kind,
      file,
      consumed: mentions.has(kind),
      rendered: rendered.has(kind),
      woke: woke.has(kind),
    }))
    .sort((left, right) => Number(left.consumed) - Number(right.consumed) || left.kind.localeCompare(right.kind));
  const unconsumed = rows.filter((row) => !row.rendered && !row.woke);
  return Object.freeze({
    examined: rows.length,
    consumed: rows.length - unconsumed.length,
    unconsumed: Object.freeze(unconsumed),
    status: rows.length === 0 ? "blocked" : unconsumed.length === 0 ? "passed" : "failed",
  });
}

/** The kind strings one file names, or an empty set when the file is not there. */
export function kindsIn(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return new Set();
  }
  const found = new Set();
  for (const kind of text.matchAll(/"([a-z][a-z0-9_]*)"/gu)) found.add(kind[1]);
  return found;
}

function main(argv) {
  if (argv.includes("--self-check")) {
    const cases = [
      {
        name: "every kind has a reader",
        kinds: new Map([
          ["a_fact", "x.cs"],
          ["b_fact", "x.cs"],
        ]),
        mentions: new Set(["a_fact", "b_fact"]),
        rendered: new Set(["a_fact", "b_fact"]),
        expect: "passed",
      },
      {
        name: "one kind nobody reads",
        kinds: new Map([
          ["a_fact", "x.cs"],
          ["c_fact", "y.cs"],
        ]),
        mentions: new Set(["a_fact"]),
        rendered: new Set(["a_fact"]),
        expect: "failed",
      },
      { name: "no kinds at all is a blocked zero", kinds: new Map(), mentions: new Set(), expect: "blocked" },
      {
        name: "a kind only quoted in a comment is not rendered and does not wake",
        kinds: new Map([["c_fact", "y.cs"]]),
        mentions: new Set(["c_fact"]),
        rendered: new Set(),
        woke: new Set(),
        expect: "failed",
      },
      {
        name: "a kind the pump can wake on is consumed even when the brief does not print it",
        kinds: new Map([["d_fact", "y.cs"]]),
        mentions: new Set(["d_fact"]),
        woke: new Set(["d_fact"]),
        expect: "passed",
      },
    ];
    let deviations = 0;
    for (const testCase of cases) {
      const reading = auditConsumption({
        kinds: testCase.kinds,
        mentions: testCase.mentions,
        rendered: testCase.rendered ?? new Set(),
        woke: testCase.woke ?? new Set(),
      });
      if (reading.status !== testCase.expect) {
        deviations += 1;
        process.stdout.write(`self-check FAILED: ${testCase.name} answered ${reading.status}\n`);
      }
    }
    process.stdout.write(`--self-check: ${String(cases.length)} cases, ${String(deviations)} deviations\n`);
    return deviations === 0 ? 0 : 1;
  }

  const report = auditConsumption({
    kinds: modKinds(),
    mentions: hostMentions(),
    rendered: kindsIn(join(HOST_SRC, "fact-brief.ts")),
    woke: kindsIn(join(HOST_SRC, "event-pump.ts")),
  });
  process.stdout.write(
    `examined ${String(report.examined)} fact kind(s) the Mod declares · consumed ${String(report.consumed)} · unconsumed ${String(report.unconsumed.length)}\n`,
  );
  for (const row of report.unconsumed)
    process.stdout.write(
      `  unconsumed: ${row.kind} (declared in ${row.file}; rendered in fact-brief: ${String(row.rendered)} · wakes a turn: ${String(row.woke)})\n`,
    );
  if (report.status === "blocked") {
    process.stdout.write("world_fact_consumption: blocked (no Mod kind declarations were readable)\n");
    return 1;
  }
  process.stdout.write(
    report.status === "passed"
      ? "world_fact_consumption: passed\n"
      : "world_fact_consumption: failed (a fact the Mod sends reaches no Host reader)\n",
  );
  return report.status === "passed" ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/gu, "/")}` || process.argv[1]?.endsWith("check-world-fact-consumption.mjs")) {
  const code = main(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}

// The two product chains, step by step, and which live-run driver measures each step.
//
// The chains themselves are written down for a reader in `design/handbook/live-run-chains.md`:
// OOBE is a player's first ever run (installation registration through her client standing in the
// world) and daily use is the session a farm that already exists gets. This module is the same two
// chains in the shape a gate can hold: one declaration per step, its owning code seam, the single
// observable fact that says the step happened, and the driver that reads that fact - or the reason
// no driver can yet.
//
// WHY A DECLARATION AND NOT PROSE ALONE. An alignment table in a document drifts silently: a driver
// is renamed, a rung is folded into another, and the table keeps claiming coverage nobody produces.
// `chain-steps.test.mjs` holds this list against the kit itself - the roster in `phases/drivers.mjs`,
// the game-chain drivers discovered from the capture directory, and the driver sources the facts
// are quoted from - so a step whose driver is gone, a driver that measures a chain and names no step,
// and a fact no driver prints are all failures with a name.
//
// WHAT A `gap:` IS. Not "unimportant" and not "unmeasured by the product": a seam that exists and
// whose fact no driver reads yet. The suffix says which reading is missing, and the document's open
// items list owns the work.
//
// THREE FORMS OF DRIVER, and a reader has to tell them apart or all of them read as missing product.
//
// MEASURED - the value is a roster driver that opens a world, prints the fact, and is held by
// `chain-steps.test.mjs` against `phases/drivers.mjs` and the capture source itself.
//
// `gap:<reason>` - the READING is missing: a seam exists, its fact is written by any ordinary run, and no
// driver opens it. No step is declared this way today. The browser-launched OOBE/daily readings retired with
// the browser lifecycle controls; the form stays because the next seam will need it, and `namedGaps()` prints
// its population so an empty bucket is visible as empty rather than assumed gone.
//
// `elsewhere:<owner>` - the FACT is not this kit's to produce at all. One step is declared this way:
// `daily-play` (the player says something to her in the world). It belongs to the GAME LANE, because the
// words enter through the engine's own chat box and press a key in a native window is not something a
// kit that drives a browser can ever do: `ModEntry.cs:243,499,522` (the `ChatBox.textBoxEnter` postfix)
// -> `HostService.acceptIntegrationFact` -> `acceptPlayerInput`, and the game lane already speaks through
// that same admission (`tools/live-run/core/player-input-admission.mjs` via `tools.acceptPlayerText`,
// used at `run-stardew-native-local-agent-ab-live.mjs:2164-2169`). `tools/README.md` § "Removed UI/XInput
// automation" records why this kit does not type: window focus and OS input injection were removed on
// purpose, because they conflict with the formal non-UI AI-Farmhand boundary.
//
// An `elsewhere:` step carries an `owner` from `ELSEWHERE_OWNERS` and a one-line `reason`, and
// `chain-steps.test.mjs` prints the population of each form so a defect cannot be parked in the new one.
//
// The Host prints `GAME_TURN_ACCOUNT` on the product entry's stderr, `phases/launch.mjs` keeps those bytes in
// a file, and `capture/turn-account.cjs` reads the account member `daily-play` names below.
//
// One fact per step, and it is a literal that the named driver (or a capture module that driver
// requires) really writes. Two spellings of one fact is how a table starts disagreeing with itself.

/** The two chains, in the order a player meets them. */
export const CHAIN_NAMES = Object.freeze(["oobe", "daily"]);

/** What a step is in its chain: the mandatory path, one of the ways the chain ends, or an interruption. */
export const STEP_KINDS = Object.freeze(["step", "exit", "branch"]);

/**
 * The prefix that turns a step's `driver` into a named missing reading.
 *
 * `gap:no_driver_reads_the_recovery_journal` says the seam exists, the journal is written, and no
 * driver opens it - which is a different sentence from "the product does not do this".
 */
export const GAP_PREFIX = "gap:";

/**
 * The prefix that turns a step's `driver` into "a surface another lane owns", and the lanes that may own one.
 *
 * `elsewhere:game-lane` says this kit will never produce the fact, because the fact needs a keystroke in a
 * native window and this kit drives a browser. The owner is a closed list on purpose: a free-text owner is
 * the shape that turns a real gap into somebody else's problem with nobody's name on it.
 */
export const ELSEWHERE_PREFIX = "elsewhere:";

export const ELSEWHERE_OWNERS = Object.freeze([
  /** The two-player live-run lane: `tools/live-run/stardew/**` + `tools/live-run/core/player-input-admission.mjs`. */
  "game-lane",
]);

const step = (entry) => Object.freeze({ kind: "step", ...entry });

/**
 * Both chains, one declaration per step.
 *
 * `owner` is the seam that produces the fact - a module the reader can open. It carries no line
 * number on purpose: a line number in a vocabulary drifts on every edit above it, and the document
 * that wants to point at one line quotes it in its own prose.
 */
export const CHAIN_STEPS = Object.freeze([
  // ---------------------------------------------------------------- daily use: a world that exists
  step({
    id: "daily-play",
    chain: "daily",
    title: "the player says something to her in the world, and her account counts the turn it opened",
    // OWNED ELSEWHERE, and not as a complaint. The player's way in is the ENGINE'S OWN CHAT BOX: the engine
    // opens `ChatBox` on `options.chatButton` (T by default, `Game1.UpdateChatBox`, no multiplayer gate), the
    // Mod observes only the submit seam (`ChatBox.textBoxEnter` postfix, `ModEntry.cs:243,499,522`), and
    // `HostService.acceptIntegrationFact` admits it into `acceptPlayerInput` -> the pump's `player_input`
    // opener. The GAME LANE is the surface that speaks through that admission already
    // (`tools/live-run/core/player-input-admission.mjs` via `tools.acceptPlayerText`, used at
    // `run-stardew-native-local-agent-ab-live.mjs:2164-2169`), and that lane is where this belongs: sending a
    // message inside the game is not the frontend's job. This kit drives a browser and never sees a keystroke.
    //
    // The boundary that would otherwise look like an oversight is deliberate: `tools/README.md` § "Removed
    // UI/XInput automation" records that `drive-stardew-ui.ps1` and `check-xinput.ps1` were removed because
    // window focus and OS input injection conflict with the formal non-UI AI-Farmhand boundary. Nothing here
    // should be built to type into the game window.
    driver: `${ELSEWHERE_PREFIX}game-lane`,
    // The account member, not the trace: `GAME_TURN_ACCOUNT` already counts who opened each turn, and
    // `capture/turn-account.cjs` reads it. `chain-steps.test.mjs` holds this string against that reader.
    fact: "GAME_TURN_ACCOUNT player_input",
    reason: "the words enter through the engine's own chat box, which the game lane owns",
    owner:
      "the game lane: tools/live-run/stardew/run-stardew-native-local-agent-ab-live.mjs (tools.acceptPlayerText) over tools/live-run/core/player-input-admission.mjs; the route itself is integrations/stardew/ModEntry.cs:243,499,522 -> host/src/host-service.ts acceptIntegrationFact -> acceptPlayerInput",
  }),
]);

/** The steps of one chain, in declaration order. */
export function stepsOfChain(chain) {
  return Object.freeze(CHAIN_STEPS.filter((entry) => entry.chain === chain));
}

/**
 * Which of the three forms a declaration's `driver` is in: `measured`, `gap`, `elsewhere`, or `unknown`.
 *
 * One spelling of the rule, used by the audit, the counts and the tests: a second copy of "what counts as a
 * driver" is how a step ends up in two buckets or in none.
 */
export function driverForm(entry) {
  const driver = String(entry?.driver ?? "");
  if (driver.startsWith(GAP_PREFIX)) return "gap";
  if (driver.startsWith(ELSEWHERE_PREFIX)) return "elsewhere";
  return driver.trim().length === 0 ? "unknown" : "measured";
}

/** Every step whose driver is a named gap, as `{ id, gap }`. */
export function namedGaps() {
  return Object.freeze(
    CHAIN_STEPS.filter((entry) => driverForm(entry) === "gap").map((entry) =>
      Object.freeze({ id: entry.id, gap: entry.driver.slice(GAP_PREFIX.length) }),
    ),
  );
}

/** Every step owned by another lane, as `{ id, owner }`. */
export function elsewhereSteps() {
  return Object.freeze(
    CHAIN_STEPS.filter((entry) => driverForm(entry) === "elsewhere").map((entry) =>
      Object.freeze({ id: entry.id, owner: entry.driver.slice(ELSEWHERE_PREFIX.length) }),
    ),
  );
}

/** The driver keys this vocabulary names, sorted, so a caller can print or join them. */
export function measuredDrivers() {
  const keys = CHAIN_STEPS.filter((entry) => driverForm(entry) === "measured").map((entry) => entry.driver);
  return Object.freeze([...new Set(keys)].sort());
}

/**
 * The alignment as one block of lines: the counts first, because "30 declarations, 29 measured, 0 gaps,
 * 1 owned elsewhere" is the sentence a reader needs before any row, then a line per declaration.
 *
 * The population is printed with the verdict, for ALL THREE forms. A table that reports "0 gaps" over an
 * empty list - or a bucket that emptied without a line saying so - is the shape this kit has been burned
 * by, so every count travels with the members it counted.
 */
export function describeChainAlignment(entries = CHAIN_STEPS) {
  const all = Array.isArray(entries) ? entries : [];
  const bucket = (form) => all.filter((entry) => driverForm(entry) === form);
  const gaps = bucket("gap");
  const elsewhere = bucket("elsewhere");
  const measured = bucket("measured");
  const byKind = (kind) => all.filter((entry) => entry.kind === kind).length;
  const lines = [
    `CHAIN-ALIGNMENT examined ${String(all.length)} declaration(s): ${String(measured.length)} measured by a driver, ${String(gaps.length)} named gap(s), ${String(elsewhere.length)} owned elsewhere`,
    `CHAIN-ALIGNMENT kinds: ${STEP_KINDS.map((kind) => `${String(byKind(kind))} ${kind}`).join(", ")}`,
    // The POPULATION of each open bucket, not only its size: a bucket that only ever grew would be the place a
    // real gap went to hide, and a bucket that emptied without anybody noticing is the other failure. Zero is
    // printed as zero for the same reason.
    `CHAIN-ALIGNMENT named gaps: ${
      gaps.length === 0 ? "none" : gaps.map((entry) => `${String(entry.driver)} -> ${entry.id}`).join(", ")
    }`,
    `CHAIN-ALIGNMENT owned elsewhere: ${
      elsewhere.length === 0 ? "none" : elsewhere.map((entry) => `${String(entry.driver)} -> ${entry.id}`).join(", ")
    }`,
  ];
  for (const chain of CHAIN_NAMES) {
    const steps = all.filter((entry) => entry.chain === chain);
    const where = (form) => steps.filter((entry) => driverForm(entry) === form).length;
    lines.push(
      `CHAIN-ALIGNMENT ${chain}: ${String(steps.length)} declaration(s), ${String(where("measured"))} measured, ${String(where("gap"))} gap(s), ${String(where("elsewhere"))} elsewhere`,
    );
  }
  for (const entry of all)
    lines.push(
      `CHAIN-ALIGNMENT ${entry.chain}/${entry.kind} ${entry.id} ${String(entry.driver)} - ${entry.title} [${entry.fact}]`,
    );
  return lines;
}

/**
 * The gate over this vocabulary, as a pure function so it can be driven by the real tree and by a
 * violation in the same run.
 *
 * `drivers` is the roster (`phases/drivers.mjs`) and `readSource(file)` returns a capture file's
 * text (`null` when it cannot be read). A driver is part of the population when the roster lists it
 * AND the roster says it opens the game (`requiresGame`, the field `phases/drivers.mjs` already owns
 * for the drivers that launch a world). So a new game-chain driver enters this gate by being
 * declared as what it is, and every Chat-geometry driver that shares the capture directory stays
 * out of a population it has nothing to say about.
 *
 * Every problem names the member that broke: a gate that says "expected true, got false" costs the
 * next reader an afternoon.
 */
/**
 * The three forms of driver, enforced one declaration at a time.
 *
 * Without this, `elsewhere:` becomes the bucket a defect is parked in: a step whose fact this kit could not
 * produce would be declared "owned elsewhere" and never read again. Every problem names the member and what
 * would have to change, because a gate that only says "refused" costs the next reader an afternoon.
 */
function driverFormProblems(entry) {
  const problems = [];
  const form = driverForm(entry);
  if (form === "unknown")
    problems.push({
      code: "unknown_driver_form",
      detail: `${entry.id} declares driver ${JSON.stringify(entry.driver)}: a step is a roster driver, a gap:<reason>, or an elsewhere:<owner>`,
    });
  if (form !== "elsewhere") return problems;
  const owner = String(entry.driver).slice(ELSEWHERE_PREFIX.length);
  if (!ELSEWHERE_OWNERS.includes(owner))
    problems.push({
      code: "unknown_elsewhere_owner",
      detail: `${entry.id} is owned by ${JSON.stringify(owner)}, which is not one of ${ELSEWHERE_OWNERS.join(", ")}: name the lane that can produce the fact`,
    });
  if (typeof entry.reason !== "string" || entry.reason.trim().length === 0)
    problems.push({
      code: "elsewhere_without_reason",
      detail: `${entry.id} is owned elsewhere and says no reason: stepping out owes one line saying what the owner does`,
    });
  return problems;
}

export function auditChainAlignment({ entries, drivers, readSource }) {
  const steps = Array.isArray(entries) ? entries : [];
  const roster = Array.isArray(drivers) ? drivers : [];
  const problems = [];
  const seen = new Set();

  for (const entry of steps) {
    if (seen.has(entry.id)) problems.push({ code: "duplicate_step_id", detail: `${entry.id} is declared twice` });
    seen.add(entry.id);
    if (!CHAIN_NAMES.includes(entry.chain))
      problems.push({ code: "unknown_chain", detail: `${entry.id} declares chain ${JSON.stringify(entry.chain)}` });
    if (!STEP_KINDS.includes(entry.kind))
      problems.push({ code: "unknown_kind", detail: `${entry.id} declares kind ${JSON.stringify(entry.kind)}` });
    if (String(entry.driver).startsWith(GAP_PREFIX) && entry.driver.length === GAP_PREFIX.length)
      problems.push({ code: "empty_gap_reason", detail: `${entry.id} names an empty gap` });
    problems.push(...driverFormProblems(entry));
  }

  const gameDrivers = roster.filter((driver) => driver.requiresGame === true);
  const population = gameDrivers.filter((driver) => readSource(driver.file) !== null);
  if (roster.length === 0) problems.push({ code: "empty_roster", detail: "the driver roster is empty" });
  if (gameDrivers.length > 0 && population.length === 0)
    problems.push({
      code: "empty_population",
      detail: `${String(gameDrivers.length)} roster driver(s) declare requiresGame and none can be read, so the kit claims to open a world and reaches no driver to measure a chain over`,
    });

  const named = new Set(steps.filter((entry) => driverForm(entry) === "measured").map((e) => e.driver));
  for (const driver of population)
    if (!named.has(driver.key))
      problems.push({
        code: "driver_without_step",
        detail: `${driver.key} (${driver.file}) opens a world and names no chain step in lib/chain-steps.mjs`,
      });

  const requiredBy = (fileName) => {
    const source = readSource(fileName);
    if (source === null) return [];
    const names = [...source.matchAll(/require\("\.\/([^"]+)"\)/gu)].map((match) => match[1]);
    return [...new Set(names)];
  };

  for (const entry of steps) {
    if (driverForm(entry) !== "measured") continue;
    const driver = roster.find((candidate) => candidate.key === entry.driver);
    if (driver === undefined) {
      problems.push({
        code: "step_driver_not_in_roster",
        detail: `${entry.id} names driver ${entry.driver}, which phases/drivers.mjs does not list`,
      });
      continue;
    }
    const own = readSource(driver.file);
    if (own === null) {
      problems.push({
        code: "step_driver_missing",
        detail: `${entry.id} names driver ${entry.driver} (${driver.file}), which cannot be read`,
      });
      continue;
    }
    const sources = [own, ...requiredBy(driver.file).map((name) => readSource(name) ?? "")];
    if (!sources.some((source) => source.includes(entry.fact)))
      problems.push({
        code: "step_fact_absent",
        detail: `${entry.id}'s fact ${JSON.stringify(entry.fact)} appears in neither ${driver.file} nor the capture modules it requires`,
      });
  }

  const gaps = steps.filter((entry) => driverForm(entry) === "gap");
  return Object.freeze({
    examined: steps.length,
    measured: steps.filter((entry) => driverForm(entry) === "measured").length,
    gaps: gaps.length,
    elsewhere: steps.filter((entry) => driverForm(entry) === "elsewhere").length,
    population: Object.freeze(population.map((driver) => driver.key)),
    problems: Object.freeze(problems),
  });
}

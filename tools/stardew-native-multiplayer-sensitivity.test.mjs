import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { resolveStardewDecompileRoot } from "../packages/stardew-tooling/src/stardew-decompile-root.mjs";
import {
  collectContextTokens,
  collectDecisiveTokens,
  collectDispatchUnit,
  deriveNativeSeamEvidence,
  extractMethodBody,
  indexMethodBodies,
  validateMultiplayerSensitivityRegister,
} from "./lib/stardew-native-multiplayer-sensitivity.mjs";

// red-proof: history  the `use_mine_ladder` register row that shipped claiming its native MineShaft seam
//   mp-insensitive with a mode-neutral reason -> `✖ the committed register derives cleanly against the exact
//   decompiled source`, code `mp_sensitivity_classification_drift`, exit 1

// The committed register is only verifiable against the exact decompiled game
// source. That tree is gitignored (`/ref/`), so a checkout does not create it;
// skip that one test with a named reason instead of failing on a missing
// prerequisite. Everything else in this suite is synthetic and always runs.
const stardewDecompileSkipReason = (() => {
  try {
    resolveStardewDecompileRoot({ repositoryRoot: resolve(import.meta.dirname, "..") });
    return false;
  } catch {
    return "requires the decompiled Stardew source tree at ref/external/StardewValleyDecompiled/Stardew Valley (gitignored; restore with ilspycmd: 9.1.0.7988), which a repository checkout does not create";
  }
})();

const SOURCE = Object.freeze({
  "StardewValley/Fake.cs": {
    text: [
      "public virtual bool Act(Farmer who)",
      "{",
      "    if (who.IsLocalPlayer) PlaySound();",
      '    if (Game1.player.team.SpecialOrderActive("X")) Stamp();',
      "    return Mutate();",
      "}",
      "public virtual bool Clean(Farmer who)",
      "{",
      "    return Mutate();",
      "}",
      "public virtual bool TeamOnly(Farmer who)",
      "{",
      '    if (Game1.player.team.SpecialOrderActive("X")) Stamp();',
      "    return Mutate();",
      "}",
    ].join("\n"),
  },
});

function seam(overrides = {}) {
  return {
    kind: "native",
    file: "StardewValley/Fake.cs",
    signature: "public virtual bool Act(Farmer who)",
    sensitivity: "mp-semantic",
    semanticEffect: "changes the target",
    ...overrides,
  };
}

function register(actions, extra = {}) {
  return {
    schemaVersion: 1,
    artifactKind: "stardew_native_multiplayer_sensitivity",
    // Every register must carry the mechanism axis; a default fixture entry keeps
    // the action-focused tests focused on the action axis.
    mechanisms: extra.mechanisms ?? [mechanism()],
    declaredActionIds: actions.map((action) => action.actionId),
    actions,
    ...extra,
  };
}

function mechanism(overrides = {}) {
  return {
    id: "m",
    summary: "a mechanism that forks per world mode",
    forks: [
      {
        file: "StardewValley/Fake.cs",
        signature: "public virtual bool Act(Farmer who)",
        predicate: "if (who.IsLocalPlayer)",
        forkClass: "outcome_fork",
        reason: "the branch decides the result",
      },
    ],
    ...overrides,
  };
}

function action(overrides = {}) {
  return {
    actionId: "act",
    lifecycle: "published",
    seams: [seam()],
    admission: { verdict: "admits_multiplayer" },
    requiredLiveTopology: "shared_world_multiplayer",
    ...overrides,
  };
}

test("separates decisive multiplayer signals from mode-neutral context tokens", () => {
  const body = extractMethodBody(SOURCE["StardewValley/Fake.cs"].text, "public virtual bool Act(");
  assert.deepEqual(collectDecisiveTokens(body), ["IsLocalPlayer"]);
  assert.deepEqual(collectContextTokens(body), ["team"]);
});

test("derives seam evidence by brace-balanced method extraction", () => {
  const [evidence] = deriveNativeSeamEvidence([seam()], SOURCE);
  assert.deepEqual(evidence.decisiveTokens, ["IsLocalPlayer"]);
  assert.deepEqual(evidence.contextTokens, ["team"]);
});

test("bounds a dispatch unit at the methods the dispatch really reaches", () => {
  // The reading the checker makes of a Mod handler. It ran from one handler's declaration
  // to the NEXT handler's, so a handler's body silently carried every private helper
  // declared after it - including another action's execution body. Measured on the real
  // tree: `sweep_scythe`, which calls only `MeleeWeapon.DoDamage`, was credited with
  // `Object.performToolAction` by the line `weed.performToolAction(weapon)` inside
  // `ExecuteCutWeeds`, which belongs to `cut_weeds`. A unit that names a call the action
  // does not make turns a missing seam into a passing one.
  const handlers = [
    "public LocalExecutionReceipt RequestLocalSweepScythe(string requestId)",
    "{",
    "    return this.ExecuteSweepScythe(requestId);",
    "}",
    "",
    "private LocalExecutionReceipt ExecuteSweepScythe(string requestId)",
    "{",
    "    UseNativeMeleeSweep(weapon, location, 1, 1, Game1.player);",
    "    return this.RememberTerminal(requestId);",
    "}",
    "",
    "private LocalExecutionReceipt ExecuteCutWeeds(string requestId)",
    "{",
    "    bool cut = weed.performToolAction(weapon);",
    "    return this.RememberTerminal(requestId);",
    "}",
  ].join("\n");
  const bodies = indexMethodBodies(handlers, "public|private|internal|protected");
  // Each body stops at its own closing brace: today's neighbouring method is not in it.
  assert.equal(bodies.get("RequestLocalSweepScythe"), "{\n    return this.ExecuteSweepScythe(requestId);\n}");
  const unit = collectDispatchUnit(bodies.get("RequestLocalSweepScythe"), bodies);
  assert.ok(unit.includes("UseNativeMeleeSweep("), "the helper the dispatch calls must stay in the unit");
  assert.ok(unit.includes("ExecuteSweepScythe("), "the helper the dispatch calls must stay in the unit");
  assert.ok(
    !unit.includes("weed.performToolAction(weapon)"),
    "a neighbouring action's body must not be credited to this dispatch",
  );
});

/**
 * The method reader this slice replaced, kept here because the red direction of the two tests below is its behaviour
 * and not a description of it: it matched a declaration with one regex and then took the next `{` after the match, so
 * an EXPRESSION-bodied method was indexed as the block of the method declared after it.
 *
 * Measured on the real tree before the replacement: of the 106 registered actions, 18 handlers are expression-bodied,
 * 0 of them carried their own body, and the gate reported 15 `[seam-call-mismatch]` findings, every one of them
 * `called: none`. After it: 2, and those two name the call their handler really makes.
 */
function braceCountedIndexMethodBodies(sourceText, accessibility = "private|protected|internal") {
  const bodies = new Map();
  const re = new RegExp(
    `(?:${accessibility})(?:\\s+(?:static|virtual|override|async|sealed|partial))*\\s+[\\w<>,\\[\\].\\?]+\\s+(\\w+)\\s*\\([^)]*\\)\\s*(?:=>\\s*[^;]+;|\\{)`,
    "g",
  );
  let m;
  while ((m = re.exec(sourceText))) {
    const open = sourceText.indexOf("{", m.index + m[0].length - 1);
    if (open < 0) continue;
    let depth = 0;
    let started = false;
    for (let j = open; j < sourceText.length; j += 1) {
      if (sourceText[j] === "{") {
        depth += 1;
        started = true;
      } else if (sourceText[j] === "}") {
        depth -= 1;
        if (started && depth === 0) {
          bodies.set(m[1], sourceText.slice(open, j + 1));
          break;
        }
      }
    }
  }
  return bodies;
}

/**
 * The shape that motivated the migration, in the order the real file declares it: an expression-bodied handler that
 * delegates to its own `execute:` helper, and - declared between the two - another action's execution body.
 */
const EXPRESSION_BODIED_HANDLERS = [
  "public LocalExecutionReceipt RequestLocalSweepScythe(string requestId) =>",
  '    this.RequestLocalTileTarget("sweep_scythe", requestId, execute: (executionId) => this.ExecuteSweepScythe(executionId));',
  "",
  "private LocalExecutionReceipt ExecuteCutWeeds(string executionId)",
  "{",
  "    return weed.performToolAction(weapon);",
  "}",
  "",
  "private LocalExecutionReceipt ExecuteSweepScythe(string executionId)",
  "{",
  "    return weapon.DoDamage(executionId);",
  "}",
].join("\n");

test("an expression-bodied handler's dispatch unit is its own expression, not the next method's block", () => {
  const bodies = indexMethodBodies(EXPRESSION_BODIED_HANDLERS, "public|private|internal|protected");
  assert.match(
    bodies.get("RequestLocalSweepScythe"),
    /this\.RequestLocalTileTarget\(/,
    "an expression-bodied method's body is the expression it runs",
  );
  const unit = collectDispatchUnit(bodies.get("RequestLocalSweepScythe"), bodies);
  // The `execute:` lambda names the helper that makes the native call, so the seam is reached and the gate's
  // `[seam-call-mismatch]` is not reported for this action.
  assert.ok(unit.includes("ExecuteSweepScythe("), "the helper the execute lambda names must stay in the unit");
  assert.ok(unit.includes("DoDamage("), "the seam the unit reaches sits in that helper");
  assert.ok(
    !unit.includes("weed.performToolAction(weapon)"),
    "the method declared after the handler is another action's body and must not be credited to this dispatch",
  );

  // The same fixture under the reader this one replaced: the handler indexes as `ExecuteCutWeeds`'s block, so the
  // action is credited with a call it never makes and loses the one it does - which is the finding, verbatim:
  // `[seam-call-mismatch] sweep_scythe: register cites ...MeleeWeapon.cs::DoDamage but RequestLocalSweepScythe never
  // calls it (called: performToolAction)`.
  const legacy = braceCountedIndexMethodBodies(EXPRESSION_BODIED_HANDLERS, "public|private|internal|protected");
  assert.equal(
    legacy.get("RequestLocalSweepScythe"),
    legacy.get("ExecuteCutWeeds"),
    "the reader this slice replaced really did hand back the next method's block",
  );
  const legacyUnit = collectDispatchUnit(legacy.get("RequestLocalSweepScythe"), legacy);
  assert.ok(!legacyUnit.includes("DoDamage("), "the replaced reader lost the seam the handler reaches");
  assert.ok(legacyUnit.includes("performToolAction("), "and credited the neighbouring action's seam instead");
});

test("a handler that never calls its seam is still reported, whatever shape its body has", () => {
  // The reverse direction: bounding the unit must not become "widen the unit until everything passes". This handler
  // has a BLOCK body, reaches only its own terminal bookkeeping, and its neighbouring body does make the native call.
  const handlers = [
    "public LocalExecutionReceipt RequestLocalPlantSeed(string requestId)",
    "{",
    "    return this.RememberTerminal(requestId);",
    "}",
    "",
    "private LocalExecutionReceipt ExecutePlantSeed(string executionId)",
    "{",
    "    return Object.placementAction(executionId);",
    "}",
  ].join("\n");
  for (const index of [indexMethodBodies, braceCountedIndexMethodBodies]) {
    const bodies = index(handlers, "public|private|internal|protected");
    const unit = collectDispatchUnit(bodies.get("RequestLocalPlantSeed"), bodies);
    assert.ok(
      !unit.includes("placementAction("),
      "the neighbour's body is not reachable from this handler, so `[seam-call-mismatch]` must stand",
    );
  }
});

test("accepts a mod-owned seam and refuses to give it a native sensitivity", () => {
  const ok = validateMultiplayerSensitivityRegister(
    register([
      action({
        seams: [{ kind: "mod_owned", authority: "BodyController", sensitivity: "mp-insensitive" }],
        admission: { verdict: "admits_multiplayer" },
        requiredLiveTopology: "single_player_native_companion",
      }),
    ]),
    SOURCE,
  );
  assert.equal(ok.defects.length, 0);

  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([
          action({
            seams: [
              { kind: "mod_owned", authority: "BodyController", sensitivity: "mp-semantic", semanticEffect: "x" },
            ],
            requiredLiveTopology: "shared_world_multiplayer",
          }),
        ]),
        SOURCE,
      ),
    /mod_owned seam/,
  );
});

test("rejects claiming mp-insensitive for a seam that reads a decisive token", () => {
  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([action({ seams: [seam({ sensitivity: "mp-insensitive", semanticEffect: undefined })] })]),
        SOURCE,
      ),
    /decisive token/,
  );
});

test("requires a mode-neutral reason when only context tokens are present", () => {
  const teamOnly = () =>
    seam({
      signature: "public virtual bool TeamOnly(Farmer who)",
      sensitivity: "mp-insensitive",
      semanticEffect: undefined,
    });
  // Undeclared mode-neutral justification is refused.
  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([action({ seams: [teamOnly()], requiredLiveTopology: "single_player_native_companion" })]),
        SOURCE,
      ),
    /modeNeutralReason/,
  );
  // Declaring it is enough to pass, and such a seam stays single-player scope.
  const ok = validateMultiplayerSensitivityRegister(
    register([
      action({
        seams: [{ ...teamOnly(), modeNeutralReason: "FarmerTeam is populated in single-player too" }],
        requiredLiveTopology: "single_player_native_companion",
      }),
    ]),
    SOURCE,
  );
  assert.equal(ok.defects.length, 0);
});

test("requires an observed-effect justification for an mp-observational native seam", () => {
  // An observational seam that does read a decisive token must explain why that
  // read cannot change the transaction outcome; otherwise a reviewer cannot tell
  // a genuine collateral effect from a swallowed real one.
  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([
          action({
            seams: [{ ...seam({ sensitivity: "mp-observational" }), semanticEffect: undefined }],
            requiredLiveTopology: "single_player_native_companion",
          }),
        ]),
        SOURCE,
      ),
    /observedEffect/,
  );
});

test("forces mp-semantic actions onto shared-world live evidence", () => {
  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([action({ requiredLiveTopology: "single_player_native_companion" })]),
        SOURCE,
      ),
    /topology_understated|mp-semantic native seam/,
  );
});

test("derives over_restriction when admission rejects a shared world without native cause", () => {
  const report = validateMultiplayerSensitivityRegister(
    register([
      action({
        seams: [seam({ signature: "public virtual bool Clean(Farmer who)", sensitivity: "mp-insensitive" })],
        admission: { verdict: "rejects_multiplayer", reasonCode: "native_local_player_required" },
        requiredLiveTopology: "single_player_native_companion",
      }),
    ]),
    SOURCE,
  );
  assert.equal(report.overRestricted.length, 1);
  assert.equal(report.overRestricted[0].actionId, "act");
});

test("derives unverified_scope when admission admits a shared world with an mp-semantic seam", () => {
  const report = validateMultiplayerSensitivityRegister(register([action({ lifecycle: "experimental" })]), SOURCE);
  assert.equal(report.unverifiedScope.length, 1);
});

test("live_verified is the shared-world evidence, so an mp-semantic live_verified action is not unverified", () => {
  // design/10 3.1.1: reaching live_verified requires the requiredLiveTopology
  // run to have passed, so the lifecycle itself is the evidence. A
  // live_verified mp-semantic action must not still pin an unverified_scope
  // gap that its promotion already closed.
  const report = validateMultiplayerSensitivityRegister(register([action({ lifecycle: "live_verified" })]), SOURCE);
  assert.equal(report.unverifiedScope.length, 0);
  assert.equal(report.defects.length, 0);
});

test("treats a read-only action as having no admission to be restrictive", () => {
  const report = validateMultiplayerSensitivityRegister(
    register([
      action({
        seams: [seam({ signature: "public virtual bool Clean(Farmer who)", sensitivity: "mp-insensitive" })],
        admission: { verdict: "read_only" },
        requiredLiveTopology: "single_player_native_companion",
      }),
    ]),
    SOURCE,
  );
  assert.equal(report.defects.length, 0);
});

test("a per-action acknowledgement suppresses its defect and is rejected once stale", () => {
  const pinned = action({
    seams: [seam({ signature: "public virtual bool Clean(Farmer who)", sensitivity: "mp-insensitive" })],
    admission: { verdict: "rejects_multiplayer", reasonCode: "native_local_player_required" },
    requiredLiveTopology: "single_player_native_companion",
    acknowledgedDefect: { defect: "over_restriction", reason: "known gap", owner: "stardew-integration" },
  });
  const report = validateMultiplayerSensitivityRegister(register([pinned]), SOURCE);
  assert.equal(report.defects.length, 0);
  assert.equal(report.acknowledged.length, 1);

  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([action({ acknowledgedDefect: { defect: "over_restriction", reason: "r", owner: "o" } })]),
        SOURCE,
      ),
    /stale acknowledgement/,
  );
});

test("a scope acknowledgement covers many actions and cannot outlive the gap", () => {
  const overRestricted = action({
    actionId: "a1",
    seams: [seam({ signature: "public virtual bool Clean(Farmer who)", sensitivity: "mp-insensitive" })],
    admission: { verdict: "rejects_multiplayer", reasonCode: "native_local_player_required" },
    requiredLiveTopology: "single_player_native_companion",
  });
  const clean = action({
    actionId: "a2",
    seams: [seam({ signature: "public virtual bool Clean(Farmer who)", sensitivity: "mp-insensitive" })],
    requiredLiveTopology: "single_player_native_companion",
  });
  const scope = [{ defect: "over_restriction", actions: ["a1"], reason: "systemic", owner: "stardew-integration" }];

  const report = validateMultiplayerSensitivityRegister(
    register([overRestricted, clean], { scopeAcknowledgements: scope }),
    SOURCE,
  );
  assert.equal(report.defects.length, 0);
  assert.equal(report.acknowledged.length, 1);

  assert.throws(
    () => validateMultiplayerSensitivityRegister(register([clean], { scopeAcknowledgements: scope }), SOURCE),
    /stale/,
  );
});

test(
  "the committed register derives cleanly against the exact decompiled source",
  { skip: stardewDecompileSkipReason },
  async () => {
    const registerText = await readFile(
      "integrations/stardew/action-development/contracts/generated/native-multiplayer-sensitivity.v1.json",
      "utf8",
    );
    const sources = {};
    const { readdir } = await import("node:fs/promises");
    const path = await import("node:path");
    const root = "ref/external/StardewValleyDecompiled/Stardew Valley";
    const pending = [root];
    while (pending.length) {
      const directory = pending.pop();
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) pending.push(absolute);
        else if (entry.isFile() && entry.name.endsWith(".cs"))
          sources[path.relative(root, absolute).split(path.sep).join("/")] = { text: await readFile(absolute, "utf8") };
      }
    }
    const report = validateMultiplayerSensitivityRegister(JSON.parse(registerText), sources);
    // The expected count is derived from the Mod catalog, never hardcoded: a
    // hardcoded number is what let three actions (`water_pet_bowl`,
    // `water_slime_hutch_trough`, `advance_day`) sit outside the register while the
    // suite stayed green. The comparison is set equality, so a registered action the
    // catalog does not declare fails too.
    const catalogText = await readFile("integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs", "utf8");
    const catalogBody = catalogText.match(/Registrations\s*=\s*Array\.AsReadOnly\(new\[\]\s*\{([\s\S]*?)\}\);/)[1];
    const catalogIds = [...catalogBody.matchAll(/\b(E|R)\(\s*"([a-z0-9_]+)"/g)].map((m) => m[2]).sort();
    const registeredIds = JSON.parse(registerText)
      .actions.map((a) => a.actionId)
      .sort();
    assert.deepEqual(
      registeredIds,
      catalogIds,
      "the sensitivity register must cover exactly the Mod catalog: a missing entry means the action was never scope-classified",
    );
    assert.deepEqual(report.defects, []);
    // Every pin must be a real, still-derived defect carrying a reason and an owner:
    // a pin is an acknowledged gap, never a silent suppression. The list is asserted
    // exactly rather than by count, so neither a stale pin nor a hand-typed one can
    // hide here. Update this list deliberately when a shared-world action lands.
    //
    // An acknowledgement is legitimate ONLY for an action that has no shared-world evidence yet: a live_verified
    // action cannot also be an unverified-scope gap, because the shared-world run IS the evidence. The invariant is
    // asserted per acknowledgement against the register's own lifecycle (derived, not hand-listed), so a pin on a
    // finished action fails here as well as in the validator's /stale/ check.
    //
    // This replaced an `acknowledged === []` assertion that had gone stale: it was written when every mp-semantic
    // action happened to be live_verified, and `talk_to_npc` later landed as Experimental + mp-semantic WITH a
    // declared acknowledgement. Measured before the change, on this same tree: 16 pass / 1 fail, this assertion.
    const registerById = new Map(JSON.parse(registerText).actions.map((action) => [action.actionId, action]));
    for (const ack of report.acknowledged) {
      const action = registerById.get(ack.actionId);
      assert.ok(action, `${ack.actionId} is acknowledged but absent from the register`);
      assert.notEqual(
        action.lifecycle,
        "live_verified",
        `${ack.actionId} is acknowledged as unverified scope while it already carries live evidence`,
      );
      assert.notEqual(
        action.lifecycle,
        "published",
        `${ack.actionId} is acknowledged as unverified scope while it is published`,
      );
      assert.ok(ack.reason && ack.reason.length > 0, `${ack.actionId} pin must carry a reason`);
      assert.ok(ack.owner && ack.owner.length > 0, `${ack.actionId} pin must carry an owner`);
    }
    // The pins must be doing real work, not masking an empty register: the scope-bound
    // actor resolver landed, so no action may still derive the retired over-restriction
    // defect (the 16 single-player guards are gone).
    assert.equal(report.actions.filter((a) => a.rawDefects.some((d) => d.defect === "over_restriction")).length, 0);
  },
);

test("the mechanism axis requires a real fork citation and never understates the set", async () => {
  const { validateMultiplayerMechanisms, deriveRequiredSharedWorldMechanisms } = await import(
    "./lib/stardew-native-multiplayer-sensitivity.mjs"
  );
  // A fork whose predicate is absent from the cited body is drift, not a citation.
  assert.throws(
    () =>
      validateMultiplayerMechanisms(
        [mechanism({ forks: [{ ...mechanism().forks[0], predicate: "if (Game1.IsMultiplayer)" }] })],
        SOURCE,
      ),
    (error) => error.code === "mp_sensitivity_mechanism_fork_drift",
  );
  // An uncited fork class is rejected rather than silently treated as collateral.
  assert.throws(
    () =>
      validateMultiplayerMechanisms([mechanism({ forks: [{ ...mechanism().forks[0], forkClass: "maybe" }] })], SOURCE),
    (error) => error.code === "mp_sensitivity_register_invalid",
  );
  // The shared-world set is derived from the forks: adding an outcome fork must grow
  // it without anyone editing a hardcoded list, and a collateral-only fork must not.
  const collateral = mechanism({ id: "c", forks: [{ ...mechanism().forks[0], forkClass: "collateral_fork" }] });
  const validated = validateMultiplayerMechanisms([mechanism({ id: "a" }), collateral], SOURCE);
  assert.deepEqual(deriveRequiredSharedWorldMechanisms(validated), ["a"]);
});

test("the committed register pins the sleep mechanism as shared-world evidence", async () => {
  const registerText = await readFile(
    "integrations/stardew/action-development/contracts/generated/native-multiplayer-sensitivity.v1.json",
    "utf8",
  );
  const committed = JSON.parse(registerText);
  // Sleeping is not a Mod action, so an action-only register could never see it.
  // Its forks must be cited against the real source and must include the outcome
  // fork that makes single-player sleep evidence non-transferable.
  const sleep = committed.mechanisms.find((m) => m.id === "sleep");
  assert.ok(sleep, "sleep must be registered as a first-class mechanism");
  const files = new Set(sleep.forks.map((fork) => fork.file));
  assert.ok(files.has("StardewValley/GameLocation.cs"), "must cite the startSleep fork");
  assert.ok(files.has("StardewValley/Game1.cs"), "must cite the cross-day forks");
  assert.ok(sleep.forks.every((fork) => fork.forkClass === "outcome_fork"));
});

test("a mechanism pin suppresses its blocking finding and is rejected once stale", async () => {
  const { validateMultiplayerSensitivityRegister } = await import("./lib/stardew-native-multiplayer-sensitivity.mjs");
  const pin = {
    defect: "unverified_mechanism_scope",
    mechanisms: ["m"],
    reason: "the claimed capability is single-player only and makes no shared-world claim",
    owner: "stardew-integration",
  };
  const act = action();
  // A mechanism that derives an outcome fork must require shared-world evidence.
  const unpinned = validateMultiplayerSensitivityRegister(register([act], { scopeAcknowledgements: [] }), SOURCE);
  assert.deepEqual(unpinned.requiredSharedWorldMechanisms, ["m"]);
  // Pinned, the acknowledgement is preserved and the mechanism stays visible.
  const pinned = validateMultiplayerSensitivityRegister(register([act], { scopeAcknowledgements: [pin] }), SOURCE);
  assert.equal(pinned.scopeAcknowledgements.filter((s) => s.defect === "unverified_mechanism_scope").length, 1);
  assert.deepEqual(pinned.requiredSharedWorldMechanisms, ["m"]);
  // A pin naming a mechanism that derives no outcome fork cannot outlive its gap.
  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([act], { scopeAcknowledgements: [{ ...pin, mechanisms: ["not_a_mechanism"] }] }),
        SOURCE,
      ),
    (error) => error.code === "mp_sensitivity_stale_acknowledgement",
  );
  // A mechanism pin must name mechanisms, not actions.
  assert.throws(
    () =>
      validateMultiplayerSensitivityRegister(
        register([act], { scopeAcknowledgements: [{ ...pin, mechanisms: [] }] }),
        SOURCE,
      ),
    (error) => error.code === "mp_sensitivity_register_invalid",
  );
});

// red-proof: inject  drop `lastClick = Vector2.Zero` from the shared seam fixture -> `a seam that drops the lastClick
//                    reset is reported`, exit 1; restore -> green. The walk's own falsifiers: a nullable execution body
//                    (`a nullable execution body is the same body, not a missing one`), a settlement bearer named as a
//                    delegate, a formatter that stops writing the four fields, and the population without the tick
//                    handler -> each reports the row it protects
//                    (gates/stardew/check-stardew-tool-family-stamina-evidence.test.mjs)
import assert from "node:assert/strict";
import test from "node:test";
import {
  loadToolFamilySources,
  STARDEW_EXHAUSTION_FAMILY,
  STARDEW_NATIVE_ANIMATION_FAMILY,
  STARDEW_NATIVE_TOOL_USE_SEAM,
  STARDEW_TOOL_EVIDENCE_FILES,
  STARDEW_TOOL_FAMILY,
  STARDEW_TOOL_FAMILY_FILES,
  toolDrivingHandlers,
  validateToolFamilyStaminaEvidence,
} from "./check-stardew-tool-family-stamina-evidence.mjs";

const STAMINA = "stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2";

/** The handler each violation names, without its message: the row a receipt belongs to. */
function violatedHandlers(failures) {
  return [...new Set(failures.map((failure) => failure.split(":")[0]))].sort();
}

/** The rows that say a receipt does not report the stamina half, by handler. */
function staminaRows(failures) {
  return violatedHandlers(failures.filter((failure) => failure.includes("terminal receipt lacks")));
}

/** The rows that say a handler bypasses the direct-dispatch seam, by handler. */
function seamRows(failures) {
  return violatedHandlers(failures.filter((failure) => failure.includes("does not route through")));
}

/**
 * The four handlers that carry the exhaustion consequence through the engine's animated swing
 * (`StartManagedToolSwing` -> `BeginUsingTool` -> `FredFarmer.useTool`, where `checkForExhaustion` runs) rather than
 * through the direct-dispatch seam (`UseNativeToolOnTile`). They belong to the native-animation family and must not
 * appear in the direct-dispatch exhaustion family, whose seam invariant would name a bypass that does not exist.
 */
const MANAGED_SWING_HANDLERS = Object.freeze([
  "RequestLocalDigArtifactSpot",
  "RequestLocalRefillWateringCan",
  "RequestLocalTillSoil",
  "RequestLocalWaterCrop",
]);

/**
 * The shared seam exactly as the checker requires it: the three `Farmer.useTool`
 * steps, in native order. Cases below corrupt one step at a time, so a checker
 * that only looked for a bare `checkForExhaustion` would pass them all.
 */
const SEAM_SOURCE = `private static void ${STARDEW_NATIVE_TOOL_USE_SEAM}(Tool tool, GameLocation location, int tileX, int tileY, Farmer who, float staminaBefore)
{
    tool.DoFunction(location, tileX * 64 + 32, tileY * 64 + 32, 1, who);
    who.lastClick = Vector2.Zero;
    who.checkForExhaustion(staminaBefore);
}`;

/**
 * One synthetic source per handler. Each file carries exactly one member, so a
 * corruption in one receipt can never be masked by a neighbor's evidence.
 *
 * `seamCall` is the handler's native swing: a compliant handler routes it through
 * the shared seam, and the bypass case below replaces it with a bare `DoFunction`.
 */
function handlerSource(
  handler,
  entry,
  {
    stamina = STAMINA,
    includeTerminal = true,
    seamCall = `UseNativeToolOnTile(tool, location, 1, 2, Game1.player, staminaBefore);`,
  } = {},
) {
  const receipt = includeTerminal
    ? `string evidence = $"a=1;${stamina}";
      return this.RememberTerminal(requestId, "x", ExecutionState.Succeeded, "${entry.terminal}", evidence);`
    : `return this.RememberTerminal(requestId, "x", ExecutionState.Accepted, "accepted", null);`;
  return `public LocalExecutionReceipt ${handler}(string requestId)
{
    // ${entry.tool} ${entry.dispatch}
    ${seamCall}
    ${receipt}
}`;
}

function completeSources(handlers = STARDEW_TOOL_FAMILY) {
  const sources = { "fake/ExecutionManager.cs": SEAM_SOURCE };
  for (const [handler, entry] of Object.entries(handlers)) {
    sources[`fake/${handler}.cs`] = handlerSource(handler, entry);
  }
  return sources;
}

test("a complete tool family passes with no violations", () => {
  assert.deepEqual(validateToolFamilyStaminaEvidence(completeSources()), []);
});

test("a handler whose receipt omits the stamina half is reported", () => {
  const sources = completeSources();
  // Corrupt exactly one handler (till_soil) by dropping stamina from its receipt.
  sources["fake/RequestLocalTillSoil.cs"] = handlerSource(
    "RequestLocalTillSoil",
    STARDEW_TOOL_FAMILY.RequestLocalTillSoil,
    {
      stamina: "unrelated=true",
    },
  );
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /RequestLocalTillSoil.*lacks stamina_before/);
});

test("a missing handler is reported rather than silently skipped", () => {
  const sources = completeSources();
  delete sources["fake/RequestLocalTillSoil.cs"];
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.ok(failures.some((f) => /RequestLocalTillSoil/.test(f) && /not found/.test(f)));
});

test("a direct-dispatch tool that hand-rolls DoFunction without the seam is reported", () => {
  const sources = completeSources();
  // A direct-dispatch tool (axe) that bypasses the shared seam never inherits
  // Farmer.useTool's lastClick/checkForExhaustion steps.
  sources["fake/RequestLocalChopTreeSource.cs"] = handlerSource(
    "RequestLocalChopTreeSource",
    STARDEW_TOOL_FAMILY.RequestLocalChopTreeSource,
    {
      seamCall: "axe.DoFunction(location, 1, 2, 1, Game1.player);",
    },
  );
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.ok(
    failures.some((f) => /RequestLocalChopTreeSource/.test(f) && /UseNativeToolOnTile/.test(f)),
    `expected a bypass failure, got ${JSON.stringify(failures)}`,
  );
});

test("a seam that drops the lastClick reset is reported", () => {
  const sources = completeSources();
  sources["fake/ExecutionManager.cs"] = SEAM_SOURCE.replace("    who.lastClick = Vector2.Zero;\n", "");
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.ok(
    failures.some((f) => /UseNativeToolOnTile/.test(f) && /lastClick = Vector2\.Zero/.test(f)),
    `expected a lastClick failure, got ${JSON.stringify(failures)}`,
  );
});

test("a seam that drops the exhaustion consequence is reported", () => {
  const sources = completeSources();
  sources["fake/ExecutionManager.cs"] = SEAM_SOURCE.replace("    who.checkForExhaustion(staminaBefore);\n", "");
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.ok(
    failures.some((f) => /UseNativeToolOnTile/.test(f) && /checkForExhaustion/.test(f)),
    `expected a checkForExhaustion failure, got ${JSON.stringify(failures)}`,
  );
});

test("a missing seam is reported even when every handler calls it", () => {
  const sources = completeSources();
  delete sources["fake/ExecutionManager.cs"];
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.ok(
    failures.some((f) => /UseNativeToolOnTile/.test(f) && /declared in no execution-manager file/.test(f)),
    `expected a missing-seam failure, got ${JSON.stringify(failures)}`,
  );
});

test("an animation-driven tool is exempt from the manual exhaustion call", () => {
  // collect_animal_product runs its swing through native BeginUsingTool, whose
  // animation frame ends in Farmer.useTool -> checkForExhaustion, so the handler
  // must not hand-roll it; the vanilla fatigue consequence still applies.
  const sources = completeSources();
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.ok(failures.every((f) => !/RequestLocalCollectAnimalProduct/.test(f)));
});

test("every tool-family receipt on the shipped tree reports the stamina half", async () => {
  // The shipment's own falsifier: one row per action whose succeeded receipt does not report what the swing cost.
  assert.deepEqual(staminaRows(validateToolFamilyStaminaEvidence(await loadToolFamilySources())), []);
});

test("the shipped tree has no direct-dispatch handler bypassing the seam", async () => {
  const failures = validateToolFamilyStaminaEvidence(await loadToolFamilySources());
  assert.deepEqual(seamRows(failures), []);
});

test("the managed-swing handlers are animation-driven and outside the direct-dispatch exhaustion family", () => {
  for (const handler of MANAGED_SWING_HANDLERS) {
    assert.ok(
      STARDEW_NATIVE_ANIMATION_FAMILY.includes(handler),
      `${handler} runs its swing through the engine animation, so it belongs to STARDEW_NATIVE_ANIMATION_FAMILY`,
    );
    assert.ok(
      !STARDEW_EXHAUSTION_FAMILY.includes(handler),
      `${handler} is not a direct-dispatch handler, so requiring UseNativeToolOnTile from it names a bypass that does not exist`,
    );
  }
  for (const handler of STARDEW_EXHAUSTION_FAMILY) {
    assert.equal(
      STARDEW_TOOL_FAMILY[handler]?.dispatch,
      "DoFunction",
      `${handler} is in the direct-dispatch exhaustion family only while its dispatch is a direct DoFunction`,
    );
  }
});

test("a handler body is read whole past a brace inside a string or character literal", () => {
  // The extraction this gate used to do counted `{`/`}` over raw text, so the first `}` written inside a literal ended
  // the body: everything after it - the native swing, the stamina receipt - became invisible and the handler reported
  // violations it does not have. All four literal shapes are here, because only the interpolated one keeps its own
  // braces balanced; a `$` interpolation closed by a bare `}` truncates the old reader just as `"}"` does.
  const sources = completeSources();
  sources["fake/RequestLocalChopTreeSource.cs"] =
    `public LocalExecutionReceipt RequestLocalChopTreeSource(string requestId)
{
    string closing = "}";
    char brace = '}';
    string verbatim = @"a } and a ""quoted"" {";
    string interpolated = $"closing={closing}";
    UseNativeToolOnTile(tool, location, 1, 2, Game1.player, staminaBefore);
    string evidence = $"a=1;${STAMINA}";
    return this.RememberTerminal(requestId, "x", ExecutionState.Succeeded, "${STARDEW_TOOL_FAMILY.RequestLocalChopTreeSource.terminal}", evidence);
}`;
  assert.deepEqual(validateToolFamilyStaminaEvidence(sources), []);
});

test("an expression-bodied handler is read as its own declaration, not as the block it contains", () => {
  // The shipped handlers delegate through `this.RequestLocalTileTarget(..., gate: location => { ... }, execute: ...)`.
  // Counting braces ended that body at the `gate` lambda's closing brace, which hid the `execute:` leg - and with it
  // the delegated body carrying the swing and the receipt. Both halves are asserted: the family derivation must still
  // see the handler driving a tool, and the contract must be satisfied by the body the handler actually reaches.
  const handlerText = `public LocalExecutionReceipt RequestLocalChopTreeSource(string requestId, int slot) =>
    this.RequestLocalTileTarget(
        "chop_tree", requestId,
        gate: location =>
        {
            if (slot < 0) return null;
            return location;
        },
        execute: (executionId, admittedRequestId) => this.ExecuteChopTree(executionId, admittedRequestId, slot));`;
  const executionBodyText = `${SEAM_SOURCE}
private LocalExecutionReceipt ExecuteChopTree(string executionId, string requestId, int slot)
{
    UseNativeToolOnTile(tool, location, 1, 2, Game1.player, staminaBefore);
    string evidence = $"a=1;${STAMINA}";
    return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "${STARDEW_TOOL_FAMILY.RequestLocalChopTreeSource.terminal}", evidence);
}`;
  // The derivation over these two sources alone, so only this handler can answer the question.
  assert.deepEqual(
    toolDrivingHandlers({
      "fake/ExecutionManager.cs": executionBodyText,
      "fake/RequestLocalChopTreeSource.cs": handlerText,
    }),
    ["RequestLocalChopTreeSource"],
  );
  const sources = completeSources();
  sources["fake/RequestLocalChopTreeSource.cs"] = handlerText;
  sources["fake/ExecutionManager.cs"] = executionBodyText;
  assert.deepEqual(validateToolFamilyStaminaEvidence(sources), []);
});

test("a thin wrapper delegating to a shared execution body still satisfies the contract", () => {
  // Design 5.2 gives each tool action ONE execution body shared by the in-range
  // path and the post-approach path, which makes the handler a wrapper. That is
  // only acceptable because the reachable body carries the whole contract, so
  // this case pins the delegation form the shipped sources use.
  const sources = completeSources();
  sources["fake/RequestLocalChopTreeSource.cs"] =
    `public LocalExecutionReceipt RequestLocalChopTreeSource(string requestId)
{
    return this.ExecuteChopTreeSource(requestId);
}`;
  sources["fake/ExecutionManager.cs"] = `${SEAM_SOURCE}
private LocalExecutionReceipt ExecuteChopTreeSource(string requestId)
{
    UseNativeToolOnTile(tool, location, 1, 2, Game1.player, staminaBefore);
    string evidence = $"a=1;${STAMINA}";
    return this.RememberTerminal(requestId, "x", ExecutionState.Succeeded, "${STARDEW_TOOL_FAMILY.RequestLocalChopTreeSource.terminal}", evidence);
}`;
  assert.deepEqual(validateToolFamilyStaminaEvidence(sources), []);
});

test("delegation cannot hide a violation: a body missing the stamina half is reported", () => {
  // The delegation allowance must not become an escape hatch. Here the wrapper
  // looks identical to the passing case above and the delegated body is the part
  // that is wrong, so only a checker that actually inspects the reachable body
  // reports it.
  const sources = completeSources();
  sources["fake/RequestLocalChopTreeSource.cs"] =
    `public LocalExecutionReceipt RequestLocalChopTreeSource(string requestId)
{
    return this.ExecuteChopTreeSource(requestId);
}`;
  sources["fake/ExecutionManager.cs"] = `${SEAM_SOURCE}
private LocalExecutionReceipt ExecuteChopTreeSource(string requestId)
{
    UseNativeToolOnTile(tool, location, 1, 2, Game1.player, staminaBefore);
    return this.RememberTerminal(requestId, "x", ExecutionState.Succeeded, "${STARDEW_TOOL_FAMILY.RequestLocalChopTreeSource.terminal}", "no stamina here");
}`;
  const failures = validateToolFamilyStaminaEvidence(sources);
  assert.ok(
    failures.some((f) => /RequestLocalChopTreeSource/.test(f) && /stamina_before/.test(f)),
    `expected a stamina failure for the delegated body, got ${JSON.stringify(failures)}`,
  );
});

test("the family covers every tool-driving handler the sources declare", async () => {
  // Derived from the Mod, not counted: every handler whose own body - or a body the walk reaches from it - dispatches a
  // tool is a member of this family, so a handler the sources grow arrives as a missing row naming itself instead of as
  // a literal that goes stale. Measured twice: `Object.keys(STARDEW_TOOL_FAMILY).length === 12` was replaced when the
  // derivation found RequestLocalCutGrass and RequestLocalBreakResourceClump driving a scythe and a pickaxe with no row,
  // and `RequestLocalSweepScythe` arrived the same way when the walk learned the engine's animated swing
  // (`StartManagedToolSwing(`) - it swings a scythe and reports the four fields from its own settlement.
  const sources = await loadToolFamilySources();
  assert.deepEqual(
    Object.keys(STARDEW_TOOL_FAMILY).sort(),
    toolDrivingHandlers(sources),
    "the tool family must name exactly the handlers that drive a native tool",
  );
  for (const entry of Object.values(STARDEW_TOOL_FAMILY)) {
    assert.ok(typeof entry.tool === "string" && entry.tool.length > 0);
    assert.ok(typeof entry.dispatch === "string" && entry.dispatch.length > 0);
    assert.ok(typeof entry.terminal === "string" && entry.terminal.length > 0);
  }
});

test("a nullable execution body is the same body, not a missing one", () => {
  // `BeginGuardedLocalExecution` is declared `private LocalExecutionReceipt?` - the guard preamble every walking handler
  // starts with - so a declaration filter that compared the spelling dropped it, and every body behind it became
  // invisible. The receipt here is minted behind that nullable hop, which is why the row only clears if the walk
  // follows it. Measured on the shipped tree the tolerance moves no row (the execution body is reachable by name as
  // well), so this is a hole closed rather than the cause of the ten rows the migration left.
  const sources = completeSources();
  sources["fake/RequestLocalTillSoil.cs"] = `public LocalExecutionReceipt RequestLocalTillSoil(string requestId)
{
    return this.Guard(requestId);
}`;
  sources["fake/ExecutionManager.cs"] = `${SEAM_SOURCE}
private LocalExecutionReceipt? Guard(string requestId) => this.ExecuteTillSoil(requestId);
private LocalExecutionReceipt ExecuteTillSoil(string requestId)
{
    UseNativeToolOnTile(tool, location, 1, 2, Game1.player, staminaBefore);
    string evidence = $"a=1;${STAMINA}";
    return this.RememberTerminal(requestId, "x", ExecutionState.Succeeded, "${STARDEW_TOOL_FAMILY.RequestLocalTillSoil.terminal}", evidence);
}`;
  assert.deepEqual(staminaRows(validateToolFamilyStaminaEvidence(sources)), []);
});

test("a settlement bearer named as a delegate is still the action's evidence", () => {
  // An engine-animated action does not call its settlement: `LocalManagedSwingSpec` takes it as a delegate and the frame
  // loop runs it. A walk that followed only `this.Name(` stopped at the handler and reported the action as reporting no
  // stamina, which is where `till_soil`, `water_crop`, `cut_weeds`, `dig_artifact_spot` and the refill stood.
  const sources = completeSources();
  sources["fake/RequestLocalWaterCrop.cs"] = `public LocalExecutionReceipt RequestLocalWaterCrop(string requestId)
{
    return this.ExecuteWaterCrop(requestId);
}`;
  sources["fake/ExecutionManager.cs"] = `${SEAM_SOURCE}
private LocalExecutionReceipt ExecuteWaterCrop(string requestId)
{
    LocalManagedSwingSpec spec = new(executionId, requestId, SettleWaterCrop);
    return this.RememberTerminal(requestId, "x", ExecutionState.Accepted, "tool_swing_started", "target=1,2");
}
private ManagedSwingSettlement SettleWaterCrop(ExecutionManager manager, LocalManagedSwingSpec swing)
{
    string evidence = $"a=1;${STAMINA}";
    return new ManagedSwingSettlement(ExecutionState.Succeeded, "${STARDEW_TOOL_FAMILY.RequestLocalWaterCrop.terminal}", evidence, new List<Vector2>());
}`;
  assert.deepEqual(staminaRows(validateToolFamilyStaminaEvidence(sources)), []);
});

/**
 * One managed-swing action whose settlement composes its detail through `ToolActionEvidence`, the one class that states
 * a tool action's receipt detail. `detail` is the formatter's body, so the same fixture answers both halves.
 */
function formatterSources(detail) {
  const sources = completeSources();
  sources["fake/RequestLocalCutWeeds.cs"] = `public LocalExecutionReceipt RequestLocalCutWeeds(string requestId)
{
    return this.ExecuteCutWeeds(requestId);
}`;
  sources["fake/ExecutionManager.cs"] = `${SEAM_SOURCE}
private LocalExecutionReceipt ExecuteCutWeeds(string requestId)
{
    LocalManagedSwingSpec spec = new(executionId, requestId, (manager, swing) => this.SettleCutWeeds(swing));
    return this.RememberTerminal(requestId, "x", ExecutionState.Accepted, "tool_swing_started", "target=1,2");
}
private ManagedSwingSettlement SettleCutWeeds(LocalManagedSwingSpec swing) =>
    new ManagedSwingSettlement(ExecutionState.Succeeded, "${STARDEW_TOOL_FAMILY.RequestLocalCutWeeds.terminal}", ToolActionEvidence.FormatCutWeeds(swing), new List<Vector2>());`;
  sources[STARDEW_TOOL_EVIDENCE_FILES[0]] = `internal static partial class ToolActionEvidence
{
    internal static string FormatCutWeeds(LocalManagedSwingSpec swing) => $"${detail}";
}`;
  return sources;
}

test("a settlement formatter that writes the stamina half satisfies the contract", () => {
  assert.deepEqual(
    staminaRows(
      validateToolFamilyStaminaEvidence(
        formatterSources(
          "a=1;stamina_before={swing.StaminaBefore};stamina_after={Game1.player.Stamina};stamina_delta={delta};expected_stamina_cost={swing.ExpectedStaminaCost}",
        ),
      ),
    ),
    [],
  );
});

test("a settlement formatter that stops writing it is reported", () => {
  // The walk reads through the formatter to the body that writes the four fields, so dropping them there is the row.
  const failures = validateToolFamilyStaminaEvidence(formatterSources('"target={swing.Target};removed=true"'));
  assert.deepEqual(staminaRows(failures), ["RequestLocalCutWeeds"]);
});

test("an animation-driven receipt is read where the tick handler mints it", async () => {
  // `collect_animal_product` accepts in its handler and mints the succeeded terminal from the tick handler once the
  // engine's animation clears, so its receipt is only readable where that handler lives. The population is asserted
  // both ways: with the tick handler the row is answered, without it the row names the action.
  const sources = await loadToolFamilySources();
  const tickHandler = STARDEW_TOOL_FAMILY_FILES.find((file) =>
    file.endsWith("farmhandexecutioncontroller.frameloop.cs"),
  );
  assert.ok(
    tickHandler !== undefined,
    "the tick handler that mints an animation-driven receipt must be in the population",
  );
  assert.deepEqual(staminaRows(validateToolFamilyStaminaEvidence(sources)), []);
  const withoutTickHandler = { ...sources };
  delete withoutTickHandler[tickHandler];
  assert.deepEqual(staminaRows(validateToolFamilyStaminaEvidence(withoutTickHandler)), [
    "RequestLocalCollectAnimalProduct",
  ]);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CONSTRUCTION_PATH,
  checkSnapshotFamilyBounds,
  ENGINE_PUBLISHED_FAMILIES,
  evaluateIntegerBound,
  FAMILIES_WITHOUT_A_HOST_CAP,
  hostFamilyCaps,
  methodBodies,
  MODELS_PATH,
  modConstants,
  PRODUCER_BOUND_FORMS,
  producerBound,
  snapshotFamilyParameters,
  snapshotRecordParameters,
} from "./check-stardew-snapshot-family-bounds.mjs";

test("the gate judges the tree rather than reporting an empty population", () => {
  // This used to assert that the committed tree carries NO bound drift, and it passed only because the arity rule made the
  // gate derive ZERO families from a 122-parameter record with 43 defaulted families - a green that graded nothing. The
  // population is derived again, and the findings it names are real product debt the Mod lane owns (`missing_mod_family`
  // for `discoveryExclusions`, plus the producers whose ceiling has no readable form yet). So the assertion is what a gate's
  // own suite can honestly claim: the population is large, and every finding carries a kind it knows how to act on.
  const report = checkSnapshotFamilyBounds();
  assert.ok(report.familyCount > 70, "the population must come from the wire record, not a short list");
  const KNOWN = new Set([
    "missing_mod_family",
    "unreadable_bound",
    "producer_exceeds_cap",
    "missing_host_cap",
    "schema_below_host_cap",
    "construction_arity_mismatch",
  ]);
  for (const finding of report.findings) assert.ok(KNOWN.has(finding.kind), `unknown finding kind: ${finding.kind}`);
  assert.equal(report.ok, report.findings.length === 0);
});

test("both populations are derived, so a family added to one side alone is a finding", () => {
  const parameters = snapshotRecordParameters(
    "public sealed record BridgeSnapshot(\n  long Revision,\n  IReadOnlyList<BridgeWarp>? Warps,\n  IReadOnlyList<BridgeSoilTile>? SoilTiles\n);",
  );
  assert.deepEqual(
    snapshotFamilyParameters(parameters).map((parameter) => parameter.name),
    ["Warps", "SoilTiles"],
  );
  assert.deepEqual(
    [
      ...hostFamilyCaps(
        'export const SNAPSHOT_FAMILY_RULES = Object.freeze([\n  { field: "warps", maxItems: 512 },\n]);',
      ),
    ],
    [["warps", 512]],
  );
  assert.ok(Object.hasOwn(FAMILIES_WITHOUT_A_HOST_CAP, "capabilities"));
});

test("a family added to one side alone is named, which is how the reported drifts began", () => {
  const models = readFileSync(MODELS_PATH, "utf8");
  const construction = readFileSync(CONSTRUCTION_PATH, "utf8");
  // ANCHORED ON `BridgeSnapshot`'s OWN last parameter, which is the only role this string can play. Two earlier attempts anchored
  // on text that also closes OTHER records in the same file (`string? Detail);`, `bool? CancelSafe = null`), so the replacement
  // edited a different record, `BridgeSnapshot` kept its 122 parameters, and this case asserted a finding the fixture could never
  // produce - a passing case that proved nothing.
  const recordAnchor = "bool? FishingAdmitsHere = null";
  const argumentTail = "Money: player.Money";

  // Declared on the wire and constructed, but absent from the Host's cap table.
  const declared = checkSnapshotFamilyBounds({
    models: models.replace(
      recordAnchor,
      `${recordAnchor},\n    IReadOnlyList<BridgeSoilTile>? NewFamilyTargets = null`,
    ),
    construction: construction.replace(argumentTail, `${argumentTail}, NewFamilyTargets: DiscoverSoilTiles(player)`),
  });
  assert.ok(
    declared.findings.some((finding) => finding.field === "newFamilyTargets" && finding.kind === "missing_host_cap"),
    "a family the Host never caps must fail by name",
  );

  // Declared on the wire, never produced by the construction site. A REQUIRED family with no argument is the ARITY rule:
  // the two lists stop pairing and every later value would be attributed to the wrong field - which is the drift this case
  // was written about. `missing_mod_family` is the neighbouring absence: a family the constructor does not pass and no
  // `with` projection fills either.
  const unconstructed = checkSnapshotFamilyBounds({
    // The comma after the anchor is load-bearing: without it the injected parameter list is not C# at all, the reader sees
    // the original 122 parameters, and the case asserts a finding the fixture can never produce.
    models: models.replace(recordAnchor, `${recordAnchor},\n    IReadOnlyList<BridgeSoilTile>? NewFamilyTargets`),
  });
  assert.ok(
    unconstructed.findings.some((finding) => finding.kind === "construction_arity_mismatch"),
    "a required family declared but never produced must be named",
  );
});

test("a Host cap the Mod never publishes is named", () => {
  const report = checkSnapshotFamilyBounds({
    models: "public sealed record BridgeSnapshot(\n  IReadOnlyList<BridgeWarp>? Warps\n);",
    construction: "new BridgeSnapshot(\n  Warps: null\n)",
    protocol:
      'export const SNAPSHOT_FAMILY_RULES = Object.freeze([\n  { field: "warps", maxItems: 512 },\n  { field: "obeliskTargets", maxItems: 32 },\n]);',
    schema: { $defs: { snapshot: { properties: {} } } },
    sources: [],
  });
  assert.ok(
    report.findings.some((finding) => finding.field === "obeliskTargets" && finding.kind === "missing_mod_family"),
    "a cap for a family the wire record does not declare must fail by name",
  );
});

test("a Mod family the Host never caps is named", () => {
  const report = checkSnapshotFamilyBounds({
    models: "public sealed record BridgeSnapshot(\n  IReadOnlyList<BridgeWarp>? Warps\n);",
    construction: "new BridgeSnapshot(\n  Warps: null\n)",
    protocol: 'export const SNAPSHOT_FAMILY_RULES = Object.freeze([\n  { field: "soilTiles", maxItems: 64 },\n]);',
    schema: { $defs: { snapshot: { properties: {} } } },
    sources: [],
  });
  assert.ok(
    report.findings.some((finding) => finding.field === "warps" && finding.kind === "missing_host_cap"),
    "a published family with no Host cap must fail by name",
  );
});

test("an unbounded producer is a finding, not a silent pass", () => {
  // The exact obelisk defect: a `foreach` over an engine collection with nothing truncating it.
  const shape =
    "List<BridgeObeliskTarget> targets = new();\nforeach (Building b in location.buildings) { targets.Add(one); }\nreturn targets;";
  const report = checkSnapshotFamilyBounds({
    models: "public sealed record BridgeSnapshot(\n  IReadOnlyList<BridgeObeliskTarget>? ObeliskTargets\n);",
    construction: "new BridgeSnapshot(\n  ObeliskTargets: DiscoverObeliskTargets(player)\n)",
    protocol: 'export const SNAPSHOT_FAMILY_RULES = Object.freeze([\n  { field: "obeliskTargets", maxItems: 32 },\n]);',
    schema: { $defs: { snapshot: { properties: { obeliskTargets: { type: "array", maxItems: 64 } } } } },
    sources: [
      {
        file: "integrations/stardew/farmhandexecutioncontroller.obeliskactions.cs",
        text: `private IReadOnlyList<BridgeObeliskTarget> DiscoverObeliskTargets(Farmer player) { ${shape} }`,
      },
    ],
  });
  const finding = report.findings.find((entry) => entry.field === "obeliskTargets");
  assert.equal(finding?.kind, "unreadable_bound");
  assert.ok(
    finding.detail.includes("Readable forms:"),
    "the finding must say which forms it reads, so the next author knows what would satisfy it",
  );
});

test("a producer above the Host cap is refused with the closing reason named", () => {
  const report = checkSnapshotFamilyBounds({
    models: "public sealed record BridgeSnapshot(\n  IReadOnlyList<BridgeWarp>? Warps\n);",
    construction: "new BridgeSnapshot(\n  Warps: DiscoverWarps(player)\n)",
    protocol: 'export const SNAPSHOT_FAMILY_RULES = Object.freeze([\n  { field: "warps", maxItems: 8 },\n]);',
    schema: { $defs: { snapshot: { properties: { warps: { type: "array", maxItems: 512 } } } } },
    sources: [
      {
        file: "integrations/stardew/farmhandexecutioncontroller.cs",
        text: "private static IReadOnlyList<BridgeWarp> DiscoverWarps(Farmer player) { List<BridgeWarp> result = new(); return result.Take(16).ToArray(); }",
      },
    ],
  });
  const finding = report.findings.find((entry) => entry.field === "warps");
  assert.equal(finding?.kind, "producer_exceeds_cap");
  assert.ok(finding.detail.includes("invalid_snapshot:warps:count=9"), "the finding names what ends the bridge");
});

test("the ceiling is the minimum over truncations, never their sum", () => {
  const constants = new Map([
    ["items", 36],
    ["MaximumInventorySlot", 36],
  ]);
  const arrays = new Map();
  // A nested window under a `Take`: the Take caps the list whatever the window's size.
  const nested = producerBound(
    "List<X> result = new(); for (int x = 0; x <= 169; x++) { } return result.Take(32).ToArray();",
    constants,
    arrays,
  );
  assert.equal(nested.bound, 32);
  // A backpack scan publishes at most one row per slot, which is the Mod's own slot ceiling.
  const backpack = producerBound(
    "List<X> result = new(); for (int slot = 0; slot < player.Items.Count; slot++) { result.Add(x); } return result;",
    constants,
    arrays,
  );
  assert.equal(backpack.bound, 36);
  // Two independent budgets in one method really do add: each caps a different kind of row.
  const twoBudgets = producerBound(
    "List<X> result = new(); int sites = 0; int built = 0; for (;;) { if (sites >= 8) break; if (built >= 8) break; } return result;",
    constants,
    arrays,
  );
  assert.equal(twoBudgets.bound, 16);
});

test("a NULLABLE list-returning producer is indexed, and a nullable one that states no ceiling stays unreadable", () => {
  // `waterTargets` at `dba18b0ff`: `WaterTargetDiscovery.Resolve` returns `IReadOnlyList<BridgeWaterTarget>?` and delegates
  // its bound one hop away, and the index's signature pattern required the closing `>` to be followed by whitespace, so the
  // producer was never indexed at all - the gate reported `unreadable_bound` with an EMPTY `declined` list, which is the
  // shape of "never looked" rather than "looked and could not read". A `?` is not a different producer.
  const constants = new Map();
  const arrays = new Map();
  const sources = [
    {
      file: "integrations/stardew/WaterTargetDiscovery.cs",
      text: [
        "internal static class WaterTargetDiscovery",
        "{",
        "    internal static IReadOnlyList<BridgeWaterTarget>? Resolve(Farmer player) => Discover(player);",
        "    internal static IReadOnlyList<BridgeWaterTarget> Discover(Farmer player)",
        "    {",
        "        List<BridgeWaterTarget> result = new();",
        "        return result.Take(32).ToArray();",
        "    }",
        "}",
      ].join("\n"),
    },
  ];
  const bodies = methodBodies(sources, "Resolve");
  assert.equal(bodies.length, 1, "a nullable return type is the same producer, not a different one");
  assert.equal(producerBound(bodies[0], constants, arrays, sources).bound, 32);

  // The other direction: being indexed must not become a ceiling. A nullable producer whose callee states none is still
  // unreadable, because "no ceiling" and "a ceiling of zero" are different findings.
  const uncapped = [
    {
      file: "integrations/stardew/WaterTargetDiscovery.cs",
      text: [
        "internal static class WaterTargetDiscovery",
        "{",
        "    internal static IReadOnlyList<BridgeWaterTarget>? Resolve(Farmer player) => Discover(player);",
        "    internal static IReadOnlyList<BridgeWaterTarget> Discover(Farmer player)",
        "    {",
        "        List<BridgeWaterTarget> result = new();",
        "        return result.ToArray();",
        "    }",
        "}",
      ].join("\n"),
    },
  ];
  const uncappedBodies = methodBodies(uncapped, "Resolve");
  assert.equal(uncappedBodies.length, 1);
  assert.equal(producerBound(uncappedBodies[0], constants, arrays, uncapped).bound, null);
});

test("integer expressions resolve only where a ceiling is genuinely stated", () => {
  const constants = new Map([
    ["HighestSelectableMineFloor", 120],
    ["TargetDiscoveryRadius", 6],
  ]);
  assert.equal(evaluateIntegerBound("120", constants), 120);
  assert.equal(evaluateIntegerBound("HighestSelectableMineFloor", constants), 120);
  assert.equal(evaluateIntegerBound("Math.Min(lowestLevelReached, HighestSelectableMineFloor)", constants), 120);
  assert.equal(evaluateIntegerBound("Math.Max(0, player.TilePoint.X - TargetDiscoveryRadius)", constants), null);
  assert.equal(evaluateIntegerBound("player.Items.Count", constants), null);
});

test("the Mod's own backpack fact is read from the Mod, not typed here", () => {
  const constants = modConstants([
    {
      file: "integrations/stardew/src/Core/Policy/FarmhandExecutionAcceptance.cs",
      text: "public sealed record FarmhandExecutionAcceptanceFacts(\n  int MaximumInventorySlot = 36,\n  int Other = 1);",
    },
  ]);
  assert.equal(constants.get("MaximumInventorySlot"), 36);
});

test("an engine-projection exemption cannot outlive its reason", () => {
  const report = checkSnapshotFamilyBounds({
    models: "public sealed record BridgeSnapshot(\n  IReadOnlyList<BridgeWarp>? Warps\n);",
    construction: "new BridgeSnapshot(\n  Warps: DiscoverWarps(player)\n)",
    protocol: 'export const SNAPSHOT_FAMILY_RULES = Object.freeze([\n  { field: "warps", maxItems: 512 },\n]);',
    schema: { $defs: { snapshot: { properties: { warps: { type: "array", maxItems: 512 } } } } },
    sources: [
      {
        file: "integrations/stardew/farmhandexecutioncontroller.cs",
        text: "private static IReadOnlyList<BridgeWarp> DiscoverWarps(Farmer player) { List<BridgeWarp> result = new(); return result.Take(64).ToArray(); }",
      },
    ],
  });
  assert.ok(Object.hasOwn(ENGINE_PUBLISHED_FAMILIES, "warps"), "the exemption is declared for warps");
  assert.ok(
    report.findings.some((finding) => finding.field === "warps" && finding.kind === "stale_engine_exemption"),
    "a family that gained a readable ceiling must fail as a stale exemption",
  );
});

test("the readable forms are named, so widening the reader is a visible act", () => {
  assert.ok(PRODUCER_BOUND_FORMS.length >= 5);
  for (const form of PRODUCER_BOUND_FORMS) assert.ok(form.length > 10);
});

test("ternary locals, GetRange slices, dotted static arrays, forwarded int helper budgets, and void list-mutator helpers are read without false passes", () => {
  const report = checkSnapshotFamilyBounds({
    models: [
      "public sealed record BridgeSnapshot(",
      "  IReadOnlyList<BridgeShop>? ShopTargets,",
      "  IReadOnlyList<BridgeSeed>? SeedSupplyTargets,",
      "  IReadOnlyList<BridgeWear>? WearableTargets,",
      "  IReadOnlyList<BridgeFert>? FertilizerTargets,",
      "  IReadOnlyList<BridgeBush>? BushTargets",
      ");",
    ].join("\n"),
    construction: [
      'var shopTargetsHere = advertisedCapabilities.Contains("shop") ? DiscoverShopTargets() : null;',
      "new BridgeSnapshot(",
      '  ShopTargets: advertisedCapabilities.Contains("shop") ? shopTargetsHere : null,',
      "  SeedSupplyTargets: DiscoverSeedSupplyTargets(),",
      "  WearableTargets: DiscoverWearableTargets(),",
      "  FertilizerTargets: DiscoverFertilizerTargets(),",
      "  BushTargets: DiscoverBushTargets()",
      ")",
    ].join("\n"),
    protocol: [
      "export const SNAPSHOT_FAMILY_RULES = Object.freeze([",
      '  { field: "shopTargets", maxItems: 32 },',
      '  { field: "seedSupplyTargets", maxItems: 8 },',
      '  { field: "wearableTargets", maxItems: 16 },',
      '  { field: "fertilizerTargets", maxItems: 16 },',
      '  { field: "bushTargets", maxItems: 32 },',
      "]);",
    ].join("\n"),
    schema: { $defs: { snapshot: { properties: {} } } },
    sources: [
      {
        file: "integrations/stardew/defs.cs",
        text: [
          "internal const int MaxShopTargets = 32;",
          "private const int MaxSeedRows = 8;",
          "internal const int FertCap = 64;",
          'internal static readonly string[] Slots = { "hat", "boots" };',
          "private static IReadOnlyList<BridgeShop> DiscoverShopTargets() { return list.Take(ExecutionManager.MaxShopTargets).ToArray(); }",
          "private static IReadOnlyList<BridgeSeed> DiscoverSeedSupplyTargets() { return rows.Count > MaxSeedRows ? rows.GetRange(0, MaxSeedRows) : rows; }",
          "private static IReadOnlyList<BridgeWear> DiscoverWearableTargets() { List<BridgeWear> r = new(); foreach (string s in Holder.Slots) r.Add(one); return r; }",
          "private static IReadOnlyList<BridgeFert> DiscoverFertilizerTargets() => Helper<BridgeFert>(null, (a, b) => true, FertCap);",
          "private static IReadOnlyList<T> Helper<T>(object? x, Func<int, int, bool> f, int cap) { return list.Take(cap).ToArray(); }",
          "private static IReadOnlyList<BridgeBush> DiscoverBushTargets() { List<BridgeBush> result = new(); PublishBush(result); return result; }",
          "private static void PublishBush(List<BridgeBush> published) { if (published.Count >= 64) return; published.Add(x); }",
        ].join("\n"),
      },
    ],
  });
  const byField = new Map(report.rows.map((row) => [row.field, row.bound]));
  assert.equal(byField.get("shopTargets"), 32);
  assert.equal(byField.get("seedSupplyTargets"), 8);
  assert.equal(byField.get("wearableTargets"), 2);
  assert.equal(byField.get("fertilizerTargets"), 64);
  assert.equal(byField.get("bushTargets"), 64);
  assert.deepEqual(report.findings.map((finding) => `${finding.kind}:${finding.field}`).sort(), [
    "producer_exceeds_cap:bushTargets",
    "producer_exceeds_cap:fertilizerTargets",
  ]);
});

// source-invariant: the Mod and Host production sources are scanned for hard-coded vanilla `(O)...`/`(BC)...`
// item ids so a new literal has to name itself in the precise exemption table below instead of shipping silently.
// source-expiry: when item identity is declared entirely by engine/content data and no production source carries a
// vanilla id literal, the scan and its exemption table are deleted.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repositoryRoot = resolve(hostRoot, "..");
const ITEM_ID_LITERAL = /["']\((?:O|BC)\)[A-Za-z0-9_.\-]+["']/gu;

type Exemption = Readonly<{ file: string; literal: string; reason: string }>;

/** Every production literal today, one row per file and literal, so a new one fails by file and literal. */
const EXEMPTIONS: readonly Exemption[] = Object.freeze([
  Object.freeze({
    file: "host/src/bridge-protocol/observation-snapshot.ts",
    literal: "(O)322",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/bridge-protocol/observation-snapshot.ts",
    literal: "(O)378",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/bridge-protocol/observation-snapshot.ts",
    literal: "(O)685",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/bridge-protocol/observation-snapshot.ts",
    literal: "(O)710",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/fact-brief.ts",
    literal: "(O)378",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/bridge/protocol-target-facts.ts",
    literal: "(O)322",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/bridge/protocol-target-facts.ts",
    literal: "(O)685",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/bridge/protocol-target-facts.ts",
    literal: "(O)710",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/bridge/protocol.ts",
    literal: "(O)322",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/bridge/protocol.ts",
    literal: "(O)685",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/bridge/protocol.ts",
    literal: "(O)710",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/stardew-completion-contracts.ts",
    literal: "(O)178",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/stardew-completion-contracts.ts",
    literal: "(O)322",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/stardew-completion-contracts.ts",
    literal: "(O)590",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/stardew-completion-contracts.ts",
    literal: "(O)685",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/stardew-completion-contracts.ts",
    literal: "(O)710",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/stardew-completion-contracts.ts",
    literal: "(O)SeedSpot",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/tools/body-program-script.ts",
    literal: "(O)378",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/tools/body-program-script.ts",
    literal: "(O)472",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/tools/game-tools.ts",
    literal: "(O)322",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/tools/game-tools.ts",
    literal: "(O)685",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "host/src/extensions/stardew/tools/game-tools.ts",
    literal: "(O)710",
    reason: "declared wire/plan contract literal for a vanilla item row; the runtime discovery reads the live row",
  }),
  Object.freeze({
    file: "integrations/stardew/FishingCatchableQuery.cs",
    literal: "(O)SpecificBait",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/HostPlayerScriptCoopActions.cs",
    literal: "(O)294",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/HostPlayerScriptCoopActions.cs",
    literal: "(O)295",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/HostPlayerScriptCoopActions.cs",
    literal: "(O)343",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/HostPlayerScriptCoopActions.cs",
    literal: "(O)388",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/HostPlayerScriptCoopActions.cs",
    literal: "(O)390",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/HostPlayerScriptCoopActions.cs",
    literal: "(O)450",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/HostPlayerScriptCoopActions.cs",
    literal: "(O)771",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/ItemDisplayName.cs",
    literal: "(O)128",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/ModEntry.cs",
    literal: "(O)178",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/ModEntry.cs",
    literal: "(O)590",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/ModEntry.cs",
    literal: "(O)685",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/ModEntry.cs",
    literal: "(O)710",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/NativeItemPredicates.cs",
    literal: "(O)294",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/NativeItemPredicates.cs",
    literal: "(O)295",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/NativeItemPredicates.cs",
    literal: "(O)343",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/NativeItemPredicates.cs",
    literal: "(O)450",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/NativeItemPredicates.cs",
    literal: "(O)590",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/NativeItemPredicates.cs",
    literal: "(O)SeedSpot",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionAdvancedFarmSetup.cs",
    literal: "(O)621",
    reason:
      "declarative paired-run advanced-farm scenario kit provisioning; the runtime reads the live rows after setup",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionAdvancedFarmSetup.cs",
    literal: "(O)645",
    reason:
      "declarative paired-run advanced-farm scenario kit provisioning; the runtime reads the live rows after setup",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionAdvancedFarmSetup.cs",
    literal: "(BC)8",
    reason:
      "declarative paired-run advanced-farm scenario kit provisioning; the runtime reads the live rows after setup",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionAdvancedFarmSetup.cs",
    literal: "(O)474",
    reason:
      "declarative paired-run advanced-farm scenario kit provisioning; the runtime reads the live rows after setup",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionAdvancedFarmSetup.cs",
    literal: "(O)335",
    reason:
      "declarative paired-run advanced-farm scenario kit provisioning; the runtime reads the live rows after setup",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionAdvancedFarmSetup.cs",
    literal: "(O)336",
    reason:
      "declarative paired-run advanced-farm scenario kit provisioning; the runtime reads the live rows after setup",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionAdvancedFarmSetup.cs",
    literal: "(O)338",
    reason:
      "declarative paired-run advanced-farm scenario kit provisioning; the runtime reads the live rows after setup",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(BC)12",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(BC)13",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)378",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)382",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)388",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)433",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)178",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)390",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)395",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)400",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)465",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)472",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)611",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)614",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)745",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/PairedCompanionWorkshopSetup.cs",
    literal: "(O)771",
    reason: "declarative scenario fixture kit provisioning; anchored by PairedCompanionFixtureRegistrationTests",
  }),
  Object.freeze({
    file: "integrations/stardew/RecipeContainerAccess.cs",
    literal: "(BC)208",
    reason:
      'vanilla engine Workbench big-craftable identity (`Workbench(position)` calls base(position, "208") with TypeDefinitionId "(BC)"); placed-workbench fallback beside the runtime Workbench type check',
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.buildfarmbuildingactions.cs",
    literal: "(O)590",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.cs",
    literal: "(O)322",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.facilityactions.cs",
    literal: "(O)178",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.farmingconstructionactions.cs",
    literal: "(O)322",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.farmingconstructionactions.cs",
    literal: "(O)685",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.farmingconstructionactions.cs",
    literal: "(O)710",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.itemtileactions.cs",
    literal: "(O)261",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.itemtileactions.cs",
    literal: "(O)681",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.itemtileactions.cs",
    literal: "(O)688",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.itemtileactions.cs",
    literal: "(O)689",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.itemtileactions.cs",
    literal: "(O)690",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.itemtileactions.cs",
    literal: "(O)886",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.itemtileactions.cs",
    literal: "(O)TreasureTotem",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    literal: "(O)178",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    literal: "(O)434",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    literal: "(O)460",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    literal: "(O)ButterflyPowder",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    literal: "(O)GoldenAnimalCracker",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.machinesanimalsitemsactions.cs",
    literal: "(O)StardropTea",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.prizeticketactions.cs",
    literal: "(O)PrizeTicket",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.silohaywithdrawactions.cs",
    literal: "(O)178",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.tailoringactions.cs",
    literal: "(O)74",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.tiletoolblock.cs",
    literal: "(BC)278",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.transportactions.cs",
    literal: "(O)Carrot",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandexecutioncontroller.worldobjectactions.cs",
    literal: "(O)-1",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandtargetdiscovery.cs",
    literal: "(O)178",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandtargetdiscovery.cs",
    literal: "(O)322",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandtargetdiscovery.cs",
    literal: "(O)434",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/farmhandtargetdiscovery.cs",
    literal: "(O)710",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/BombBlastPolicy.cs",
    literal: "(O)286",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/BombBlastPolicy.cs",
    literal: "(O)287",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/BombBlastPolicy.cs",
    literal: "(O)288",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/FishingCatchable.cs",
    literal: "(O)168",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs",
    literal: "(O)378",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs",
    literal: "(O)322",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs",
    literal: "(O)433",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs",
    literal: "(O)685",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
  Object.freeze({
    file: "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs",
    literal: "(O)710",
    reason: "engine-special item or single Mod handler switch; anchored by its own handler tests",
  }),
]);

function productionSources(): readonly Readonly<{ file: string; text: string }>[] {
  const files: string[] = [];
  for (const [root, extension] of [
    ["integrations/stardew", ".cs"],
    ["host/src", ".ts"],
  ] as const) {
    for (const entry of readdirSync(resolve(repositoryRoot, root), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(extension)) continue;
      const path = join(entry.parentPath, entry.name);
      const relativePath = relative(repositoryRoot, path).split("\\").join("/");
      if (relativePath.includes("/tests/") || relativePath.endsWith("/tests")) continue;
      if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test-support.ts")) continue;
      if (basename(path).startsWith("ModEntry.Fixtures")) continue;
      files.push(path);
    }
  }
  return Object.freeze(
    files.sort().map((path) => ({
      file: relative(repositoryRoot, path).split("\\").join("/"),
      text: readFileSync(path, "utf8"),
    })),
  );
}

/** One verdict per matched production literal, keyed by file and literal (never line number). */
function findings(sources: readonly Readonly<{ file: string; text: string }>[]): readonly string[] {
  const allowed = new Set(EXEMPTIONS.map((entry) => `${entry.file}::${entry.literal}`));
  const out = new Set<string>();
  for (const source of sources)
    for (const match of source.text.matchAll(ITEM_ID_LITERAL)) {
      const literal = match[0].slice(1, -1);
      if (!allowed.has(`${source.file}::${literal}`)) out.add(`${source.file}:${literal}`);
    }
  return Object.freeze([...out].sort());
}

test("every hard-coded vanilla item id in production source is in the precise exemption table", (t) => {
  const sources = productionSources();
  const observed = new Set<string>();
  for (const source of sources)
    for (const match of source.text.matchAll(ITEM_ID_LITERAL)) observed.add(`${source.file}::${match[0].slice(1, -1)}`);
  const stale = EXEMPTIONS.filter((entry) => !observed.has(`${entry.file}::${entry.literal}`)).map(
    (entry) => `stale_item_id_exemption:${entry.file}:${entry.literal}`,
  );
  assert.deepEqual(
    findings(sources),
    [],
    "a hard-coded item id literal is not in the exemption table; read the engine type or add its reason",
  );
  assert.deepEqual(stale, [], "an exemption whose target is gone fails so the table cannot outlive its reason");
  t.diagnostic(
    `files ${String(sources.length)} · literals ${String(observed.size)} · exemptions ${String(EXEMPTIONS.length)}`,
  );
  assert.ok(sources.length > 0 && observed.size > 0, "blocked: no production source or no literal was read");
});

test("the matcher sees a new third-party id and the chest id the Host used to hard-code", () => {
  const synthetic = [
    { file: "host/src/example.ts", text: 'const chest = "(BC)130"; const seed = "(O)ThirdPartyMod.GoldenSeed";' },
  ];
  assert.deepEqual(findings(synthetic), [
    "host/src/example.ts:(BC)130",
    "host/src/example.ts:(O)ThirdPartyMod.GoldenSeed",
  ]);
  const vocabulary = readFileSync(resolve(hostRoot, "src/game-world-vocabulary.ts"), "utf8");
  assert.equal(vocabulary.includes('"(BC)130"'), false, "the Host no longer guesses chests from the vanilla chest id");
});

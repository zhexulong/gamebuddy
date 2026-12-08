import assert from "node:assert/strict";
import { test } from "node:test";

import { checkHandlerArmCoverage, handlerArmIds } from "./check-stardew-handler-arm-coverage.mjs";

const CATALOG = [
  "    public static readonly IReadOnlyList<FarmhandActionRegistration> Registrations = new FarmhandActionRegistration[]",
  "    {",
  '        E("sit_seat", "expression", FarmhandActionHandlerGroup.Expression, SelfWalked(SeatA()), FarmhandActionLifecycle.Experimental, "worldObjectTargets"),',
  '        E("stand_up", "expression", FarmhandActionHandlerGroup.Expression, new FarmhandActionDescriptor(Array.Empty<FarmhandActionArgument>(), new Dictionary<string, string>(), EmbodiedActorResource, "write", "stood_up", "Farmer.StopSitting"), FarmhandActionLifecycle.Experimental),',
  "    };",
].join("\n");

function handlerSource(arms) {
  return [
    "    public LocalExecutionReceipt Execute(BridgeExecutionRequest request, IExecutionLedger ledger)",
    "    {",
    "        return request.Action switch",
    "        {",
    ...arms.map((arm) => `            "${arm}" => this.executions.RequestLocalSomething(request, ledger),`),
    "            _ => new LocalExecutionReceipt(",
    '                "unsupported_action",',
    "        };",
    "    }",
  ].join("\n");
}

const FULL = new Map([["integrations/stardew/Handlers/ExpressionActionHandler.cs", handlerSource(["sit_seat", "stand_up"])]]);

test("a registered action with no handler arm fails by name", () => {
  const report = checkHandlerArmCoverage({
    catalogSource: CATALOG,
    // THE ONE DEFECT THIS GATE EXISTS FOR: the catalog publishes the action, the surface publishes its descriptor, the Host
    // mounts its tool - and every call answers `unsupported_action` because no switch arm was written.
    handlerSources: new Map([["integrations/stardew/Handlers/ExpressionActionHandler.cs", handlerSource(["sit_seat"])]]),
    readOnlyActionIds: new Set(),
  });
  assert.deepEqual(report.findings, ["handler_arm_missing:stand_up"]);
  assert.equal(report.examined, 2);
});

test("an arm no registration reaches fails by name, with its file", () => {
  const report = checkHandlerArmCoverage({
    catalogSource: CATALOG,
    handlerSources: new Map([
      ["integrations/stardew/Handlers/ExpressionActionHandler.cs", handlerSource(["sit_seat", "stand_up", "sit_seatt"])],
    ]),
    readOnlyActionIds: new Set(),
  });
  assert.deepEqual(report.findings, [
    "handler_arm_unregistered:sit_seatt:integrations/stardew/Handlers/ExpressionActionHandler.cs",
  ]);
});

test("two families answering one id is ambiguous, because only one of them can run", () => {
  const report = checkHandlerArmCoverage({
    catalogSource: CATALOG,
    handlerSources: new Map([
      ...FULL,
      ["integrations/stardew/Handlers/MovementActionHandler.cs", handlerSource(["stand_up"])],
    ]),
    readOnlyActionIds: new Set(),
  });
  assert.deepEqual(report.findings, [
    "handler_arm_ambiguous:stand_up:integrations/stardew/Handlers/ExpressionActionHandler.cs,integrations/stardew/Handlers/MovementActionHandler.cs",
  ]);
});

test("an arm inside a comment is not an arm, and the live arm beside it still is", () => {
  const report = checkHandlerArmCoverage({ catalogSource: CATALOG, handlerSources: FULL, readOnlyActionIds: new Set() });
  assert.deepEqual(report.findings, []);
  assert.equal(report.arms, 2);
  const commented = handlerArmIds(
    new Map([
      [
        "integrations/stardew/Handlers/ExpressionActionHandler.cs",
        handlerSource(["sit_seat"]).replace(
          '            "stand_up" =>',
          '            // "stand_up" => this.executions.RequestLocalSomething(request, ledger),',
        ),
      ],
    ]),
  );
  assert.equal(commented.has("sit_seat"), true);
  assert.equal(
    commented.has("stand_up"),
    false,
    "a commented-out arm must not count, or the gate would pass on the very arm the comment disabled",
  );
});

test("an empty population is a blocked reading, not a pass", () => {
  const report = checkHandlerArmCoverage({ catalogSource: "// nothing", handlerSources: FULL, readOnlyActionIds: new Set() });
  assert.ok(report.findings.includes("handler_arm_population_empty"));
});

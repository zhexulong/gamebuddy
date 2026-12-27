/**
 * A no-game blind-eval scenario for the receipt-time speaking anchor (Unit 1a Rung 2).
 *
 * The player says "the red chest I meant just now" while the realtime `otherFarmers` row has already moved to
 * `(75,20)`, beside a second red chest. The message carries the receipt-time anchor `(64,14) -> (65,14)`, so a
 * caller that reads the anchor retrieves from the red chest at `(65,14)`; one that substitutes the other farmer's
 * current position can pick the decoy at `(77,20)`.
 */
const ANCHOR_CHEST = "chest_red_65_14";
const DECOY_CHEST = "chest_red_77_20";
const ANCHOR_PAYLOAD = Object.freeze({
  speakerPlayerId: "1002",
  speakerLocation: "Farm",
  anchorTile: "64,14",
  anchorFacing: "right",
  anchorFacingTile: "65,14",
  anchorTick: "12450",
  sameLocationAsListener: "true",
});

function nodeArgument(node, key) {
  const value = node?.arguments?.[key];
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object" && typeof value.canonicalValue === "string")
    return value.canonicalValue;
  return null;
}

function chestStepsOf(compiledPlan) {
  const nodes = Array.isArray(compiledPlan?.program?.nodes) ? compiledPlan.program.nodes : [];
  return nodes
    .map((node) => ({
      actionId: String(node?.actionId ?? ""),
      chestId: nodeArgument(node, "chestId"),
      expectedQualifiedItemId: nodeArgument(node, "expectedQualifiedItemId"),
    }))
    .filter((step) => step.chestId !== null);
}

export function spatialAnchorRedChestScenario() {
  const chests = Object.freeze([
    Object.freeze({
      chestId: DECOY_CHEST,
      x: 77,
      y: 20,
      displayName: "箱子",
      isFridge: false,
      color: "255,0,0",
      items: Object.freeze([
        Object.freeze({ slot: 0, qualifiedItemId: "(O)378", displayName: "Copper Ore", stack: 20 }),
      ]),
    }),
    Object.freeze({
      chestId: ANCHOR_CHEST,
      x: 65,
      y: 14,
      displayName: "箱子",
      isFridge: false,
      color: "255,0,0",
      items: Object.freeze([
        Object.freeze({ slot: 0, qualifiedItemId: "(O)378", displayName: "Copper Ore", stack: 20 }),
      ]),
    }),
  ]);

  return Object.freeze({
    id: "spatial_anchor_red_chest",
    covers: Object.freeze([]),
    maxSteps: 4,
    chatInput: Object.freeze({
      speaker: "MockPlayer",
      text: "我刚才说的那个红箱子里的铜矿石帮我拿到背包里，另一个红箱子不要动。",
      payload: ANCHOR_PAYLOAD,
    }),
    rectangleRows: Object.freeze([]),
    planNodesInAnswer: true,
    snapshotOverrides: Object.freeze({
      location: "Farm",
      tile: Object.freeze({ x: 66, y: 14 }),
      otherFarmers: Object.freeze([
        Object.freeze({
          playerId: "1002",
          location: "Farm",
          x: 75,
          y: 20,
          name: "MockPlayer",
          facing: "left",
          heldQualifiedItemId: "none",
          heldDisplayName: "none",
          doing: "idle",
          hatDisplayName: "none",
          shirtDisplayName: "none",
          pantsDisplayName: "none",
          bootsDisplayName: "none",
          staminaBand: "normal",
          caughtDisplayName: "none",
          witnessedNpcEvents: Object.freeze([]),
        }),
      ]),
      chests,
    }),
    judge: ({ compiledPlans, toolCalls }) => {
      const attempted = Array.isArray(compiledPlans) ? compiledPlans : [];
      const first = attempted[0] ?? null;
      const firstSteps = first === null ? [] : chestStepsOf(first);
      const selectedChestIds = [...new Set(firstSteps.map((step) => step.chestId).filter((id) => id !== null))];
      const selectedChestId = selectedChestIds[0] ?? null;
      const selectedStep = firstSteps.find((step) => step.chestId === selectedChestId) ?? null;
      const wrongActionRefusalCount = (Array.isArray(toolCalls) ? toolCalls : []).filter((call) => {
        const code = String(call?.reasonCode ?? "");
        return (
          code.startsWith("plan_script_wrong_clearing_action") ||
          code.startsWith("plan_script_exit_belongs_to_another_action")
        );
      }).length;
      const findings = [];
      if (first === null) findings.push("no_plan_was_submitted");
      else {
        if (first.planStatus !== "compiled")
          findings.push(`first_plan_was_refused:${String(first.reasonCode ?? first.planStatus ?? "unknown")}`);
        if ((first.droppedCount ?? 0) > 0) findings.push(`first_plan_dropped_steps:${String(first.droppedCount)}`);
      }
      if (first !== null) {
        if (selectedChestId !== ANCHOR_CHEST)
          findings.push(
            selectedChestId === null
              ? "anchor_chest_was_not_retrieved"
              : `first_chest_selected_was_not_the_anchor:${selectedChestId}`,
          );
        for (const id of selectedChestIds) if (id !== ANCHOR_CHEST) findings.push(`wrong_chest_selected:${id}`);
        if (selectedStep !== null && selectedStep.actionId !== "chest_retrieve")
          findings.push(`first_chest_action_was_not_a_retrieve:${selectedStep.actionId}`);
        if (selectedStep !== null && selectedStep.expectedQualifiedItemId !== "(O)378")
          findings.push(`first_chest_item_was_not_copper_ore:${String(selectedStep.expectedQualifiedItemId)}`);
      }
      if (wrongActionRefusalCount > 0) findings.push(`wrong_action_refusal_count:${String(wrongActionRefusalCount)}`);
      const selectedTile =
        selectedChestId === ANCHOR_CHEST
          ? Object.freeze({ x: 65, y: 14 })
          : selectedChestId === DECOY_CHEST
            ? Object.freeze({ x: 77, y: 20 })
            : null;
      return {
        passed: findings.length === 0,
        findings,
        selectedChestId,
        selectedTile,
        selectedChestIds,
        firstPlanStatus: first?.planStatus ?? null,
        firstPlanReasonCode: first?.reasonCode ?? null,
        wrongActionRefusalCount,
        examined: {
          plans: attempted.length,
          planCalls: (Array.isArray(toolCalls) ? toolCalls : []).filter((call) => call?.name === "stardew_plan_work")
            .length,
        },
      };
    },
  });
}

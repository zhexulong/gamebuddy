import {
  CLEAR_TREE_SAPLING_EVIDENCE_KEYS,
  type CompletionContract,
  GONE_SOURCE_SETTLEMENT_KEYS,
  HARVEST_TREE_MOSS_EVIDENCE_KEYS,
} from "./stardew-completion-contracts.js";
import {
  finiteEvidenceValue,
  hasBoundedNonemptyEvidenceValue,
  hasOpaqueEvidenceValue,
  hasOpaqueIdEvidenceValue,
  hasTileEvidenceValue,
  integerEvidenceValue,
  positiveIntegerEvidence,
} from "./stardew-completion-evidence-primitives.js";

export interface TreeCompletionOps {
  declaredCompletionEvidence: (
    detail: string,
    required: readonly string[],
    validate: (evidence: Readonly<Record<string, string>>) => boolean,
  ) => boolean;
  hasToolSelectionEvidence: (evidence: Readonly<Record<string, string>>, selectedCategory: string) => boolean;
  hasStaminaConservationEvidence: (evidence: Readonly<Record<string, string>>) => boolean;
}

export function validateTreeCompletionClaim(
  actionId: "clear_tree_sapling" | "harvest_tree_moss",
  claim: Parameters<CompletionContract>[0],
  ops: TreeCompletionOps,
): boolean {
  return buildTreeSaplingAndMossContracts(ops)[actionId](claim);
}

export function buildTreeSaplingAndMossContracts(
  ops: TreeCompletionOps,
): Readonly<Record<"clear_tree_sapling" | "harvest_tree_moss", CompletionContract>> {
  return {
    clear_tree_sapling: (claim) =>
      (claim.reasonCode === "tree_sapling_cleared" &&
        ops.declaredCompletionEvidence(
          claim.detail,
          CLEAR_TREE_SAPLING_EVIDENCE_KEYS,
          (e) =>
            hasOpaqueIdEvidenceValue(e.target) &&
            e.type === "tree_sapling" &&
            hasOpaqueEvidenceValue(e.tree) &&
            integerEvidenceValue(e.growth_stage) !== null &&
            e.tool === "axe" &&
            ops.hasToolSelectionEvidence(e, "axe") &&
            integerEvidenceValue(e.tool_level) !== null &&
            finiteEvidenceValue(e.health_before) !== null &&
            hasBoundedNonemptyEvidenceValue(e.health_after) &&
            positiveIntegerEvidence(e.swings) !== null &&
            e.sapling_removed === "true" &&
            ops.hasStaminaConservationEvidence(e),
        )) ||
      (claim.reasonCode === "wild_tree_sapling_target_gone" &&
        (ops.declaredCompletionEvidence(
          claim.detail,
          GONE_SOURCE_SETTLEMENT_KEYS,
          (e) =>
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.named_tile) &&
            e.tile === "none" &&
            e.settled_by === "consumes:treeChopSourceTargets",
        ) ||
          ops.declaredCompletionEvidence(
            claim.detail,
            ["target", "named_tile", "tile"],
            (e) => hasOpaqueIdEvidenceValue(e.target) && hasTileEvidenceValue(e.named_tile) && e.tile === "none",
          ))),
    harvest_tree_moss: (claim) =>
      claim.reasonCode === "tree_moss_harvested" &&
      ops.declaredCompletionEvidence(
        claim.detail,
        HARVEST_TREE_MOSS_EVIDENCE_KEYS,
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          e.type === "mossy_tree" &&
          hasOpaqueEvidenceValue(e.tree) &&
          integerEvidenceValue(e.growth_stage_before) !== null &&
          integerEvidenceValue(e.growth_stage_after) !== null &&
          e.moss_before === "true" &&
          e.moss_after === "false" &&
          e.moss_harvested === "true" &&
          e.tool === "scythe" &&
          ops.hasToolSelectionEvidence(e, "scythe") &&
          ops.hasStaminaConservationEvidence(e) &&
          e.expected_stamina_cost === "0",
      ),
  };
}

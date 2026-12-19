export function chooseOnlyShippingBinTarget(snapshot) {
  const targets = snapshot.shippingBinTargets ?? [];
  if (targets.length !== 1) throw new Error(`ship_item_target_count_expected_1_got_${targets.length}`);
  const target = targets[0];
  if (
    !target?.targetId ||
    !Number.isInteger(target.x) ||
    !Number.isInteger(target.y) ||
    typeof target.qualifiedItemId !== "string" ||
    target.qualifiedItemId.length === 0 ||
    !Number.isInteger(target.stack) ||
    target.stack < 1
  )
    throw new Error("ship_item_target_malformed");
  return target;
}

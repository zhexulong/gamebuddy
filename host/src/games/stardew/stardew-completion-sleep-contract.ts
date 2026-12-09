import { integerEvidenceValue } from "./stardew-completion-evidence-primitives.js";

function dayCounterFieldInt(fields: readonly string[], key: string): number | null {
  const entry = fields.find((f) => f.startsWith(`${key}=`));
  return entry === undefined ? null : integerEvidenceValue(entry.slice(key.length + 1));
}

export function hasDayAdvancedCompletionEvidence(detail: string): boolean {
  const fields = detail.split(";");
  if (!(fields.includes("state=passed") && fields.includes("reason=day_advanced"))) return false;
  if (fields.includes("day_started_observed=true")) return true;
  const topologies = fields.filter((f) => f.startsWith("topology="));
  if (topologies.length === 0 || !topologies.every((t) => t === "topology=multiplayer_client")) return false;
  if (!fields.includes("ready_check_observed=true")) return false;
  const dayBefore = dayCounterFieldInt(fields, "day_before");
  const dayAfter = dayCounterFieldInt(fields, "day_after");
  const daysBefore = dayCounterFieldInt(fields, "days_before");
  const daysAfter = dayCounterFieldInt(fields, "days_after");
  return dayBefore !== null && dayAfter === dayBefore + 1 && daysBefore !== null && daysAfter === daysBefore + 1;
}

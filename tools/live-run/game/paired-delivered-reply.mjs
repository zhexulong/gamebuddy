/**
 * WHAT A DELIVERED DIALOGUE REPLY DID, AS THE RUNNER PUBLISHES IT.
 *
 * <p>
 * A gate declares what an answer must satisfy (`dialogue-gates.mjs`); this is the other half of that seam - the verdict a
 * live run writes into `PAIRED_DIALOGUE`, taking the gate's own `assert` and handing it the facts the run really has: the
 * bubbles that arrived, the truncation the Mod log recorded, and whether the question reached her at all.
 * </p>
 *
 * <p>
 * IT IS GAME-SIDE BECAUSE ITS EVIDENCE IS: the truncation fact is read from this Mod's own log line
 * (`CompanionBubble.Truncates`) and the delivery fact from this run's session. The gate tables come from the generic layer,
 * which is the allowed direction (game -> generic), and nothing here imports the runner that calls it.
 * </p>
 */
import { smapiLogPaths } from "./game-locale-attribution.mjs";
import { readModLogSource } from "./mod-log-decoding.mjs";
import { truncationsForDeliveredBubbles } from "./companion-bubble-log.mjs";

export function judgeDeliveredDialogueReply(gate, reply, context) {
  if (reply?.arrived !== true) {
    return Object.freeze({
      pass: false,
      reason: reply?.reasonCode ?? "companion_never_answered",
    });
  }
  // THE BUBBLE'S OWN TRUNCATION FACT, from the Mod log this run wrote (`CompanionBubble.Truncates`,
  // `[companion-bubble] broadcast;…;truncated=<bool>`). Absent stays absent: the gate then reports `cut not_measured`
  // rather than counting characters against a number no product rule named.
  const modLogText = smapiLogPaths()
    .map((path) => readModLogSource(path).text)
    .filter((text) => text.length > 0)
    .join("\n");
  const counted = Array.isArray(reply.truncated)
    ? reply.truncated
    : truncationsForDeliveredBubbles(
        modLogText,
        Array.isArray(reply.bubbles) ? reply.bubbles.length : 0,
        Array.isArray(reply.bubbles) ? reply.bubbles.map((bubble) => bubble.length) : null,
      );
  // WHETHER THE LINE REACHED HER is a third carrier beside the bubbles and their truncation. `promptDeliveredAtFromSessionJsonl`
  // answers it from this run's own session, and `null` means the probe could not find the prompt - which is why it is handed over
  // as `false` and printed beside the verdict rather than being allowed to change it (see the stance gate\u2019s reading).
  return gate.assert(
    {
      text: reply.text ?? "",
      bubbles: reply.bubbles,
      ...(Array.isArray(counted) ? { truncated: counted } : {}),
      // NULL IS NOT FALSE. The probe answers `null` when it cannot find the prompt from the recorded line index, and on
      // `paired-verify-71` it did exactly that for a prompt the session holds (选择恐惧症 appears twice in it): the gate was
      // told "not delivered" about a line she had received. A reading that turns "I could not find it" into "it was not
      // there" is the same lie as printing not_measured for a judged day, so only a CONFIRMED delivery travels; the rest
      // stays not_measured.
      ...(Number.isFinite(reply.questionDeliveredAtMs) ? { questionDelivered: true } : {}),
    },
    context,
  );
}

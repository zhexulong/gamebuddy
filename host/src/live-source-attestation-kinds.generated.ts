// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/live-source-attestation-kinds.v1.json --write
export const LIVE_SOURCE_ATTESTATION_KINDS = [
  "native_player_input_observed",
  "native_stop_all_observed",
  "pi_turn_accepted",
  "pi_turn_settled",
  "stop_sealed",
  "stop_settled",
  "stop_uncertain",
  "old_epoch_quiet",
  "body_settled",
] as const;

/** The nine ephemeral live-source attestation event kinds emitted by the production Game child and checked by the live-evidence parser. */
/** @public */
export type LiveSourceAttestationKind = (typeof LIVE_SOURCE_ATTESTATION_KINDS)[number];

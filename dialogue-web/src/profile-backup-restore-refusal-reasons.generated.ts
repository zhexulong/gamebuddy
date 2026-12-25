// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/profile-backup-restore-refusal-reasons.v1.json --write
export const PROFILE_BACKUP_RESTORE_REFUSAL_REASONS = [
  "document_unreadable",
  "format_unrecognized",
  "manifest_invalid",
  "deployment_mismatch",
  "authority_set_mismatch",
  "entry_invalid",
  "entry_digest_mismatch",
  "entry_size_mismatch",
  "restore_unwritable",
  "apply_failed",
] as const;

/** The closed set of whole-profile backup restore refusal reasons the Host validates and the browser maps to player copy. */
/** @public */
export type ProfileBackupRestoreRefusalReasonV1 = (typeof PROFILE_BACKUP_RESTORE_REFUSAL_REASONS)[number];

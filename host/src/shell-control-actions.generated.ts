// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/shell-control-actions.v1.json --write
export const SHELL_ACTIONS = ["quit", "check-update", "open-diagnostics"] as const;

/** The fixed parameterless shell control actions exposed by /api/shell/v1/*. */
/** @public */
export type ShellAction = (typeof SHELL_ACTIONS)[number];

/**
 * The path identity chain, spelled once for the rest of `host/src`.
 *
 * A game module may not import `windows-reparse-inspector` directly (the physical seam refuses a desktop raw
 * module reached from `games/`), so the capability and the chain inspection it performs are re-published here as
 * the generic name a game and a generic verifier can both reach.
 */
export {
  inspectWindowsPathIdentityChain,
  type WindowsPathObjectIdentity,
  type WindowsReparseInspectorCapability,
} from "../windows-reparse-inspector/index.js";

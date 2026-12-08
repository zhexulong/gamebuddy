/**
 * THE ONE READ: the relationship tone a Chat session mounts with.
 *
 * <p>
 * It runs ONCE per mount, on the materializer's own path, because the prompt is built once and the KV prefix is frozen for
 * the session's whole life. It deliberately does not run per turn: a reader here would be the mechanism by which a
 * mid-session edit reached the prefix, and that is the invariant Gate D exists to protect.
 * </p>
 *
 * <p>
 * IT READS THE SAME ROWS THE PANEL EDITS. The projection is the vendor's own (`createGameBuddyPlayerMemoryReadProjection`),
 * the same store and the same partition the management facade resolves, so a sentence the player saved in the Memory panel
 * is the sentence the next session mounts - there is no second store, no cache between them and no copy to go stale.
 * </p>
 *
 * <p>
 * ABSENT IS NOT A FAILURE. No profile yet, no memory database, a partition this build cannot open, a row that stopped
 * validating - every one of those answers `null`, which means "no tone block", which is the state a card starts in. Only a
 * tone that was READ and judged wrong is a refusal, and that refusal is the fact text choosing to skip it rather than a
 * mount failing over a sentence nobody needs.
 * </p>
 */
import { createGameBuddyPlayerMemoryReadProjection } from "@cortexkit/pi-magic-context/memory";
import { readIdentityProfile } from "./identity-profile.js";
import { proposeRelationshipToneUpdate, renderRelationshipToneProposalBlock } from "./relationship-tone-proposal.js";
import { selectRelationshipTone } from "./relationship-tone.js";

export type RelationshipToneSource = Readonly<{
  /** The product runtime root the memory database lives under. */
  runtimeRoot: string;
  /** The continuity whose partition holds the rows. */
  continuityId: string;
  /** The identity profile path this runtime root provisioned, read for the binding the projection validates. */
  identityProfilePath: string;
}>;

/**
 * The projection shape this read needs, named so a test can stand in for it at the boundary without a database -
 * the same injection the management service already accepts.
 */
export type RelationshipToneProjection = Readonly<{
  listMemories(input: Readonly<{ continuityId: string; profileId: string; profileRevision: number }>): Promise<
    readonly Readonly<{ content: string; category: "semantic" | "interaction"; status: "active" | "permanent" | "archived" }>[]
  >;
}>;

export async function readSessionRelationshipTone(
  source: RelationshipToneSource,
  injectedProjection?: RelationshipToneProjection,
): Promise<Readonly<{ tone: string | null; proposal: string | null }> | null> {
  let profile;
  try {
    profile = await readIdentityProfile(source.identityProfilePath);
  } catch {
    // No profile yet, or one this build cannot parse: nothing to bind a memory partition to.
    return null;
  }

  const projection =
    injectedProjection ??
    createGameBuddyPlayerMemoryReadProjection({
      continuityId: source.continuityId,
      runtimeCwd: source.runtimeRoot,
      profileId: profile.profileId,
      profileRevision: profile.revision,
    });

  let rows;
  try {
    rows = await projection.listMemories({
      continuityId: source.continuityId,
      profileId: profile.profileId,
      profileRevision: profile.revision,
    });
  } catch {
    // A memory database that is not there yet is a continuity whose first session has not written one.
    return null;
  }

  // THE SAME ROWS ANSWER BOTH QUESTIONS: the mounted tone, and whether something recent would justify a new one. Two reads
  // would let a row appear between them and describe a curve the session does not have.
  const mounted = selectRelationshipTone(rows)?.text ?? null;
  const proposal = proposeRelationshipToneUpdate({ rows, mounted });
  return Object.freeze({
    tone: mounted,
    proposal: proposal === null ? null : renderRelationshipToneProposalBlock(proposal),
  });
}

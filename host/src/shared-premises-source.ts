import { createGameBuddyPlayerMemoryReadProjection } from "@cortexkit/pi-magic-context/memory";
import { readIdentityProfile } from "./identity-profile.js";
import { selectSharedPremises, type SharedPremiseRow } from "./shared-premises.js";
import { proposeSharedPremisesUpdate, renderSharedPremisesProposalBlock } from "./shared-premises-proposal.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "./shared-premises-store.js";

export type SharedPremisesSource = Readonly<{
  runtimeRoot: string;
  continuityId: string;
  identityProfilePath: string;
  saveId?: string | null;
  currentTotalDays?: number | null;
}>;

export type SharedPremisesProjection = Readonly<{
  listMemories(
    input: Readonly<{ continuityId: string; profileId: string; profileRevision: number }>,
  ): Promise<readonly SharedPremiseRow[]>;
}>;

/**
 * Resolves the active Shared Premises + in-world noticing proposal once at mount or at settled `day_started`.
 * Honors `player > historian` precedence, `saveId` scoping for save-local premises, and `writtenAtTotalDays` rollback fences.
 */
export async function readSessionSharedPremises(
  source: SharedPremisesSource,
  injectedProjection?: SharedPremisesProjection,
): Promise<Readonly<{ tone: string | null; proposal: string | null; playerLocked: boolean }> | null> {
  let profile;
  try {
    profile = await readIdentityProfile(source.identityProfilePath);
  } catch {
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

  let rows: readonly SharedPremiseRow[] = [];
  let storageMissing = false;
  try {
    rows = await projection.listMemories({
      continuityId: source.continuityId,
      profileId: profile.profileId,
      profileRevision: profile.revision,
    });
  } catch {
    storageMissing = true;
  }

  const saveRecord = source.saveId
    ? await new SharedPremisesStore(sharedPremisesStorePath(source.runtimeRoot))
        .read(source.saveId, {
          ...(source.currentTotalDays === undefined ? {} : { currentTotalDays: source.currentTotalDays }),
        })
        .catch(() => null)
    : null;

  if (storageMissing && (saveRecord === null || saveRecord.premisesText === null)) {
    return null;
  }

  const combinedRows: SharedPremiseRow[] = [...rows];
  if (saveRecord && saveRecord.premisesText !== null) {
    combinedRows.push({
      content: saveRecord.premisesText,
      category: "interaction",
      status: "permanent",
      origin: saveRecord.origin,
      playerAuthored: saveRecord.playerLocked,
      ...(source.saveId === undefined ? {} : { saveId: source.saveId }),
      writtenAtTotalDays: saveRecord.writtenAtTotalDays,
      canonicalEvidenceIds: saveRecord.canonicalEvidenceIds,
      latestEvidenceAtMs: saveRecord.latestEvidenceAtMs,
    });
  }

  const selected = selectSharedPremises(combinedRows, {
    ...(source.saveId === undefined ? {} : { saveId: source.saveId }),
    ...(source.currentTotalDays === undefined ? {} : { currentTotalDays: source.currentTotalDays }),
  });
  const mounted = selected?.text ?? null;
  const proposal = proposeSharedPremisesUpdate({ rows: combinedRows, mounted });
  return Object.freeze({
    tone: mounted,
    proposal: proposal === null ? null : renderSharedPremisesProposalBlock(proposal),
    playerLocked: selected?.playerLocked ?? saveRecord?.playerLocked ?? false,
  });
}

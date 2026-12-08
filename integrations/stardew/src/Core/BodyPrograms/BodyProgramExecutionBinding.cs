using System;
using System.Collections.Generic;

namespace GameBuddy.Stardew.Core.BodyPrograms;

/// <summary>
/// WHICH EXECUTION A DEAD PROGRAM MAY RELEASE, as one question asked of the journal's own records.
///
/// <para>
/// The Mod's leftover-release cancels an active execution when no program is live. That is right for the case it was
/// written for and wrong for every other: MEASURED 2026-12-08 on the two-player <c>accompany_player</c> gate, a bare
/// <c>execution_request</c> (the Host's own route, and the one every shared-world gate runner uses) opened a walk with no
/// program in the journal at all, so the release fired on the first frame - <c>approach=cancelled</c> one step in, reason
/// <c>program_terminal_while_native_in_flight</c> - and the walk it asked for never happened.
/// </para>
///
/// <para>
/// THE JOURNAL ALREADY CARRIES THE DISTINGUISHING FACT. A node that dispatched natively records
/// <see cref="NodeExecutionBinding.ExecutionId"/>; a bare request has no node and therefore no binding. So "may this be
/// released as a program's leftover" is exactly "did any node ever bind it", and no caller has to guess from timing.
/// </para>
/// </summary>
public static class BodyProgramExecutionBinding
{
    /// <summary>Whether a node of any program in <paramref name="programs"/> bound this execution.</summary>
    public static bool Binds(IEnumerable<BodyProgramJournalProgram> programs, string executionId)
    {
        if (string.IsNullOrEmpty(executionId)) return false;
        foreach (BodyProgramJournalProgram program in programs)
        {
            foreach (BodyProgramJournalNode node in program.Nodes)
                if (string.Equals(node.ExecutionBinding?.ExecutionId, executionId, StringComparison.Ordinal))
                    return true;
        }

        return false;
    }
}

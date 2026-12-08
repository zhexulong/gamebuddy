using System;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// WHICH EXECUTION A DEAD PROGRAM MAY RELEASE.
///
/// <para>
/// The Mod's leftover-release cancels an active execution when no program is live - correct for the case it was written for
/// (a program that finished and left its native walk running) and wrong for every other one. Measured 2026-12-08 on the
/// two-player <c>accompany_player</c> gate: a bare <c>execution_request</c> opened a walk with no program in the journal, so
/// the release fired on the first frame and the walk died one step in. The journal itself carries the distinction:
/// <c>NodeExecutionBinding.ExecutionId</c> exists for a node's dispatch and is absent for a bare request.
/// </para>
/// </summary>
public class BodyProgramExecutionBindingTests
{
    private const string ProgramExecution = "exec-program";
    private const string BareExecution = "exec-bare";

    [Fact]
    public void An_execution_a_terminal_program_was_dispatching_is_the_one_the_release_may_take()
    {
        BodyProgramJournalProgram[] programs = Programs(BodyProgramState.Failed, ProgramExecution);

        Assert.True(BodyProgramExecutionBinding.Binds(programs, ProgramExecution));
        Assert.False(BodyProgramExecutionBinding.Binds(programs, BareExecution));
    }

    [Fact]
    public void An_execution_no_node_ever_bound_is_not_a_program_leftover()
    {
        // The live shape: the journal has no program at all and a bare request is walking the body.
        BodyProgramJournalProgram[] programs = Programs(null, null);

        Assert.False(BodyProgramExecutionBinding.Binds(programs, BareExecution));
    }

    [Fact]
    public void An_empty_execution_id_binds_nothing()
    {
        BodyProgramJournalProgram[] programs = Programs(BodyProgramState.Active, ProgramExecution);

        Assert.False(BodyProgramExecutionBinding.Binds(programs, string.Empty));
    }

    private static BodyProgramJournalProgram[] Programs(BodyProgramState? programState, string? binding) =>
        programState is null
            ? Array.Empty<BodyProgramJournalProgram>()
            : new[]
            {
                new BodyProgramJournalProgram(
                    new VerifiedBodyProgram("program", 1, Array.Empty<VerifiedBodyProgramNode>()),
                    programState.Value,
                    0,
                    binding is null
                        ? Array.Empty<BodyProgramJournalNode>()
                        : new[]
                        {
                            new BodyProgramJournalNode(
                                "step",
                                BodyProgramNodeState.Succeeded,
                                NodeAttempt: 1,
                                AdmissionAttempt: 1,
                                GrantId: "grant_1",
                                new NodeExecutionBinding("program", "step", 1, "req_1", "idem_1", binding)),
                        },
                    Array.Empty<RuntimeFact>()),
            };
}

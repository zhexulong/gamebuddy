using System;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// The <c>answer_question_yes</c> step: press "Yes" on the question whose text names the token the script meant, through
/// the engine's own <c>afterQuestion</c> behaviour.
///
/// <para>
/// It lives beside the channel rather than inside it because it owns two things the channel does not - a bounded wait and
/// the token match - and because it had grown the channel by a fifth of its own size. The channel supplies the two
/// effects (`noteWait`, `settle`) so this type never needs to know how a step is journalled.
/// </para>
///
/// <para>
/// IT ANSWERS THE QUESTION THE SCRIPT NAMED, NOT WHATEVER IS PENDING. Measured `gift-gate-130822`: answering any open
/// question answered the game's own startup prompt and reported `answered_yes` about something nobody asked. A gift
/// question also arrives later than the step that names it, so a non-matching frame is a bounded wait rather than a
/// refusal.
/// </para>
/// </summary>
internal sealed class QuestionAnswerStep
{
    private const int MaxWaitFrames = 1800;

    private readonly Action<string> noteWait;
    private readonly Action<HostPlayerScriptStep, string> settle;
    private int waitedFrames;

    internal QuestionAnswerStep(Action<string> noteWait, Action<HostPlayerScriptStep, string> settle)
    {
        this.noteWait = noteWait;
        this.settle = settle;
    }

    internal string? Answer(HostPlayerScriptStep step)
    {
        GameLocation? location = Game1.currentLocation;
        string asked = Game1.activeClickableMenu is DialogueBox box ? box.getCurrentString() ?? string.Empty : string.Empty;
        bool matches = step.Argument.Length > 0 && asked.Contains(step.Argument, StringComparison.OrdinalIgnoreCase);
        if (location?.afterQuestion is not { } behavior || !matches)
        {
            if (this.waitedFrames < MaxWaitFrames)
            {
                this.waitedFrames += 1;
                this.noteWait("waiting_for_a_question");
                return null;
            }
            string seen = asked.Length > 40 ? asked[..40] : asked;
            return $"question_did_not_match:{seen}";
        }
        this.waitedFrames = 0;
        location.afterQuestion = null;
        behavior(Game1.player, "Yes");
        this.settle(step, "answered_yes");
        return null;
    }
}

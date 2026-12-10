using System;
using System.Linq;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// THE ONE IDENTITY OF THE ENGINE'S OWN BED PROMPT, AND THE ONE OWNER OF THE DAY IT ENDS.
///
/// <para>
/// `GameLocation.cs:3763-3765` raises it as the `Sleep` touch action:
/// `createQuestionDialogue(LoadString("Strings\Locations:FarmHouse_Bed_GoToSleep"), createYesNoResponses(), "Sleep", null)`.
/// The dialog key is the engine's own identity for that question - `answerDialogue` dispatches `Sleep_Yes` from exactly
/// this field (`GameLocation.cs:12692`) - so it is the only thing this class compares. The page text is localized, and
/// the keys the box offers are `Yes`/`No` on every question in the game, so neither is an identity and a list of them
/// would be a second spelling of the same fact.
/// </para>
///
/// <para>
/// WHY THERE IS ONE OWNER AT ALL. Answering `Yes` runs `Sleep_Yes` -> `startSleep` -> `NewDay`: the answer IS a calendar
/// crossing. `advance_day` (`SleepAndAdvanceDayLifecycle`) is the action that crosses a night WITH a receipt, so every
/// other route to that box is a second owner of the same day ending. Measured 2026-11-09 (`round41`): the dialogue pager
/// offered the prompt to the Agent, the Agent answered `Yes` at 21:00, the day crossed with no execution behind it, and
/// the still-pending `sleep` intent crossed a SECOND day 9 s later - six `day_started` facts for three nights, the run's
/// own tally reading 2 crossings against the world's 6.
/// </para>
/// </summary>
internal static class NativeSleepPrompt
{
    /// <summary>The dialog key `GameLocation.cs:3765` raises the bed prompt with, and the prefix of the engine's own answer dispatch (`Sleep_Yes`).</summary>
    internal const string QuestionKey = "Sleep";

    /// <summary>The affirmative key <c>createYesNoResponses()</c> offers (`GameLocation.cs:4422`).</summary>
    internal const string AcceptResponseKey = "Yes";

    /// <summary>
    /// Test seam for the live question-key read, the pattern <see cref="WorldModel"/> already uses for
    /// <c>ModalActionOwnedCheck</c>: production leaves it null and the game is read.
    /// </summary>
    internal static Func<string?>? QuestionKeyProvider { get; set; }

    /// <summary>Whether this native dialog key is the bed prompt's.</summary>
    internal static bool IsQuestionKeySleep(string? questionKey) =>
        string.Equals(questionKey, QuestionKey, StringComparison.Ordinal);

    /// <summary>
    /// Whether the question standing on screen IS the engine's bed prompt.
    ///
    /// The question is the box's own (`isQuestion`), because the same location key can outlive an informational box,
    /// and an informational box is not a question anything answers.
    /// </summary>
    internal static bool IsStanding(DialogueBox? box) =>
        box is { isQuestion: true } && IsQuestionKeySleep(CurrentQuestionKey());

    /// <summary>
    /// Whether the menu standing on screen is the ready barrier of THIS night, i.e. the phase the bed answer leads into
    /// rather than a modal that holds her out of the night.
    ///
    /// <para>
    /// `GameLocation.startSleep` publishes her readiness under the bed prompt's own question key and then puts the
    /// engine's `ReadyCheckDialog` in the menu slot; that dialog's own ok button is what publishes the readiness
    /// (`Game1.netReady.SetLocalReady(checkName, ready: true)`, `ReadyCheckDialog.cs:51`), and the day crosses once every
    /// required farmer has said it. The check name IS the bed prompt's key, so this compares the one identity rather
    /// than a second spelling of it.
    /// </para>
    ///
    /// <para>
    /// THE CHECK NAME IS THE WHOLE IDENTITY, and the engine's own cancel flag is deliberately NOT part of it. That flag
    /// is `Game1.netReady.IsReadyCheckCancelable(checkName) && allowCancel` on the live dialog - a reading of the
    /// SYNCHRONIZER, which answers false as soon as the check locks. Folding it in would make the night lose its own
    /// barrier exactly while the barrier was underway, which is the deadlock this member exists to end. The pass-out
    /// path installs the same check name (`ReadyCheckDialog("sleep", allowCancel: false)`, `Game1.cs:10357-10360`) and
    /// that case is already owned by the layer that yields to it (`SleepAndAdvanceDayLifecycle.IsPassOutHazard`), not by
    /// a second reading of the same dialog here.
    /// </para>
    /// </summary>
    internal static bool IsReadyBarrier(IClickableMenu? menu) =>
        menu is ReadyCheckDialog barrier && IsQuestionKeySleep(barrier.checkName);

    /// <summary>
    /// Answer the standing prompt with the engine's own <c>Yes</c>: the exact two public steps the native input paths take,
    /// in order - <c>GameLocation.answerDialogue(Response)</c> dispatches <c>Sleep_Yes</c> (<c>GameLocation.cs:12692</c>) and
    /// <c>DialogueBox.beginOutro()</c> runs the box's own close on the answer.
    ///
    /// <para>
    /// ONE SPELLING, TWO CALLERS. The cross-day lifecycle answers this box (<c>SleepAndAdvanceDayLifecycle.AnswerSleepPrompt</c>)
    /// and so does the Host player's script step (<c>HostPlayerScriptChannel.PerformSleep</c>), and the box admits exactly one
    /// answer: a second implementation would be a second owner of the day ending this call is.
    /// </para>
    ///
    /// <para>
    /// The answer is found by the engine's key (<see cref="AcceptResponseKey"/>) in the box's own responses, then in
    /// <c>Game1.questionChoices</c> - the two places a yes/no box keeps it. A box that offers no <c>Yes</c> is refused by name
    /// rather than answered with whatever else it offers.
    /// </para>
    /// </summary>
    /// <returns>False when nothing was dispatched, with <paramref name="refusal"/> naming what a reader must fix.</returns>
    /// <summary>
    /// WHAT THE ANSWER WAS HANDED TO, kept for the caller's own log: the location that answered, the question it thought it was
    /// answering, the response key, and what `answerDialogue` returned. Measured 2026-11-26 (run 42): the answer was dispatched and
    /// the engine's own `startSleep` never ran, so the reader needs these four readings beside the state that depends on them.
    /// </summary>
    internal static string LastAnswerTrace { get; private set; } = string.Empty;

    internal static bool TryAccept(DialogueBox box, out bool answered, out string refusal)
    {
        answered = false;
        refusal = string.Empty;
        Response? yes = box.responses?.FirstOrDefault(
                response => string.Equals(response.responseKey, AcceptResponseKey, StringComparison.Ordinal))
            ?? Game1.questionChoices?.FirstOrDefault(
                response => string.Equals(response.responseKey, AcceptResponseKey, StringComparison.Ordinal));
        if (yes is null)
        {
            refusal = "yes_choice_missing";
            return false;
        }
        GameLocation? location = Game1.currentLocation;
        if (location is null)
        {
            refusal = "sleep_no_location";
            return false;
        }
        answered = location.answerDialogue(yes);
        LastAnswerTrace =
            $"location={location.NameOrUniqueName};question={location.lastQuestionKey ?? "none"};"
            + $"response={yes.responseKey};answered={answered.ToString().ToLowerInvariant()};"
            // THE FRAME THE ANSWER LANDED IN, before anything can reset it: if the count is already 2 here and 1 on the next
            // frame the check is being re-created under her; if it is 1 here, the write never reached the synced check.
            + $"ready_now={Game1.netReady.GetNumberReady("sleep")}/"
            + $"{Game1.netReady.GetNumberRequired("sleep")};"
            + $"local_ready_now={Game1.netReady.IsReady("sleep").ToString().ToLowerInvariant()};"
            // THE DISCRIMINATOR: `BaseReadyCheck.SetLocalReady` answers false when the check is LOCKED, i.e. when the engine has
            // already taken her readiness - which is indistinguishable from "never called" through `IsReady` alone.
            // `IsCancelable` is the public reading of exactly that state (`ReadySynchronizer.cs:42`).
            + $"cancelable={Game1.netReady.IsReadyCheckCancelable("sleep").ToString().ToLowerInvariant()}";
        // THE BOX CLOSES ITSELF WHEN THE ANSWER OPENED SOMETHING ELSE. On a multiplayer night the engine's own answer sets
        // `Game1.netReady.SetLocalReady("sleep", true)` and then puts a `ReadyCheckDialog` in the menu slot
        // (`GameLocation.cs:11351-11353`), so an outro here closes the dialog the answer just created - measured 2026-11-26:
        // her client reported `local_ready=false` on every barrier frame although this method answered the prompt.
        if (ReferenceEquals(Game1.activeClickableMenu, box))
            box.beginOutro();
        // AN ANSWER THE LOCATION SWALLOWED IS NOT AN ANSWER. `answerDialogue` composes `<question>_<response>` and hands it to
        // `answerDialogueAction` (`GameLocation.cs:12692-12712`); on a multiplayer night the engine's own `Sleep_Yes` branch
        // (`:12357`) sets readiness and opens the ready check. Measured 2026-11-26 (run 45): `answered=true` for question `Sleep`
        // with the check still `cancelable=true` - i.e. not locked, i.e. the engine's branch never ran - and the night then waited
        // forever. That condition is named rather than left to look like patience.
        if (answered
            && Game1.netReady.IsReadyCheckCancelable("sleep")
            && (location.lastQuestionKey ?? string.Empty).StartsWith("Sleep", StringComparison.Ordinal))
        {
            // THE LOCATION SWALLOWED ITS OWN ANSWER, SO THE ENGINE'S OWN METHOD IS CALLED. `startSleep` is private and is the only
            // place that publishes readiness and opens the ready check (`GameLocation.cs:11346-11353`); this is that method, invoked
            // rather than copied, because a second copy of those two lines is the defect that brought us here.
            // THE MOST-DERIVED `startSleep`, NOT THE BASE ONE. `typeof(GameLocation)` returns the base declaration, and a farm house
            // overrides its own - the same defect family as the chat prefix that hung on the base `receiveChatMessage` while the
            // override did the work. Measured 2026-11-26 (run 68): `start_sleep_invoked=true` with `cancelable_after=true`, i.e.
            // the call ran and published no readiness, which a base no-op looks exactly like.
            System.Reflection.MethodInfo? startSleep =
                HarmonyEngineTargetCatalog.ResolveHierarchyMethod(location.GetType(), HarmonyEngineTargetCatalog.GameLocationStartSleep);
            // THE THREE FACTS THAT SEPARATE "the branch is guarded" FROM "the call never happened". The engine guards its own
            // readiness publish with `if (Game1.IsMultiplayer)` (`GameLocation.cs:11349`), so a single-player Host publishes
            // nothing no matter how often this is invoked; `found` and `invoked` say whether the call was even possible.
            LastAnswerTrace +=
                $"multiplayer={Game1.IsMultiplayer.ToString().ToLowerInvariant()};"
                + $"start_sleep_found={(startSleep is not null).ToString().ToLowerInvariant()};";
            bool invoked = false;
            if (startSleep is not null)
            {
                startSleep.Invoke(location, null);
                invoked = true;
                LastAnswerTrace +=
                    $"start_sleep_invoked=true;"
                    + $"cancelable_after={Game1.netReady.IsReadyCheckCancelable("sleep").ToString().ToLowerInvariant()};"
                    + $"required_after={Game1.netReady.GetNumberRequired("sleep")};"
                    + $"ready_after={Game1.netReady.GetNumberReady("sleep")}";
                if (!Game1.netReady.IsReadyCheckCancelable("sleep"))
                    return true;
                // THE READY DIALOG IS THE ENGINE TAKING THE ANSWER, NOT A REFUSAL. Measured 2026-11-26 (run 69):
                // `cancelable_after=true; required_after=2; ready_after=1` with a `ReadyCheckDialog` open - the readiness is
                // published when the dialog is confirmed, not inside `startSleep`, so asking `IsReadyCheckCancelable` here read
                // "pending confirmation" as "answer swallowed" and refused a night the engine had already started.
                if (Game1.activeClickableMenu is ReadyCheckDialog)
                    return true;
            }
            if (!invoked)
                LastAnswerTrace += "start_sleep_invoked=false";
            // LOWERCASE, because this string travels as an execution receipt reasonCode and the Host admits only
            // [a-z0-9_:-]{1,128} (host/src/protocol.ts:isReasonCode): measured 2026-11-26, FarmHouse/Sleep_Yes in here
            // refused the whole receipt and closed the bridge on the first frame.
            refusal = $"sleep_answer_swallowed:{location.NameOrUniqueName}:{(location.lastQuestionKey ?? "none")}_{yes.responseKey}"
                .ToLowerInvariant();
            return false;
        }
        return true;
    }

    private static string? CurrentQuestionKey()
    {
        if (QuestionKeyProvider is not null)
            return QuestionKeyProvider();
        try
        {
            return Game1.currentLocation?.lastQuestionKey;
        }
        catch (Exception)
        {
            // A plain field read on the live location, which is absent before a save is loaded. "Not the prompt" is the
            // honest answer there, and it must not take the game loop down.
            return null;
        }
    }
}

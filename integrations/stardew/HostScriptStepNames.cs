namespace GameBuddy.Stardew;

/// <summary>The document vocabulary: one spelling per step kind, shared by the parser and the channel.</summary>
internal static class HostScriptStepNames
{
    internal const string AnswerQuestionYesStep = "answer_question_yes";
    internal const string EmoteStep = "emote";
    internal const string SetStaminaStep = "set_stamina";
    internal const string SetTomorrowRainStep = "set_tomorrow_rain";
    internal const string ArmCrowNightStep = "arm_crow_night";
    internal const string ChatEnterStep = "chat_enter";
    internal const string ChestStep = "chest_take";
    internal const string ChatOpenStep = "chat_open";
    internal const string WalkStep = "walk_to_tile";
    internal const string SleepStep = "sleep";
    internal const string SayStep = "say";
    internal const string Schema = "gamebuddy-host-player-script/v2";
}

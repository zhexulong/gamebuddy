import type { ReactElement } from "react";
import type { CompanionProfileV1 } from "../management-pipeline-api";
import type { CharacterLabels } from "./character-domain-labels";

/**
 * HER HABITS, READ-ONLY (design/32, Gate C item 3's read half).
 *
 * <p>
 * A card can give her moments she acts on by herself - "闲下来的时候会找张椅子坐下歇歇" - and until this section existed those
 * rules were on disk, honoured by the Mod, and invisible to the player. The list is derived, not stored: the Host renders
 * each rule from the closed vocabulary, so what is shown is what the world will do.
 * </p>
 * <p>
 * IT SHOWS A SWITCHED-OFF HABIT RATHER THAN HIDING IT. A hidden row leaves no way to switch it back, and a switch that no
 * longer names any rule (what a re-imported card leaves behind) is reported in its own line instead of being silently
 * dropped - a control that does nothing is worse than a sentence that says so.
 * </p>
 * <p>
 * NO CONTROLS YET: the toggles need the write route that carries the player's override to the profile, and a section that
 * offered a switch nothing persists would be a lie. What this section can honestly do is say what she does on her own.
 * </p>
 */
export function CompanionHabitsSection({
  habits,
  labels,
}: Readonly<{ habits: CompanionProfileV1["habits"]; labels: CharacterLabels }>): ReactElement {
  if (!habits.present)
    return (
      <section data-companion-inspector-habits>
        <h3>{labels.companionInspectorHabitsTitle}</h3>
        <p data-companion-inspector-habits-absent>{labels.companionInspectorHabitsAbsent}</p>
      </section>
    );

  return (
    <section data-companion-inspector-habits>
      <h3>{labels.companionInspectorHabitsTitle}</h3>
      <ul data-companion-inspector-habits-list>
        {habits.items.map((habit) => (
          <li key={habit.id} data-companion-habit-id={habit.id} data-companion-habit-disabled={habit.disabled}>
            <span>{habit.text}</span>
            {habit.disabled ? (
              // Marked, not removed: the row has to stay reachable for the day the toggles land, and "she would do this
              // but you switched it off" is a fact the player asked for.
              <span data-companion-habit-off> · {labels.companionInspectorAbsent}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {habits.staleDisabledIds.length > 0 ? (
        <p data-companion-inspector-habits-stale>{labels.companionInspectorHabitsStaleSwitch}</p>
      ) : null}
    </section>
  );
}

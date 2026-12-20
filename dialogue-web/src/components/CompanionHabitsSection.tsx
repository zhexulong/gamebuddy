import { type ReactElement, useState } from "react";
import type { Locale } from "../i18n";
import { problemTextWithCode } from "../composed-problem-view";
import { type CompanionProfileV1, type ManagementPipelineApi, TavernProblemError } from "../management-pipeline-api";
import type { CharacterLabels } from "./character-domain-labels";
import { messages } from "../i18n";

/**
 * HER HABITS: what she does on her own, and the player's switches on it (design/32, Gate C item 3).
 *
 * <p>
 * A card can give her moments she acts on by herself - "闲下来的时候会找张椅子坐下歇歇" - and until this section existed those
 * rules were on disk, honoured by the Mod's scan, and invisible to the player. The list is derived, not stored: the Host
 * renders each rule from the closed vocabulary, so what is shown is what the world will do.
 * </p>
 * <p>
 * THE SWITCH IS AN OVERRIDE, NOT AN EDIT OF THE CARD. Turning one off writes the rule's id into the profile's disabled set,
 * so her card still carries every rule it wrote (and the card export still writes them back), and "restore the card's own
 * habits" is emptying that set. The save is CASed on the profile revision the panel read, and the panel re-renders from the
 * Host's reply rather than from what it asked for - a switch the file did not take must not look taken.
 * </p>
 * <p>
 * A SWITCHED-OFF HABIT IS SHOWN, and a switch that no longer names any rule is reported rather than dropped: a control that
 * does nothing is worse than a sentence that says so.
 * </p>
 */
export function CompanionHabitsSection({
  habits,
  profileRevision,
  handle,
  api,
  csrfToken,
  labels,
  locale,
}: Readonly<{
  habits: CompanionProfileV1["habits"];
  profileRevision: number | null;
  handle: string;
  api: ManagementPipelineApi;
  csrfToken: string;
  labels: CharacterLabels;
  locale: Locale;
}>): ReactElement {
  const [items, setItems] = useState(habits.items);
  const [revision, setRevision] = useState(profileRevision);
  const [staleDisabledIds, setStaleDisabledIds] = useState(habits.staleDisabledIds);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (!habits.present)
    return (
      <section data-companion-inspector-habits>
        <h3>{labels.companionInspectorHabitsTitle}</h3>
        <p data-companion-inspector-habits-absent>{labels.companionInspectorHabitsAbsent}</p>
      </section>
    );

  const save = async (disabledHookIds: readonly string[]): Promise<void> => {
    if (revision === null || pending) return;
    setPending(true);
    setProblem(null);
    try {
      const saved = await api.updateCompanionHabits(
        handle,
        { apiVersion: 1, expectedProfileRevision: revision, disabledHookIds: [...disabledHookIds] },
        csrfToken,
      );
      setItems(saved.items);
      setRevision(saved.profileRevision);
      setStaleDisabledIds(saved.staleDisabledIds);
    } catch (error) {
      // A stale save is the ordinary stale edit: say so, keep the row where the player left it, and let them try again
      // from the revision the file holds on the next read.
      setProblem(
        error instanceof TavernProblemError
          ? problemTextWithCode(labels.habitsSaveFailed, error, messages(locale))
          : labels.habitsSaveFailed,
      );
    } finally {
      setPending(false);
    }
  };

  const toggle = (id: string, disabled: boolean): void => {
    const next = items.filter((item) => (item.id === id ? disabled : item.disabled)).map((item) => item.id);
    void save(next);
  };

  const anyDisabled = items.some((item) => item.disabled);

  return (
    <section data-companion-inspector-habits>
      <h3>{labels.companionInspectorHabitsTitle}</h3>
      <ul data-companion-inspector-habits-list>
        {items.map((habit) => (
          <li key={habit.id} data-companion-habit-id={habit.id} data-companion-habit-disabled={habit.disabled}>
            <label>
              <input
                type="checkbox"
                className="companion-habit-switch"
                checked={!habit.disabled}
                disabled={pending || revision === null}
                aria-label={
                  revision === null ? `${habit.text}: ${labels.companionInspectorHabitsNotLoaded}` : undefined
                }
                onChange={(event) => toggle(habit.id, !event.target.checked)}
                data-companion-habit-switch
              />
              <span>{habit.text}</span>
            </label>
          </li>
        ))}
      </ul>
      {anyDisabled ? (
        <button
          type="button"
          className="small-button"
          disabled={pending || revision === null}
          aria-label={
            revision === null
              ? `${labels.companionInspectorHabitsRestore}: ${labels.companionInspectorHabitsNotLoaded}`
              : undefined
          }
          onClick={() => void save([])}
          data-companion-habits-restore
        >
          {labels.companionInspectorHabitsRestore}
        </button>
      ) : null}
      {staleDisabledIds.length > 0 ? (
        <p data-companion-inspector-habits-stale>{labels.companionInspectorHabitsStaleSwitch}</p>
      ) : null}
      {problem === null ? null : <p data-companion-habits-problem>{problem}</p>}
    </section>
  );
}

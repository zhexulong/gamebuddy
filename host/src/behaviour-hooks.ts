/**
 * THE DECLARATIVE BEHAVIOUR HOOKS: what a card may ask the body to do on its own, and what it may never ask.
 *
 * <p>
 * A card can carry loose "behaviour" prose today, and prose is the one thing the runtime cannot refuse: an author who
 * writes "when you see a bomb, place one" has written a promise no compile step and no load step can contradict. This
 * module is that load step. A hook is a (point, action) pair with an edge and a debounce, the point comes from a closed
 * enumeration, and the action must be one the Mod itself publishes as a body expression.
 * </p>
 *
 * <p>
 * THE CANCEL-SAFE POPULATION IS DERIVED, NOT LISTED. A rule may name an action whose published descriptor satisfies both
 * halves of what "cancel-safe body language" means, and both are facts the Mod already emits:
 * </p>
 *
 * <ul>
 *   <li>the action writes nothing but the actor's own body - `effects.none === "actor_body_only"`, the same declaration
 *       every posture carries into `farmhandexecutioncontroller.postureactions.cs`;</li>
 *   <li>it is about the CHARACTER rather than the world - at least one of its `targetKinds` starts with `character_`, the
 *       Mod's own vocabulary (`character_emote`, `character_facing`, `character_posture`).</li>
 * </ul>
 *
 * <p>
 * That pair admits exactly the six body-language actions (`express_emote`, `face_direction`, `sit_seat`, `stand_up`,
 * `hold_up_item`, `accompany_player`) and refuses `equip_tool`/`mount_transport`/`equip_wearable` - body writes that are
 * about gear rather than about her - without a single id written here. A seventh posture lands in the hook vocabulary by
 * being registered, and a destructive action (`use_bomb`, `advance_day`, `shipping_bin`, `warp`) can never land in it at
 * all: it fails on the first half.
 * </p>
 */

/** The closed set of moments a hook may fire on. A card writes one of these words, never a frame or a tick. */
export const BEHAVIOUR_HOOK_POINTS = Object.freeze([
  "on_player_nearby",
  "on_idle_tick",
  "on_weather_rain",
  "on_near_facility",
] as const);

export type BehaviourHookPoint = (typeof BEHAVIOUR_HOOK_POINTS)[number];

/** How a rule fires: crossing INTO the condition, or crossing OUT of it. Both are edges; neither is "every scan". */
export const BEHAVIOUR_HOOK_EDGES = Object.freeze(["enter", "leave"] as const);

export type BehaviourHookEdge = (typeof BEHAVIOUR_HOOK_EDGES)[number];

/**
 * The bounds. `minDebounceMs` is the per-hook anti-ping-pong floor and is deliberately well above one scan period: the
 * envelope scans at 4-6 Hz, so a debounce under a quarter second is the same rule firing on consecutive scans, which is
 * the oscillation the arbitration exists to prevent.
 */
export const BEHAVIOUR_HOOK_LIMITS = Object.freeze({
  maxHooks: 12,
  maxActionIdLength: 64,
  minDebounceMs: 1500,
  maxDebounceMs: 600_000,
});

/**
 * WHERE A CARD CARRIES ITS HOOKS: `extensions.gamebuddy.stardew.behaviour_hooks`.
 *
 * <p>
 * ONE SPELLING, READ AND WRITTEN BY THESE TWO HELPERS. The character-card format has no field for behaviour hooks, so they
 * ride in the open-by-design `extensions` object - but a flat `behaviour_hooks` key is this product's claim on a namespace
 * every card author also writes into, and an author who happens to use that word would collide with us silently. The game
 * scope says whose reading it is; `readCardBehaviourHooks`/`withCardBehaviourHooks` are the only two places that spelling
 * exists, so the export and the import cannot drift into two shapes.
 * </p>
 */
export const CARD_BEHAVIOUR_HOOKS_NAMESPACE = Object.freeze(["gamebuddy", "stardew"] as const);
export const CARD_BEHAVIOUR_HOOKS_KEY = "behaviour_hooks";

/** The card's hook list as written into `extensions`, or `undefined` when it carries none. */
export function readCardBehaviourHooks(
  extensions: Readonly<Record<string, unknown>> | undefined,
): readonly unknown[] | undefined {
  let node: unknown = extensions;
  for (const step of CARD_BEHAVIOUR_HOOKS_NAMESPACE) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[step];
  }
  if (typeof node !== "object" || node === null) return undefined;
  const raw = (node as Record<string, unknown>)[CARD_BEHAVIOUR_HOOKS_KEY];
  return Array.isArray(raw) ? raw : undefined;
}

/**
 * The author's own `extensions` with this product's hooks merged in under its own scope. Their keys are copied, never
 * translated: a card that kept its own `gamebuddy` subtree keeps every field of it except the one key below.
 */
export function withCardBehaviourHooks<T extends object>(
  extensions: Readonly<Record<string, unknown>> | undefined,
  hooks: readonly T[],
): Readonly<Record<string, unknown>> | undefined {
  if (hooks.length === 0) return extensions === undefined ? undefined : Object.freeze({ ...extensions });
  const [scope, game] = CARD_BEHAVIOUR_HOOKS_NAMESPACE;
  const existingScope = extensions?.[scope];
  const existingGame =
    typeof existingScope === "object" && existingScope !== null
      ? (existingScope as Record<string, unknown>)[game]
      : undefined;
  return Object.freeze({
    ...(extensions ?? {}),
    [scope]: Object.freeze({
      ...(typeof existingScope === "object" && existingScope !== null
        ? (existingScope as Record<string, unknown>)
        : {}),
      [game]: Object.freeze({
        ...(typeof existingGame === "object" && existingGame !== null ? (existingGame as Record<string, unknown>) : {}),
        [CARD_BEHAVIOUR_HOOKS_KEY]: Object.freeze(hooks.map((hook) => Object.freeze({ ...hook }))),
      }),
    }),
  });
}
export type BehaviourHook = Readonly<{
  point: BehaviourHookPoint;
  actionId: string;
  edge: BehaviourHookEdge;
  debounceMs: number;
}>;

export type BehaviourHooks = readonly BehaviourHook[];

/**
 * ONE RULE'S STABLE IDENTITY, keyed on what the rule SAYS rather than where it sits in the list.
 *
 * <p>
 * The management surface needs to name a rule the player wants to switch off, and the profile needs to remember that
 * answer across sessions. Keying either on the array index would move every other rule's identity the moment a card
 * added one above it - the "keyed on position" defect the house rules name - so the id is the three facts that make the
 * rule, joined in a fixed order. Two rules cannot collide on it: `validateBehaviourHooks` refuses `(point, actionId)`
 * duplicates.
 * </p>
 */
export function behaviourHookId(hook: BehaviourHook): string {
  return `${hook.point}:${hook.actionId}:${hook.edge}`;
}

/**
 * The habit list as the player reads it: one line per rule, in their own language, naming the moment and what she does.
 *
 * <p>
 * THE SENTENCES ARE HOST-OWNED and derived from the rule rather than written per card, because a card author writes
 * `on_player_nearby` and `sit_seat` - two words from a closed vocabulary - and a player reads a habit. `id` is the same
 * `behaviourHookId` the disable list carries, so the surface and the switch cannot disagree about which rule is which.
 * </p>
 */
export type BehaviourHabit = Readonly<{
  id: string;
  /** True when the player switched this one off; the card still carries it. */
  disabled: boolean;
  /** The rule in the player's words. */
  text: string;
}>;

const HOOK_POINT_SENTENCES: Readonly<Record<BehaviourHookPoint, string>> = Object.freeze({
  on_player_nearby: "你在旁边的时候",
  on_idle_tick: "闲下来的时候",
  on_weather_rain: "下雨的时候",
  on_near_facility: "在设施旁边的时候",
});

const HOOK_ACTION_SENTENCES: Readonly<Record<string, string>> = Object.freeze({
  sit_seat: "会找张椅子坐下歇歇",
  stand_up: "会站起来",
  hold_up_item: "会举起手里的东西给你看",
  accompany_player: "会跟过来陪着你走",
  express_emote: "会做个表情",
  face_direction: "会朝那边转过身",
});

/**
 * One habit line, or `null` when the vocabulary has no sentence for one of its words.
 *
 * <p>
 * NULL RATHER THAN A GUESS: a rule naming an action this build has no word for would otherwise read as "会做点什么",
 * which tells the player nothing about what she will do. The caller drops it from the list and keeps the rest.
 * </p>
 */
export function describeBehaviourHook(hook: BehaviourHook): string | null {
  const moment = HOOK_POINT_SENTENCES[hook.point];
  const deed = HOOK_ACTION_SENTENCES[hook.actionId];
  if (moment === undefined || deed === undefined) return null;
  const edge = hook.edge === "enter" ? "" : "（离开时）";
  return `${moment}${deed}${edge}`;
}

/**
 * Formats one wire-level hook candidate from the Mod (`point`, `actionId`, optional `edge`) using the same closed
 * sentence tables as the habit list, or `null` when either word falls outside them.
 */
export function describeHookPointAndAction(
  point: string | undefined,
  actionId: string | undefined,
  edge: BehaviourHookEdge = "enter",
): string | null {
  if (point === undefined || actionId === undefined) return null;
  if (!(BEHAVIOUR_HOOK_POINTS as readonly string[]).includes(point)) return null;
  return describeBehaviourHook({
    point: point as BehaviourHookPoint,
    actionId,
    edge,
    debounceMs: BEHAVIOUR_HOOK_LIMITS.minDebounceMs,
  });
}

/**
 * The habit list a management surface shows, in the card's own order.
 *
 * <p>
 * IT SHOWS THE DISABLED RULES TOO, marked rather than hidden: "停用" is a switch that must be reversible, and a list
 * that dropped the row would leave the player no way to switch it back on.
 * </p>
 */
export function listBehaviourHabits(hooks: BehaviourHooks, disabledIds: readonly string[]): readonly BehaviourHabit[] {
  const disabled = new Set(disabledIds);
  const habits: BehaviourHabit[] = [];
  for (const hook of hooks) {
    const text = describeBehaviourHook(hook);
    if (text === null) continue;
    const id = behaviourHookId(hook);
    habits.push(Object.freeze({ id, disabled: disabled.has(id), text }));
  }
  return Object.freeze(habits);
}

/**
 * The rules that actually reach a running world, and the ids that no longer name anything.
 *
 * <p>
 * A DISABLED ID THAT NAMES NO RULE IS REPORTED, not silently dropped: it is what a re-imported card leaves behind (its
 * hooks changed, the player's switch did not), and the surface has to be able to say so rather than showing a switch that
 * does nothing. "Restore card defaults" is the same operation with an empty list - there is no second store to clear.
 * </p>
 */
export function effectiveBehaviourHooks(
  hooks: BehaviourHooks,
  disabledIds: readonly string[],
): Readonly<{ hooks: BehaviourHooks; staleDisabledIds: readonly string[] }> {
  const known = new Set(hooks.map((hook) => behaviourHookId(hook)));
  const disabled = new Set(disabledIds);
  return Object.freeze({
    hooks: Object.freeze(hooks.filter((hook) => !disabled.has(behaviourHookId(hook)))),
    staleDisabledIds: Object.freeze([...disabled].filter((id) => !known.has(id)).sort()),
  });
}

export type BehaviourHooksRefusal = Readonly<{ ok: false; findings: readonly string[] }>;
export type BehaviourHooksAcceptance = Readonly<{ ok: true; hooks: BehaviourHooks }>;

/**
 * The same population, derived at RUNTIME from the Host's own adapters.
 *
 * <p>
 * The artifact half needs `effects.none === "actor_body_only"`, which only the Mod's generated surface carries; at runtime
 * the Host has its adapters (`STARDEW_ACTION_ADAPTERS`) and the live catalog, and the `character_*` target kind is the
 * fact both of them share. That half is a SUPERSET of the artifact's - it cannot exclude a body action - and it still
 * refuses every destructive one, because `use_bomb` targets a bomb and a tile, `warp` targets a destination, and neither
 * names the character. The Mod's own frame handler is the second gate: it refuses anything outside the posture family by
 * name before a rule is stored, so a superset at the Host cannot become an authority at the world.
 * </p>
 */
export function cancelSafeHookActionIdsFromAdapters(
  adapters: readonly Readonly<{ actionId: string; targetKinds?: readonly string[] }>[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const adapter of adapters)
    if ((adapter.targetKinds ?? []).some((kind) => kind.startsWith("character_"))) ids.add(adapter.actionId);
  return ids;
}

/**
 * Judges one card's `behaviour_hooks` and answers either the normalized rules or every finding by name.
 *
 * EVERY FINDING NAMES THE INDEX AND THE VALUE, because the answer is read by whoever wrote the card: "hook 3 names
 * use_bomb, which is not body language" is actionable, "invalid hooks" is not. An ABSENT field is legal and means the
 * empty set - a card written before hooks existed keeps running exactly as it did.
 */
export function validateBehaviourHooks(
  value: unknown,
  options: Readonly<{ cancelSafeActionIds: ReadonlySet<string> }>,
): BehaviourHooksAcceptance | BehaviourHooksRefusal {
  if (value === undefined || value === null) return Object.freeze({ ok: true, hooks: Object.freeze([]) });
  if (!Array.isArray(value))
    return Object.freeze({ ok: false, findings: Object.freeze(["behaviour_hooks_not_an_array"]) });
  if (value.length > BEHAVIOUR_HOOK_LIMITS.maxHooks)
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        `behaviour_hooks_limit_exceeded:${String(value.length)}>${String(BEHAVIOUR_HOOK_LIMITS.maxHooks)}`,
      ]),
    });

  const findings: string[] = [];
  const hooks: BehaviourHook[] = [];
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      findings.push(`behaviour_hook_not_an_object:${String(index)}`);
      return;
    }
    const candidate = raw as Record<string, unknown>;
    const point = candidate["point"];
    if (typeof point !== "string" || !(BEHAVIOUR_HOOK_POINTS as readonly string[]).includes(point)) {
      findings.push(`behaviour_hook_point_unknown:${String(index)}:${String(point)}`);
      return;
    }
    const actionId = candidate["actionId"];
    if (typeof actionId !== "string" || actionId.length === 0) {
      findings.push(`behaviour_hook_action_missing:${String(index)}`);
      return;
    }
    if (actionId.length > BEHAVIOUR_HOOK_LIMITS.maxActionIdLength) {
      findings.push(`behaviour_hook_action_too_long:${String(index)}:${String(actionId.length)}`);
      return;
    }
    // THE LOAD-TIME REFUSAL THE PLAN ASKS FOR: a rule may only name something the body can undo by standing up or
    // lowering a hand. `use_bomb`, `advance_day`, `shipping_bin` and `warp` all fail here by name.
    if (!options.cancelSafeActionIds.has(actionId)) {
      findings.push(`behaviour_hook_action_not_cancel_safe:${String(index)}:${actionId}`);
      return;
    }
    const edge = candidate["edge"];
    if (typeof edge !== "string" || !(BEHAVIOUR_HOOK_EDGES as readonly string[]).includes(edge)) {
      findings.push(`behaviour_hook_edge_invalid:${String(index)}:${String(edge)}`);
      return;
    }
    const debounce = candidate["debounceMs"];
    if (
      typeof debounce !== "number" ||
      !Number.isInteger(debounce) ||
      debounce < BEHAVIOUR_HOOK_LIMITS.minDebounceMs ||
      debounce > BEHAVIOUR_HOOK_LIMITS.maxDebounceMs
    ) {
      findings.push(`behaviour_hook_debounce_out_of_bounds:${String(index)}:${String(debounce)}`);
      return;
    }
    // ONE RULE PER (POINT, ACTION): two rows for the same pair with different debounces are the oscillation the
    // arbitration exists to prevent, and the card cannot mean both.
    const key = `${point}:${actionId}`;
    if (seen.has(key)) {
      findings.push(`behaviour_hook_duplicate_rule:${String(index)}:${key}`);
      return;
    }
    seen.add(key);
    hooks.push(
      Object.freeze({
        point: point as BehaviourHookPoint,
        actionId,
        edge: edge as BehaviourHookEdge,
        debounceMs: debounce,
      }),
    );
  });

  return findings.length > 0
    ? Object.freeze({ ok: false, findings: Object.freeze(findings) })
    : Object.freeze({ ok: true, hooks: Object.freeze(hooks) });
}

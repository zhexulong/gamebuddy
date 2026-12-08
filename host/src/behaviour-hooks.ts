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
import { readFileSync } from "node:fs";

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

export type BehaviourHook = Readonly<{
  point: BehaviourHookPoint;
  actionId: string;
  edge: BehaviourHookEdge;
  debounceMs: number;
}>;

export type BehaviourHooks = readonly BehaviourHook[];

export type BehaviourHooksRefusal = Readonly<{ ok: false; findings: readonly string[] }>;
export type BehaviourHooksAcceptance = Readonly<{ ok: true; hooks: BehaviourHooks }>;

type SurfaceActionFacts = Readonly<{
  actionId: string;
  kind?: string;
  lifecycle?: string;
  effects?: Readonly<{ none?: string }>;
  targetKinds?: readonly string[];
}>;

/**
 * The actions a hook may name, read from the Mod's published surface.
 *
 * A read-only action is excluded by `kind`, an action with any declared effect is excluded by `effects.none`, and the
 * `character_` prefix is what keeps gear writes out. The population is printed by the caller's gate so a shrinking set
 * (a posture whose effects were reclassified) is visible rather than silently smaller.
 */
export function cancelSafeHookActionIds(artifact: Readonly<{ actions?: readonly SurfaceActionFacts[] }>): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const action of artifact.actions ?? []) {
    if (action.kind !== "execution") continue;
    if (action.effects?.none !== "actor_body_only") continue;
    if (!(action.targetKinds ?? []).some((kind) => kind.startsWith("character_"))) continue;
    ids.add(action.actionId);
  }
  return ids;
}

export function readCancelSafeHookActionIds(artifactPath: string): ReadonlySet<string> {
  return cancelSafeHookActionIds(JSON.parse(readFileSync(artifactPath, "utf8")) as Readonly<{ actions?: readonly SurfaceActionFacts[] }>);
}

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
  if (!Array.isArray(value)) return Object.freeze({ ok: false, findings: Object.freeze(["behaviour_hooks_not_an_array"]) });
  if (value.length > BEHAVIOUR_HOOK_LIMITS.maxHooks)
    return Object.freeze({
      ok: false,
      findings: Object.freeze([`behaviour_hooks_limit_exceeded:${String(value.length)}>${String(BEHAVIOUR_HOOK_LIMITS.maxHooks)}`]),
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
    hooks.push(Object.freeze({ point: point as BehaviourHookPoint, actionId, edge: edge as BehaviourHookEdge, debounceMs: debounce }));
  });

  return findings.length > 0
    ? Object.freeze({ ok: false, findings: Object.freeze(findings) })
    : Object.freeze({ ok: true, hooks: Object.freeze(hooks) });
}

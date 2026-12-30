import { randomUUID } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { type Static, type TObject, type TSchema, Type } from "typebox";
import { MODEL_STOP_REASON_CODE } from "../../../event-pump.js";
import {
  type ExpressionTurnGate,
  MAX_SILENT_TURN_REFUSALS,
  noteExpressionGateToolResult,
  noteSilentTurnRefusal,
  silentEndingEndsTurn,
} from "../../../expression-turn-gate.js";
import { composeWorldState, unchangedWorldAnswer } from "../../../fact-brief.js";
import type { StardewBridgeConnection } from "../../../game-connection.js";
import type { IntegrationDispatchAdmission } from "../../../game-integration-adapter.js";
import {
  type AffordanceAction,
  dataQueryUnavailable,
  dataTable,
  LOOKUP_SUBJECTS,
  lookUp,
  noSnapshot,
} from "../../../game-lookup.js";
import {
  axisTileCount,
  MAX_TARGET_TILES_SHOWN,
  OBSERVATION_ENUMERATED_TILE_LIMIT,
  OBSERVATION_SELECTION_RANGE_LIMIT,
  OBSERVATION_SELECTION_ROWS_LIMIT_MAX,
  OBSERVATION_SELECTION_TILE_LIMIT,
  type ObservationSelection,
  type SelectionAnswer,
  type SelectionAxis,
  type SelectionPredicate,
  type SelectionRectangle,
  SELECTION_UNCOVERED_TILES_HINT,
  selectionDisagreements,
  selectionGateReport,
  selectionRectangle,
  selectObservedRows,
  selectTileAreaRows,
  spatialQuery,
  TARGET_FAMILY_LABELS,
  tileSelectionDisagreements,
} from "../../../game-world-vocabulary.js";
import { PLAYER_RELATIONSHIP_CHANNEL } from "../../../player-state-policy.js";
import { describeTraceFailure, RUN_SPAN_NAMES, type RunTrace } from "../../../run-trace.js";
import {
  type ActionDescriptorArgument,
  type ActionRegistrationDescriptor,
  type DataQueryRequest,
  type DataQueryResult,
  type ExecutionReceipt,
  type ExecutionRequest,
  executionRequestAllowsOmittedArgument,
  executionRequestIntegerBounds,
  isValidObserveSceneResult,
  OBSERVATION_LOOK,
  SNAPSHOT_KEYS,
  type Snapshot,
  type TileAreaQuery,
  type TileAreaResult,
  TOOL_SELECTOR_VALUES,
  validateExecutionRequest,
} from "../bridge/protocol.js";
import { validatePlayerSocialQueryRequest, validatePlayerSocialQueryResult } from "../bridge/protocol-player-social.js";
import {
  OPAQUE_ID_MAXIMUM_LENGTH,
  OPAQUE_ID_MINIMUM_LENGTH,
  TILE_COORDINATE_MAXIMUM,
  TILE_COORDINATE_MINIMUM,
  TOOL_SLOT_MAXIMUM,
  TOOL_SLOT_MINIMUM,
} from "../bridge/protocol-target-facts.js";
import { describeBodyHoldRefusal } from "../stardew-action-remedy.js";
import { boundObservedSnapshot, type ObservationBudget } from "../stardew-observation-budget.js";
import {
  type ActionPolicy,
  getArgumentEnum,
  getDescriptorArgument,
  isModDescriptorComplete,
  STARDEW_ACTION_TOOL_NAMES,
  STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS,
  type StardewActionId,
  type StardewDescriptorDerivedActionId,
  searchActionsWithMatch,
  visibleActionsFromModCatalog,
} from "./action-registry.js";
import { chargeFootprintSentence } from "./body-program-packing.js";

type IntegrationDispatchAdmissionFactory = () => IntegrationDispatchAdmission;

/** The wait budget for an action that publishes none of its own, matching the historical hard-coded value. */
const DEFAULT_DISPATCH_DEADLINE_MS = 30_000;
/**
 * The ceiling a Mod-published watchdog is clamped to. It matches the bridge's own maximum request timeout, so a
 * Mod cannot hand the Host a wait the transport would refuse anyway.
 */
const MAX_DISPATCH_DEADLINE_MS = 600_000; // policy-anchor: integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs

/** A bridge that executes only Mod-declared player-enabled capabilities. */
export interface MoveCapableIntegration extends StardewBridgeConnection {
  execute(request: ExecutionRequest): Promise<ExecutionReceipt>;
  cancel(requestId: string, executionId: string, reasonCode: string): Promise<ExecutionReceipt>;
}
function isMoveCapable(value: StardewBridgeConnection): value is MoveCapableIntegration {
  return (
    "execute" in value &&
    typeof (value as { execute?: unknown }).execute === "function" &&
    "cancel" in value &&
    typeof (value as { cancel?: unknown }).cancel === "function"
  );
}

/** One published primitive action bound to its preserved concrete typed tool schema. */
type GameActionToolDefinition<TSchema extends TObject> = Readonly<{
  name: string;
  label: string;
  description: string;
  parameters: TSchema;
  action: StardewActionId;
  toArgs: (params: any) => Readonly<Record<string, unknown>>;
}>;

/**
 * Shared typed wrapper factory (Wave 1 lane A). Every materialized action tool
 * closure contributes only its action literal plus typed args; the shared
 * wrapper constructs request IDs, binds the current snapshot revision, sets the
 * deadline, rechecks connection/current capability/current restrictive policy,
 * validates the request, and acquires a fresh dispatch admission immediately
 * before the bridge write. The factory is module-private: there is no generic
 * public action/payload API.
 */
function gameActionToolFactory(
  integration: MoveCapableIntegration,
  policy: ActionPolicy | undefined,
  dispatchAdmissionFactory: IntegrationDispatchAdmissionFactory,
  trace: RunTrace | undefined,
  expressionTurnGate: ExpressionTurnGate | undefined,
) {
  return function createGameActionTool<TSchema extends TObject>(
    definition: GameActionToolDefinition<TSchema>,
  ): ReturnType<typeof defineTool> {
    return defineTool({
      name: definition.name,
      label: definition.label,
      description: definition.description,
      parameters: definition.parameters,
      execute: async (_toolCallId, params) => {
        const result = await executeGameAction(
          integration,
          policy,
          dispatchAdmissionFactory,
          definition.action,
          // ONLY WHAT THE CALLER SET. A mount may name an authorisation switch as a literal and leave its value `undefined`
          // when the caller set nothing; the envelope drops those keys, but the request object this Host builds does not, and
          // "the tool declares these arguments, the bridge received those" cannot be answered against a shape that keeps a
          // placeholder. See `game-tools-argument-contract`: the extra keys were counted as arguments the tool invented.
          withoutUnsetArguments(definition.toArgs(params as Static<TSchema>)),
          callerRequestIds(params),
          trace,
        );
        // THE ONE HINT A TOOL MAY GIVE THE AGENT LOOP: stop after this batch. It rides an expression action on a turn the
        // world opened, and only on a receipt - a refusal is news she has to be able to read, so it leaves the turn
        // running rather than ending it on a sentence she never saw (`expression-turn-gate.ts`). Every other tool result
        // leaves the hint unset, which is why a batch of `emote + cut_weeds` cannot end the turn: Pi needs EVERY result in
        // the batch to carry it.
        return noteExpressionGateToolResult(definition.action, expressionTurnGate, result.details.receiptJson !== null)
          ? { ...result, terminate: true }
          : result;
      },
    });
  };
}

/** Caller-supplied identity fields read from the preserved concrete tool schema. */
function callerRequestIds(params: unknown): Readonly<{ requestId?: string; idempotencyKey?: string }> {
  if (typeof params !== "object" || params === null) return {};
  const record = params as Readonly<Record<string, unknown>>;
  const requestId = typeof record.requestId === "string" && record.requestId.length > 0 ? record.requestId : undefined;
  const idempotencyKey =
    typeof record.idempotencyKey === "string" && record.idempotencyKey.length > 0 ? record.idempotencyKey : undefined;
  return Object.freeze({
    ...(requestId === undefined ? {} : { requestId }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });
}

type NavigationActionId = "inspect_world_map" | "find_destination";
type NavigationReadIntegration = StardewBridgeConnection & {
  navigationRead(
    request: Readonly<{
      operation: NavigationActionId;
      args: Readonly<Record<string, unknown>>;
    }>,
  ): Promise<unknown>;
};

/**
 * The game's own content tables, read through the bridge.
 *
 * Duck-typed for the same reason the journal reader is: a content-table question is read-only and needs exactly one
 * method, so a session that cannot answer it says so by not having one.
 */
type DataQueryReadIntegration = {
  dataQuery(request: DataQueryRequest): Promise<DataQueryResult>;
};

/**
 * One tile question of the live world, read through the bridge: a rectangle, or the points named outright.
 *
 * Duck-typed for the same reason the content-table reader is: a tile question is read-only and needs exactly one
 * method, so a session that cannot answer it says so by not having one.
 */
type TileAreaReadIntegration = {
  tileArea(request: TileAreaQuery): Promise<TileAreaResult>;
};

/**
 * One tile read's outcome: the Mod's answer, or the refusal the model is given instead.
 *
 * `detail` is the Mod's own words when it refused. It is kept for `details` and never for the model: the Mod spells its
 * refusal with the name of the tool this read used to be mounted as, and a caller taught that name would ask for a tool
 * that does not exist - the Host's own sentence carries the same limit and the same size without it.
 */
type TileRead =
  | Readonly<{ ok: true; result: TileAreaResult }>
  | Readonly<{ ok: false; code: string; hint: string; detail: string | null }>;

/** The wire's own bound on one selection coordinate, matching the rectangle arithmetic the tile reader accepts. */
const SELECTION_COORDINATE_LIMIT = 1000;
/**
 * The widest scene scan the wire accepts, in tiles from the actor (`protocol.ts` `validateObserveSceneRequest` refuses
 * above 30, and the Mod's `SceneObservationProjection.MaximumRadius` is the same 30). Stated once here because the tool
 * schema is BUILT from it: a second 30 in the mount would be a number the model could pass while the wire refused it.
 */
const OBSERVE_SCENE_MAXIMUM_RADIUS = 30;
/** Families one condition may name; past this the caller wants a narrower question, not a longer list. */
const SELECTION_KINDS_LIMIT = 12;

const selectionAxisSchema = Type.Object(
  {
    from: Type.Integer({ minimum: -SELECTION_COORDINATE_LIMIT, maximum: SELECTION_COORDINATE_LIMIT }),
    to: Type.Integer({ minimum: -SELECTION_COORDINATE_LIMIT, maximum: SELECTION_COORDINATE_LIMIT }),
    step: Type.Optional(Type.Integer({ minimum: 1, maximum: SELECTION_COORDINATE_LIMIT })),
  },
  { additionalProperties: false },
);
/**
 * The argument domains every hand-written Game Action schema shares, each one READ FROM THE WIRE'S OWN DECLARATION.
 *
 * Measured 2026-11-16: the hand-written schemas in this file carried 327 members, and only sixteen (name, expression)
 * pairs between them; 314 of those members wrote out one of five bounds that one place should own. A bound copied fifty
 * times is not a statement, it is a coincidence waiting to drift - and it had already drifted: the descriptor-derived
 * mounts declared `x`/`y` up to 100000 while `tileRow` refused a value above 1000, so a schema-conformant call was
 * refused before it reached the bridge. `tools/check-hand-written-schema-constants.mjs` is the gate that keeps each
 * bound declared exactly once.
 *
 * These constants cover what has no descriptor to read: the caller identity pair, and the actions whose schema IS
 * hand-written. Where the Mod publishes a descriptor, its own declaration is the authority (`declaredArgumentBound`),
 * because the number is the Mod's and this file has no business stating it a second time.
 *
 * Where each bound comes from - the wire's validator, never this file's opinion:
 *
 *   `TILE_COORDINATE_SCHEMA`  `isTileCoordinate`, the predicate `tileRow` enforces for `args.x`/`args.y`.
 *   `TOOL_SLOT_SCHEMA`        `isToolSlot`, the predicate `slotRow` enforces for `args.slot`.
 *   `OPAQUE_ID_SCHEMA`        `isOpaqueId`: the wire's own rule for `args.expectedTargetId` (`targetRow`), for
 *                             `args.chestId` (`opaqueArgRow("chestId", ...)`) and for `requestId`/`idempotencyKey`
 *                             (the request validator). One predicate over four members, so one constant rather than four
 *                             spellings of one fact.
 *   `CALLER_REQUEST_SCHEMA`   that same domain, optional: a request MAY carry the identity pair, and none must.
 *   `ITEM_ID_SCHEMA`          the item's own wire identity. The wire enforces its 1..128 ceiling through
 *                             `boundedItemRow(refusal, 128)` at each row that carries an item rather than through an
 *                             exported predicate, so the ceiling is stated here once - this paragraph is its reason and
 *                             this line is where it moves.
 *
 * Each bound is ONE exported number beside the predicate that enforces it (`protocol-target-facts.ts`). An earlier
 * version derived them by PROBING the predicates - doubling to the first refusal and bisecting back - because a
 * function cannot be imported as a number. That made tool assembly depend on being able to provoke refusals, and it
 * answered with the wrong range wherever an action's own declaration differs from the family predicate: `travel`
 * takes a warp source whose floor is -1, and the probe's 0 refused the only tile an edge exit has.
 *
 * The members still written in this file are their own action's and no other's: `respond_level_up`'s published
 * `choice`/`expectedSkill`/`expectedLevel`, `navigate_to_destination`'s typed `destination`, `equip_tool`'s tool
 * vocabulary, `till_soil`/`water_crop`'s `charge` (read from the wire's own row by `declaredIntegerArgument`), the
 * three pinned item ids a fence, a crab pot and a bait pot place, and `machine_load`'s accepted-input pattern. Each is
 * named with its reason in the gate's `ACTION_LOCAL` declaration, which expires the entry the moment the member stops
 * being written.
 */
const TILE_COORDINATE_SCHEMA = Type.Integer({
  minimum: TILE_COORDINATE_MINIMUM,
  maximum: TILE_COORDINATE_MAXIMUM,
});
const TOOL_SLOT_SCHEMA = Type.Integer({ minimum: TOOL_SLOT_MINIMUM, maximum: TOOL_SLOT_MAXIMUM });
const OPAQUE_ID_SCHEMA = Type.String({
  minLength: OPAQUE_ID_MINIMUM_LENGTH,
  maxLength: OPAQUE_ID_MAXIMUM_LENGTH,
});
const CALLER_REQUEST_SCHEMA = Type.Optional(OPAQUE_ID_SCHEMA);
const OPTIONAL_OPAQUE_ID_SCHEMA = Type.Optional(OPAQUE_ID_SCHEMA);
const ITEM_ID_SCHEMA = Type.String({ minLength: 1, maxLength: 128 });
const OPTIONAL_ITEM_ID_SCHEMA = Type.Optional(ITEM_ID_SCHEMA);

type Parsed<Value> = Readonly<{ ok: true; value: Value }> | Readonly<{ ok: false; code: string; hint: string }>;

type SelectionRead =
  | Readonly<{ ok: true; selection: ObservationSelection | null; limit: number }>
  | Readonly<{ ok: false; code: string; hint: string }>;

/** One observation answer's operator evidence, on every path: refused, unavailable, stale or answered. */
type ObservationDetails = Readonly<{
  available: boolean;
  refresh: "fresh" | "cached";
  refreshError: string | null;
  reasonCode: string | undefined;
  observationBudget: ObservationBudget | null;
  selection: SelectionAnswer | null;
  selectionGate: string | null;
  snapshotJson: string | null;
  /**
   * The Mod's own words when it refused the rectangle, kept for an operator and never handed to the model.
   *
   * The Mod spells its refusal with the name of the tool this read used to be mounted as, and a model told that name
   * would call a tool that no longer exists; the model gets the Host's sentence, which carries the same limit and the
   * same size.
   */
  selectionRefusal: string | null;
}>;

const refused = (code: string, hint: string): Readonly<{ ok: false; code: string; hint: string }> => ({
  ok: false,
  code,
  hint,
});

const readSmallInteger = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= SELECTION_COORDINATE_LIMIT
    ? value
    : undefined;

function readSelectionAxis(raw: unknown, axis: "x" | "y"): Parsed<SelectionAxis> {
  const hint = `\`${axis}\` 是一个区间：{ from, to, step? }，坐标在 ±${String(
    SELECTION_COORDINATE_LIMIT,
  )} 之内，from ≤ to。`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refused(`observation_selection_axis_invalid:${axis}`, hint);
  const record = raw as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(record))
    if (key !== "from" && key !== "to" && key !== "step")
      return refused(
        `observation_selection_unknown_key:${axis}.${key}`,
        "区间只认 from / to / step：step 是步长，`step: 2` 就是每隔一格取一格。",
      );
  const from = readSmallInteger(record.from);
  const to = readSmallInteger(record.to);
  if (from === undefined || to === undefined || from > to)
    return refused(`observation_selection_axis_invalid:${axis}`, hint);
  if (record.step !== undefined) {
    const step = readSmallInteger(record.step);
    if (step === undefined || step < 1) return refused(`observation_selection_axis_invalid:${axis}`, hint);
    return { ok: true, value: { from, to, step } };
  }
  return { ok: true, value: { from, to } };
}

/**
 * The top-level shape of one request: a record of exactly `select`, `tiles` and `limit`.
 *
 * Every field the rows already carry is accepted - `x`, `y` and the family a row came from - and nothing else is: an
 * ignored key is a silent default, so `occupant` or `radius` comes back as `observation_selection_unknown_key:<key>`
 * with the vocabulary that does exist.
 */
function readSelectionFields(params: unknown): Parsed<Readonly<Record<string, unknown>>> {
  if (typeof params !== "object" || params === null || Array.isArray(params))
    return refused(
      "invalid_tool_parameters",
      "stardew_observe 不带参数就是整块世界；要看一块，就带 `select`（矩形 / 步长 / kind）或 `tiles`（枚举格子），`limit` 控制每种列出几行。",
    );
  const record = params as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(record))
    if (key !== "select" && key !== "tiles" && key !== "limit")
      return refused(
        `observation_selection_unknown_key:${key}`,
        "已发布的每一行只带 x、y 和它所属的 kind，所以选择也只认 x / y / kinds；顶层只认 select、tiles、limit。",
      );
  return { ok: true, value: record };
}

/** `limit`: how many rows of each kind are listed. The rest are counted, never dropped. */
function readSelectionLimit(raw: unknown): Parsed<number> {
  if (raw === undefined) return { ok: true, value: MAX_TARGET_TILES_SHOWN };
  const asked = readSmallInteger(raw);
  if (asked === undefined || asked < 1 || asked > OBSERVATION_SELECTION_ROWS_LIMIT_MAX)
    return refused(
      `observation_selection_limit_invalid:${String(raw)}`,
      `\`limit\` 是每种列出的行数，取 1～${String(OBSERVATION_SELECTION_ROWS_LIMIT_MAX)}；其余的行只会计数，不会消失。`,
    );
  return { ok: true, value: asked };
}

/**
 * The refusal for one name the observation publishes no row for, in the words that say WHERE that name's fact lives.
 *
 * <p>
 * MEASURED: a real model asked `stardew_observe` for `kinds: ["toolSlots"]` and the answer only said the name was
 * wrong (`observation_selection_unknown_kind:toolSlots`) beside the first eight ROW families. `toolSlots` is not a row
 * at all: it is a fact the observation publishes itself (`boundObservedSnapshot` copies `toolSlots`, `inventorySlots`,
 * `currentToolSlot`, `stamina` through untouched), so the correction is the place that fact is read rather than another
 * spelling of the selection vocabulary.
 * </p>
 * <p>
 * TWO DECLARATIONS AND NO THIRD LIST. `LOOKUP_SUBJECTS` is what `stardew_look_up` advertises as a `subject`, and it is
 * what tells this function whether the model can be handed a CALL at all: the tool's schema is that closed union, the
 * runtime validates a call against it BEFORE `execute`, so naming `stardew_look_up({ subject: "toolSlots" })` would
 * replace this refusal with a schema violation. The `SNAPSHOT_KEYS` the surface publishes no row under are the facts
 * the observation carries itself.
 * </p>
 * <p>
 * THE THIRD CASE NAMES NOTHING THE MODEL CAN CHECK, so it carries the WHOLE closed set. MEASURED: a real model asked for
 * `kinds: ["fishableWaterTiles"]` - in neither declaration; the family it wanted was `waterTargets` (`可下竿的水面`)
 * - and was answered with eight names in DECLARATION order. Eight-of-seventy is not a vocabulary, it is a coincidence: move
 * `waterTargets` behind eight other families and the same refusal names no water family at all, which is what the replay
 * in `game-tools.test.ts` measures by holding the answer to every family the table declares. The sample stays in the two
 * branches that CAN answer (a lookup subject, a payload key) because those already say where the fact is; the branch with
 * nothing else to say is the one that owes the list.
 * </p>
 */
function unknownSelectionKindHint(kind: string): string {
  const families = Object.keys(TARGET_FAMILY_LABELS);
  const sample = families.slice(0, 8).join(" / ");
  if ((LOOKUP_SUBJECTS as readonly string[]).includes(kind))
    return `\`kinds\` 只认世界里发布的行族（例如 ${sample}）。\`${kind}\` 不是行族：它按 subject 回答，问它用 \`stardew_look_up({ subject: "${kind}" })\`。`;
  if ((SNAPSHOT_KEYS as readonly string[]).includes(kind))
    return `\`kinds\` 只认世界里发布的行族（例如 ${sample}）。\`${kind}\` 不是行族，也不用 select：观察正文里按 \`snapshot.${kind}\` 发布的就是它；按 subject 问事实的是 \`stardew_look_up\`（${LOOKUP_SUBJECTS.join(" / ")}），其中没有 \`${kind}\`。`;
  return `\`kinds\` 只认这 ${String(families.length)} 个行族名，别的都不是行：${families.join(" / ")}。`;
}

/** The families one condition names, each one a kind this observation publishes a row under. */
function readSelectionKinds(raw: unknown): Parsed<readonly string[]> {
  if (!Array.isArray(raw) || raw.length === 0)
    return refused("observation_selection_axis_invalid:kinds", "`kinds` 至少给一个族名。");
  if (raw.length > SELECTION_KINDS_LIMIT)
    return refused(
      `observation_selection_too_many_kinds:${String(raw.length)}:${String(SELECTION_KINDS_LIMIT)}`,
      `一个条件最多 ${String(SELECTION_KINDS_LIMIT)} 个族名；更多就用多个条件。`,
    );
  const kinds: string[] = [];
  for (const kind of raw) {
    if (typeof kind !== "string" || !Object.hasOwn(TARGET_FAMILY_LABELS, kind))
      return refused(`observation_selection_unknown_kind:${String(kind)}`, unknownSelectionKindHint(String(kind)));
    kinds.push(kind);
  }
  return { ok: true, value: Object.freeze(kinds) };
}

/** The rectangle half of a condition: the axes it names, each refused by its own name. */
function readSelectionAxes(
  condition: Readonly<Record<string, unknown>>,
): Parsed<Readonly<{ x?: SelectionAxis; y?: SelectionAxis }>> {
  const axes: { x?: SelectionAxis; y?: SelectionAxis } = {};
  for (const axis of ["x", "y"] as const) {
    if (condition[axis] === undefined) continue;
    const read = readSelectionAxis(condition[axis], axis);
    if (!read.ok) return read;
    axes[axis] = read.value;
  }
  return { ok: true, value: Object.freeze(axes) };
}

/**
 * What one condition's own key set is, and where a key that is not in it is written instead.
 *
 * THE SENTENCE IS THE FIX. MEASURED `multiplayer-loop-cf23f2ae`: `limit` written inside a condition was refused before
 * this reader ran, and once the schema lets such a call through the reader answers it - so the answer has to say where
 * the row cap goes, not only that a condition is `x`/`y`/`kinds`. Every other refused key keeps the shape sentence
 * alone, because for a key this vocabulary knows nothing about the shape IS the correction.
 */
function unknownSelectionConditionKeyHint(key: string): string {
  const shape = "一个条件只认 x（区间）、y（区间）和 kinds（族名）：形状是这三样，别的都不是行里有的东西。";
  if (key === "limit") return `${shape}\`limit\` 是 \`select\` 的兄弟参数：写在 \`select\` 旁边，不在条件里。`;
  // A POINT SET IS A TOP-LEVEL ARGUMENT, and saying that is the whole difference between a refusal she can act on and a
  // refusal that reads as "that word does not exist". Measured `multiplayer-loop-de5fe8ed`: she wrote the coordinates into
  // the condition, and the answer named neither `tiles` nor where it belongs.
  // A RANGE HAS A THIRD MEMBER, and it is not a condition. MEASURED `multiplayer-loop-31b68cae`: she wrote
  // `select: [{ step: 2, x: { from, to }, y: { from, to } }]` - every piece of that call is legal except the level - and the
  // answer listed what a condition takes without saying where `step` belongs.
  if (key === "step")
    return `${shape}\`step\` 是区间里的第三项：写在 \`x\` 或 \`y\` 的 { from, to, step } 里面，不在条件里。`;
  if (key === "tiles" || key === "points")
    return `${shape}点集写在 \`stardew_observe\` 的**顶层参数** \`tiles\` 里，不在 \`select\` 的条件里：要哪几格就直接列那几个坐标。`;
  return shape;
}

/**
 * One condition: a RECTANGLE (`x` and `y` together), a stride inside it, or a KIND FILTER (`kinds` alone).
 *
 * Half a rectangle is refused rather than read as the whole column it would otherwise mean.
 */
function readSelectionCondition(raw: unknown): Parsed<SelectionPredicate> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refused("observation_selection_axis_invalid:select", "`select` 的每一项是 { x?, y?, kinds? }。");
  const condition = raw as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(condition))
    if (key !== "x" && key !== "y" && key !== "kinds")
      return refused(`observation_selection_unknown_key:select.${key}`, unknownSelectionConditionKeyHint(key));
  if ((condition.x === undefined) !== (condition.y === undefined))
    return refused(
      `observation_selection_axis_partial:${condition.x === undefined ? "x" : "y"}`,
      "矩形需要 x 和 y 一起给；只按位置以外的东西找，就只给 `kinds`。",
    );
  const axes = readSelectionAxes(condition);
  if (!axes.ok) return axes;
  if (condition.kinds === undefined) return { ok: true, value: axes.value };
  const kinds = readSelectionKinds(condition.kinds);
  if (!kinds.ok) return kinds;
  return { ok: true, value: Object.freeze({ ...axes.value, kinds: kinds.value }) };
}

/** `select`: the union of the conditions a request names, or none when it names no `select` at all. */
function readSelectionPredicates(raw: unknown): Parsed<readonly SelectionPredicate[]> {
  if (raw === undefined) return { ok: true, value: Object.freeze([]) };
  if (!Array.isArray(raw) || raw.length === 0)
    return refused(
      "observation_selection_empty",
      "`select` 是条件的并集：一个空数组什么也不选。要么给它至少一个条件，要么不带 `select`。",
    );
  if (raw.length > OBSERVATION_SELECTION_RANGE_LIMIT)
    return refused(
      `observation_selection_too_many_ranges:${String(raw.length)}:${String(OBSERVATION_SELECTION_RANGE_LIMIT)}`,
      `一次最多 ${String(OBSERVATION_SELECTION_RANGE_LIMIT)} 个范围；更多形状请直接枚举格子（\`tiles\`）。`,
    );
  const predicates: SelectionPredicate[] = [];
  for (const condition of raw) {
    const read = readSelectionCondition(condition);
    if (!read.ok) return read;
    predicates.push(read.value);
  }
  return { ok: true, value: Object.freeze(predicates) };
}

/** One enumerated tile: a pair of integers inside the coordinate limit, refused by the shape it was given. */
function readSelectionTile(raw: unknown): Parsed<readonly [number, number]> {
  const pair = Array.isArray(raw) && raw.length === 2 ? raw : undefined;
  const x = pair === undefined ? undefined : readSmallInteger(pair[0]);
  const y = pair === undefined ? undefined : readSmallInteger(pair[1]);
  if (x === undefined || y === undefined)
    return refused(
      `observation_selection_tile_invalid:${JSON.stringify(raw)}`,
      `一个格子写成 [x, y]，坐标在 ±${String(SELECTION_COORDINATE_LIMIT)} 之内。`,
    );
  return { ok: true, value: Object.freeze([x, y] as const) };
}

/** `tiles`: the tiles a request enumerates, each an `[x, y]` inside the coordinate limit. */
function readSelectionTiles(raw: unknown): Parsed<readonly (readonly [number, number])[]> {
  if (raw === undefined) return { ok: true, value: Object.freeze([]) };
  if (!Array.isArray(raw) || raw.length === 0)
    return refused("observation_selection_empty", "`tiles` 是一串 [x, y] 格子：空数组什么也不选。");
  if (raw.length > OBSERVATION_ENUMERATED_TILE_LIMIT)
    return refused(
      `observation_selection_too_many_tiles:${String(raw.length)}:${String(OBSERVATION_ENUMERATED_TILE_LIMIT)}`,
      `最多枚举 ${String(OBSERVATION_ENUMERATED_TILE_LIMIT)} 格；更大的形状请用 \`select\` 里的 x/y 范围。`,
    );
  const tiles: (readonly [number, number])[] = [];
  for (const rawTile of raw) {
    const tile = readSelectionTile(rawTile);
    if (!tile.ok) return tile;
    tiles.push(tile.value);
  }
  return { ok: true, value: Object.freeze(tiles) };
}

/**
 * The tiles a selection covers, counted BEFORE any of them is enumerated.
 *
 * An oversized rectangle is refused by name instead of spending the process enumerating a million tiles nobody can
 * read, which is why this number is taken from the predicates rather than from the rows that came back.
 */
function countCoveredTiles(predicates: readonly SelectionPredicate[], tiles: readonly unknown[]): number {
  return predicates.reduce(
    (total, predicate) =>
      total +
      (predicate.x === undefined || predicate.y === undefined
        ? 0
        : axisTileCount(predicate.x) * axisTileCount(predicate.y)),
    tiles.length,
  );
}

/**
 * One request's selection, read and refused BY NAME.
 *
 * Read in the order the refusals are ordered: the top-level vocabulary, then `limit`, then the conditions, then the
 * enumerated tiles, and only then the size the two halves together cover. A caller that gets a code back is told
 * exactly which field it was, so a malformed selection never reaches the bridge.
 */
function readObservationSelection(params: unknown): SelectionRead {
  const fields = readSelectionFields(params);
  if (!fields.ok) return fields;
  const limit = readSelectionLimit(fields.value.limit);
  if (!limit.ok) return limit;
  const predicates = readSelectionPredicates(fields.value.select);
  if (!predicates.ok) return predicates;
  const tiles = readSelectionTiles(fields.value.tiles);
  if (!tiles.ok) return tiles;
  if (predicates.value.length === 0 && tiles.value.length === 0)
    return { ok: true, selection: null, limit: limit.value };
  const selection = Object.freeze({ predicates: predicates.value, tiles: tiles.value });
  const shape = spatialQuery(selection).shape;
  const covered = countCoveredTiles(predicates.value, tiles.value);
  if (shape !== "rows" && covered > OBSERVATION_SELECTION_TILE_LIMIT)
    return refused(
      `observation_selection_too_many_tiles:${String(covered)}:${String(OBSERVATION_SELECTION_TILE_LIMIT)}`,
      `这个选择覆盖 ${String(covered)} 格，超过 ${String(
        OBSERVATION_SELECTION_TILE_LIMIT,
      )} 格；枚举最多 ${String(OBSERVATION_ENUMERATED_TILE_LIMIT)} 格，更大的范围请缩窄 x/y 或用 step 跳格。`,
    );
  const effectiveLimit =
    fields.value.limit === undefined && spatialQuery(selection).shape !== "rows"
      ? OBSERVATION_SELECTION_ROWS_LIMIT_MAX
      : limit.value;
  return {
    ok: true,
    selection,
    limit: effectiveLimit,
  };
}

/** One bounded observation: the snapshot the model is handed, and what bounding it cost. */
type BoundedObservation = ReturnType<typeof boundObservedSnapshot>;

/** One refresh attempt's outcome: whether the world was re-read, and the failure's own words when it was not. */
type ObservationRefresh = Readonly<{ kind: "fresh" | "cached"; error: string | null }>;

/**
 * Ask the Mod for a fresh observation, once.
 *
 * A fresh solicited observe is the only way the Agent can see the world after its own navigate/execute advanced the Mod
 * revision; the Host cache alone would still describe the pre-action location. The observed snapshot is admitted into
 * the connection state by the receive path, so the caller re-reads the cache afterwards (works for both the
 * Promise-returning production client and the synchronous test client).
 */
async function refreshObservation(
  integration: StardewBridgeConnection & Partial<NavigationReadIntegration>,
  look: typeof OBSERVATION_LOOK.full | typeof OBSERVATION_LOOK.light = OBSERVATION_LOOK.full,
): Promise<ObservationRefresh> {
  if (typeof integration.observe !== "function") return { kind: "cached", error: null };
  try {
    // THE PAYER IS THE MODEL, NOT THE LAUNCHER: this is `stardew_observe` answering her own request to look, and the bill has to
    // be able to tell that apart from the launcher's own refreshes. MEASURED round 95e6d4a2: every one of the 1242 censuses in
    // that run was billed to `launcher`, so the line could not say who bought them - and `model` was already in the closed
    // vocabulary for exactly this call site.
    await integration.observe(look, "model");
    return { kind: "fresh", error: null };
  } catch (error) {
    return { kind: "cached", error: String(error instanceof Error ? error.message : String(error)) };
  }
}

/**
 * What an observation with no world in it says to the model, and the reason code beside it.
 *
 * The text carries the actionable cause, not one opaque sentence. A trace shows the Agent polling this tool 32 times
 * with the same uninformative reply after the bridge had gone away, because the reason code was present but only in
 * `details`.
 *
 * A FAILED refresh is not the same as "no refresh", and serving the cached snapshot as if it were current hides a
 * deadlock: the connection is still up, the request timed out, and the world may have stopped advancing. Measured
 * 2026-10-18 (run g43cross): between three 60-second action timeouts the Agent called this tool, the refresh failed, and
 * it received a perfectly ordinary-looking snapshot from revision 383 - so it kept acting on stale coordinates and
 * amplified the cascade, with the failure visible only in `details.refreshError`.
 */
function describeObservationAbsence(
  state: StardewBridgeConnection["state"],
  refreshError: string | null,
): Readonly<{ reason: string; text: string }> {
  const reason = state.latestReasonCode ?? "integration_not_ready";
  if (!state.connected)
    return {
      reason,
      text: `No live Stardew connection: ${reason}. The bridge is not attached, so the world cannot be observed and actions cannot be issued — do not keep retrying; report the state to the player instead.`,
    };
  return {
    reason,
    text: `No authoritative Stardew snapshot is available: ${reason}. The connection is up but the world is not observable yet${refreshError === null ? "" : ` (last refresh failed: ${refreshError})`}; retry only after the world state changes, not in a tight loop.`,
  };
}

/** The code one answer is labelled with: fresh, cached, cached-after-a-failed-refresh, or the absence's own name. */
function observationReasonCode(
  available: boolean,
  refresh: "fresh" | "cached",
  staleAfterFailedRefresh: boolean,
  unavailableReason: string,
): string {
  if (!available) return unavailableReason;
  if (refresh === "fresh") return "available_fresh";
  return staleAfterFailedRefresh ? "available_cached_after_failed_refresh" : "available_cached";
}

/**
 * Whether one answer is the world it already stated, or a new reading of it.
 *
 * A SELECTION is always new: the model asked a NEW question about the same revision, and "the world has not changed"
 * would leave that question unanswered.
 */
function renderPlainWorldState(bounded: BoundedObservation, revision: number): string {
  return composeWorldState({
    snapshot: bounded.snapshot as unknown as Snapshot,
    revision,
    ageTurns: 0,
    // This answer IS the observation the block describes, so its age is zero on both measures.
    ageMs: 0,
    contentAgeMs: 0,
  });
}

function observationNovelty(
  parts: Readonly<{
    bounded: BoundedObservation | null;
    revision: number | undefined;
    observedRevisionShown: number | undefined;
    observedWorldRenderedShown: string | undefined;
    selectionAnswer: SelectionAnswer | null;
  }>,
): Readonly<{ unchanged: boolean; fresh: boolean; renderedWorldState: string | undefined }> {
  if (parts.selectionAnswer !== null || parts.bounded === null || parts.revision === undefined)
    return { unchanged: false, fresh: false, renderedWorldState: undefined };
  const renderedWorldState = renderPlainWorldState(parts.bounded, parts.revision);
  const unchanged =
    parts.revision === parts.observedRevisionShown && renderedWorldState === parts.observedWorldRenderedShown;
  return { unchanged, fresh: !unchanged, renderedWorldState };
}

/**
 * The world block one answer hands the model — or, when the question named an area, the answer to that area alone.
 *
 * A LOCAL QUESTION IS ANSWERED BY ITS OWN AREA. MEASURED `multiplayer-loop-1d1b05d0`: twenty `stardew_observe`
 * rectangle reads in one day each re-appended roughly 1.4 KB of the whole `<world-state>` — about 28 KB of repetition —
 * and the tail of that block (crops wanting water, crops ready) pulled her attention off the gap she had just read. The
 * block is the turn's own opening HUD (`event-pump.ts` composes it into every batch), so only a call that asks for
 * nothing in particular states it.
 *
 * The answer a bare observation gives is the SAME block the per-turn delivery composes (`fact-brief.ts`), from the
 * snapshot the Mod just published — not a second rendering of the world with its own wording. Measured `round44`: the
 * JSON dump this replaces was a median 20,980 characters per call, 648,059 over 31 calls, 81.1% of every tool-result byte.
 */
function composeObservationBody(
  parts: Readonly<{
    bounded: BoundedObservation | null;
    revision: number | undefined;
    unchanged: boolean;
    renderedWorldState: string | undefined;
    selectionAnswer: SelectionAnswer | null;
  }>,
): string {
  if (parts.selectionAnswer !== null) return parts.selectionAnswer.text;
  if (parts.bounded === null || parts.revision === undefined) return "";
  if (parts.unchanged)
    return (
      `${unchangedWorldAnswer(parts.revision)}。` +
      "世界没有推进时不要连续调用 stardew_observe；先处理当前身体/场景占用，或等下一回合再观察。"
    );
  return parts.renderedWorldState ?? renderPlainWorldState(parts.bounded, parts.revision);
}

/** The model-facing text of one answer: the stale warning first, then the world; or the absence, in its own words. */
function observationContent(
  parts: Readonly<{
    available: boolean;
    staleAfterFailedRefresh: boolean;
    refreshError: string | null;
    body: string;
    unavailable: string;
  }>,
): string {
  if (!parts.available) return parts.unavailable;
  if (!parts.staleAfterFailedRefresh) return parts.body;
  // A refresh the Mod refused still has a world to state - the last one it published - and the failure is said FIRST,
  // because a block that reads as current after a failed refresh is the deadlock this sentence exists for.
  return `STALE SNAPSHOT: the fresh observation FAILED (${String(
    parts.refreshError,
  )}) while the connection is still attached, so the world may have stopped advancing. Do not treat these coordinates as current - re-observe or report the state to the player instead of acting on them.\n${parts.body}`;
}

/**
 * One selection answer's outcome: the answer and the gate's own line, or the refusal the model is given instead.
 *
 * `text` is the whole model-facing sentence rather than a code the caller re-joins with a hint, because the
 * disagreement refusal names EVERY disagreeing group at once: a caller that reassembled `${code}。${hint}` would drop
 * the groups after the first and ship the model a shorter complaint than the gate made.
 */
type SelectionAttempt =
  | Readonly<{ ok: true; answer: SelectionAnswer; gate: string }>
  | Readonly<{
      ok: false;
      reasonCode: string | undefined;
      text: string;
      selection: SelectionAnswer | null;
      gate: string | null;
      refusal: string | null;
    }>;

/**
 * One rectangle read, through the Mod, in one round trip.
 *
 * THE BOUND IS THE MOD'S (`TileAreaQuery.AreaLimit`), which is why this request carries no area check: a refusal the Mod
 * answers is the one that names that limit beside the size that was asked for, and a Host-side copy of the number would
 * be a second opinion the model could be told instead of the truth.
 */
async function readRectangle(
  integration: StardewBridgeConnection & Partial<NavigationReadIntegration>,
  rectangle: SelectionRectangle,
): Promise<TileRead> {
  const reader = (integration as Partial<TileAreaReadIntegration>).tileArea;
  if (typeof reader !== "function")
    return {
      ok: false,
      code: "tile_area_query_unavailable",
      hint: "这次会话没有逐格读取通道，这块格子读不到；用不带参数的 observe 看整块世界，或只按 `kinds` 过滤已发布的行。",
      detail: null,
    };
  let result: TileAreaResult;
  try {
    result = await (integration as TileAreaReadIntegration).tileArea({
      x: rectangle.x,
      y: rectangle.y,
      w: rectangle.w,
      h: rectangle.h,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      code: "tile_area_query_failed",
      // THE TWO REFUSALS HAVE ONE REMEDY: a smaller rectangle. `message_too_large` is the transport refusing one frame
      // against `BridgeProtocol.MaximumMessageBytes`, and it is what the Mod's own `answer_too_large` guard exists to
      // pre-empt, so telling the model that "the world may not be advancing" sent it to re-observe the world instead of
      // shrinking the question (measured 2026-12-05, `d8a6f062`: a 756-tile survey serialized to 198,915 bytes).
      hint: message.includes("message_too_large")
        ? `矩形读取失败了（${message}）：这个矩形的一帧超过了单条消息的字节上限，把 x/y 范围收小、分几次问，别原样重试。`
        : `矩形读取失败了（${message}）：先重新 observe 一次再问，别在这个循环里重试。`,
      detail: message,
    };
  }
  if (result.status === "answered") return { ok: true, result };
  const size = result.w * result.h;
  // THE MAP'S OWN EXTENT, when the Mod already said it. `off_map` carries the corners that stood outside and the map's
  // size in its own `detail` (`inspect_tiles_off_map:208,0:map=0..159,0..119`), and this hint used to drop it - telling her
  // to "pick a rectangle that lands on this map" while nothing in the answer said where the map ends. MEASURED
  // `multiplayer-loop-86c8e618`: `observation_rectangle_refused:off_map:192:40000`, a 8x24 rectangle placed past the
  // edge. The bounds are the Mod's words, not a second measurement.
  const offMap = result.status === "off_map" ? offMapExtent(result.detail) : null;
  return {
    ok: false,
    code: `observation_rectangle_refused:${result.status}:${String(size)}:${String(result.areaLimit)}`,
    hint:
      result.status === "area_too_large"
        ? `${String(result.w)}×${String(result.h)} 共 ${String(size)} 格，超过一次能读的 ${String(
            result.areaLimit,
          )} 格：把 x 或 y 收窄成更短的条，或分几次问。`
        : result.status === "answer_too_large"
          ? `${String(result.w)}×${String(result.h)} 共 ${String(
              size,
            )} 格这一帧装不下（${String(result.detail ?? "answer_too_large")}）：格数在上限内但字节超了，把矩形收小、分几次问。`
          : offMap === null
            ? `Mod 拒绝了这个 ${String(result.w)}×${String(result.h)} 的矩形（${result.status}）：换一个落在这张地图上、有世界状态的矩形再问。`
            : `这个 ${String(result.w)}×${String(result.h)} 的矩形有一角落在图外（${offMap.corners}）：这张地图只有 ${offMap.map} 这么大，把 x/y 收回这个范围里再问；那块地在别的图上就先走过去。`,
    detail: result.detail,
  };
}

/**
 * The map's own extent and the corner that stood outside, as the Mod's `off_map` detail spells them.
 *
 * <p>
 * `<code>:<corners>:map=<bounds>` is the producer's own format (`TileAreaQuery.OutsideCorners`), so this reads it rather
 * than measuring anything: a `detail` in any other shape answers `null` and the caller falls back to the sentence it had.
 * </p>
 */
function offMapExtent(detail: string | null | undefined): Readonly<{ corners: string; map: string }> | null {
  if (typeof detail !== "string") return null;
  const parts = detail.split(":");
  const bounds = parts.find((part) => part.startsWith("map="))?.slice("map=".length) ?? "";
  const corners = parts[1] ?? "";
  return bounds === "" || corners === "" ? null : { corners, map: bounds };
}

/**
 * One POINT read, through the Mod, in one round trip.
 *
 * THE POINTS ARE THE QUESTION. A named coordinate is answered by the map, not by the window the last observation
 * published, so an enumeration of tiles costs exactly the tiles that were named and comes back with the facts a
 * rectangle row carries. The refusals are the rectangle's own vocabulary, and the remedy on this side is the one size a
 * point list has: fewer points.
 */
async function readPoints(
  integration: StardewBridgeConnection & Partial<NavigationReadIntegration>,
  points: readonly Readonly<{ x: number; y: number }>[],
): Promise<TileRead> {
  const reader = (integration as Partial<TileAreaReadIntegration>).tileArea;
  if (typeof reader !== "function")
    return {
      ok: false,
      code: "tile_area_query_unavailable",
      hint: "这次会话没有逐格读取通道，这些格子读不到；用不带参数的 observe 看整块世界，或只按 `kinds` 过滤已发布的行。",
      detail: null,
    };
  let result: TileAreaResult;
  try {
    result = await (integration as TileAreaReadIntegration).tileArea({ tiles: points });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      code: "tile_area_query_failed",
      hint: message.includes("message_too_large")
        ? `这几格读取失败了（${message}）：这一帧超过了单条消息的字节上限，把点数减少、分几次问，别原样重试。`
        : `这几格读取失败了（${message}）：先重新 observe 一次再问，别在这个循环里重试。`,
      detail: message,
    };
  }
  if (result.status === "answered") return { ok: true, result };
  return {
    ok: false,
    code: `observation_points_refused:${result.status}:${String(result.w)}:${String(result.areaLimit)}`,
    hint:
      result.status === "answer_too_large"
        ? `${String(result.w)} 个格子这一帧装不下（${String(
            result.detail ?? "answer_too_large",
          )}）：把点数减少、分几次问。`
        : result.status === "off_map"
          ? `${String(result.w)} 个格子里有落在这张地图之外的坐标（${String(
              result.detail ?? "off_map",
            )}）：按地图边界改掉那个坐标再问。`
          : `Mod 拒绝了这个 ${String(result.w)} 个格子的查询（${result.status}）：换落在这张地图上、有世界状态的格子再问。`,
    detail: result.detail,
  };
}

/**
 * THE SELECTION IS ANSWERED FROM WHERE THE QUESTION LIVES, in one place.
 *
 * A rectangle names TILES, and a tile no family published is one only the Mod can read, so that is a single `tile_area`
 * round trip; a kind filter names published ROWS and is filtered out of the snapshot the answer just admitted. Either
 * way the answer's shape, its gate and the three zeroes are the same, and nothing reaches the model before the gate has
 * run. `spatialQuery` is the ONE reading of which shape a selection is: the enumerated points take the SAME live channel
 * as the rectangle, because a coordinate the model wrote down is a tile the map can answer wherever it stands.
 */
const MAX_AUGMENTED_SELECTION_RECTANGLES = 4;

function selectionPredicateRectangles(
  selection: ObservationSelection,
): readonly Readonly<{ rectangle: SelectionRectangle; unfiltered: ObservationSelection }>[] {
  if (
    selection.tiles.length > 0 ||
    selection.predicates.length === 0 ||
    selection.predicates.length > MAX_AUGMENTED_SELECTION_RECTANGLES
  ) {
    return [];
  }
  const boxes: Readonly<{ rectangle: SelectionRectangle; unfiltered: ObservationSelection }>[] = [];
  const seen = new Set<string>();
  for (const predicate of selection.predicates) {
    if (predicate.x === undefined || predicate.y === undefined) return [];
    if (
      (predicate.x.step !== undefined && predicate.x.step !== 1) ||
      (predicate.y.step !== undefined && predicate.y.step !== 1)
    ) {
      return [];
    }
    const { kinds: _kinds, ...withoutKinds } = predicate;
    const unfiltered: ObservationSelection = {
      tiles: [],
      predicates: [withoutKinds],
    };
    const rectangle = selectionRectangle(unfiltered);
    if (rectangle === null) continue;
    const key = `${rectangle.x},${rectangle.y},${rectangle.w},${rectangle.h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    boxes.push({ rectangle, unfiltered });
  }
  return boxes;
}

type AugmentedTileReadFailure = Readonly<{
  code: string;
  hint: string;
  detail: string | null;
}>;

async function augmentUnreadableRowsSelection(
  integration: StardewBridgeConnection & Partial<NavigationReadIntegration>,
  selection: ObservationSelection,
  fromRows: Extract<SelectionAnswer, { rowType: "family" }>,
  observed: Snapshot,
  limit: number,
  rowDisagreements: readonly string[],
): Promise<
  Readonly<{
    answer: SelectionAnswer;
    disagreements: readonly string[];
    failures: readonly AugmentedTileReadFailure[];
  }>
> {
  const boxes =
    fromRows.tiles !== null &&
    fromRows.tiles.unreadable > 0 &&
    typeof (integration as Partial<TileAreaReadIntegration>).tileArea === "function"
      ? selectionPredicateRectangles(selection)
      : [];
  if (boxes.length === 0) return { answer: fromRows, disagreements: rowDisagreements, failures: [] };
  const tileTexts: string[] = [];
  const disagreements = [...rowDisagreements];
  const failures: AugmentedTileReadFailure[] = [];
  for (const box of boxes) {
    const augmented = await readRectangle(integration, box.rectangle);
    if (!augmented.ok) {
      failures.push({ code: augmented.code, hint: augmented.hint, detail: augmented.detail });
      continue;
    }
    const fromTiles = selectTileAreaRows(augmented.result, box.unfiltered, limit, observed.tile, observed);
    tileTexts.push(fromTiles.text);
    disagreements.push(...tileSelectionDisagreements(augmented.result, fromTiles));
  }
  if (tileTexts.length === 0) return { answer: fromRows, disagreements: rowDisagreements, failures };
  const baseText = fromRows.text.replace(`\n${SELECTION_UNCOVERED_TILES_HINT}`, "");
  const failureNote =
    failures.length === 0
      ? ""
      : `\n\n部分范围逐格读取被拒：${failures.map((item) => `${item.code}。${item.hint}`).join("；")}`;
  return {
    answer: Object.freeze({
      ...fromRows,
      text: `${baseText}\n\n逐格实测补充（已写入 snapshot.observed）：\n${tileTexts.join("\n\n")}${failureNote}`,
    }),
    disagreements,
    failures,
  };
}

async function answerSelection(
  integration: StardewBridgeConnection & Partial<NavigationReadIntegration>,
  selection: ObservationSelection,
  observed: Snapshot,
  limit: number,
): Promise<SelectionAttempt> {
  const query = spatialQuery(selection);
  const read =
    query.shape === "rectangle"
      ? await readRectangle(integration, query.rectangle)
      : query.shape === "points"
        ? await readPoints(integration, query.points)
        : null;
  if (read !== null && !read.ok)
    return {
      ok: false,
      reasonCode: read.code,
      text: `${read.code}。${read.hint}`,
      selection: null,
      gate: null,
      refusal: read.detail,
    };
  let answer: SelectionAnswer;
  let disagreements: readonly string[];
  if (read === null) {
    const fromRows = selectObservedRows(observed, selection, limit);
    const merged = await augmentUnreadableRowsSelection(
      integration,
      selection,
      fromRows,
      observed,
      limit,
      selectionDisagreements(observed, selection, fromRows),
    );
    if (merged.failures.length > 0 && merged.answer === fromRows) {
      const first = merged.failures[0]!;
      return {
        ok: false,
        reasonCode: first.code,
        text: merged.failures.map((item) => `${item.code}。${item.hint}`).join("\n"),
        selection: fromRows,
        gate: selectionGateReport(),
        refusal: first.detail,
      };
    }
    answer = merged.answer;
    disagreements = merged.disagreements;
  } else {
    // THE SNAPSHOT IS THE FIFTH ARGUMENT because a rectangle's grid is static ground only: the characters standing in
    // the rectangle ride this observation's own dynamic rows, under the grid, as `框内角色：`.
    const fromTiles = selectTileAreaRows(read.result, selection, limit, observed.tile, observed);
    answer = fromTiles;
    disagreements = tileSelectionDisagreements(read.result, fromTiles);
  }
  const gate = selectionGateReport();
  // A summary that does not add up is refused, not shipped: the model would have no way to tell which of the two numbers
  // is the wrong one.
  if (disagreements.length > 0)
    return {
      ok: false,
      reasonCode: disagreements[0],
      text: `${disagreements.join("；")}。这张回答的分组和它自己带的行对不上，所以不交给你；重新 observe 一次再看。`,
      selection: answer,
      gate,
      refusal: null,
    };
  return { ok: true, answer, gate };
}

/** The answer `stardew_yield_turn` gives: it names itself, so a run's artifacts say why the turn ended. */
export const SILENT_TURN_CLOSED = "silent_turn_closed";

/**
 * The answer it gives when it MAY NOT end the turn: the player opened it and is still owed a line.
 *
 * Separate from the closed code on purpose - a run's artifacts must be able to tell "she chose to stay quiet" from "the tool
 * refused to let her stay quiet", and collapsing them would hide the very defect that produced this constant (396fd97f: the
 * opening turn ended at 61.2 s with zero words, and the first sentence arrived at 228.8 s).
 */
export const SILENT_TURN_OWES_THE_PLAYER = "silent_turn_owes_the_player";

/**
 * The answer it gives when the same turn has been refused too often: the refusal ends the turn instead of repeating.
 *
 * <p>
 * Its own code, because the artifacts must be able to tell "she stayed quiet" from "the tool said not yet" from "the tool
 * stopped asking" - the three are different facts about a turn and only the third one is bounded.
 * </p>
 */
export const SILENT_TURN_REFUSED_TOO_OFTEN = "silent_turn_refused_too_often";

/** Read-only tools always expose facts exactly as supplied by the Mod. */
export const STARDEW_LOOK_UP_TOOL_NAME = "stardew_look_up" as const;

type ShopSellRow = Readonly<{
  qualifiedItemId: string;
  displayName?: string | null;
  price?: number | null;
  isRecipe?: boolean;
}>;
type ShopAnswerRow = Readonly<{ sells?: readonly ShopSellRow[] }>;

function shopItemDataQuery(qualifiedItemId: string): Readonly<{ table: string; key: string }> | null {
  for (const [prefix, table] of [
    ["(BC)", "BigCraftables"],
    ["(O)", "Objects"],
    ["(T)", "Tools"],
  ] as const) {
    if (!qualifiedItemId.startsWith(prefix)) continue;
    const key = qualifiedItemId.slice(prefix.length);
    return key.length > 0 ? { table, key } : null;
  }
  return null;
}

function shopItemDisplayNameField(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function hasShopSellDisplayName(displayName: string | null | undefined): displayName is string {
  return typeof displayName === "string" && displayName.trim().length > 0;
}

const RECIPE_DISPLAY_SUFFIX = " (配方)";

function recipeAnnotatedDisplayName(name: string | null, isRecipe: boolean | undefined): string | null {
  if (name === null || isRecipe !== true) return name;
  if (name.includes("(配方)") || name.includes("(Recipe)")) return name;
  return `${name}${RECIPE_DISPLAY_SUFFIX}`;
}

function resolvedShopSellDisplayName(sell: ShopSellRow, cache: ReadonlyMap<string, string | null>): string | null {
  const name = hasShopSellDisplayName(sell.displayName) ? sell.displayName : (cache.get(sell.qualifiedItemId) ?? null);
  return recipeAnnotatedDisplayName(name, sell.isRecipe);
}

function enrichShopRows(
  rows: readonly ShopAnswerRow[],
  cache: ReadonlyMap<string, string | null>,
): readonly ShopAnswerRow[] {
  return rows.map((row) => ({
    ...row,
    ...(Array.isArray(row.sells)
      ? { sells: row.sells.map((sell) => ({ ...sell, displayName: resolvedShopSellDisplayName(sell, cache) })) }
      : {}),
  }));
}

export function createShopDisplayNameHydrator(
  integration: Partial<DataQueryReadIntegration>,
): (answer: unknown) => Promise<unknown> {
  const shopItemDisplayNames = new Map<string, string | null>();
  return async function hydrateShopDisplayNames(answer) {
    if (answer === null || typeof answer !== "object" || !("answer" in answer)) return answer;
    const body = (answer as { answer?: Record<string, unknown> }).answer;
    if (body === undefined || !Array.isArray(body.rows)) return answer;
    const rows = body.rows as readonly ShopAnswerRow[];
    const missing = [
      ...new Set(
        rows.flatMap((row) =>
          (row.sells ?? [])
            .filter((sell) => !(typeof sell.displayName === "string" && sell.displayName.trim().length > 0))
            .map((sell) => sell.qualifiedItemId)
            .filter((id) => typeof id === "string" && id.length > 0 && !shopItemDisplayNames.has(id)),
        ),
      ),
    ].slice(0, 24);
    if (missing.length === 0)
      return { ...answer, answer: { ...body, rows: enrichShopRows(rows, shopItemDisplayNames) } };
    const reader = integration.dataQuery;
    if (typeof reader === "function") {
      for (const id of missing) {
        const query = shopItemDataQuery(id);
        if (query === null) continue;
        try {
          const result = await reader(query);
          if (result.status === "row") {
            const fields = (result.row.fields ?? {}) as Readonly<Record<string, unknown>>;
            const name =
              typeof fields.name === "string" && fields.name.length > 0
                ? fields.name
                : shopItemDisplayNameField(fields.displayName);
            shopItemDisplayNames.set(id, name);
          } else {
            shopItemDisplayNames.set(id, null);
          }
        } catch {
          // A failed read keeps the row and its existing name; it is not cached as an authoritative absence.
        }
      }
    }
    return { ...answer, answer: { ...body, rows: enrichShopRows(rows, shopItemDisplayNames) } };
  };
}

export function createStardewObservationTools(
  integration: StardewBridgeConnection & Partial<NavigationReadIntegration>,
  policy?: ActionPolicy,
  // THE TURN GATE REACHES THIS FACTORY FOR ONE REASON: `stardew_yield_turn` ends turns, and a turn the player opened is owed
  // an answer. `createStardewActionTools` already receives the same object for the gesture pair.
  expressionTurnGate?: ExpressionTurnGate,
) {
  // Which catalog revision this model has already been shown. Held in the closure because the connection
  // state belongs to the bridge, and "what this model has been told" is a property of the model's view.
  let surfaceRevisionShown: number | undefined;
  // The snapshot revision and rendered `<world-state>` this tool last answered with. A bare observation that finds
  // BOTH the same revision AND the same rendered world state is one line, because the caller already has the world.
  let observedRevisionShown: number | undefined;
  let observedWorldRenderedShown: string | undefined;
  const observe = defineTool({
    name: "stardew_observe",
    label: "Observe Stardew",
    description:
      "Observe live Stardew Farmhand state. Call again after actions that move or change the world. " +
      "No args returns the bounded local snapshot and whole `<world-state>` (clock, weather, every published family). " +
      "Pass `select` (`{x?:{from,to,step?},y?:{from,to,step?},kinds?:[family,...]}`) or `tiles` (`[[x,y],...]`) to query a shape (unioned if both set); these local answers omit `<world-state>`. " +
      "`select` with `x` and `y` and no `kinds` reads a per-tile rectangle (max 4096 tiles: `tillable`, `occupant`, `occupantKind`, `hoed`, `watered`, `crop`, `passable`, `surface`, `detail`, `treeSpecies`/`treeGrowthStage`/`treeMoss`/`treeStump`/`treeTapped`), settling `snapshot.observed` and `snapshot.observedOnThisMap` for `stardew_plan_work` (oversized refuses with limit vs size). " +
      "`tiles` does the same per-tile read for those coords, even far outside the snapshot. " +
      "`kinds` filters already-published ROW families (`weedTargets`, `soilTiles`, `debrisTargets`, ...); unknown names refuse and say where to read. " +
      // THE SENTENCE A PLAUSIBLE GUESS NEEDED. MEASURED `multiplayer-loop-cf23f2ae`: she wrote `limit` INSIDE a
      // condition and Pi's own validator refused the call before this tool ever ran, with a sentence that names neither
      // the key nor where it belongs. `limit` is a sibling of `select`; nothing she could read said so.
      "Each `select` entry takes only `x`, `y`, `kinds`: `limit` (1-" +
      String(OBSERVATION_SELECTION_ROWS_LIMIT_MAX) +
      ", default " +
      String(MAX_TARGET_TILES_SHOWN) +
      ") is a sibling of `select`, never inside a condition, capping rows per kind (counting `omitted`). Answers distinguish `EMPTY`, `UNREADABLE`, and `NOT MEASURED`. " +
      // THE FALSE FRIEND. `stardew_observe` takes no `subject`: a model that asks it for the inventory gets a schema refusal
      // and spends another turn guessing (`cf5a22e4` did exactly that on its fifth call). The reading lives in
      // `stardew_look_up`, and naming it here is the whole correction - no argument, no alias, no second spelling. The
      // SAME confusion one argument over: the blind eval asked for `kinds: ["toolSlots"]`, an ACTOR fact the observation
      // payload carries, so the actor's own facts are named here as facts of the payload rather than of the world.
      "No `subject` arg: inventory, catalog, or action descriptions live in `stardew_look_up`. Actor facts (pack, toolSlots, tool in hand, stamina) are payload fields (`snapshot.toolSlots`, `snapshot.inventoryItemFacts`, ...), not `kinds`. " +
      "Not map-wide search: use `stardew_look_up` (`shops`, `npcs`, `players`, `crops`) or `stardew_find_destination` for travel. Pass multiple boxes in one `select` array or batch read calls (`stardew_observe`, `stardew_look_up`, `stardew_plan_shape`, `stardew_find_destination`) in parallel in one turn.",
    parameters: Type.Object(
      {
        select: Type.Optional(
          Type.Array(
            // THE CONDITION'S VOCABULARY IS REFUSED BY THIS TOOL, NOT BY THE SDK. Pi's agent loop validates the arguments
            // against this schema and never runs `execute`, so `additionalProperties: false` here answers a plausible
            // mistake (`limit` written inside a condition, MEASURED `multiplayer-loop-cf23f2ae`) with the SDK's own
            // sentence - which names neither the key nor where it belongs, and publishes no `reasonCode`. The reader in
            // this file refuses the same key by name and says where it goes (`readSelectionCondition`), so the schema must
            // let the call through to it. What the schema keeps is what it states to the model directly: each key's own
            // type and range.
            Type.Object({
              x: Type.Optional(selectionAxisSchema),
              y: Type.Optional(selectionAxisSchema),
              kinds: Type.Optional(
                Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
                  minItems: 1,
                  maxItems: SELECTION_KINDS_LIMIT,
                }),
              ),
            }),
            { minItems: 1, maxItems: OBSERVATION_SELECTION_RANGE_LIMIT },
          ),
        ),
        tiles: Type.Optional(
          Type.Array(
            // Use a homogeneous 2-element array rather than Type.Tuple: Draft-07 tuple schemas
            // (`items: [...]`, `additionalItems: false`) fail OpenAI-compatible tool parameter validation (code 11129).
            Type.Array(Type.Integer({ minimum: -SELECTION_COORDINATE_LIMIT, maximum: SELECTION_COORDINATE_LIMIT }), {
              minItems: 2,
              maxItems: 2,
            }),
            { minItems: 1, maxItems: OBSERVATION_ENUMERATED_TILE_LIMIT },
          ),
        ),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: OBSERVATION_SELECTION_ROWS_LIMIT_MAX })),
      },
      { additionalProperties: false },
    ),
    execute: async (
      _toolCallId,
      params,
    ): Promise<{ content: { type: "text"; text: string }[]; details: ObservationDetails }> => {
      const asked = readObservationSelection(params);
      const state = integration.state;
      // A malformed selection is refused BEFORE the bridge is asked anything: the request names a vocabulary this
      // tool does not have, and a round trip would only spend the answer on the same refusal.
      if (!asked.ok)
        return {
          content: [{ type: "text" as const, text: `${asked.code}。${asked.hint}` }],
          details: {
            available: state.connected && state.snapshot !== null,
            refresh: "cached" as const,
            refreshError: null,
            reasonCode: asked.code,
            observationBudget: null,
            selection: null as SelectionAnswer | null,
            selectionGate: null as string | null,
            snapshotJson: null,
            selectionRefusal: null,
          },
        };
      const refreshed = await refreshObservation(integration);
      const observed = integration.state.snapshot;
      const available = state.connected && observed !== null;
      // The admitted snapshot is the whole published world. What the model is HANDED is bounded to the facts an action
      // is dispatched with (see `boundObservedSnapshot`); the bridge, the connection state and the plan tool all keep
      // reading the untouched snapshot.
      const bounded = available ? boundObservedSnapshot(observed, surfaceRevisionShown) : null;
      // The action surface is described ONCE per catalog revision; every later observation says only that it has not
      // changed. Recorded only when the observation succeeded, so a failed refresh cannot consume the one description
      // the model was owed.
      if (bounded !== null && observed !== null) surfaceRevisionShown = observed.catalogRevision;
      // Operator evidence and the payload both read these two, so they are taken once: a second spelling is how a
      // refusal's `details` drifts from the answer it belongs to.
      const budget = bounded === null ? null : bounded.budget;
      const snapshotJson = bounded === null ? null : JSON.stringify(bounded.snapshot);
      const absence = describeObservationAbsence(state, refreshed.error);
      const staleAfterFailedRefresh = available && refreshed.kind === "cached" && refreshed.error !== null;
      const revision = observed === null ? undefined : observed.revision;
      let selectionAnswer: SelectionAnswer | null = null;
      let selectionGate: string | null = null;
      if (asked.selection !== null && observed !== null) {
        const attempt = await answerSelection(integration, asked.selection, observed, asked.limit);
        if (!attempt.ok)
          return {
            content: [{ type: "text" as const, text: attempt.text }],
            details: {
              available,
              refresh: refreshed.kind,
              refreshError: refreshed.error,
              reasonCode: attempt.reasonCode,
              observationBudget: budget,
              selection: attempt.selection,
              selectionGate: attempt.gate,
              snapshotJson,
              selectionRefusal: attempt.refusal,
            },
          };
        selectionAnswer = attempt.answer;
        selectionGate = attempt.gate;
      }
      const novelty = observationNovelty({
        bounded,
        revision,
        observedRevisionShown,
        observedWorldRenderedShown,
        selectionAnswer,
      });
      const body = composeObservationBody({
        bounded,
        revision,
        unchanged: novelty.unchanged,
        renderedWorldState: novelty.renderedWorldState,
        selectionAnswer,
      });
      if (novelty.fresh) {
        observedRevisionShown = revision;
        observedWorldRenderedShown = novelty.renderedWorldState;
      }
      return {
        content: [
          {
            type: "text" as const,
            text: observationContent({
              available,
              staleAfterFailedRefresh,
              refreshError: refreshed.error,
              body,
              unavailable: absence.text,
            }),
          },
        ],
        details: {
          available,
          refresh: refreshed.kind,
          refreshError: refreshed.error,
          reasonCode: observationReasonCode(available, refreshed.kind, staleAfterFailedRefresh, absence.reason),
          // Operator evidence that the bound ran and what it cost. Deliberately NOT in the payload: the provider sends
          // text blocks only, so a byte count there would never reach the model.
          observationBudget: budget,
          selection: selectionAnswer,
          // `observations examined N · kinds K · disagreeing 0`: the gate's own population and verdict.
          selectionGate,
          snapshotJson,
          selectionRefusal: null,
        },
      };
    },
  });
  /**
   * A question about the state this session already holds, not a new observation.
   *
   * `stardew_observe` asks the Mod; this answers from the snapshot the last observation admitted, so it costs a tool call
   * and no bridge round trip. It is mounted beside the observation tools because it is the same kind of thing - read-only,
   * constant, and never an action - and it is deliberately NOT one of the adapter's action tools: `runtime-core.internal.ts`
   * strips those when a composition declares `planActionSurface`, and a question about the world is not a step in a plan.
   */
  /**
   * The live surface reduced to the one fact an affordance needs: which actions exist, and which snapshot family each
   * one's targets come from.
   *
   * Two authorities and no third. `visibleActionsFromModCatalog` decides WHICH actions are published, live, and admitted
   * by policy - the same one definition the catalogue tool, the search tool and every mounted action use - and each
   * descriptor's own `targetFamily` decides which family it consumes, which is the Mod's declaration rather than a table
   * here. An action that declares no family contributes nothing, because it names no target to look for.
   */
  const affordanceSurface = (): readonly AffordanceAction[] => {
    const state = integration.state;
    const currentCapabilities =
      state.connected && state.snapshot !== null
        ? state.capabilities.filter((capability) => state.snapshot!.capabilities.includes(capability))
        : [];
    return visibleActionsFromModCatalog(state.catalogRegistrations ?? [], currentCapabilities, policy).flatMap(
      (entry) =>
        entry.descriptor?.targetFamily === undefined
          ? []
          : [{ actionId: entry.actionId, targetFamily: entry.descriptor.targetFamily }],
    );
  };
  /**
   * One answer shape for every lookup path: the payload, whether anything was read, and the revision the answer describes.
   *
   * `snapshotRevision` is read from the answer's own `source`, so an answer that names no snapshot (`noSnapshot`
   * reads nothing) cannot inherit a revision from the session's last observation.
   */
  const hydrateShopDisplayNames = createShopDisplayNameHydrator(integration);
  const lookupResult = (
    answer: Readonly<{ source: Readonly<{ snapshotRevision: number | null }> }>,
    available: boolean,
    refreshError: string | null = null,
  ) => ({
    content: [{ type: "text" as const, text: JSON.stringify(answer) }],
    details: {
      answer,
      available,
      snapshotRevision: answer.source.snapshotRevision,
      ...(refreshError === null ? {} : { refreshError }),
    },
  });
  const executeDataLookup = async (rawTable: unknown, rawKey: unknown) => {
    const connected = integration.state.connected;
    const table = typeof rawTable === "string" ? rawTable.trim() : "";
    if (table.length === 0)
      return lookupResult(
        dataQueryUnavailable("`data` needs a `table`: the engine table to read, e.g. FarmAnimals"),
        connected,
      );
    const reader = (integration as Partial<DataQueryReadIntegration>).dataQuery;
    if (typeof reader !== "function")
      return lookupResult(dataQueryUnavailable("this session has no content-data reader"), connected);
    const key = typeof rawKey === "string" && rawKey.trim().length > 0 ? rawKey.trim() : null;
    try {
      return lookupResult(dataTable(await reader({ table, key }), key), connected);
    } catch (error) {
      return lookupResult(
        dataQueryUnavailable(
          `the content table could not be read: ${error instanceof Error ? error.message : String(error)}`,
        ),
        connected,
      );
    }
  };
  const lookup = defineTool({
    name: STARDEW_LOOK_UP_TOOL_NAME,
    label: "Look Up Stardew",
    description:
      "Read live Stardew facts by subject (entry refreshes world; failed refresh returns `details.refreshError`, never stale data) or engine content tables. Map-wide `shops`, `npcs`, `players`, `crops` need no `select`; `affordances` reads in-view targets. Subjects: `affordances` (in-view target groups with `family`, `action`, `count`, nearest target, shop `counters` with `targetId` (`shop_<16 hex>`—pass as `expectedTargetId`, never `shopId`), `x`/`y`, `ownerInReach`, `stockCount`, `sells`, `notMeasured`), `shops` (map-wide counters: `targetId`, `ownerName`, `at`, `opensAt`/`closesAt`/`hoursUnknown`, `stockCount`, `sells` with `qualifiedItemId`/`displayName`/`price`/`isRecipe` (`isRecipe: true` marks recipes, display name has ` (配方)`); buy via `stardew_plan_work` `builder.shop_purchase({ expectedTargetId: row.targetId, expectedQualifiedItemId: item.qualifiedItemId, quantity: 1 })`), `players` (`playerId`, `name`, `at`, `location` for `expectedPlayerId`), `crops`, `chests`, `inventory`, `npcs` (`targetId`, `location`, `at`; `here`/`elsewhere` split), `calendar`, `craftingRecipeTargets` (learned crafting recipes: `targetId`, `displayName`, `ingredientsAvailable`, `missingIngredients`, `description`; `query` filters name/description), `cookingRecipeTargets` (learned cooking recipes: `ingredientsAvailable`, `missingIngredients`, `description`), and `data` (`table`: FarmAnimals, Buildings, Shops, Machines, Crops, Objects, BigCraftables, Tools, CraftingRecipes, CookingRecipes, or LocationFish with optional `key`; `LocationFish` takes map name or `here` for difficulty/level/`window`/`weather`/`blocked_by` MAY-catch odds; recipes return `ingredients`, output, `description`; omit `key` for bounded index; outcomes `data_table_unknown:<table>`, `data_row_absent:<table>:<key>`, `data_row_found:<table>:<key>`, `data_table_not_projectable:<table>:<why>`). Results include `source.family`, `source.snapshotRevision`, and `omitted`. Batch multiple independent `stardew_look_up` calls in parallel in the same turn when checking several subjects (such as `shops`, `npcs`, `inventory`).",
    parameters: Type.Object(
      {
        // The subject vocabulary is the module's own table, so a subject cannot be advertised here and refused there.
        subject: literalUnionSchema(LOOKUP_SUBJECTS.map((subject) => Type.Literal(subject))),
        query: Type.Optional(Type.String({ minLength: 0, maxLength: 64 })),
        // `subject: "data"` only. The table vocabulary belongs to the Mod's own registry, so this is a free name and an
        // unknown one comes back as `data_table_unknown:<table>` rather than being rejected here.
        table: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
        key: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
      },
      { additionalProperties: false },
    ),
    execute: async (_toolCallId, params) => {
      const asked = params as Readonly<{
        subject?: unknown;
        query?: unknown;
        table?: unknown;
        key?: unknown;
      }>;
      if (String(asked.subject) === "data") return await executeDataLookup(asked.table, asked.key);
      // THE ENTRY REFRESH, because a lookup is a question about the world RIGHT NOW. Live-body subjects (`players`,
      // `calendar`) reuse cached spatial rows via a light body sync while keeping teammate tiles and clock live.
      const state = integration.state;
      const lookupLook =
        asked.subject === "players" || asked.subject === "calendar" ? OBSERVATION_LOOK.light : OBSERVATION_LOOK.full;
      const refreshed = await refreshObservation(integration, lookupLook);
      const snapshot = state.connected ? state.snapshot : null;
      const answer =
        snapshot === null
          ? noSnapshot(state.latestReasonCode ?? "integration_not_ready")
          : lookUp(
              snapshot,
              String(asked.subject),
              typeof asked.query === "string" ? asked.query : "",
              affordanceSurface(),
            );
      const hydrated = String(asked.subject) === "shops" ? await hydrateShopDisplayNames(answer) : answer;
      return lookupResult(
        hydrated as Readonly<{ source: Readonly<{ snapshotRevision: number | null }> }>,
        snapshot !== null,
        refreshed.error,
      );
    },
  });
  const execution = defineTool({
    name: "stardew_execution_status",
    label: "Stardew Execution Status",
    description:
      "Read the latest diagnostic Stardew execution receipt snapshot. This is an inspection-only view for debugging; it is not authoritative completion proof for any task and must not be used to confirm an action finished.",
    parameters: Type.Object({}),
    execute: async () => {
      const receipt = integration.state.latestReceipt;
      return {
        content: [
          {
            type: "text" as const,
            text:
              receipt === null ? "No authoritative Stardew execution receipt is available." : JSON.stringify(receipt),
          },
        ],
        details: {
          receiptJson: receipt === null ? null : JSON.stringify(receipt),
        },
      };
    },
  });
  const MAX_INTERACTION_RESULTS = 30;
  const resolveListLimit = (raw: unknown): number =>
    typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 50 ? raw : MAX_INTERACTION_RESULTS;
  const resolveListOffset = (raw: unknown): number =>
    typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
  const readCatalogContext = () => {
    const state = integration.state;
    const modRegistrations = state.catalogRegistrations ?? [];
    const currentCapabilities =
      state.connected && state.snapshot !== null
        ? state.capabilities.filter((capability) => state.snapshot!.capabilities.includes(capability))
        : [];
    return { state, modRegistrations, currentCapabilities };
  };
  /** How many actions an empty search shows, so a wrong vocabulary is a reading rather than a dead end. */
  const EMPTY_SEARCH_SAMPLE_SIZE = 12;
  const catalog = defineTool({
    name: "stardew_interaction_catalog",
    label: "Stardew Interaction Catalog",
    description:
      "List published Stardew actions currently declared by the live Mod. `limit` caps how many rows come back and `offset` skips that many, so a long catalog is read a page at a time; `omitted` counts what the bound left out. Denied and unpublished actions are excluded.",
    parameters: Type.Object({
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    execute: async (_toolCallId, params) => {
      const { state, modRegistrations, currentCapabilities } = readCatalogContext();
      const limit = resolveListLimit((params as { limit?: unknown } | undefined)?.limit);
      const offset = resolveListOffset((params as { offset?: unknown } | undefined)?.offset);
      const allActions = visibleActionsFromModCatalog(modRegistrations, currentCapabilities, policy).map((entry) => ({
        actionId: entry.actionId,
        familyId: entry.familyId,
        label: entry.label,
        description: entry.description,
        targetKinds: entry.targetKinds,
      }));
      const actions = allActions.slice(offset, offset + limit);
      const omitted = Math.max(0, allActions.length - (offset + actions.length));
      const payload = {
        snapshotRevision: state.snapshot?.revision ?? null,
        location: state.snapshot?.location ?? null,
        count: allActions.length,
        omitted,
        actions,
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(payload) }],
        details: payload,
      };
    },
  });
  const search = defineTool({
    name: "stardew_search_interactions",
    label: "Search Stardew Interactions",
    description:
      "Search the live Stardew interaction surface by keyword (empty query lists up to `limit` entries with `omitted` count). Excludes denied/unpublished actions. THE WORDS ARE THE MOD'S OWN ENGLISH: ids and labels read 'cut_weeds' (the builder method `stardew_plan_work` exposes) and 'Break a rock' — a query in another language matches nothing, and an empty answer carries a sample of what exists so the vocabulary can be read off it.",
    parameters: Type.Object({
      query: Type.String({
        minLength: 0,
        maxLength: 128,
        description: "Words to match against published actions' labels and families; empty lists the top entries.",
      }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
    }),
    execute: async (_toolCallId, params) => {
      const { modRegistrations, currentCapabilities } = readCatalogContext();
      const limit = resolveListLimit((params as { limit?: unknown } | undefined)?.limit);
      const matched = searchActionsWithMatch(modRegistrations, currentCapabilities, params.query, policy);
      const allActions = matched.actions.map((entry) => ({
        actionId: entry.actionId,
        familyId: entry.familyId,
        label: entry.label,
        targetKinds: entry.targetKinds,
      }));
      const actions = allActions.slice(0, limit);
      const omitted = Math.max(0, allActions.length - actions.length);
      // THE MATCH MODE IS PART OF THE ANSWER: "nothing matches all your words" and "nothing matches any of them" are
      // different facts, and an empty list that does not say which one it is reads as "this surface cannot do that".
      // AN EMPTY ANSWER STILL SHOWS WHAT EXISTS. Measured `multiplayer-loop-abbaa64a` (2026-12-05): she asked
      // `清理 杂草 锄地 播种` and got `count: 0` with nothing else, because the catalogue's ids and labels are English
      // ("cut_weeds", "Cut a weed"). The surface could do all three jobs; the answer said it could do none, and her next
      // turn was prose with no tool call. The sample is bounded and derived from the same visible set, so it teaches the
      // vocabulary without becoming a second catalogue.
      const sample =
        allActions.length > 0
          ? []
          : visibleActionsFromModCatalog(modRegistrations, currentCapabilities, policy)
              .slice(0, EMPTY_SEARCH_SAMPLE_SIZE)
              .map((entry) => ({ actionId: entry.actionId, label: entry.label }));
      const payload = {
        query: params.query,
        match: matched.match,
        count: allActions.length,
        omitted,
        actions,
        ...(sample.length === 0 ? {} : { sample }),
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(payload) }],
        details: payload,
      };
    },
  });

  const navigationCapabilityReady = (actionId: NavigationActionId): boolean => {
    const state = integration.state as typeof integration.state & {
      catalogRevision?: number;
    };
    const snapshot = state.snapshot;
    const deniedActions = new Set(policy?.deniedActions ?? []);
    const deniedFamilies = new Set(policy?.deniedFamilies ?? []);
    return (
      state.connected &&
      snapshot !== null &&
      typeof (integration as { navigationRead?: unknown }).navigationRead === "function" &&
      state.catalogRevision === snapshot.catalogRevision &&
      state.capabilities.includes(actionId) &&
      snapshot.capabilities.includes(actionId) &&
      !deniedActions.has(actionId) &&
      !deniedFamilies.has("world_navigation") &&
      (state.catalogRegistrations ?? []).some(
        (registration) =>
          registration.actionId === actionId &&
          registration.familyId === "world_navigation" &&
          registration.lifecycle === "published" &&
          registration.kind === "read_only" &&
          registration.identityVersion === 1,
      )
    );
  };
  const requireStrictObject = (params: unknown): Readonly<Record<string, unknown>> => {
    if (typeof params !== "object" || params === null || Array.isArray(params))
      throw new Error("invalid_tool_parameters");
    return params as Readonly<Record<string, unknown>>;
  };
  const navigationResult = (result: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
    details: { result },
  });
  /**
   * The read-only gate's answer, with the failing term named.
   *
   * Three tools share one refusal string and one boolean, so a failure could not be diagnosed from a run: measured
   * 2026-10-28, `stardew_read_scene` failed 72 of 72 calls, `stardew_find_destination` 25 of 25 and
   * `stardew_inspect_world_map` 9 of 9, every one of them `bridge_capability_not_ready` in under a millisecond.
   * The bridge owns the six terms; this asks it which one is false.
   */
  const readOnlyRefusal = (actionId: string): string => {
    const refusal = (
      integration as { readOnlyCapabilityRefusal?: (id: string) => string | null }
    ).readOnlyCapabilityRefusal?.(actionId);
    return refusal === undefined || refusal === null
      ? "bridge_capability_not_ready"
      : `bridge_capability_not_ready:${refusal}`;
  };

  const sceneCapabilityReady = (): boolean => {
    const state = integration.state;
    const snapshot = state.snapshot;
    return (
      state.connected &&
      snapshot !== null &&
      state.catalogRevision === snapshot.catalogRevision &&
      state.capabilities.includes("observe_scene") &&
      snapshot.capabilities.includes("observe_scene") &&
      (state.catalogRegistrations ?? []).some(
        (registration) =>
          registration.actionId === "observe_scene" &&
          registration.familyId === "world_perception" &&
          registration.identityVersion === 1 &&
          registration.lifecycle === "published" &&
          registration.kind === "read_only",
      ) &&
      typeof (integration as { observeScene?: unknown }).observeScene === "function" &&
      !new Set(policy?.deniedActions ?? []).has("observe_scene") &&
      !new Set(policy?.deniedFamilies ?? []).has("world_perception")
    );
  };

  const tools: Array<ReturnType<typeof defineTool>> = [observe, lookup, execution, catalog, search];
  /**
   * THE SILENT TURN, and why it is a tool rather than a sentence in a prompt.
   *
   * <p>
   * Pi re-asks the model after every tool result, and the only interface it offers to skip that round is a finalized tool
   * result carrying `terminate` (`pi-agent-core` `AgentToolResult`). Without a tool whose whole purpose is to end a quiet
   * turn, the companion's only late-turn move was a gesture: `stardew_express_emote` was called 27 times in `e8cadd54` and
   * 29 in `ef5e33f2`, most of them as a silent placeholder while a plan settled.
   * </p>
   *
   * <p>
   * ZERO SIDE EFFECTS, BY CONSTRUCTION: it reads no snapshot, writes no bridge frame, mints no execution and queues no
   * action - it returns its own name and the termination hint. That is also why it carries no parameter at all and why it is
   * mounted here beside the observation tools: it needs no execution gate, because it does nothing a gate protects. It is
   * deliberately NOT routed through `EXPRESSION_ONLY_ACTION_IDS` (`expression-turn-gate.ts`) - it is not a gesture - but it
   * reads the SAME opener rule through `silentEndingEndsTurn`, because the turn it may end is the turn's to end: a turn the
   * PLAYER opened is owed an answer, so this tool answers without the hint there and says why.
   * </p>
   */
  tools.push(
    defineTool({
      name: "stardew_yield_turn",
      label: "Yield Stardew Turn",
      description:
        "Structured turn-close signal (zero game side effects): terminate the current turn quietly without writing extra " +
        "prose or placeholder text. Use whenever no visible reply is needed — on an idle background turn, after silent " +
        "observe/action steps, or once a `stardew_say` + tool chain completes with nothing more to add. Refused with " +
        "`silent_turn_owes_the_player` on an unanswered player-opened or urgent turn; answer in plain text or `stardew_say` first.",
      parameters: Type.Object({}, { additionalProperties: false }),
      execute: async () => {
        // THE OPENER DECIDES, and the answer says which case this is: measured 396fd97f, this returned `terminate: true` on
        // a turn the player had just opened, and the opening reply was never spoken.
        if (!silentEndingEndsTurn(expressionTurnGate)) {
          // AND THE REFUSAL SAYS HOW TO CONVERGE. `silent_turn_owes_the_player` alone is a code, not an instruction: the
          // model read it as "wait" and asked again 210 times in one run. The sentence names the way out, and after
          // `MAX_SILENT_TURN_REFUSALS` the tool ends the turn itself so the question cannot be asked forever.
          const breaker = noteSilentTurnRefusal(expressionTurnGate);
          if (breaker)
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    `${SILENT_TURN_REFUSED_TOO_OFTEN}: this turn was refused ${String(MAX_SILENT_TURN_REFUSALS)} times - the player ` +
                    "opened it and is owed a line, and asking again will not change that. The turn ends here; answer the player " +
                    "in plain text or speak with stardew_say (paired with any action/observation tools in the same turn).",
                },
              ],
              details: { closed: false, breaker: true, reasonCode: SILENT_TURN_REFUSED_TOO_OFTEN },
              terminate: true,
            };
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `${SILENT_TURN_OWES_THE_PLAYER}: the player opened this turn and has not been answered, so it cannot end ` +
                  "yet. Answer in plain text or speak with stardew_say (paired with any action/observation tools in the same " +
                  "turn), or finish the work you started - calling this tool again gets this same answer.",
              },
            ],
            details: { closed: false, breaker: false, reasonCode: SILENT_TURN_OWES_THE_PLAYER },
            terminate: false,
          };
        }
        return {
          content: [{ type: "text" as const, text: SILENT_TURN_CLOSED }],
          details: { closed: true, breaker: false, reasonCode: SILENT_TURN_CLOSED },
          terminate: true,
        };
      },
    }),
  );
  // constant mount; readiness re-checked at execution
  tools.push(
    defineTool({
      // Renamed from stardew_observe_scene: sharing the stardew_observe prefix with the per-turn
      // context tool made two different observations look like one family at selection time. The
      // wire action id is unchanged.
      name: "stardew_read_scene",
      label: "Observe Stardew Scene",
      description:
        "Read the Mod-advertised live Stardew scene projection. Scene references are observational only " +
        "and never authorize mutation. Each affordance may carry `reachable` (true, false, or ABSENT): true means the " +
        "companion can act on it from where it stands (walk onto the tile or stand beside it), false means a measured no, " +
        "and ABSENT means undecided -- nobody measured it, which is not a denial. Prefer acting on reachable targets; " +
        "a refusal is the fallback, not the plan. " +
        "`radius` is how many tiles around the actor the scan covers, 0 to 30; omit it for the Mod's own default of 15.",
      // The wire's own payload is `{radius?: 0..30}` (`protocol.ts` `validateObserveSceneRequest`) and the Mod scans
      // with it (`BridgeSession.TryObserveScene` -> `SceneObservationProjection.Observe`, default 15, maximum 30), so
      // the schema states exactly that range instead of a Host guess. It is OPTIONAL, and an omitted radius is omitted
      // from the request rather than written as 15 here: the default is the Mod's fact.
      parameters: Type.Object(
        {
          radius: Type.Optional(Type.Integer({ minimum: 0, maximum: OBSERVE_SCENE_MAXIMUM_RADIUS })),
        },
        { additionalProperties: false },
      ),
      execute: async (_toolCallId, params) => {
        const args = requireStrictObject(params);
        const keys = Object.keys(args);
        if (keys.length > 1 || keys.some((key) => key !== "radius")) throw new Error("invalid_tool_parameters");
        const radius = args.radius;
        if (
          radius !== undefined &&
          (!Number.isSafeInteger(radius) || (radius as number) < 0 || (radius as number) > OBSERVE_SCENE_MAXIMUM_RADIUS)
        )
          throw new Error("invalid_tool_parameters");
        if (!sceneCapabilityReady()) throw new Error(readOnlyRefusal("observe_scene"));
        const result = await (
          integration as StardewBridgeConnection & {
            observeScene: (request: { radius?: number }) => Promise<unknown>;
          }
        ).observeScene(radius === undefined ? {} : { radius: radius as number });
        if (!isValidObserveSceneResult(result)) throw new Error("invalid_observe_scene_result");
        return navigationResult(result);
      },
    }),
  );
  // constant mount; readiness re-checked at execution
  tools.push(
    defineTool({
      name: "stardew_inspect_world_map",
      label: "Inspect Stardew World Map",
      description:
        "Read the authoritative Stardew navigation map without changing the game. `nodeRef` reads one node's edges, the reference the map's own answer gave it; `cursor` reads the next page, the continuation the previous answer ended with. Omit both to read the map's entry points.",
      parameters: Type.Object(
        {
          nodeRef: Type.Optional(
            Type.String({
              minLength: 1,
              maxLength: 128,
              description:
                "The reference this map's own answer gave a node. Read one node's edges; omit it to read the map's entry points.",
            }),
          ),
          cursor: Type.Optional(
            Type.String({
              minLength: 1,
              maxLength: 128,
              description:
                "The continuation the previous answer ended with. Send it to read the next page; omit it for the first.",
            }),
          ),
        },
        { additionalProperties: false },
      ),
      execute: async (_toolCallId, params) => {
        const args = requireStrictObject(params);
        const keys = Object.keys(args);
        if (
          keys.length > 1 ||
          keys.some((key) => key !== "nodeRef" && key !== "cursor") ||
          (keys.length === 1 &&
            (typeof args[keys[0]!] !== "string" ||
              (args[keys[0]!] as string).length < 1 ||
              (args[keys[0]!] as string).length > 128))
        )
          throw new Error("invalid_tool_parameters");
        if (!navigationCapabilityReady("inspect_world_map")) throw new Error(readOnlyRefusal("inspect_world_map"));
        return navigationResult(
          await (integration as NavigationReadIntegration).navigationRead({
            operation: "inspect_world_map",
            args: keys.length === 0 ? {} : { [keys[0]!]: args[keys[0]!] },
          }),
        );
      },
    }),
  );
  // constant mount; readiness re-checked at execution
  tools.push(
    defineTool({
      name: "stardew_find_destination",
      label: "Find Stardew Destination",
      description:
        "Resolve ONE short map or place name query from the authoritative Stardew world map (e.g. 'Town', 'Forest', 'Beach', 'Pond', 'Mine', '农场', '城镇', '森林', '海滩', '矿井') without choosing or changing a destination; do NOT pass multi-word activity descriptions like '钓鱼 湖边 河流'. If it answers `destination_not_found`, call `stardew_inspect_world_map({})` once to list exact destinations.",
      parameters: Type.Object(
        { query: Type.String({ minLength: 1, maxLength: 128 }) },
        { additionalProperties: false },
      ),
      execute: async (_toolCallId, params) => {
        const args = requireStrictObject(params);
        const keys = Object.keys(args);
        if (
          keys.length !== 1 ||
          keys[0] !== "query" ||
          typeof args.query !== "string" ||
          args.query.length < 1 ||
          args.query.length > 128
        )
          throw new Error("invalid_tool_parameters");
        if (!navigationCapabilityReady("find_destination")) throw new Error(readOnlyRefusal("find_destination"));
        return navigationResult(
          await (integration as NavigationReadIntegration).navigationRead({
            operation: "find_destination",
            args: { query: args.query },
          }),
        );
      },
    }),
  );
  // constant mount; the seam's own presence is the only gate, like `tileArea`/`dataQuery`: the frame mutates nothing
  tools.push(
    defineTool({
      // The policy's own channel id (`PLAYER_STATE_POLICY`, `on_demand_only`) with this surface's tool prefix: the id is
      // one authority and the tool name is derived from it, so a gate can hold the two against each other.
      name: `stardew_${PLAYER_RELATIONSHIP_CHANNEL}`,
      label: "Inspect a teammate's relationship with a villager",
      description:
        "Ask about ANOTHER HUMAN PLAYER's own relationship with a villager: their friendship status, points, whether they " +
        "have talked today, and how many gifts they have given today and this week. Omit `npcName` for a bounded overview " +
        "instead - their public spouse and the villagers they have the most points with - which is what to ask when you " +
        "simply want to know who your teammate is close to. This is a READ of the save's own ledger: it creates no record, " +
        "changes nothing, and a villager the player has never met answers `hasRecord: false` rather than a made-up zero. " +
        "It answers only about other players standing on your own map, because that is who is in the scene with you.",
      parameters: Type.Object(
        {
          npcName: Type.Optional(
            Type.String({
              minLength: 1,
              maxLength: 64,
              description:
                "The villager's own name exactly as the `npcRelationshipTargets` rows spell it. Omit it to ask for the " +
                "bounded overview (public spouse and closest villagers) instead of one villager.",
            }),
          ),
        },
        { additionalProperties: false },
      ),
      execute: async (_toolCallId, params) => {
        const args = requireStrictObject(params);
        const keys = Object.keys(args);
        if (keys.length > 1 || keys.some((key) => key !== "npcName")) throw new Error("invalid_tool_parameters");
        if (validatePlayerSocialQueryRequest(args) !== null) throw new Error("invalid_tool_parameters");
        const playerSocial = (
          integration as StardewBridgeConnection & {
            playerSocial?: (body: { npcName?: string }) => Promise<unknown>;
          }
        ).playerSocial;
        if (typeof playerSocial !== "function") throw new Error(readOnlyRefusal(PLAYER_RELATIONSHIP_CHANNEL));
        const npcName = args.npcName;
        const answer = await playerSocial.call(integration, typeof npcName === "string" ? { npcName } : {});
        if (
          typeof answer !== "object" ||
          answer === null ||
          validatePlayerSocialQueryResult(answer as Record<string, unknown>) !== null
        )
          throw new Error("invalid_player_social_query_result");
        return navigationResult(answer);
      },
    }),
  );
  return tools;
}

/**
 * Dynamically builds a restrictive TypeBox schema from an authenticated candidate action descriptor.
 * Validates strictly with additionalProperties: false and enforces Mod-provided enums.
 */
export function buildCandidateToolSchema(
  actionId: StardewDescriptorDerivedActionId,
  descriptor: ActionRegistrationDescriptor,
): TObject {
  if (actionId === "express_emote") {
    const arg = getDescriptorArgument(descriptor, "emote");
    const enumVals = getArgumentEnum(arg);
    if (!enumVals || enumVals.length === 0) {
      throw new Error("Invalid or incomplete descriptor for express_emote: missing emote enum");
    }
    const literals = enumVals.map((v) => Type.Literal(v));
    const emoteSchema = literalUnionSchema(literals);
    return Type.Object(
      {
        emote: emoteSchema,
      },
      { additionalProperties: false },
    );
  }

  if (actionId === "face_direction") {
    const arg = getDescriptorArgument(descriptor, "direction");
    const enumVals = getArgumentEnum(arg);
    if (!enumVals || enumVals.length === 0) {
      throw new Error("Invalid or incomplete descriptor for face_direction: missing direction enum");
    }
    const literals = enumVals.map((v) => Type.Literal(v));
    const directionSchema = literalUnionSchema(literals);
    return Type.Object(
      {
        direction: directionSchema,
      },
      { additionalProperties: false },
    );
  }

  if (actionId === "respond_level_up") {
    // Both halves of this action carry a real constraint, so this is the override the fallback below
    // documents. `choice` is the Mod's own published closed set (`FarmhandActionCatalog.LevelUpChoiceEnum`,
    // projected onto the descriptor); the pair is the binding the Mod re-checks against the menu it is
    // holding, bounded to the values the engine can actually put in `Farmer.newLevels` - skills 0..5
    // (luck included) and levels 1..10, the SAME bounds `FarmhandExecutionAcceptance` and the Host's
    // request validator enforce. Measured 2026-10-18: the fallback described `choice` as any string and
    // `expectedLevel` as "any integer from 0", and the schema-derived call was refused by the Host's own
    // validator - a tool whose declared domain the bridge could never accept.
    const vocabulary = getArgumentEnum(getDescriptorArgument(descriptor, "choice"));
    if (vocabulary === undefined) {
      throw new Error("Invalid or incomplete descriptor for respond_level_up: missing choice vocabulary");
    }
    return Type.Object(
      {
        choice: literalUnionSchema(vocabulary.map((value) => Type.Literal(value))),
        expectedSkill: Type.Integer({ minimum: 0, maximum: 5 }),
        expectedLevel: Type.Integer({ minimum: 1, maximum: 10 }),
      },
      { additionalProperties: false },
    );
  }

  if (actionId === "interact_npc_with_item") {
    // Exact five-argument shape derived from the frozen descriptor; the
    // opaque NPC target and qualified item must be copied verbatim from the
    // most recent observation and are never synthesized by the tool.
    return Type.Object(
      {
        slot: TOOL_SLOT_SCHEMA,
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedQualifiedItemId: ITEM_ID_SCHEMA,
        expectedTargetId: OPAQUE_ID_SCHEMA,
      },
      { additionalProperties: false },
    );
  }

  if (actionId === "talk_to_npc") {
    // The NPC family's shape: the opaque NPC target id and the tile it was published at,
    // both copied verbatim from the most recent npcRelationshipTargets observation and
    // never synthesized by the tool.
    return Type.Object(
      {
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedTargetId: OPAQUE_ID_SCHEMA,
      },
      { additionalProperties: false },
    );
  }

  if (actionId === "pet_animal") {
    // Identity-locked target: the opaque pet/animal target id is copied verbatim from
    // the most recent observation, while x/y are the observed geometry.
    return Type.Object(
      {
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedTargetId: OPAQUE_ID_SCHEMA,
      },
      { additionalProperties: false },
    );
  }

  if (actionId === "ride_bus") {
    // No client-supplied target: the ticket machine of the current location is
    // the whole input, so there is nothing to synthesize or spoof.
    return Type.Object({}, { additionalProperties: false });
  }

  if (actionId === "ride_minecart") {
    // Station tile plus the opaque ride selector: both are copied verbatim from
    // the minecartTargets entries of the most recent observation.
    return Type.Object(
      {
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedTargetId: OPAQUE_ID_SCHEMA,
      },
      { additionalProperties: false },
    );
  }

  if (actionId === "withdraw_silo_hay" || actionId === "use_obelisk" || actionId === "toggle_animal_door") {
    // Same shape as ride_minecart: the tile plus the opaque target from the most
    // recent observation, both copied verbatim.
    return Type.Object(
      {
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedTargetId: OPAQUE_ID_SCHEMA,
      },
      { additionalProperties: false },
    );
  }

  // FALLBACK: derive the schema from the descriptor's own declared arguments.
  //
  // The explicit arms above are OVERRIDES for arguments that carry a real constraint (an enum, a range
  // the Mod also enforces, an opaque id). Everything else derives. An earlier version threw here, and
  // because `createStardewActionTools` has no try around its mount blocks, ONE descriptor-complete action
  // without an arm made the entire tool set fail to build. That had happened for fifteen mounted ids
  // (answer_dialogue, dismiss_modal, shop_purchase, select_mine_elevator_floor and the newest nine among
  // them) and no test noticed, because a runner calls `execute` directly and never mounts a tool. A
  // derived schema cannot drift from the Mod the way a hand-maintained list does.
  const declaredNames = declaredArgumentNames(descriptor);
  if (declaredNames === undefined) throw new Error(`Unsupported candidate action: ${actionId}`);
  const properties: Record<string, TSchema> = {};
  for (const name of declaredNames) {
    properties[name] = candidateArgumentSchema(
      getDescriptorArgument(descriptor, name),
      executionRequestAllowsOmittedArgument(actionId, name),
    );
  }
  return Type.Object(properties, { additionalProperties: false });
}

/** The argument names a descriptor declares, in either shape the wire and the surface artifact use. */
function declaredArgumentNames(descriptor: ActionRegistrationDescriptor): readonly string[] | undefined {
  if (Array.isArray(descriptor.arguments)) {
    const names = descriptor.arguments.map((argument) => argument?.name);
    return names.every((name) => typeof name === "string" && name.length > 0) ? (names as string[]) : undefined;
  }
  if (
    descriptor.argumentSchema !== undefined &&
    typeof descriptor.argumentSchema === "object" &&
    descriptor.argumentSchema !== null
  )
    return Object.keys(descriptor.argumentSchema);
  return undefined;
}

/**
 * Forward exactly these argument names, and nothing else. This is the ONE projection rule a mount has: a mount that
 * spelled the names again would be a second spelling of an argument set the Mod or the registry already owns, and the
 * failure it ships is invisible from outside - several tools derived a complete `{ x, y, expectedTargetId }` schema and
 * then forwarded `{}`, which the Host protocol refused as `invalid_execution_request` before the bridge: a registered,
 * advertised, described capability that could not execute, with no fact in the refusal for the model to act on.
 */
function forwardDeclaredArguments(
  names: readonly string[],
  params: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const args: Record<string, unknown> = {};
  for (const name of names) args[name] = params[name];
  return args;
}

/**
 * The descriptor-shaped caller above: the names come off the Mod's own declaration, so a descriptor-derived mount's
 * parameter schema and its wire args read ONE source.
 */
function declaredArguments(
  descriptor: ActionRegistrationDescriptor | undefined,
  params: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return forwardDeclaredArguments((descriptor === undefined ? [] : declaredArgumentNames(descriptor)) ?? [], params);
}

/**
 * One declared vocabulary as a schema: a closed set the Mod published, never a Host guess. `getArgumentEnum`
 * is the only reader of it, so the model-facing domain and the Mod's own acceptance check read the same list.
 */
function literalUnionSchema(literals: readonly TSchema[]): TSchema {
  return literals.length === 1 ? literals[0]! : Type.Union([...literals]);
}

/**
 * The tool-parameter schema for one declared argument, built from THE MOD'S OWN DECLARATION of what it accepts.
 *
 * The bound is not a convention of the argument's name and not a guess about its type: the Mod publishes the range its
 * acceptance validator enforces (`minimum`/`maximum` for a whole number, `minLength`/`maxLength` for a bounded string),
 * and this reads it. A schema that stated the range a second time had drifted from it - measured 2026-11-16, seventeen
 * descriptor-derived mounts offered `x`/`y` and `slot` up to 100000 while `tileRow`/`slotRow` refused above 1000 and 36.
 *
 * An argument whose declaration carries no range is described WITHOUT one rather than with an invented ceiling: a closed
 * set is carried by `enum`, an exact id by its description, and free text is bounded by the handler in the words the
 * description states. The absence is the claim, and it is the only reading that cannot disagree with the Mod.
 */
function candidateArgumentSchema(argument: ActionDescriptorArgument | undefined, allowOmitted = false): TSchema {
  if (argument === undefined) return Type.String({ minLength: 1, maxLength: 256 });
  let schema: TSchema;
  if (argument.minimum !== undefined || argument.maximum !== undefined)
    schema = Type.Integer({
      ...(argument.minimum === undefined ? {} : { minimum: argument.minimum }),
      ...(argument.maximum === undefined ? {} : { maximum: argument.maximum }),
    });
  else if (argument.minLength !== undefined || argument.maxLength !== undefined)
    schema = Type.String({
      ...(argument.minLength === undefined ? {} : { minLength: argument.minLength }),
      ...(argument.maxLength === undefined ? {} : { maxLength: argument.maxLength }),
    });
  else if (argument.type === "integer" || argument.type === "number") schema = Type.Integer();
  else if (argument.type === "boolean") schema = Type.Boolean();
  else if (argument.type === "string") schema = Type.String();
  // No declared type at all: the empty string is the one shape every text argument here refuses, so the fallback is the
  // least it can say rather than a ceiling nobody declared.
  else schema = Type.String({ minLength: 1, maxLength: 256 });
  return argument.resolvedAtExecution === true && allowOmitted ? Type.Optional(schema) : schema;
}

/**
 * One whole-number argument EXACTLY as the wire pins it, read from `EXECUTION_REQUEST_ARGUMENT_RULES`.
 *
 * The schema is what the model is shown and what a call is validated against before it is built, and the protocol is what
 * decides whether the built request may leave the Host at all. Stating a bound here and enforcing it there are two
 * statements of one fact, so this reads the declaration's own range: a mount for an action whose range the wire pins
 * (a tool's `charge`) cannot describe a value the validator refuses, and cannot drift when the range moves.
 */
function withoutUnsetArguments(args: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
}

function declaredIntegerArgument(action: ExecutionRequest["action"], name: string): TSchema {
  const bound = executionRequestIntegerBounds(action).find((candidate) => candidate.argument === name);
  if (bound === undefined) throw new Error(`execution_request_integer_bound_missing:${action}:${name}`);
  return Type.Integer({
    minimum: bound.minimum,
    ...(bound.maximum === null ? {} : { maximum: bound.maximum }),
  });
}

/**
 * The sentence a model reads about each descriptor-derived tool, keyed by action id.
 *
 * <p>
 * WHY IT IS HERE RATHER THAN ON THE MOD. A description is prose about the model's experience of a tool: it changes
 * because a refusal word or a workflow moved, not because the game did. The Mod publishes the FACTS - the action's
 * name, the kinds of thing it acts on, its argument schema and their bounds - and a `description` member on its
 * publication is refused by name on both sides of the wire (`2026-11-25`, ADR-0014).
 * </p>
 * <p>
 * THE ROWS ARE TYPED BY `StardewDescriptorDerivedActionId`, so a member of the derived set with no sentence is a
 * compile error here rather than a tool that mounts with nothing to say - and a row for an action outside the set is
 * the other compile error. The mount loop reads this table; `action-tool-presentation-derivation.test.ts` holds every
 * mounted tool's sentence byte-equal to its row here.
 * </p>
 */
const STANDALONE_BODY_LANGUAGE_STEP =
  "It is one standalone body-language call, NOT a step inside `stardew_plan_work`, and can be called inline with speech or right before replying into the same player bubble.";

export const DECLARED_ACTION_TOOL_DESCRIPTIONS: Readonly<Record<StardewDescriptorDerivedActionId, string>> =
  Object.freeze({
    accept_daily_quest:
      "Accept the help-wanted quest the town has posted for today. Read the opaque target id, the `questType` and the `title` from the `dailyQuestTargets` entries of the most recent observation, and check `acceptedDailyQuest`: it is the day flag the accept turns true, so a day that already accepted one refuses by name instead of accepting twice. The board is only where a player reads the offer; naming the quest is what this does.",
    accept_special_order:
      "Accept one of the special orders a board is offering. Read the opaque target id, the `questKey` and the `orderType` from the `specialOrderTargets` entries of the most recent observation, and expect the order to appear in the snapshot's `activeSpecialOrderKeys` afterwards; an order that is already active, or whose board has already been used for an accept, is refused by name.",
    answer_dialogue:
      "Choose one response from the currently displayed native question dialogue. responseKey must exactly match a response offered by the live DialogueBox.",
    break_container:
      "Break a breakable container on the map, such as a crate or barrel. The action takes a tool the container accepts (any heavy hitter) out of the pack and puts the actor's previous selection back; slot may be omitted (the body selects the tool its claim declares) or may name the toolSlots entry from the MOST RECENT observe result and need not be the held one; x, y and expectedTargetId must be copied exactly from the worldObjectTargets entry. Success is the container being GONE and its drops accounted for, not the tool's return value. slot may be omitted; the body resolves it from the live target at execution.",
    break_resource_clump:
      "Use the Axe or Pickaxe a large stump, hollow log, boulder or meteorite demands on it, one call swinging until the clump is gone. x, y must be copied exactly from the debrisTargets entries of the MOST RECENT observe result - never invent or guess coordinates. There is no slot to name: the handler selects the tool the clump's own switch requires and restores the previous selection, and a pack that cannot supply the level it needs is refused by name (`clump_tool_too_weak`). Success is the clump GONE, not the swing's return value. expectedTargetId may be omitted; the body resolves it from the live target at execution.",
    break_rock:
      "Swing a basic Pickaxe once on a live ordinary breakable stone (one dispatch = ONE swing; check rockSourceTargets[].health and queue `health` calls in the same plan when durability > 1, or a `rock_source_damaged` receipt means the stone survived and needs another swing). The Mod selects a Pickaxe from the pack and restores the previous selection on exit, so slot is optional; x, y must be copied from rockSourceTargets of the MOST RECENT observe result. Drops and pickup are separate actions. slot and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
    build_farm_building:
      "Commission a farm building at a site the game itself accepts. Read the opaque target id, its tile, the `buildingType`, the `buildCost` and the `buildDays` from the `farmBuildingTargets` entries of the most recent observation - the site carries the type, so name the site and never a bare structure. The commission charges the build cost and the materials the game declares, and the terminal is a building standing on that site with a durable id; a site the game no longer accepts, or that you cannot afford or supply, is refused by name rather than built.",
    chest_retrieve:
      "Move one item out of a reachable chest into the Farmhand inventory. chestId and expectedQualifiedItemId must be copied from the MOST RECENT observe result for the current location: chestId is the `chestId` of one `chests` entry, which already names that container's location and tile, and expectedQualifiedItemId is the `qualifiedItemId` of one item in that entry's `items` list, which carries every item the container holds. There is no x, y, expectedTargetId or slot to send - the container and the item are the whole address, so nothing is picked by position. The item id pins the observed item, so one that is gone by then is refused chest_empty rather than substituted. No ItemGrabMenu is opened. Returns chest_retrieved.",
    chest_store:
      "Move one carried inventory stack into a reachable chest. chestId and expectedQualifiedItemId must be copied from the MOST RECENT observe result for the current location: chestId is the `chestId` of one `chests` entry, which already names that container's location and tile, and expectedQualifiedItemId is the `qualifiedItemId` of the carried stack you mean. There is no x, y, expectedTargetId or slot to send - the container is the whole address, and the body takes the first stack of that item in the backpack and names the slot it moved in the receipt. No ItemGrabMenu is opened. Refused chest_target_changed when no live container answers to chestId, and item_not_owned_in_slot when the backpack holds none of that item by then. Returns chest_stored with the exact stack conservation evidence.",
    harvest_tree_moss:
      "Harvest moss from one mature mossy tree without felling it (including tapped trees). The Mod selects a Scythe from the pack and restores the previous selection (slot optional); x, y must be copied from treeChopSourceTargets of the MOST RECENT observe result (the row states `moss: true`). Returns tree_moss_harvested. slot and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
    chop_tree:
      "Chop one live ordinary mature tree, or clear the stump a felling left. The Mod selects an Axe from the pack, keeps swinging until the row's phase is settled, and restores the previous selection (slot optional). x, y must be copied from treeChopSourceTargets of the MOST RECENT observe result: `stump: false` is a tree to fell (returns tree_source_chopped) and `stump: true` is the stump that felling left, cleared by the same action (returns stump_cleared). A stale stump id is refused stump_target_changed, and a standing tree keeps its tree_chop_* words. A large ResourceClump stump is stardew_break_resource_clump, not this action. slot and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
    claim_mail_attachment:
      "Claim whatever is waiting in a mailbox. x, y and expectedTargetId must be copied exactly from the mailboxTargets entry of the MOST RECENT observe result; the target id binds the location, the tile and the pending letter, so a stale id is refused rather than claiming the next letter. A letter whose %item attachment has to be delivered is completed with the native letter exit, not discarded.",
    claim_museum_reward:
      "Collect every museum donation reward this player is entitled to. Read the opaque target id and the `rewardCount` from the `museumRewardTargets` entries of the most recent observation; the reward items are delivered into the backpack and recorded as collected. A museum with nothing to collect is refused by name rather than reporting an empty success.",
    clear_cask:
      "Clear one live adjacent Cask with a heavy hitter that is not a melee weapon (an Axe, Pickaxe or Hoe); the action takes that tool out of the pack itself and puts the actor's previous selection back, slot may be omitted (the body selects the tool its claim declares) or may name the toolSlots entry from the MOST RECENT observe result and need not be the held one. x, y and expectedTargetId must be copied exactly from caskTargets. A filled Cask drops its contents and remains; an empty Cask is removed. Returns cask_cleared. slot may be omitted; the body resolves it from the live target at execution.",
    clear_fish_pond:
      "Empty a built fish pond of every occupant through the pond own clearing settlement. Read the opaque target id, its tile, the pond type, the occupant count and the fish type from the `fishPondTargets` projection. The fish are NOT destroyed: each one is put on the ground as debris for you to collect, and the pond itself is reset and must be restocked from scratch. An empty pond is never advertised, and one that was already emptied refuses by name (pond_already_empty) rather than clearing nothing and calling it a success.",
    clear_hoedirt:
      "Use a Basic Pickaxe hit on live adjacent empty ground HoeDirt; the Mod selects a Pickaxe from the pack and restores the previous selection (slot optional). x, y and expectedTargetId must be copied from hoeDirtTargets of the MOST RECENT observe result. Crops, IndoorPots, drops, and pickup are excluded. slot may be omitted; the body resolves it from the live target at execution.",
    collect_animal_product:
      "Use the live compatible Farmhand-owned tool on a live ready animal-product target. slot, x, y and expectedTargetId must be copied exactly from the animalProductTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). Native animation and receipt determine completion.",
    collect_building_chest_output:
      "Take what a building's OWN output chest holds, such as a Mill's flour or a Junimo Hut's crops. Stand within reach of the building first. Read the opaque target id, its tile and `stackCount` from the `buildingChestTargets` entries of the most recent observation. A chest holding two or more stacks is refused by name (building_chest_requires_menu), because the native branch would open a container menu this action does not drive; otherwise the Mod asserts the stack left the chest AND arrived in the pack.",
    collect_crab_pot_output:
      "Collect the ready output of one live adjacent baited Crab Pot. x, y and expectedTargetId must be copied exactly from the `crabPotTargets` entries of the MOST RECENT observe result for the current location (never invent or guess coordinates), choosing a pot whose row states `有货`. The Mod re-checks that the pot is really harvest-ready and visually ready before calling the native interaction, so an immature or unbaited pot is rejected rather than torn down. Returns crab_pot_output_collected.",
    color_placed_object:
      "Repaint one placed chest with one of the game's own 21 palette colours. Read the opaque target id, its tile (`x`, `y`) and the `color` it already carries from the `colorTargets` entries of the most recent observation, then name the palette index (`colorSelection`) it should carry. Only palette colours are writable, so no RGB value is accepted, and a repaint to the colour it already carries is refused by name instead of being reported as a change.",
    cook_recipe:
      "Cook one learned cooking recipe at a live adjacent cooking station. expectedTargetId must be copied exactly from the cookingRecipeTargets entries of the MOST RECENT observe result (never invent or guess a recipe). A targetId is the canonical recipe identity, not its display name. The station adjacency is re-derived and re-checked Mod-side from the live world rather than trusted from the client. At a kitchen tile the unlocked kitchen fridge and placed mini-fridges supply ingredients and Qi Seasoning alongside the backpack, with every material container lock held atomically; a cookout kit uses the backpack only. Items that do not fit are dropped on the ground rather than lost. Returns dish_cooked.",
    craft_item:
      "Craft one learned recipe from the Farmhand's backpack, or beside an adjacent Workbench from its backpack and the Workbench's neighboring chests plus the fridge when the fridge tile is one of those neighbors. expectedTargetId must be copied exactly from the craftingRecipeTargets entries of the MOST RECENT observe result (never invent or guess a recipe). A targetId is the canonical recipe identity, not its display name. An unknown or unlearned recipe fails closed. Material container locks are held atomically before ingredients are checked or consumed. Items that do not fit are dropped on the ground rather than lost, and the receipt reports the exact conservation evidence. Returns crafted_item_created.",
    cut_grass:
      "Cut one live adjacent Grass tuft (TerrainFeature, distinct from weeds). The Mod selects a Scythe from the pack and restores the previous selection (slot optional); x, y must be copied from grassTargets of the MOST RECENT observe result. grassType 1/7 feeds Hay into a silo; grassType 6 drops rare items. Returns grass_cut. slot and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
    cut_weeds:
      "Cut one live adjacent Weed (0 stamina). The Mod selects a Scythe from the pack and restores the previous selection (slot optional); x, y must be copied from weedTargets of the MOST RECENT observe result. Returns weeds_cut. Standing crops are stardew_harvest_crop. slot and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
    deposit_silo_hay:
      "Deposit Silo Hay using the held inventory item. slot, x, y and expectedTargetId must be copied exactly from the toolSlots and siloTargets in the MOST RECENT observe result for the current location; the target id names the exact object, so a stale id is refused rather than applied. The item must be the one that slot really holds, and a refusal names which precondition failed rather than reporting a generic failure.",
    dig_artifact_spot:
      "Dig a live adjacent artifact spot; the Mod selects a Basic Hoe from the pack and restores the previous selection (slot optional). x, y and expectedTargetId must be copied from artifactSpotTargets of the MOST RECENT observe result. Source removal and native HoeDirt creation are required; rewards are excluded. slot may be omitted; the body resolves it from the live target at execution.",
    dismiss_modal:
      "Close the informational native dialogue currently on screen (a DialogueBox with no pending question) through the native closeDialogue path. The dialog must have been opened by the world (a villager, a door gate, an event) and must not be a question that requires choosing an answer.",
    dismount_transport:
      "Get off the horse or other mount the Farmhand is currently riding. This action takes NO arguments. It is a pure state assertion: it refuses when the actor is not riding anything, and only the observed end state (!isRidingHorse) can report success.",
    dress_mannequin:
      "Dress Mannequin using the held inventory item. slot, x, y and expectedTargetId must be copied exactly from the toolSlots and mannequinTargets in the MOST RECENT observe result for the current location; the target id names the exact object, so a stale id is refused rather than applied. The item must be the one that slot really holds, and a refusal names which precondition failed rather than reporting a generic failure.",
    dye_clothing_with_item:
      "Recolour one existing garment from one dye item. Read the opaque target id, the garment slot (`leftSlot`), the dye slot (`rightSlot`) and the garment's CURRENT `garmentColour` from the `tailoringTargets` entries of the most recent observation. The receipt proves the dye was spent AND the colour settled, and reports before/expected/after; a colour that did not move is never reported as success.",
    enter_exit:
      "Enter or leave a location through a live native door or warp tile. The target may be a building door or a map tile carrying its own warp action, in which case the game's own gate runs and a refusal is reported instead of being bypassed (a gated door such as the Community Center is refused while its condition is unmet). x and y must be copied exactly from the sourceX and sourceY of a doorTargets entry (or a warps entry for an edge exit) in the most recent observe result; an edge exit's source lies one tile outside the map, which is why -1 is a real coordinate here. Only the Warped postcondition can report success.",
    enter_mine:
      "Enter the mine through the live entrance tile OR descend the ladder tile inside a shaft; x, y and expectedTargetId must be copied exactly from mineEntranceTargets in the most recent observe result. The ladder descends exactly one level, derived from the live shaft. This uses normal game progression and does not accept a level selector - to choose a floor, use stardew_select_mine_elevator_floor.",
    equip_wearable:
      "Put a wearable Farmhand inventory item into the body slot it belongs to. expectedTargetId must be copied exactly from the wearableTargets entry of the MOST RECENT observe result: it names the BODY slot (hat, shirt, pants, boots, left_ring, right_ring), so a stale id is refused. slot and expectedQualifiedItemId must be copied from the inventoryItemFacts entry of that same result: that is the pack slot holding the item to wear. A repeat of the same equip is an idempotent success, not an error.",
    express_emote: `Show a native overhead emote balloon for the companion actor. A gesture is one step by nature: one call is the whole gesture, it never queues behind the work in front of it, its settlement is its own, and calling it never cancels or interrupts an in-flight \`stardew_plan_work\` program. ${STANDALONE_BODY_LANGUAGE_STEP} It takes exactly one \`emote\` word from the parameter enum.`,
    face_direction: `Turn the companion actor to face a cardinal direction. Takes exactly one \`direction\` word (up, right, down, left), whose closed set this parameter list carries. ${STANDALONE_BODY_LANGUAGE_STEP}`,
    sit_seat: `Sit the companion actor down on one already-placed seat at \`x\` and \`y\` (pass \`x\` and \`y\` from \`<world-state>\` \`worldObjectTargets\` or \`observe\`; omit \`expectedTargetId\` to resolve the live seat at execution, or copy it if present). ${STANDALONE_BODY_LANGUAGE_STEP} This call walks you into reach and sits you down via Farmer.BeginSitting — no manual \`move_to_tile\` or \`observe\` prerequisite is needed when \`x\` and \`y\` are already visible. A non-seat refuses \`sit_seat_not_a_seat\`, a full bench refuses \`sit_seat_occupied\`, and \`stardew_stand_up\` frees the body again.`,
    stand_up: `Stand the companion actor up off the seat it is on (takes no arguments; refuses by name if not sitting). ${STANDALONE_BODY_LANGUAGE_STEP}`,
    hold_up_item: `Raise whatever the companion actor is holding over her head (takes no arguments; refuses by name if holding nothing or blocked by cutscene/horse/sitting/swimming/animation). ${STANDALONE_BODY_LANGUAGE_STEP}`,
    accompany_player: `Walk over beside the player using their \`x\` and \`y\` tile from \`observe\` or \`stardew_look_up({ subject: "players" })\`. Pass optional \`expectedPlayerId\` (\`otherFarmers[].playerId\`) so the Mod resolves their LIVE tile at execution time instead of failing if they step off the snapshot tile. The Mod picks the nearest standable neighbour itself (no manual \`move_to_tile\` needed) and judges arrival against their live tile. ${STANDALONE_BODY_LANGUAGE_STEP} Without \`expectedPlayerId\`, \`accompany_player_no_farmer_at_tile\` means the snapshot tile went stale — re-read \`players\` and retry.`,
    feed_animal:
      "Place one live owned Hay item in a live empty AnimalHouse trough. slot, x, y and expectedTargetId must be copied exactly from the feedTroughTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). This does not claim an animal has eaten.",
    fertilize_tile:
      "Apply one live owned fertilizer item to a live eligible ground HoeDirt target. slot, x, y, expectedQualifiedItemId and expectedTargetId must be copied exactly from the fertilizerTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). Native placement and the authoritative receipt determine completion.",
    fish_here:
      "Cast a fishing rod at one water tile the game itself says a rod may be cast at, wait for the game's own bite, and let the game's own win path credit the catch. x, y and expectedTargetId must be copied exactly from the waterTargets entries of the MOST RECENT observe result for the current location - never invent or guess coordinates. You do NOT need to call stardew_move_to_tile first: if you are not already beside that water tile, the Mod automatically walks you to an exact reachable shore tile before casting. The row names a tile the engine's own canFishHere/isTileFishable pair admitted, not a particular fish: which fish swims there is decided inside the engine at the bite. There is no slot to name: the handler selects the rod the action's own tool claim requires and restores the previous selection on every exit. Every refusal happens before the cast - no rod in the pack, no bait that rod needs, water the engine refuses, too little stamina, or a target id that no longer names this tile - and success is the catch the engine itself credited.",
    harvest_bush:
      "Harvest a live in-bloom berry bush using its native interaction. x, y and expectedTargetId must come from the bushTargets entries of the most recent observe result for the current location.",
    harvest_fruit_tree:
      "Harvest fruit from a live fruit tree through its native interaction. x, y and expectedTargetId must be copied exactly from fruitTreeTargets in the most recent observe result for the current location; the target id names the exact object, so a stale id from another location or an earlier visit is refused rather than applied. Do not invent or guess coordinates.",
    interact_npc_with_item:
      "Offer one carried inventory item to an adjacent villager. slot, x, y, expectedQualifiedItemId and expectedTargetId must be copied exactly from the npcRelationshipTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). A matching native quest delivery completes first and returns quest_item_delivered; the ordinary gift path returns gift_given.",
    load_building_chest:
      "Put the held item into a storage chest the BUILDING itself declares, such as a Mill's input chest. Stand within reach of the building first. Read the opaque target id, its tile, the chest id and the load hint from the buildingChestTargets entries of the most recent observation. Only the native Load branch is driven; a chest the game exposes only through a menu is refused by name.",
    machine_collect_output:
      "Collect the ready output of a live machine through the normal native machine interaction. x, y must be copied exactly from the machineTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). A receipt proves native inventory delivery, the held item and the stack that moved, and a cleared ready state. expectedTargetId may be omitted; the body resolves it from the live target at execution.",
    machine_inspect:
      "Read a live native machine state without opening a menu or changing the machine. x, y and expectedTargetId must be copied exactly from the machineTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates, never reuse coordinates observed in a different location).",
    mount_transport:
      "Mount an advertised named horse in range; x, y and expectedTargetId must be copied exactly from horseTargets in the most recent observe result. The Mod waits for the native mounting animation to finish before reporting success.",
    move_placed_furniture:
      "Pick up a piece of furniture that is already placed in the room, so it can be put down somewhere else. x, y and expectedTargetId must be copied exactly from the `placed_furniture` entry of the worldObjectTargets list in the MOST RECENT observe result; a stale id is refused rather than lifting a different piece that now stands there. There is no slot to name: the game chooses which backpack slot receives it. If the pack is full the piece goes back exactly where it stood and the action is refused by name - it is never silently lost - and success is the piece gone from the room AND one more in the pack.",
    name_entity:
      "Give your own horse its name through the game own naming settlement. It takes exactly one string (`text`) and no target: the subject is YOUR horse, found live. It is REFUSED when you own no horse (name_entity_target_unavailable), when the horse already carries a name (name_entity_target_already_named), or when the name is blank, longer than 64 characters, or carries a `;` or `=` (name_entity_name_invalid). The receipt reports the name READ BACK from the entity, never the call itself.",
    npc_relationship:
      "Read the live relationship facts of one adjacent villager. x, y and expectedTargetId must be copied exactly from the npcRelationshipTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). This never changes friendship, gifts or dialogue; it returns npc_relationship_inspected.",
    open_geode:
      "Crack one carried geode at the blacksmith's own counter, through the game's GeodeMenu, so the machine's assignment and fee decide what comes out. slot and expectedQualifiedItemId must be copied exactly from the `inventoryItemFacts` row of the MOST RECENT observe result, and the slice is checked against that id before anything is consumed, so a stale pair is refused rather than opening a different item. There is no target id and no tile: the counter is the location's own. A counter out of reach, a fee the actor cannot pay and a full backpack are each refused by name, and success is the geode gone and the reward in the pack.",
    pan_ore:
      "Pan an ore-panning spot with the Copper Pan the Farmhand is holding. x and y must be copied exactly from the panSites entry of the MOST RECENT observe result; the tile is re-checked against the game's own live panning point, so a stale site is refused rather than panned. Only the observed point change plus the panning counter can report success. slot may be omitted; the body resolves it from the live target at execution.",
    pet_animal:
      "Pet one creature: the household pet (cat or dog), petted through the game's own `Pet.checkAction`, or a farm animal - a cow, chicken, sheep, pig, duck, rabbit or dinosaur - petted through the game's own `FarmAnimal.pet`. The row's own `kind` says which one it is and which of the two the Mod runs, so there is only ever one id for one act. x, y and expectedTargetId must be copied exactly from the `petTargets` entries of the MOST RECENT observe result for the current location (never invent or guess coordinates): x and y are only the tile the creature was published at, and it is named by the opaque id, so the Mod re-resolves it from its live tile and walks the actor into reach when it has wandered, while a creature that is no longer there is refused as `farm_animal_target_gone` / `pet_target_gone` instead of petting a different one. A `kind: pet` row returns `pet_completed` once the native petting callback has recorded the day and granted friendship; a `kind: farm_animal` row returns `farm_animal_petted` with the friendship before and after. A second pet of the same animal in one day is refused by name (`farm_animal_already_petted_today`, or `pet_target_gone` once the pet's own day marker is set), because the engine's pet would open the animal menu and change no friendship at all. Also refused by name: `farm_animal_cracker_would_be_consumed` (a held Golden Animal Cracker would be spent instead of petting) and `farm_animal_pet_requires_movement_after_1900` (after 19:00 only a moving animal answers a pet). A pet that is stationary right now is the reliable target; a moving one may leave before dispatch returns.",
    pickup_item:
      "Pick up one loose thing lying in the world: a forageable plant on a map tile (daffodil, leek, blackberry - `kind: forage`, taken through the game's own `Game1.tryToCheckAt` forage branch) or a dropped item lying on the ground (`kind: item`, delivered by the engine's ground-chunk magnet once you are within reach of it). The row's own `kind` says which one it is and which of the two the Mod runs, so there is only ever one id for one act: never look for a second pickup action. x, y, expectedQualifiedItemId must be copied exactly from the `itemTargets` entries of the MOST RECENT observe result for the current location (never invent or guess coordinates); x and y are only the tile the subject was published at, and the subject is named by the opaque id, so the Mod re-resolves it against the live world - a `kind: item` chunk is followed to wherever the engine has dragged it since, and one that is no longer there is refused as `item_target_gone` rather than collecting a different drop. Success is the item in the pack and the subject gone from the world: a forage row reports `forage_picked_up` with the object removed and the pack grown by exactly one, and a chunk reports `item_picked_up` only when this actor's own count rose by the published stack, so a pickup the engine's magnet already finished is never retried by mistake. expectedTargetId may be omitted; the body resolves it from the live target at execution.",
    place_item_on_pedestal:
      "Place one backpack item on an empty pedestal, whose own drop-in action decides acceptance. slot, the item's expectedQualifiedItemId, x, y and expectedTargetId must be copied exactly from the worldObjectTargets entry of the MOST RECENT observe result; the id names the `empty_pedestal` row, because a pedestal already holding something has no such row. An occupied pedestal is refused by name (`pedestal_occupied`) before the call, because its own branch would knock the standing item off, and success is the pedestal's heldObject being this item while the pack lost exactly one.",
    place_owned_object:
      "Place a big-craftable the Farmhand owns onto a live lawful tile. Name the tile with x and y and the item with expectedQualifiedItemId. slot may be omitted: the Mod resolves the owned piece from expectedQualifiedItemId when it executes. expectedTargetId may also be omitted: the Mod resolves the source identity when it executes after walking to the tile. If supplied, it must be the id of a placement_candidate row from worldObjectTargets of the MOST RECENT observe result; the same family also holds placed_item rows, which are refused with place_owned_object_target_changed. A stale candidate id is also refused rather than placed somewhere else, and only the observed new object on the tile reports success.",
    plant_sapling:
      "Plant one observed tree sapling on a live lawful tile through the native wild-tree-seed placement path. x, y, expectedQualifiedItemId must be copied exactly from the treeSaplingTargets entries of the MOST RECENT observe result (never invent or guess coordinates). Returns sapling_planted with the seed consumed exactly once. slot and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
    plant_seed:
      "Plant a live ordinary seed into a live empty ground HoeDirt target. x, y, expectedQualifiedItemId must be copied exactly from the seedTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). The row's surface and surfaceOwner say what the ground under it is: stone, wood or path ground, or a tile whose surfaceOwner names a building, is a porch or a deck rather than a plot, and not_measured means nobody measured it. Sowing costs 0 stamina and works at any stamina on tilled ground. Native crop creation and the authoritative receipt determine completion. slot and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
    put_item_in_fish_tank:
      "Put one backpack item into a placed fish tank, letting the tank's own CanBeDeposited rule decide whether it may hold it. slot, the item's expectedQualifiedItemId, x, y and expectedTargetId must be copied exactly from the worldObjectTargets entry of the MOST RECENT observe result. Success is the tank holding exactly one more item, that one, while the pack lost exactly one; an item the tank will not hold is refused by name (`fish_tank_rejects_item`), and a deposit the engine took the item for but never completed is put back and reported, never as a success.",
    redeem_prize_ticket:
      "Redeem one prize ticket at the machine. It takes NO arguments: the prize is whatever the machine own track head offers you right now, derived by the game from your own ticketPrizesClaimed stat, so there is nothing to choose and nothing to name. The receipt proves BOTH halves - the ticket stack fell by exactly one AND the prize entered your pack - and it refuses by name when you hold no ticket (prize_ticket_unavailable) or your pack cannot take the prize (prize_inventory_full) rather than dropping it on the ground.",
    refill_watering_can:
      "Refill one selected, partially filled Watering Can from a live adjacent native water source. x, y and expectedTargetId must be copied exactly from the refillWateringCanTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). slot may be omitted; the body resolves it from the live target at execution.",
    remove_fence:
      "Take one placed fence or fence gate off its tile with the tool the fence's own data accepts. x, y, expectedTargetId and the TOOL's slot must be copied exactly from the worldObjectTargets entry of the MOST RECENT observe result. Fence.performToolAction answers false on every branch, including the one that destroyed the fence, so success is the fence GONE from the location plus the drops it produced; a tool that cannot remove that exact fence is refused by name (`remove_fence_tool_cannot_remove_target`).",
    clear_twig:
      "Clear one wild twig-litter object (`occupantKind: twig`) on a farm or mine tile with an Axe from the pack. Read x and y (and optionally expectedTargetId from the `worldObjectTargets` entry of the most recent observe result; omit expectedTargetId to resolve the live twig at execution). This action refuses any non-twig target (`clear_twig_target_not_twig`) and proves the tile is empty afterwards; player-placed objects and containers use `remove_placed_item`.",
    remove_placed_item:
      "Remove one player-placed object from the world: slot is optional because the handler picks an Axe or Pickaxe from the pack and restores the previous selection on exit (or pass a tool slot from toolSlots). Pass x and y (and optionally expectedTargetId from worldObjectTargets, or omit expectedTargetId to resolve the live object at (x, y) on execution). Wild twig litter is refused (`remove_placed_item_target_is_natural_litter`) and belongs to `clear_twig`; containers use `break_container`, fences use `remove_fence`, furniture uses `move_placed_furniture`.",
    respond_level_up:
      'Settle the level-up the actor is being shown (do not use dismiss_modal on LevelUpMenu): choice "confirm" for an ordinary level, or "branch_a"/"branch_b" for one of the two professions a level-5 or level-10 menu offers. For ordinary levels ("confirm"), `snapshot.pendingLevelUps` contains `"skill@level"` strings (NOT objects and NOT passable directly as `expectedSkill`); parse each via `const [s, l] = String(u).split("@").map(Number); builder.respond_level_up({ choice: "confirm", expectedSkill: s, expectedLevel: l })` (e.g. `"3@1"` -> expectedSkill: 3, expectedLevel: 1), or read the `Modal: LevelUpMenu` line in `<world-state>`. `snapshot.pendingLevelUpChoices` is populated only for level-5/10 profession menus.',
    ride_bus:
      "Ride the native bus from the Bus Stop ticket machine to the desert. Stand next to the ticket machine first (otherwise the action refuses with bus_ticket_machine_out_of_reach). The Mod verifies the vault, the driver and the fare itself, then drives the game's own ticket interaction: the receipt arrives as bus_arrived when the actor is in the desert, or bus_arrival_unconfirmed if the ride never completes.",
    ride_minecart:
      "Ride one advertised native minecart objective from a live station tile. x, y and expectedTargetId must be copied exactly from the minecartTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates); x,y is the STATION tile, not the destination. The Mod re-derives the network, its unlock, the destination condition and the ticket price on the game thread from the live map tile and Data/Minecarts, then performs the native ride. Only the minecart_ride_completed receipt, which names the ridden objective and the exact arrival tile, reports success.",
    rotate_furniture:
      "Turn one already-placed piece of furniture one step through its own rotation cycle, in place. x, y and expectedTargetId must be copied exactly from the `placed_furniture` entry of the worldObjectTargets list in the MOST RECENT observe result; there is no angle to name, because the piece's own `rotations` data decides whether it alternates or steps. A piece with fewer than two rotations is refused by name (`furniture_rotation_unsupported`), never reported as a turn that did nothing, and success is the piece's rotation changed while it still stands on the same tile.",
    select_mine_elevator_floor:
      "Select an already-reached floor on the mine elevator. Read the opaque target id, `floor` and `isCurrentFloor` from the `mineElevatorFloorTargets` entries of the most recent observation. The offered floors come from the Mod reading the live lowest level reached, so a level the player has not unlocked cannot be requested. Floor 0 returns to the mine entrance and is only valid from inside the mine.",
    offer_gift_to_player:
      "Offer one carried item to a teammate as a gift. `slot` and `expectedQualifiedItemId` are copied exactly from the `toolSlots` and the `otherFarmers` entries of the MOST RECENT observe result, and `expectedPlayerId` is that teammate's `otherFarmers[].playerId` - stale copies are refused rather than applied. The gift is a BLOCKING MODAL PROPOSAL (up to 60 s): it pops a native confirmation dialog (`PendingProposalDialog`) on the teammate's screen and holds the gift proposal slot until they respond or time out, so this call returning accepted/gift_offered means only that the popup was sent and the receipt that follows is the answer. Do not emit another offer while waiting on a teammate or immediately after an unanswered/declined offer; a declined or unanswered offer moves nothing and settles as gift_unanswered or uncertain, never as delivered.",
    send_multiplayer_chat:
      "Send one chat line to the whole multiplayer lobby through the game own chat egress. It takes exactly one string (`text`), moves nobody, opens nothing and touches no inventory, and it is REFUSED when there is no lobby (chat_multiplayer_only), when the text is blank or longer than one native chat line (chat_message_invalid), or when you send again inside the minimum interval (chat_rate_limited, with retry_after_ms). The receipt proves the SEND only: it never claims that anyone read the line.",
    set_sign_display:
      "Set Sign Display using the held inventory item. slot, x, y and expectedTargetId must be copied exactly from the toolSlots and signTargets in the MOST RECENT observe result for the current location; the target id names the exact object, so a stale id is refused rather than applied. The item must be the one that slot really holds, and a refusal names which precondition failed rather than reporting a generic failure.",
    shake_tree:
      "Shake a live tree that has not been shaken today through its native interaction. x, y must be copied exactly from treeChopSourceTargets in the most recent observe result (the row states `hasSeed`, `shakenToday` and `stump: false`) for the current location; the target id names the exact object, so a stale id from another location or an earlier visit is refused rather than applied. Do not invent or guess coordinates. expectedTargetId may be omitted; the body resolves it from the live target at execution.",
    ship_item:
      "Move the Farmhand's carried stack of one item into their own live shipping bin. x, y, expectedQualifiedItemId and expectedTargetId must be copied exactly from the shippingBinTargets entries of the MOST RECENT observe result (never invent or guess coordinates). There is no slot argument: walking to a bin takes many ticks and the pack shifts on the way, so the Mod resolves the FIRST carried stack of that item id when it arrives and the receipt names which slot actually shipped. Non-shippable items such as tools are rejected before any native settlement. In a shared world the destination bin depends on the world's separate-wallets setting. Returns item_shipped.",
    shop_purchase:
      "Buy goods from a shop the game says is open here. Read the opaque target id, `shopId`, the owner tile and `stockItemIds` from the `shopTargets` entries of the most recent observation; `stockItemIds` lists what this shop actually sells, so choose a counter whose `stockItemIds` includes the item rather than by `ownerName` or `shopId` substring alone (one owner can run two counters at the same tile), and do not request an item the counter does not name. A stock row marked `isRecipe: true` is a recipe that is learned rather than placed in the pack and completes as `recipe_purchased`. A shop may be opened by an eligible owner (an NPC) OR by its own tile or object, which is why a target can exist with no owner standing nearby; the Mod reads owner eligibility and stock from the game's own content data, and the purchase runs through the game's own shop menu. Only a counter whose own TILE is the shop has to be reached before it can be used; a counter an eligible owner NPC runs opens from anywhere in that room, so no walk is required for it. The action never walks.",
    sleep:
      "End the day the way the player does: the Farmhand walks to its own bed, lets the native bedtime path run, declares bedtime-ready through that same native path, and then observes the native save and new-day transition. In a shared world the night completes only when every required player is ready; the Farmhand never marks another player ready and never forces the day. Takes no arguments. Returns day_advanced when the native save and day transition are observed, blocked with requires_other_player when the ready barrier is still waiting on someone else.",
    sweep_scythe:
      "Swing the scythe ONCE at a tile arc. x and y are only the tile the Farmhand must FACE, copied from the MOST RECENT observe result for the current location (never invent or guess coordinates) - there is no target id, because one swing covers a SET of tiles the engine itself samples, and the scythe comes from the action's own `tool:scythe` claim rather than a slot you name. The receipt is that arc's own measurement: arc_tiles, arc_sweepable and arc_clear count what it sampled, and changed names the tiles that moved with what stood on each before the swing. Completion is the NAMED tile moving (scythe_sweep_cut); a swing that left it alone comes back as scythe_sweep_partial rather than as a completed sweep, and nothing here claims a monster hit.",
    tailor_clothing:
      "Consume the cloth and the reagent a live sewing-machine recipe pairs and produce that recipe's garment into your backpack. Read the opaque target id, the two backpack slots (`leftSlot`/`rightSlot`) and the produced item id from the `tailoringTargets` entries of the most recent observation; the Mod re-reads both named slots on the game thread and refuses by name when the pair no longer mints the published id. A garment only part of which fits is reported as `clothing_tailoring_output_dropped`, never as a full success.",
    take_pedestal_item:
      "Take the displayed item through the native pedestal inventory transaction. x, y and expectedTargetId must be copied exactly from pedestalTargets in the most recent observe result for the current location; the target id names the exact object, so a stale id from another location or an earlier visit is refused rather than applied. Do not invent or guess coordinates.",
    talk_to_npc:
      "Talk to an adjacent villager: the Mod drives the game's own NPC.checkAction talk branch, so the villager's real dialogue is what appears. x, y and expectedTargetId must be copied exactly from the npcRelationshipTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). Empty your hands first: with an item in hand the game takes the gift path instead and the action refuses with hands_not_empty, and a villager who is asleep or out of reach is refused too. Returns talk_to_npc_talked when the dialogue is open; the actor stays inside that dialogue until it is closed (stardew_dismiss_modal, or stardew_answer_dialogue for a question).",
    toggle_animal_door:
      "Open or close a barn or coop animal door. Stand within reach of the building first. Read the opaque target id, its tile and the current `isOpen` state from the `animalDoorTargets` entries of the most recent observation. The Mod re-resolves the building from the opaque target id and asserts the door state flipped; the receipt carries the observed before/after state.",
    toggle_fence_gate:
      "Toggle a live fence gate through its native gate state transition. x, y and expectedTargetId must be copied exactly from fenceGateTargets in the most recent observe result for the current location; the target id names the exact object, so a stale id from another location or an earlier visit is refused rather than applied. Do not invent or guess coordinates.",
    toggle_tool_light:
      "Toggle the Lantern light; the action takes the lantern its own `tool:lantern` claim declares out of the pack and puts the actor's previous selection back, slot may be omitted (the body selects the lantern its claim declares) or may name lanternSlots in the most recent observe result and need not be the held one. The light toggles on the tool itself, not on a world object. slot may be omitted; the body resolves it from the live target at execution.",
    unequip_wearable:
      "Take the wearable out of a body slot and put it into a free pack slot. expectedTargetId must be copied exactly from the wearableTargets entry of the MOST RECENT observe result: it names the BODY slot to empty, so a stale id is refused. slot is the DESTINATION pack slot and must be a slot that the same result does not list in inventoryItemFacts (that list holds only OCCUPIED slots) and that is below inventorySlots. The action refuses when the pack is full rather than losing the item, and emptying an already-empty body slot is an idempotent success.",
    use_bomb:
      "Put one crafted explosive from the pack on a tile you name yourself and let the game's own fuse run out. Before lighting it the Mod checks that a reachable tile outside the blast square exists; if not it refuses bomb_no_escape_path without consuming the bomb. slot, x, y and expectedQualifiedItemId must be copied exactly from the MOST RECENT observe result for the current location: slot is the backpack slot holding the bomb (a `toolSlots` row lists tools only, so an item's slot comes from `inventoryItemFacts`) and expectedQualifiedItemId is that stack's own `(O)` id. There is no target id to copy: a bomb goes on a bare tile the caller names, and discovery publishes no 'a tile a bomb may go on' family. Every refusal happens before anything is placed and names its cause: `bomb_not_held` (the pack does not hold that explosive), `bomb_target_out_of_map`, `bomb_target_not_standable` (the engine's own placement predicate), `bomb_would_catch_a_farmer` and `bomb_would_catch_a_building` (the blast square holds another player, a building or a machine - refused, never warned about). Success is `bomb_detonated`, which requires the engine's own sprite to have run its whole fuse out; a fuse that did not finish is `bomb_fuse_interrupted`, so never report the placement call as the explosion.",
    use_item:
      "Eat one ordinary edible Farmhand inventory item. This does NOT use a tool on a world object; for that use stardew_break_resource_clump, stardew_chop_tree, stardew_break_rock, stardew_clear_hoedirt, stardew_refill_watering_can, stardew_harvest_crop, stardew_cut_weeds, stardew_cut_grass or stardew_till_soil instead. slot and expectedQualifiedItemId must be copied exactly from the foodTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). The item is consumed as the action is accepted, so a later interruption does not un-eat it. Native eating animation and the authoritative receipt determine completion.",
    exit_mine:
      "Leave the mine level you are inside through its own exit ladder, so you are not trapped when nothing can be mined. x, y must be copied exactly from the mineEntranceTargets entries of the most recent observe result: inside a mine level that family publishes the ladder tiles, and the exit ladder is the one this action owns. The game opens its own Leave question and performs the warp, so no destination is accepted here. A row that belongs to the DESCENDING ladder is refused by name and points at stardew_enter_mine; to choose a floor you have already reached, use stardew_select_mine_elevator_floor. expectedTargetId may be omitted; the body resolves it from the live target at execution.",
    use_obelisk:
      "Activate a discovered warp obelisk. Stand within reach of it first. Read the opaque target id, `route`, tile and `destination` from the `obeliskTargets` entries of the most recent observation. The Mod chooses the destination from the target itself (a Data/Buildings obelisk building, or the island farm obelisk tile), so name the structure and never a destination; the arrival is the terminal, not the dispatch.",
    use_raft:
      "Launch a Raft from the pack (slot optional; the Mod restores the previous selection on exit) on an adjacent native water tile listed in raftTargets. This begins rafting; it does not steer to shore.",
    use_warp_item:
      "Use a held warp totem (farm, mountain, beach, desert or island) through the game's own object-use path, consuming the totem and warping the Farmhand. slot and expectedQualifiedItemId must be copied exactly from the warpItemTargets entry of the MOST RECENT observe result. The destination comes from the totem itself; only the arrival postcondition can report success.",
    water_pet_bowl:
      "Water the current location's completed, unwatered native Pet Bowl with the equipped Watering Can. x, y and expectedTargetId must be copied exactly from the petBowlTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). Returns pet_bowl_watered with the exact water and stamina delta.",
    water_slime_hutch_trough:
      "Water one unwatered trough tile inside the current Slime Hutch with the equipped Watering Can. x, y and expectedTargetId must be copied exactly from the slimeHutchTroughTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). The Farmhand must already be inside the hutch. Returns slime_hutch_trough_watered.",
    withdraw_silo_hay:
      "Withdraw one hay from a discovered silo. Stand within reach of the silo first. Read the opaque target id, its tile and the stored `hay` count from the `siloTargets` entries of the most recent observation (the same list `stardew_deposit_silo_hay` reads). The Mod re-resolves the silo from the opaque target id and asserts BOTH halves of the move (the silo store drops by one and the carried hay rises by one), so a one-sided change is never reported as success.",
  });

/**
 * Mounts the complete Game Action tool surface for the life of a connected
 * session. The mounted tool NAME set is constant: per-action eligibility is
 * decided at execution time by executeGameAction against the Mod's live
 * capability snapshot and restrictive policy, which returns a structured
 * rejected receipt (capability_not_declared / action_policy_denied) instead
 * of withdrawing the tool. A constant name set preserves the provider prefix
 * cache, which a per-snapshot tool add/remove would otherwise bust. The Host
 * never mints per-turn permission or treats model prose as an authorization
 * source.
 */
/**
 * The two descriptions that take a `charge`, exported so the ladder they state can be checked without mounting a connection.
 *
 * <p>
 * `charge` is a static engine table (`Tool.cs:tilesAffected`) and the model's only route to it used to be a refusal. The ladder
 * sentence is generated from `TOOL_FOOTPRINT_TILES_BY_CHARGE`, so the description and the table cannot drift, and a test reads
 * what the tool will actually say rather than a copy of it.
 * </p>
 */
export const TILL_SOIL_DESCRIPTION =
  "Use a live native Hoe on a soil tile. charge is the tool charge ONE native use covers: 0 tills the named tile alone, and a wider charge tills the box the held hoe's own level reaches - a charge the held tool cannot reach is refused by name, never clamped." +
  ` ${chargeFootprintSentence()}` +
  " The row's surface is part of the choice: a soilTiles row on stone/wood/path or owned by a building is a porch, not field ground - the map's Diggable property is the Hoe's admission, not a claim the tile is a plot - and not_measured is unmeasured, not ordinary soil. TILLED GROUND DECAYS: a tilled tile with no crop is deleted with chance 0.1 each farm night (GameLocation.GetDirtDecayChance) - till only what you sow the same day. Only a Mod receipt with soil_tilled evidence reports completion.";

export const WATER_CROP_DESCRIPTION =
  "Water a live unwatered crop target. x, y must be copied exactly from the cropTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). expectedTargetId may be omitted; the body resolves it from the live target at execution. charge is the watering can's charge for ONE native use: 0 waters the named tile alone, and a wider charge waters the box the can's own level reaches - a charge the held can cannot reach is refused by name, never clamped." +
  ` ${chargeFootprintSentence()}` +
  " Only the authoritative native receipt can report completion. Every `cropTargets` row carries `watered` (a boolean, the same field `已浇水` prints), so a plan filters `snapshot.cropTargets.filter((c) => c.watered === false)` instead of re-trying coordinates: a tile already watered is refused by name, and a hand-written loop over tiles that were watered hours ago is the measured way to spend a whole turn on refusals.";

export function createStardewActionTools(
  integration: StardewBridgeConnection,
  policy: ActionPolicy | undefined,
  dispatchAdmissionFactory?: IntegrationDispatchAdmissionFactory,
  trace?: RunTrace,
  expressionTurnGate?: ExpressionTurnGate,
) {
  if (!isMoveCapable(integration) || dispatchAdmissionFactory === undefined) return [] as const;
  const state = integration.state;
  if (!state.connected || state.snapshot === null) return [] as const;
  // Frozen Manifest content only: descriptor-complete blocks (express_emote,
  // face_direction) mount from published registrations, never from live
  // capability snapshots or per-turn permission.
  const modRegistrations = state.catalogRegistrations ?? [];
  const tools: Array<ReturnType<typeof defineTool>> = [];
  const makeGameActionTool = gameActionToolFactory(
    integration,
    policy,
    dispatchAdmissionFactory,
    trace,
    expressionTurnGate,
  );
  // Every action whose tool is a projection of the Mod's own declaration, mounted through the one rule a mount has: the
  // parameters are `buildCandidateToolSchema` over the published descriptor, the names forwarded to the wire are that
  // same descriptor's, and the label and the sentence a model reads are the declaration's too. Ninety-seven blocks used
  // to spell each of these out by hand - the schema call, the forwarded names and the arm that admitted it - and every
  // one of them was a second copy of a declaration the Mod already publishes; the label and the sentence were a THIRD
  // copy, in a table beside this loop keyed by action id, which is why a factory could not be written here: the two facts
  // a tool says about itself were in a Host file. That table is gone (`2026-11-24`), and the Mod publishes the two FACTS
  // instead while this file keeps the one SENTENCE (`DECLARED_ACTION_TOOL_DESCRIPTIONS`). The condition is unchanged: a
  // descriptor that cannot open its own arm means the tool is not mounted.
  //
  // WHAT THIS LOOP READS, AND WHAT IT DOES NOT. It reads the Mod's own published descriptor (`registration.descriptor`
  // through `isModDescriptorComplete`, which only ever closes) and nothing else: not `lifecycle`, not the live capability
  // snapshot, not the policy. So this loop is NOT the visibility decision - `visibleActionsFromModCatalog` is, and there
  // is one of it - and the reason the difference is harmless is the constant name set the provider prefix cache needs:
  // per-action eligibility is decided at execution time by the receipt-backed admission, which is why a capability the
  // snapshot no longer carries withdraws the ACTION and not the tool.
  //
  // The difference is still a fact that can drift, so `action-registry-consistency.test.ts`'s mount gate holds the mounted
  // action set and the visibility decision's set to each other and fails by name on either difference. Measured
  // 2026-11-20: both sets are the same 103 actions, and that agreement is what a visibility row deleted while its action
  // stays `experimental` would break - the visibility gate would refuse the action while this loop kept handing it out.
  for (const actionId of STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS) {
    const registration = modRegistrations.find((entry) => entry.actionId === actionId);
    if (registration?.descriptor === undefined) continue;
    const descriptor = registration.descriptor;
    if (!isModDescriptorComplete(actionId, descriptor)) continue;
    // The label is the declaration's; a descriptor that publishes none cannot open its own arm for the same reason one
    // whose arguments it cannot read cannot. The sentence comes from this Host's table, which the compiler holds complete
    // over `STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS`, and `action-tool-presentation-derivation.test.ts` (population: the
    // artifact) fails by name on an action the loop should answer and cannot.
    if (descriptor.label === undefined) continue;
    tools.push(
      makeGameActionTool({
        name: STARDEW_ACTION_TOOL_NAMES[actionId],
        label: descriptor.label,
        description: DECLARED_ACTION_TOOL_DESCRIPTIONS[actionId],
        parameters: buildCandidateToolSchema(actionId, descriptor),
        action: actionId,
        toArgs: (params) => declaredArguments(descriptor, params),
      }),
    );
  }
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.move_to_tile,
      label: "Move Farmhand to Tile",
      description:
        "Request the player-enabled stardew_move_to_tile capability. Inspect its authoritative receipt before saying movement succeeded. " +
        "A tile that holds an object (crop, weed, chest, machine) is approached from a standable neighbouring tile: the receipt then reports target_reached with adjacent_arrival=true and names the requested tile. " +
        "If the actor is already at the destination (or already within the approach ring of a substituted one), the receipt reports target_reached with already_at_target=true — nothing moved because nothing needed to. " +
        "A refusal (no_native_path) names the cause: blocked_by=<item>@x,y, target_standable, and probe_says_reachable. " +
        "A walk that clears its own route reports clear_chain=<kind>@x,y,... nearest first from where she stands: the head of " +
        "that list is the tile the next clear reaches, so work it in chain order. Safe bounded auto-clear covers default non-destructive " +
        "debris (weed, stone, twig) within stamina safeguards; clear_step_blocked names the blocker, clearer and required tool otherwise.",
      parameters: Type.Object({
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        // Both names are declared by the descriptor (and so optional at execution).
        clearPathWeeds: Type.Optional(
          Type.Boolean({
            description:
              "Set false to veto all auto-clearing on this walk. Absent keeps the bounded safe default auto-clear.",
          }),
        ),
        maxPathClears: Type.Optional(declaredIntegerArgument("move_to_tile", "maxPathClears")),
        clearPathKinds: Type.Optional(
          Type.String({
            description:
              "Optional session allowlist override of auto-clearable occupants: comma-separated weed,stone,twig,grass, or none/empty to disable. Unknown or unclearable kinds are refused invalid_args.",
          }),
        ),
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "move_to_tile",
      // ONE LITERAL, like every other mount: `undefined` is dropped by the wire, so an unset switch is absent from the
      // envelope rather than present-and-false. The conditional spreads this replaced forwarded the same thing and made
      // the surface unreadable to `check-action-surface-parity` (`tool_args_unreadable:move_to_tile`).
      toArgs: (params) => ({
        x: params.x,
        y: params.y,
        clearPathWeeds: params.clearPathWeeds,
        maxPathClears: params.maxPathClears,
        clearPathKinds: params.clearPathKinds,
      }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.till_soil,
      label: "Till Stardew Soil",
      description: TILL_SOIL_DESCRIPTION,
      parameters: Type.Object({
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        charge: declaredIntegerArgument("till_soil", "charge"),
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "till_soil",
      toArgs: (params) => ({ x: params.x, y: params.y, charge: params.charge }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.water_crop,
      label: "Water Stardew Crop",
      description: WATER_CROP_DESCRIPTION,
      parameters: Type.Object({
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedTargetId: OPTIONAL_OPAQUE_ID_SCHEMA,
        charge: declaredIntegerArgument("water_crop", "charge"),
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "water_crop",
      toArgs: (params) => ({
        x: params.x,
        y: params.y,
        expectedTargetId: params.expectedTargetId,
        charge: params.charge,
      }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.harvest_crop,
      label: "Harvest Stardew Crop",
      description:
        "Harvest the crop on one tile. x, y must be copied exactly from the cropTargets entries of the MOST RECENT observe result (any row that is readyForHarvest, or carries dead true) for the current location - never invent or guess coordinates. The row's harvestMethod decides which native path answers it, and the Mod dispatches on it: a grab crop is picked by hand and its produce lands in the pack, while a scythe crop (and any dead crop, which nothing else can clear) is taken by the scythe the Mod selects from the pack and its produce lands as ground debris. expectedQualifiedItemId belongs to the hand pick alone: omit it and the body reads the item off the live crop, or send the row's qualifiedHarvestItemId to have it compared. Only the native harvest receipt and its postcondition determine completion. expectedQualifiedItemId and expectedTargetId may be omitted; the body resolves them from the live target at execution.",
      parameters: Type.Object({
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedQualifiedItemId: OPTIONAL_ITEM_ID_SCHEMA,
        expectedTargetId: OPTIONAL_OPAQUE_ID_SCHEMA,
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "harvest_crop",
      toArgs: (params) => ({
        x: params.x,
        y: params.y,
        expectedQualifiedItemId: params.expectedQualifiedItemId,
        expectedTargetId: params.expectedTargetId,
      }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.navigate_to_destination,
      label: "Navigate Farmhand to Destination",
      description:
        "Navigate to exactly one destination selected by a label or canonical destination reference. Only the authoritative Mod receipt can report completion.",
      parameters: Type.Object(
        {
          destination: Type.Union([
            Type.Object(
              {
                kind: Type.Literal("label"),
                label: Type.String({ minLength: 1, maxLength: 128 }),
              },
              { additionalProperties: false },
            ),
            Type.Object(
              {
                kind: Type.Literal("ref"),
                ref: Type.String({ pattern: "^dr1_[A-Za-z0-9_-]{21}[AQgw]$" }),
              },
              { additionalProperties: false },
            ),
          ]),
          requestId: CALLER_REQUEST_SCHEMA,
          idempotencyKey: CALLER_REQUEST_SCHEMA,
        },
        { additionalProperties: false },
      ),
      action: "navigate_to_destination",
      toArgs: (params) => ({ destination: params.destination }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.place_wood_fence,
      label: "Place Stardew Wood Fence",
      description:
        "Place only a qualified (O)322 Wood Fence on a fresh empty Farm tile. slot, x, y, expectedQualifiedItemId and expectedTargetId must be copied exactly from the woodFenceTargets entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). Native Fence evidence determines completion.",
      parameters: Type.Object({
        slot: TOOL_SLOT_SCHEMA,
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedQualifiedItemId: Type.Literal("(O)322"),
        expectedTargetId: OPAQUE_ID_SCHEMA,
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "place_wood_fence",
      toArgs: (params) => ({
        slot: params.slot,
        x: params.x,
        y: params.y,
        expectedQualifiedItemId: params.expectedQualifiedItemId,
        expectedTargetId: params.expectedTargetId,
      }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.place_crab_pot,
      label: "Place Stardew Crab Pot",
      description:
        "Place only a qualified (O)710 Crab Pot on a fresh valid Farm water tile. slot, x, y, expectedQualifiedItemId and expectedTargetId must be copied exactly from the `crabPotPlacementTargets` entries of the MOST RECENT observe result for the current location (never invent or guess coordinates). Native Crab Pot evidence determines completion.",
      parameters: Type.Object({
        slot: TOOL_SLOT_SCHEMA,
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedQualifiedItemId: Type.Literal("(O)710"),
        expectedTargetId: OPAQUE_ID_SCHEMA,
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "place_crab_pot",
      toArgs: (params) => ({
        slot: params.slot,
        x: params.x,
        y: params.y,
        expectedQualifiedItemId: params.expectedQualifiedItemId,
        expectedTargetId: params.expectedTargetId,
      }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.bait_crab_pot,
      label: "Bait Stardew Crab Pot",
      description:
        "Attach exactly one live owned (O)685 Bait to a fresh adjacent unbaited current-player-owned (O)710 Crab Pot. slot, x, y, expectedQualifiedItemId and expectedTargetId must be copied exactly from the `crabPotTargets` entries of the MOST RECENT observe result for the current location (never invent or guess coordinates), choosing a pot whose row states `缺饱`. The native interaction and authoritative receipt determine completion.",
      parameters: Type.Object({
        slot: TOOL_SLOT_SCHEMA,
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedQualifiedItemId: Type.Literal("(O)685"),
        expectedTargetId: OPAQUE_ID_SCHEMA,
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "bait_crab_pot",
      toArgs: (params) => ({
        slot: params.slot,
        x: params.x,
        y: params.y,
        expectedQualifiedItemId: params.expectedQualifiedItemId,
        expectedTargetId: params.expectedTargetId,
      }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.machine_load,
      label: "Load Machine Input",
      description:
        "Load a carried item into a live idle machine through the normal native machine interaction. slot, x, y, expectedQualifiedItemId must be copied exactly from the machineTargets entry of the MOST RECENT observe result for the current location (use that row's loadInputSlot/loadInputQualifiedItemId, never invent or guess coordinates, never reuse coordinates observed in a different location). Which inputs a machine takes, and how many it consumes, is that machine's own game data: the row only publishes a load when the machine accepts the stack the actor carries. A receipt proves native input consumption and the processing window the machine's data declares. expectedTargetId may be omitted; the body resolves it from the live target at execution.",
      parameters: Type.Object({
        slot: TOOL_SLOT_SCHEMA,
        x: TILE_COORDINATE_SCHEMA,
        y: TILE_COORDINATE_SCHEMA,
        expectedQualifiedItemId: Type.String({
          pattern: "^\\([^()\\s]+\\)[^()\\s]+$",
          minLength: 1,
          maxLength: 128,
          description:
            "The machine's own accepted input, copied from loadInputQualifiedItemId on the same machineTargets row.",
        }),
        expectedTargetId: OPTIONAL_OPAQUE_ID_SCHEMA,
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "machine_load",
      toArgs: (params) => ({
        slot: params.slot,
        x: params.x,
        y: params.y,
        expectedQualifiedItemId: params.expectedQualifiedItemId,
        expectedTargetId: params.expectedTargetId,
      }),
    }),
  );
  // constant mount; per-action admission at execution
  tools.push(
    makeGameActionTool({
      name: STARDEW_ACTION_TOOL_NAMES.equip_tool,
      label: "Equip Stardew Tool",
      description: `Select a Tool already owned by the AI Farmhand by semantic category (${[...TOOL_SELECTOR_VALUES].join(", ")}). The Mod receipt reports the authoritative before/after CurrentTool state.`,
      parameters: Type.Object({
        tool: Type.Union([...TOOL_SELECTOR_VALUES].map((selector) => Type.Literal(selector))),
        requestId: CALLER_REQUEST_SCHEMA,
        idempotencyKey: CALLER_REQUEST_SCHEMA,
      }),
      action: "equip_tool",
      toArgs: (params) => ({ tool: params.tool }),
    }),
  );

  // THE ONE cancellation the model may use, and it is deliberately NOT an action: it is absent from the action
  // registry, carries no game semantics of its own, and can only stop the execution the LATEST observation named.
  // A generic cancel stays refused, which is what the two shipped assertions pin; the narrowed primitive is gated
  // twice over - here on the observation's `cancelSafe`, and again in the Mod on the same reason code, so a race
  // between the observation and the request cannot cancel a committed action.
  tools.push(
    defineTool({
      name: "stardew_stop_action",
      label: "Stop the current Stardew action",
      description:
        "Stop the action that currently holds the character's body, so a different action can be issued. Read the latest observation first: this stops ONLY the execution that observation named (its requestId/executionId), and only while it says the hold can still be released (`activeExecution.cancelSafe === true`). When the action is already past its cancel point the tool refuses by name - the action is committed and you must wait for its terminal receipt. It never changes the world beyond ending that action.",
      parameters: Type.Object({}),
      execute: async () => {
        const snapshot = integration.state.snapshot;
        if (!integration.state.connected || snapshot === null) return receiptResult(null, "integration_not_ready");
        const active = snapshot.activeExecution ?? null;
        if (active === null) return receiptResult(null, "no_active_execution");
        if (active.cancelSafe !== true)
          return receiptResult(null, `action_past_cancel_point: phase=${active.phase ?? "unknown"};cancel_safe=false`);
        try {
          // The Mod's own gate keys on this reason code, so the player STOP and the worker's teardown keep their
          // semantics while a MODEL stop can be refused.
          return receiptResult(
            await integration.cancel(active.requestId, active.executionId, MODEL_STOP_REASON_CODE),
            null,
          );
        } catch (error) {
          return receiptResult(
            null,
            error instanceof Error ? error.message.replace(/^bridge_rejected:/, "") : "bridge_cancel_failed",
            "write_unknown",
          );
        }
      },
    }),
  );

  return tools;
}
async function executeGameAction(
  integration: MoveCapableIntegration,
  policy: ActionPolicy | undefined,
  dispatchAdmissionFactory: IntegrationDispatchAdmissionFactory,
  action: StardewActionId,
  args: Readonly<Record<string, unknown>>,
  callerIds: Readonly<{ requestId?: string; idempotencyKey?: string }>,
  trace: RunTrace | undefined,
) {
  const snapshot = integration.state.snapshot;
  if (!integration.state.connected || snapshot === null) return receiptResult(null, "integration_not_ready");
  const currentCapabilities = integration.state.capabilities.filter((capability) =>
    snapshot.capabilities.includes(capability),
  );
  if (!currentCapabilities.includes(action)) return receiptResult(null, "capability_not_declared");
  if (
    !visibleActionsFromModCatalog(integration.state.catalogRegistrations ?? [], currentCapabilities, policy).some(
      (entry) => entry.actionId === action,
    )
  )
    return receiptResult(null, "action_policy_denied");

  // The shared wrapper owns identity, revision, and deadline construction; tool closures contribute only an action
  // literal plus typed args.
  //
  // The deadline is the ACTION's own budget when the Mod publishes one: `sleep`'s watchdog is 600s because a
  // night waits on other players, the save and the day start, and a hard-coded 30s made it time out by construction
  // (measured 2026-10-17). The 30s default stays for every action that publishes no watchdog, and the Mod's budget
  // is clamped to the bridge's own maximum so neither side can be handed an unbounded wait.
  const publishedWatchdogMs = integration.state.catalogRegistrations?.find(
    (registration) => registration.actionId === action,
  )?.descriptor?.watchdogMs;
  const deadlineBudgetMs =
    typeof publishedWatchdogMs === "number" && Number.isSafeInteger(publishedWatchdogMs) && publishedWatchdogMs > 0
      ? Math.min(publishedWatchdogMs, MAX_DISPATCH_DEADLINE_MS)
      : DEFAULT_DISPATCH_DEADLINE_MS;
  const request: ExecutionRequest = {
    requestId: callerIds.requestId ?? randomUUID(),
    idempotencyKey: callerIds.idempotencyKey ?? randomUUID(),
    action,
    args,
    expectedRevision: snapshot.revision,
    deadlineMs: Date.now() + deadlineBudgetMs,
  };
  const invalid = validateExecutionRequest(request, snapshot);
  if (invalid !== null) return receiptResult(null, invalid);
  // One span per dispatch, from the Host's send decision to the answer that settles it: the same two moments the
  // hand-built action trace stamped, so exec/think/idle stay derivable (see run-trace-cadence.ts).
  const actionSpan = trace?.begin(RUN_SPAN_NAMES.action, { actionId: action, requestId: request.requestId });
  try {
    const receipt = await executeBridge(
      integration,
      dispatchAdmissionFactory,
      request,
      trace,
      actionSpan?.spanId ?? null,
    );
    actionSpan?.end({ state: receipt.state, reasonCode: receipt.reasonCode });
    return receiptResult(receipt, null);
  } catch (error) {
    const reasonCode =
      error instanceof Error ? error.message.replace(/^bridge_rejected:/, "") : "bridge_execute_failed";
    actionSpan?.end({ state: "rejected", reasonCode });
    // Whether the native write happened is the one fact the caller needs and
    // cannot infer from a flat "not created". executeBridge tags the failure
    // with the phase it failed in, so the message can say which it was: a
    // refusal before any write, or a write whose outcome is unknown. The audit
    // that motivated this saw the Agent read "not created" for an action the
    // world had already performed, invent a cause, and re-dispatch it.
    return receiptResult(null, reasonCode, error instanceof Error ? writePhaseOf(error) : "write_unknown");
  }
}

/** How far a failed dispatch got, read from the tag executeBridge attached. */
function writePhaseOf(error: Error): "not_written" | "write_unknown" {
  return error.message.startsWith("write_unknown:") ? "write_unknown" : "not_written";
}
async function executeBridge(
  integration: MoveCapableIntegration,
  dispatchAdmissionFactory: IntegrationDispatchAdmissionFactory,
  request: ExecutionRequest,
  trace: RunTrace | undefined,
  actionSpanId: string | null,
): Promise<ExecutionReceipt> {
  if (!integration.state.connected) {
    throw new Error("bridge_rejected:integration_not_ready");
  }
  if (Date.now() > request.deadlineMs) {
    throw new Error("bridge_rejected:expired_deadline");
  }
  /* Never retain an admission in the tool closure: STOP fences the final pre-write boundary. */
  const admission = dispatchAdmissionFactory();
  const admissionSpan = trace?.begin(
    RUN_SPAN_NAMES.admission,
    { actionId: request.action, requestId: request.requestId },
    actionSpanId,
  );
  // Register the immutable tuple before the write so a lost first receipt can
  // be queried after a fresh authenticated binding without reissuing action.
  const dispatch = {
    ...admission.owner,
    requestId: request.requestId,
    idempotencyKey: request.idempotencyKey,
    recoveryMaterial: {
      logicalActionId: request.requestId,
      request,
    },
    ...(admissionSpan === undefined ? {} : { traceParentId: admissionSpan.spanId }),
  };
  try {
    await admission.observer.beforeWrite(dispatch);
  } catch (error) {
    admissionSpan?.end({ failed: describeTraceFailure(error) });
    throw error;
  }
  admissionSpan?.end({ state: "prepared" });
  try {
    const receipt = await (trace === undefined
      ? integration.execute(request)
      : trace.span(
          RUN_SPAN_NAMES.bridgeCall,
          { actionId: request.action, requestId: request.requestId },
          () => integration.execute(request),
          actionSpanId,
        ));
    await admission.observer.bindReceipt(receipt);
    return receipt;
  } catch (error) {
    // An explicit Mod rejection is authoritative proof that no native write
    // happened (the Mod returns it before routing, e.g. stale_snapshot or an
    // invalid envelope). Marking such a dispatch uncertain would turn a
    // provably-unstarted action into a recovery obligation and invite a replay
    // the authority never asked for. Only a failure that leaves the write
    // outcome genuinely unknown becomes uncertain.
    if (isAuthoritativeRejection(error)) {
      await admission.observer.markAuthoritativelyRejected(dispatch);
    } else {
      await admission.observer.markUncertain(dispatch);
    }
    // Tag the failure with the phase so the caller can say which it was. A
    // refusal carries bridge_rejected:* and proves no write; anything else
    // happened after the request reached the bridge and its outcome is unknown.
    const reason = error instanceof Error ? error.message : "bridge_execute_failed";
    throw new Error(isAuthoritativeRejection(error) ? reason : `write_unknown:${reason}`);
  }
}

/**
 * The bridge answers a refusal with `bridge_rejected:<reasonCode>`; that is the
 * authoritative "not accepted" signal produced before any native dispatch.
 * Transport faults, timeouts, and unexpected shapes stay unknown on purpose.
 */
function isAuthoritativeRejection(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("bridge_rejected:");
}

function receiptResult(
  receipt: ExecutionReceipt | null,
  reasonCode: string | null,
  writePhase: "not_written" | "write_unknown" = "not_written",
) {
  // The failure text states whether the world changed. "Not created" is only
  // true when the refusal happened before any write; otherwise the caller is
  // told the outcome is unknown and must not assume nothing happened.
  const failureText =
    writePhase === "write_unknown"
      ? `Game action outcome is unknown: ${reasonCode}. The request reached the bridge, so the world may have changed - do not re-issue it; observe the world to determine what happened.`
      : `Game action was not created: ${reasonCode}. Nothing was written; the world is unchanged.`;
  // A hold the Mod named arrives with the facts a countermeasure needs, so the Agent is told what to DO and not
  // only what failed. The sentence comes from the production helper the live probe also asserts against, so a
  // probe can never pass on wording the tool layer does not actually emit.
  const remedy = describeBodyHoldRefusal(receipt?.reasonCode ?? reasonCode, receipt?.evidence);
  return {
    content: [
      {
        type: "text" as const,
        text:
          (receipt === null ? failureText : JSON.stringify(receipt)) + (remedy === null ? "" : `\n${remedy.guidance}`),
      },
    ],
    details: {
      receiptJson: receipt === null ? null : JSON.stringify(receipt),
      reasonCode,
      writePhase,
      ...(remedy === null ? {} : { remedy }),
    },
  };
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assertReportsWithoutInstructing } from "./fact-block-prose.test-support.js";
import type { ObservationSelection } from "./game-world-vocabulary.js";
import {
  axisTileCount,
  BODY_WAY_FORWARD_EN,
  BODY_WAY_FORWARD_ZH,
  formatBodyState,
  nearbyTargetFamilies,
  OBSERVATION_SELECTION_ROWS_LIMIT_MAX,
  ROW_STATE_FIELDS,
  ROW_TILE_FIELD_PAIRS,
  selectionDisagreements,
  selectionGateReport,
  selectObservedRows,
  selectTileAreaRows,
  TARGET_FAMILY_LABELS,
  withoutRowFamilies,
} from "./game-world-vocabulary.js";
import type { Snapshot, TileAreaResult } from "./games/stardew/bridge/protocol.js";

/**
 * `body_state_names_a_way_out`: a held body says who holds it and what to do next, never only that it cannot act.
 *
 * <p>
 * MEASURED 2026-11-13 (`round47`, the companion's own debrief, verbatim): "进入农舍后状态变成 身体: 忙（不可行动），我把
 * 「身体忙」读成「这轮不能动」，于是不再提交任何东西。这是判断错误：身体忙说明引擎占着这个 actor，我该做的是查状态/等
 * 结算，看它什么时候释放，而不是默认放弃。" The line she read named neither the holder nor the way out, so the only
 * reading available to her was a prohibition - and she obeyed it for the rest of the run.
 * </p>
 * <p>
 * The same defect class as `soil_not_diggable` before it named a tile: a refusal that names no address. The guard below
 * is the property, not today's wording - the line must carry the holder, whether a command can take the body, and one
 * of the declared way-forward answers, and the word that made her stop submitting must not appear at all.
 * </p>
 */

/** The wire's own schema document: the disposition set the Mod publishes and the Host validates. */
const WIRE_SCHEMA_PATH = fileURLToPath(new URL("../../protocol/bridge-v1.schema.json", import.meta.url));

/**
 * The closed set of `actorDispositionKind` values, read from the wire's schema rather than retyped here.
 *
 * The population has to come from the authority: `protocol.ts` validates every snapshot against this enum
 * (`invalid_snapshot:actorDispositionKind:<value>`), so a kind added to the Mod and the wire without a line here is a
 * body state she would read as `未知` forever - and a hand-written list in this test could never notice.
 */
function wireDispositionKinds(): readonly string[] {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as unknown;
  const found = findDispositionEnum(schema);
  assert.ok(
    found !== undefined,
    "the wire schema declares no actorDispositionKind enum any more: find its replacement",
  );
  return found;
}

function findDispositionEnum(node: unknown): readonly string[] | undefined {
  if (node === null || typeof node !== "object") return undefined;
  const record = node as Record<string, unknown>;
  const properties = record.properties;
  if (properties !== null && typeof properties === "object") {
    const declared = (properties as Record<string, unknown>).actorDispositionKind;
    if (declared !== null && typeof declared === "object") {
      const values = (declared as Record<string, unknown>).enum;
      if (Array.isArray(values) && values.every((value) => typeof value === "string")) return values as string[];
    }
  }
  for (const value of Object.values(record)) {
    const nested = findDispositionEnum(value);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** The answers the line may offer, in both languages, read from the module's own vocabulary rather than retyped. */
const WAY_FORWARD_ZH = Object.values(BODY_WAY_FORWARD_ZH);
const WAY_FORWARD_EN = Object.values(BODY_WAY_FORWARD_EN);

/**
 * The property: a held-body line names its holder, says whether a command can take the body, and names the way
 * forward. Throwing here is what makes the guard reusable as its own falsifier - the pre-change lines are fed to it.
 */
function assertBodyLineNamesAWayOut(line: string, holder: string, zh = true): void {
  const ways = zh ? WAY_FORWARD_ZH : WAY_FORWARD_EN;
  assert.match(
    line,
    new RegExp(zh ? `持有: ${holder}` : `held by: ${holder}`, "u"),
    `the line names the holder: ${line}`,
  );
  assert.match(line, new RegExp(zh ? "可由指令接管: (是|否|未知)" : "command can take over: (yes|no|unknown)", "u"));
  assert.ok(
    ways.some((way) => line.includes(way)),
    `the line names one of the declared ways forward (${ways.join(" / ")}), not only that the body is held: ${line}`,
  );
  assert.ok(
    !(line.includes("不可行动") || line.includes("not actionable")),
    `"cannot act" is the reading that made her stop submitting; a line may not end there: ${line}`,
  );
}

/**
 * The property: a way-forward pair names a state in both halves. Read from `fact-block-prose.test-support` so the same
 * detector covers the world-state note; the falsifier below is the two sentences this repo shipped.
 */
test("body_state_names_a_way_out: neither half of a way-forward pair instructs", () => {
  // Two languages, two claims: `重试可行` reports a feasibility and `retry now` ordered her to act. A pair that disagrees
  // is a second claim nobody owns, so every key is read in both halves rather than the half that happens to be Chinese.
  const chinese = Object.entries(BODY_WAY_FORWARD_ZH);
  const english = new Map(Object.entries(BODY_WAY_FORWARD_EN));
  assert.ok(chinese.length > 0, "a zero population would agree with itself");
  assert.deepEqual(
    [...english.keys()].sort(),
    chinese.map(([key]) => key).sort(),
    "the two halves answer the same keys",
  );
  for (const [key, label] of chinese) {
    assertReportsWithoutInstructing(label, `the Chinese half of ${key}`);
    assertReportsWithoutInstructing(english.get(key) ?? "", `the English half of ${key}`);
  }
});

test("body_state_names_a_way_out: the guard refuses the sentences it was written for", () => {
  assert.throws(
    () => assertReportsWithoutInstructing("body: busy · held by: transient · next: retry now", "the English half"),
    /this one instructs/u,
  );
  assert.throws(
    () =>
      assertReportsWithoutInstructing(
        "没读到的格子不是空的：那几格的 occupant 和 tillable 这次没有人回答，别当成空地。",
        "the unreadable bucket",
      ),
    /this one instructs/u,
  );
});

test("body_state_names_a_way_out: every wire disposition does, in both languages", () => {
  const kinds = wireDispositionKinds();
  assert.notEqual(kinds.length, 0, "zero population is blocked, never green: no disposition kinds were read");
  const held = kinds.filter((kind) => kind !== "idle");
  assert.notEqual(held.length, 0, "the disposition set declares no hold at all: this guard would agree with itself");

  for (const kind of held) {
    for (const owned of [false, true]) {
      const line = formatBodyState(
        { actionable: false, actorDispositionKind: kind, actorDispositionActionOwned: owned },
        true,
      );
      assertBodyLineNamesAWayOut(line, kind);
      const english = formatBodyState(
        { actionable: false, actorDispositionKind: kind, actorDispositionActionOwned: owned },
        false,
      );
      assertBodyLineNamesAWayOut(english, kind, false);
    }
  }
});

test("body_state_names_a_way_out: the two lines she actually read are REFUSED by the guard", () => {
  // THE FALSIFIER, quoting `round47`'s prompt. `身体: 忙（不可行动）` is the farmhouse door; `身体: 忙（modal）` is the
  // rendering this repo shipped for a named disposition. Both are held bodies that name no way out, so the guard that
  // the current line passes must reject them - otherwise it is decoration.
  assert.throws(
    () => assertBodyLineNamesAWayOut("身体: 忙（不可行动）", "modal"),
    /the line names the holder|the line names one of the declared ways forward|made her stop submitting/u,
  );
  assert.throws(
    () => assertBodyLineNamesAWayOut("身体: 忙（modal）", "modal"),
    /the line names the holder: 身体|the line names one of the declared ways forward/u,
  );
});

test("body_state_names_a_way_out: a body held by nothing named says 未知, never 不可行动", () => {
  const line = formatBodyState({ actionable: false }, true);
  assertBodyLineNamesAWayOut(line, "未知");
  assert.ok(line.includes("下一步: 未知"), `with no disposition there is no way to name a way forward: ${line}`);
  assert.equal(
    line.includes("空闲"),
    false,
    "a body the Mod says is not actionable is not free, and silence would read as free",
  );
});

test("body_state_names_a_way_out: what the snapshot does not project is silent, not free", () => {
  assert.equal(formatBodyState({}, true), "", "no reading at all must claim nothing");
  assert.equal(formatBodyState({ actorDispositionKind: "idle", actionable: true }, true), "身体: 空闲");
});

test("body_state_names_a_way_out: the ownership flag decides the way forward for a modal", () => {
  // `actorDispositionActionOwned` is the Mod's own statement that the mounted modal belongs to an execution of ours.
  // Reading it is what keeps this from being a second guess: an owned modal is being closed by that execution, so the
  // release is its settlement; a modal nobody owns has to be answered or closed by the world first.
  const owned = formatBodyState(
    { actionable: false, actorDispositionKind: "modal", actorDispositionActionOwned: true },
    true,
  );
  const unowned = formatBodyState(
    { actionable: false, actorDispositionKind: "modal", actorDispositionActionOwned: false },
    true,
  );
  assert.ok(owned.includes("下一步: 等结算"), `an owned modal is settled by us: ${owned}`);
  assert.ok(unowned.includes("下一步: 下一回合"), `a modal nobody owns ends with the world: ${unowned}`);
  assert.notEqual(owned, unowned, "if the flag changed nothing, the line would be guessing");
});

test("body_state_names_a_way_out: a transient hold is the one a command can wait out", () => {
  const transient = formatBodyState({ actionable: false, actorDispositionKind: "transient" }, true);
  assert.ok(transient.includes("可由指令接管: 是"), `a transient hold is retryable: ${transient}`);
  assert.ok(transient.includes("下一步: 重试可行"));
  for (const kind of ["event", "pass_out", "modal"]) {
    const line = formatBodyState({ actionable: false, actorDispositionKind: kind }, true);
    assert.ok(line.includes("可由指令接管: 否"), `nothing shortens a ${kind}: ${line}`);
    assert.equal(line.includes("重试可行"), false, `a ${kind} is not a 2-second window: ${line}`);
  }
});

test("body_state_names_a_way_out: the holder's own detail is named when the wire publishes it", () => {
  const line = formatBodyState(
    { actionable: false, actorDispositionKind: "modal", actorDispositionDetail: "DialogueBox" },
    true,
  );
  assert.equal(
    line.includes("持有: modal/DialogueBox"),
    true,
    `the holder is what the Mod named, not only its kind: ${line}`,
  );
  const noDetail = formatBodyState(
    { actionable: false, actorDispositionKind: "modal", actorDispositionDetail: null },
    true,
  );
  assert.equal(
    noDetail.includes("持有: modal ·"),
    true,
    `a null detail adds nothing rather than a placeholder: ${noDetail}`,
  );
});

test("body_state_names_a_way_out: clearable modals state takeover yes and never tell her next_turn", () => {
  for (const modalType of ["LevelUpMenu", "DialogueBox", "ShopMenu", "ItemGrabMenu", "ShippingMenu"]) {
    const zhLine = formatBodyState(
      {
        actionable: false,
        actorDispositionKind: "modal",
        actorDispositionDetail: modalType,
        actorDispositionActionOwned: false,
      },
      true,
    );
    assert.ok(
      zhLine.includes("可由指令接管: 是"),
      `${modalType} has a modal action and must not claim 可由指令接管: 否: ${zhLine}`,
    );
    assert.equal(
      zhLine.includes("下一回合"),
      false,
      `${modalType} blocks the world clock and must never tell her 下一步: 下一回合: ${zhLine}`,
    );

    const enLine = formatBodyState(
      {
        actionable: false,
        actorDispositionKind: "modal",
        actorDispositionDetail: modalType,
        actorDispositionActionOwned: false,
      },
      false,
    );
    assert.ok(enLine.includes("command can take over: yes"), `${modalType} EN must state takeover yes: ${enLine}`);
    assert.equal(enLine.includes("later turn"), false, `${modalType} EN must not say later turn: ${enLine}`);
  }
});

test("body_state_names_a_way_out: ReadyCheckDialog explains multiplayer sleep wait in world-state", () => {
  const zhLine = formatBodyState(
    { actionable: false, actorDispositionKind: "modal", actorDispositionDetail: "ReadyCheckDialog" },
    true,
  );
  assert.ok(zhLine.includes("持有: modal/ReadyCheckDialog"), zhLine);
  assert.ok(zhLine.includes("可由指令接管: 否"), zhLine);
  assert.match(zhLine, /等对方.*确认/u);
  assert.match(zhLine, /不要调\s*answer_dialogue/u);

  const enLine = formatBodyState(
    { actionable: false, actorDispositionKind: "modal", actorDispositionDetail: "ReadyCheckDialog" },
    false,
  );
  assert.ok(enLine.includes("held by: modal/ReadyCheckDialog"), enLine);
  assert.ok(enLine.includes("command can take over: no"), enLine);
  assert.match(enLine, /waiting for the other farmer/iu);
});

test("body_state_names_a_way_out: LevelUpMenu states pendingLevelUps skill@level directly in world-state", () => {
  const zhLine = formatBodyState(
    {
      actionable: false,
      actorDispositionKind: "modal",
      actorDispositionDetail: "LevelUpMenu",
      pendingLevelUps: ["3@1"],
    },
    true,
  );
  assert.ok(zhLine.includes("持有: modal/LevelUpMenu"), zhLine);
  assert.ok(zhLine.includes("可由指令接管: 是"), zhLine);
  assert.match(zhLine, /3@1/u, `world-state LevelUpMenu line must expose pendingLevelUps: ${zhLine}`);
});

test("body_state_names_a_way_out: a kind this table has not met stays unknown instead of invented", () => {
  // The population is the wire's enum, so this is about a FUTURE member: the Mod adds a kind, the schema carries it,
  // and this line must say it cannot tell rather than guess a hold the Mod never stated.
  const line = formatBodyState({ actionable: false, actorDispositionKind: "minigame_mount" }, true);
  assert.equal(line.includes("持有: minigame_mount"), true, `the unknown kind is still named: ${line}`);
  assert.equal(line.includes("下一步: 未知"), true, `and its way forward is declared unknown: ${line}`);
});

test("body_state_names_a_way_out: the answers are a closed set, so a reader can act on every one", () => {
  // Every way-forward this module can print is one of the four its vocabulary declares: a fifth answer would be a word
  // no caller can branch on. The population is the schema's kinds plus the unheld body, so a new kind is measured too.
  const lines: string[] = [];
  for (const kind of [...wireDispositionKinds(), "minigame_mount"]) {
    for (const owned of [false, true]) {
      lines.push(
        formatBodyState({ actionable: false, actorDispositionKind: kind, actorDispositionActionOwned: owned }, true),
      );
    }
  }
  lines.push(formatBodyState({ actionable: false }, true));
  assert.notEqual(lines.length, 0, "zero answers measured is not a passing reading");
  for (const line of lines) {
    const matched = /下一步: (?<answer>[^·]+)$/u.exec(line);
    assert.ok(matched?.groups !== undefined, `every held-body line ends with its way forward: ${line}`);
    const answer = (matched.groups.answer ?? "").trim();
    assert.ok(WAY_FORWARD_ZH.includes(answer), `"${answer}" is a fifth answer nobody declared: ${line}`);
  }
});

test("body_state_names_a_way_out: an execution of hers is what she is doing, not 空闲", () => {
  // MEASURED 2026-11-18 (`round76`, mid-`plan_319`): a walk publishes `actionable: true` and `actorDispositionKind:
  // idle` - a programme of hers holds neither field - so the line read `身体: 空闲` while she was walking, she took that
  // as "nothing is running", and submitted the same work again. The Mod publishes the in-flight execution itself.
  const walking = formatBodyState(
    {
      actionable: true,
      actorDispositionKind: "idle",
      activeExecution: {
        executionId: "exec_1",
        requestId: "request_1",
        action: "move_to_tile",
        state: "accepted",
        reasonCode: "accepted",
        evidence: { target_tile: "68,20" },
        phase: "approaching",
        cancelSafe: true,
        interruptible: false,
      },
    },
    true,
  );
  assert.match(walking, /身体: 执行中 move_to_tile/u, `the body says what it is doing while it does it: ${walking}`);
  assert.match(walking, /accepted\/approaching/u, `the phase the Mod named is part of the answer: ${walking}`);
  assert.match(walking, /可由指令接管: 否/u, `the Mod's own interruptible flag answers the takeover half: ${walking}`);
  assert.match(walking, /下一步: 等结算$/u, `and the settlement is what releases it: ${walking}`);
  assert.equal(walking.includes("空闲"), false, `a walking body is not free: ${walking}`);
  const english = formatBodyState(
    {
      actionable: true,
      actorDispositionKind: "idle",
      activeExecution: {
        executionId: "e",
        requestId: "r",
        action: "move_to_tile",
        state: "accepted",
        reasonCode: "accepted",
        evidence: null,
      },
    },
    false,
  );
  assert.match(english, /body: running move_to_tile/u);
  assert.equal(english.includes("free"), false, `a walking body is not free in either language: ${english}`);
});

test("body_state_names_a_way_out: an unmeasured half says what could not be read, in words rather than in field names", () => {
  // THREE `未知` AND NO REASON is a field that cannot be read without saying why (`round76` turn 29).
  const line = formatBodyState({ actionable: false }, true);
  assertBodyLineNamesAWayOut(line, "未知");
  assert.match(line, /持有: 未知（这一帧没说谁占着她）/u, `the holder half names what was missing: ${line}`);
  // THE WIRE'S OWN WORD IS NOT A SENTENCE. This line used to print `actorDispositionKind` at the model, which is a protocol
  // field name: nothing a companion can act on and nothing a player would say. The reason survives; the identifier does not.
  assert.equal(
    line.includes("actorDispositionKind"),
    false,
    `a protocol field name belongs in the protocol, not here: ${line}`,
  );
  assert.match(
    line,
    /可由指令接管: 未知/u,
    `the takeover half still answers, because there is nothing to take over: ${line}`,
  );
  // A kind the table has not met is a different gap: the holder IS named, and the way out is what nobody declared.
  const unknownKind = formatBodyState({ actionable: false, actorDispositionKind: "minigame_mount" }, true);
  assert.match(unknownKind, /可由指令接管: 未知（这张表还没有 minigame_mount/u, `the gap is named: ${unknownKind}`);
  assert.ok(unknownKind.endsWith("下一步: 未知"), `the way forward stays the last claim: ${unknownKind}`);
});

test("a rectangle read that did not read every tile reports the gap and does not order", () => {
  // The three zeroes are PER TILE on this path, and the block's sentence shipped an order after the fact: `别当成空地`
  // says what `没有人回答` already said, as a command. A fact block reports; the order belongs to nobody here.
  const selection: ObservationSelection = {
    predicates: [{ x: { from: 60, to: 61 }, y: { from: 18, to: 19 } }],
    tiles: [],
  };
  const tile = (x: number, y: number) => ({
    x,
    y,
    occupantKind: "none",
    occupant: "none",
    tillable: true,
    hoed: false,
    watered: false,
    crop: false,
    passable: true,
    surface: "soil",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
    observedAtRevision: 383,
  });
  const result: TileAreaResult = {
    status: "answered",
    detail: null,
    x: 60,
    y: 18,
    w: 2,
    h: 2,
    location: "Farm",
    revision: 383,
    areaLimit: 100,
    // Three of the four named tiles: the Mod under-read, and the fourth is the third zero rather than an empty tile.
    rows: [tile(60, 18), tile(61, 18), tile(60, 19)],
    omitted: 0,
  };
  const answer = selectTileAreaRows(result, selection, 6, { x: 60, y: 19 });
  assert.equal(answer.tiles.named, 4, "the selection names the rectangle it asked for");
  assert.equal(answer.tiles.unreadable, 1, `the tile nobody answered is unreadable: ${answer.text}`);
  assert.equal(answer.tiles.empty, 3, "and it is not the measured zero beside it");
  assert.match(answer.text, /没读到/u, `the block counts the gap: ${answer.text}`);
  assert.match(
    answer.text,
    /没有人回答/u,
    `the block names what is missing rather than staying silent: ${answer.text}`,
  );
  assertReportsWithoutInstructing(answer.text, "the rectangle answer");
});

/**
 * `a_row_states_the_state_its_producer_carries:<row>:<field>`, the PRESENCE-WORD half.
 *
 * A tree's own state is not printed as a value. The owner's shape is a presence word: `(62,18) 青苔` says a mossy tree
 * stands there, and `(62,18)` says one stands there without moss - never `moss true` / `moss false`, because the false
 * flag spends the line on the common case and reads as a fact when it is an absence. The Shipped Defect is the same one
 * this file's other gate covers, one layer down: `tileAreaCell` carries `occupantKind: tree` and no tree fact at all, so
 * the surface answered a question about ONE tree with a category.
 *
 * THE POPULATION IS THE WIRE'S (`$defs.tileAreaCell`'s fields declared with a `null` alternative), and the verdict is
 * read off the renderer: a field that carries a value must change the line, and a boolean that is FALSE must not.
 */
function nullableTileRowFields(): readonly Readonly<{ field: string; type: string }>[] {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as {
    $defs?: Record<string, { properties?: Record<string, { type?: unknown }> }>;
  };
  const properties = schema.$defs?.tileAreaCell?.properties;
  assert.ok(
    properties !== undefined,
    "blocked: the wire declares no `$defs.tileAreaCell.properties`, so no tile fact can be judged",
  );
  const fields: { field: string; type: string }[] = [];
  for (const [field, declaration] of Object.entries(properties)) {
    const types = declaration?.type;
    if (!(Array.isArray(types) && types.includes("null"))) continue;
    const type = types.find((candidate) => candidate !== "null");
    if (typeof type === "string") fields.push({ field, type });
  }
  return fields;
}

/** A value distinctive enough that finding it is the line printing THAT fact. */
const PRESENCE_PROBE: Readonly<Record<string, unknown>> = Object.freeze({
  boolean: true,
  integer: 7,
  number: 7.5,
  string: "presence_probe",
});

/** One tile row of a 1x1 rectangle, rendered by the real composer; the tree facts absent unless overridden. */
function tileRowLine(overrides: Readonly<Record<string, unknown>>): string {
  const row = {
    x: 62,
    y: 18,
    tillable: false,
    occupant: "tree",
    occupantKind: "tree",
    hoed: false,
    watered: false,
    crop: false,
    passable: false,
    surface: "grass",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
    observedAtRevision: 383,
    ...overrides,
  };
  const result = {
    status: "answered",
    detail: null,
    x: 62,
    y: 18,
    w: 1,
    h: 1,
    location: "Farm",
    revision: 383,
    areaLimit: 100,
    rows: [row],
    omitted: 0,
  } as unknown as TileAreaResult;
  const answer = selectTileAreaRows(
    result,
    { predicates: [{ x: { from: 62, to: 62 }, y: { from: 18, to: 18 } }], tiles: [] },
    6,
    { x: 62, y: 18 },
  );
  const line = answer.text.split("\n").find((candidate) => candidate.includes("(62,18)")) ?? "";
  // The block prefixes each kind's rows with the kind and its count (`grass 1 格：`); the ROW starts at its coordinate.
  const at = line.indexOf("(62,18)");
  return at < 0 ? "" : line.slice(at);
}

test("a_row_states_the_state_its_producer_carries: a presence word prints when the fact is true and says nothing when it is false", () => {
  const fields = nullableTileRowFields();
  // Refuse to pass on nothing: a crossing that examined no field agrees with every assertion below.
  assert.ok(
    fields.length > 0,
    "blocked: the tile row declares no fact that is present-or-absent, so nothing is judged",
  );
  const absent = tileRowLine({});
  const judged: string[] = [];
  const bothWays: string[] = [];
  for (const { field, type } of fields) {
    const present = tileRowLine({ [field]: PRESENCE_PROBE[type] });
    assert.notEqual(
      present,
      absent,
      `a_row_states_the_state_its_producer_carries:tileAreaCell:${field}: the row carries a value and the line prints nothing (${JSON.stringify(absent)})`,
    );
    judged.push(field);
    if (type !== "boolean") continue;
    // THE OTHER DIRECTION, and the one the defect lives in: `false` is an ABSENCE here, so it must print nothing at all.
    const falsy = tileRowLine({ [field]: false });
    assert.equal(
      falsy,
      absent,
      `a_row_states_the_state_its_producer_carries:tileAreaCell:${field}: a false fact printed something (${JSON.stringify(falsy)}); a presence word says nothing when it is false`,
    );
    bothWays.push(field);
  }
  assert.ok(
    bothWays.length > 0,
    `blocked: no boolean presence word was checked in both directions (judged ${judged.join(", ")})`,
  );
});

test("a tile row states a tree's own state as presence words beside its coordinate, never as a flag", () => {
  const mossy = tileRowLine({
    treeSpecies: "Oak",
    treeGrowthStage: 5,
    treeMoss: true,
    treeStump: false,
    treeTapped: false,
  });
  assert.match(mossy, /\(62,18\)[^\n]*青苔/u, `a mossy tree says so beside its coordinate: ${mossy}`);
  assert.match(mossy, /\(62,18\)[^\n]*Oak/u, `and the species is the engine's own word: ${mossy}`);
  const inverse = tileRowLine({
    treeSpecies: "Oak",
    treeGrowthStage: 5,
    treeMoss: false,
    treeStump: true,
    treeTapped: true,
  });
  // MOSS IS THE ONE FLAG STATED BOTH WAYS, because it is what decides between felling and harvesting a mature tree: a
  // line that said nothing left "no moss" and "never read" printing the same words, and she re-observed to tell them
  // apart (`cadc09cb`, 2026-12-05).
  assert.match(inverse, /无苔/u, `a mature tree without moss says so: ${inverse}`);
  assert.equal(inverse.includes("青苔"), false, `and it never claims moss it does not have: ${inverse}`);
  assert.match(inverse, /树墩/u, `a stump says so: ${inverse}`);
  assert.match(
    inverse,
    /\(62,18\)[^\n]*无苔[^\n]*树墩\(tree_stump\)[^\n]*可斧清[^\n]*取汁器[^\n]*Oak/u,
    `several features print as a run of words: ${inverse}`,
  );
  // A SAPLING HAS NO MOSS TO STATE, so the symmetric word stays off its line: `无苔` on a growth-stage-2 tree would be a
  // fact about a tree that could not have moss yet.
  const sapling = tileRowLine({ treeSpecies: "Oak", treeGrowthStage: 2, treeMoss: false, treeStump: false });
  assert.equal(
    sapling.includes("青苔") || sapling.includes("无苔"),
    false,
    `a sapling says nothing about moss: ${sapling}`,
  );
  assert.match(sapling, /成长2/u, `and it states its stage instead: ${sapling}`);
  for (const line of [mossy, inverse])
    assert.equal(
      /(?:moss|treeMoss|stump|treeStump|tapped|treeTapped)\s*[=:]\s*(?:true|false)/u.test(line),
      false,
      `a fact is never printed as a flag: ${line}`,
    );
  assert.equal(
    tileRowLine({ occupant: "grass", occupantKind: "grass", surface: "grass", tillable: true, passable: true }),
    "(62,18) 草地 可锄",
    "a treeless tile uses sparse context-baseline presence words without repeating header kind",
  );
});

// ---------------------------------------------------------------------------------------------------------------
// A SELECTION over the rows an observation already published.
// ---------------------------------------------------------------------------------------------------------------

/**
 * One observation with the shapes a strip question asks about: a 3-wide band of weeds, a row of twigs beyond it, one
 * stump, the soil window underneath, and one row far away so the observation's published extent has an edge.
 */
function selectionSnapshot(): Snapshot {
  const weeds = [60, 61, 62].flatMap((x) => [18, 19, 20, 21].map((y) => ({ targetId: `weed_${x}_${y}`, x, y })));
  const twigs = [60, 61, 62].flatMap((x) => [10, 11].map((y) => ({ targetId: `grass_${x}_${y}`, x, y })));
  const soil = [60, 61, 62].flatMap((x) =>
    Array.from({ length: 14 }, (_unused, index) => ({ x, y: 13 + index, tillable: true })),
  );
  return {
    revision: 383,
    location: "Farm",
    // The window this observation was produced with: the same number the Mod cuts its families to.
    discoveryRadius: 6,
    tile: { x: 61, y: 19 },
    weedTargets: weeds,
    grassTargets: twigs,
    treeChopSourceTargets: [{ targetId: "stump_1", x: 60, y: 12, stump: true }],
    soilTiles: soil,
    minecartTargets: [{ targetId: "cart_1", x: 200, y: 40 }],
  } as unknown as Snapshot;
}

const STRIP = Object.freeze({
  predicates: Object.freeze([{ x: { from: 60, to: 62 }, y: { from: 10, to: 29 } }]),
  tiles: Object.freeze([]),
});

test("selection counts every kind the strip holds, and the omission is counted", () => {
  const snapshot = selectionSnapshot();
  const answer = selectObservedRows(snapshot, STRIP, 6);
  const countOf = (kind: string): number => answer.kinds.find((entry) => entry.kind === kind)?.count ?? -1;
  assert.equal(countOf("weedTargets"), 12, "the twelve rows inside the strip are all inside it");
  assert.equal(countOf("grassTargets"), 6);
  assert.equal(countOf("treeChopSourceTargets"), 1);
  assert.equal(countOf("soilTiles"), 42);
  // The tiles are counted from the axes' own arithmetic, so a wrong stride or an off-by-one is a disagreement here.
  assert.equal(
    answer.tiles.named,
    axisTileCount({ from: 60, to: 62 }) * axisTileCount({ from: 10, to: 29 }),
    "the named tiles are the rectangle the axes describe",
  );
  assert.equal(
    answer.tiles.named,
    answer.tiles.withRows + answer.tiles.empty + answer.tiles.unreadable,
    "every named tile is in exactly one bucket",
  );
  // THE STRIP IS LONGER THAN THE WINDOW THAT PRODUCES ROWS. The snapshot's rows reach y=29 while the actor stands at
  // y=19 and families are cut to six tiles, so the far end has no published row for a reason that is not "nothing is
  // there". Those tiles are UNREADABLE and named, not counted as measured zeroes (defect measured 2026-11-30 in
  // `paired-verify-48`: a 42..61 x 17..19 selection answered "60 格测过是空的" over weeds, a twig and a tree).
  assert.ok(answer.tiles.unreadable > 0, `the strip reaches past the publication window: ${answer.text}`);
  assert.match(answer.text, /未覆盖/u, `the far end is named as unmeasured: ${answer.text}`);
  const weeds = answer.kinds.find((entry) => entry.kind === "weedTargets");
  assert.ok(weeds !== undefined);
  assert.equal(weeds.shown.length, 6, "the limit names six rows of the twelve");
  assert.equal(weeds.count, weeds.shown.length + weeds.omitted, "and the other six are counted, never silent");
  assert.match(answer.text, /其余 6 格未列出/u, `the row line counts what it did not print: ${answer.text}`);
  assert.match(answer.text, /杂草 12/u, "the summary states the count in one place");
  assert.deepEqual(selectionDisagreements(snapshot, STRIP, answer), [], "the summary agrees with its own rows");
});

test("the three zeroes stay apart: empty, unreadable, and not measured", () => {
  const snapshot = selectionSnapshot();
  // (1) A rectangle inside the observation's published extent that holds no row is EMPTY, and says so.
  const empty = selectObservedRows(
    snapshot,
    { predicates: [{ x: { from: 63, to: 63 }, y: { from: 19, to: 20 } }], tiles: [] },
    6,
  );
  assert.equal(empty.verdict, "empty", `a measured zero is empty, not unreadable: ${empty.text}`);
  assert.equal(empty.tiles.unreadable, 0);
  assert.match(empty.text, /确实是空的/u);
  // (2) A tile outside the extent is UNREADABLE, named with the tile, and never reported as zero rows.
  const beyond = selectObservedRows(snapshot, { predicates: [], tiles: [[300, 5]] }, 6);
  assert.equal(beyond.verdict, "beyond_extent", `a tile this observation never published is not empty: ${beyond.text}`);
  assert.equal(beyond.tiles.unreadable, 1);
  assert.equal(beyond.tiles.empty, 0, "the tile must not fall into the measured-empty bucket as well");
  assert.match(beyond.text, /未覆盖/u);
  assert.match(beyond.text, /300，5/u, `the unreadable tile is named: ${beyond.text}`);
  // (3) A family this observation does not carry is NOT MEASURED, which is neither of the two zeroes above.
  const absent = selectObservedRows(snapshot, { predicates: [{ kinds: ["chests"] }], tiles: [] }, 6);
  assert.equal(absent.kinds.find((entry) => entry.kind === "chests")?.coverage, "not_published");
  assert.equal(absent.verdict, "not_measured");
  assert.match(absent.text, /未测/u);
  assert.match(absent.text, /不是 0/u);
});

// MEASURED 2026-11-30 (`paired-verify-48`), from her own transcript. She asked for the strip she was told to make -
// `select: [{x:42..61, y:17..19, kinds:[weedTargets, debrisTargets, rockSourceTargets, treeChopSourceTargets,
// treeStumpTargets, grassTargets, soilTiles]}]` while standing at (45,9) - and the answer said `0 格有行 · 60 格测过
// 是空的 · 0 格未覆盖`, then "选中范围确实是空的". The strip held weeds, a twig, a tree at 45,17 and a cabin build site.
// The publication window is six tiles (`TargetDiscoveryRadius`), so every one of those 60 tiles was never looked at.
test("a selection past the publication window is not a measured zero", () => {
  const snapshot = {
    revision: 9,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 45, y: 9 },
    soilTiles: [{ x: 45, y: 10, tillable: true }],
    minecartTargets: [{ targetId: "cart", x: 60, y: 19 }],
  } as unknown as Snapshot;
  const answer = selectObservedRows(
    snapshot,
    {
      predicates: [
        {
          x: { from: 42, to: 61 },
          y: { from: 17, to: 19 },
          kinds: ["weedTargets", "treeChopSourceTargets", "soilTiles"],
        },
      ],
      tiles: [],
    },
    24,
  );
  assert.equal(answer.tiles.named, 60);
  assert.equal(answer.tiles.withRows, 0);
  assert.equal(answer.tiles.empty, 0, "not one tile of it was measured, so none of it is a measured zero");
  assert.equal(answer.tiles.unreadable, 60, "the whole selection lies outside the window that produces rows");
  assert.equal(answer.verdict, "beyond_extent");
  assert.doesNotMatch(answer.text, /确实是空的/u, `it must not claim certainty: ${answer.text}`);
});

test("a stride is counted from the tiles it names, not divided somewhere else", () => {
  const snapshot = selectionSnapshot();
  const stride = { predicates: [{ x: { from: 60, to: 60 }, y: { from: 10, to: 29, step: 2 } }], tiles: [] };
  const answer = selectObservedRows(snapshot, stride, 6);
  // Every other tile of a 20-tile column is TEN tiles, and the answer says ten.
  assert.equal(axisTileCount({ from: 10, to: 29, step: 2 }), 10);
  assert.equal(answer.tiles.named, 10, "step: 2 over y 10…29 names ten tiles");
  const weeds = answer.kinds.find((entry) => entry.kind === "weedTargets");
  assert.equal(weeds?.count, 2, "y 18 and y 20 are the two stride tiles the weeds stand on");
  assert.equal(weeds?.shown.length, 2, "and no weed from y 19 or y 21 leaks into the answer");
});

test("region_summary_disagrees_with_the_rows: the gate refuses a summary that does not add up", () => {
  const snapshot = selectionSnapshot();
  const answer = selectObservedRows(snapshot, STRIP, 6);
  assert.deepEqual(selectionDisagreements(snapshot, STRIP, answer), [], "the shipped construction holds");
  // The gate's own population is printed, and a green reading is not an empty one.
  const clean = selectionGateReport();
  assert.match(clean, /^observations examined [1-9]\d* · kinds [1-9]\d* · disagreeing 0$/u, clean);
  // A count that grew by one no row can back: the code names the selection and the drifting kind.
  const inflated = {
    ...answer,
    kinds: answer.kinds.map((kind) => (kind.kind === "weedTargets" ? { ...kind, count: kind.count + 1 } : kind)),
  };
  const codes = selectionDisagreements(snapshot, STRIP, inflated);
  assert.ok(
    codes.includes(`region_summary_disagrees_with_the_rows:${answer.spelling}:weedTargets`),
    `the refusal names the kind that disagreed: ${codes.join("；")}`,
  );
  // A row the filter should not have kept.
  const leaked = {
    ...answer,
    kinds: answer.kinds.map((kind) =>
      kind.kind === "weedTargets"
        ? {
            ...kind,
            shown: [
              ...kind.shown,
              { x: 900, y: 900, name: undefined, surface: "", state: "", scene: "", window: "", w: 1, h: 1 },
            ],
          }
        : kind,
    ),
  };
  const leakCodes = selectionDisagreements(snapshot, STRIP, leaked);
  assert.ok(
    leakCodes.some((code) => code.startsWith(`region_summary_includes_a_row_outside_the_selection:${answer.spelling}`)),
    "a row outside the selection is a leak, not a rounding difference",
  );
  // A tile that landed in no bucket, or in two.
  const lostTile = { ...answer, tiles: { ...answer.tiles, withRows: answer.tiles.withRows - 1 } };
  const tileCodes = selectionDisagreements(snapshot, STRIP, lostTile);
  assert.deepEqual(tileCodes, [`region_tile_accounting_disagrees:${answer.spelling}`]);
  // The counter is evidence, so an injected disagreement must move it: a gate whose verdict never changes is decoration.
  const counted = (report: string): number =>
    Number(/disagreeing (?<count>\d+)$/u.exec(report)?.groups?.count ?? "NaN");
  const after = selectionGateReport();
  assert.equal(
    counted(after),
    counted(clean) + codes.length + leakCodes.length + tileCodes.length,
    `the report counts exactly the disagreements the gate returned: ${after}`,
  );
});

test("a selection reads the observation and never writes it, and the row families are removed only from the copy", () => {
  const snapshot = selectionSnapshot();
  const before = JSON.stringify(snapshot);
  const answer = selectObservedRows(snapshot, STRIP, OBSERVATION_SELECTION_ROWS_LIMIT_MAX);
  assert.equal(JSON.stringify(snapshot), before, "a filter is a reading: the observed snapshot is unchanged");
  assert.equal(
    answer.kinds.reduce((total, kind) => total + kind.count, 0),
    answer.kinds.reduce((total, kind) => total + kind.shown.length + kind.omitted, 0),
    "the whole answer adds up, not only its four kinds",
  );
  const stripped = withoutRowFamilies(snapshot as unknown as Record<string, unknown>);
  for (const family of Object.keys(TARGET_FAMILY_LABELS))
    assert.equal(family in stripped, false, `${family} is a row family and must not print twice`);
  assert.equal(stripped.location, "Farm", "the environment survives the strip");
  assert.deepEqual(stripped.tile, { x: 61, y: 19 });
  assert.ok(Object.keys(TARGET_FAMILY_LABELS).length > 0, "a zero population would agree with itself");
});

// ---------------------------------------------------------------------------------------------------------------
// GATE `a_row_states_the_state_its_producer_carries:<family>`
// ---------------------------------------------------------------------------------------------------------------
//
// A ROW THAT PRINTS ITS PLACE AND NOT ITS STATE IS A ROW THAT PRINTS THE SAME WORDS FOR EVERY TILE. Measured `round80`:
// the Mod publishes every tilled tile WITH its state (`BridgeSoilTile.HoeDirt`), a worked 10x3 block came back as thirty
// rows all answering `hoeDirt: true`, and the block printed 「可锄的地块 (62,18) …」 - "these tiles can be tilled" about a
// block already under the Hoe. She tilled it again; `till_soil` answered `soil_already_tilled` 54 times in eighteen
// minutes. The Mod was right and the line was wrong, which is the shape this gate reads.
//
// THE POPULATION IS THREE DECLARATIONS, none of them a list here:
//
//   the row shapes   `protocol/bridge-v1.schema.json`: `$defs.snapshot.properties`, the families whose items are a `$ref`
//                    record, and that record's own property names and types. A field added to the Mod joins by existing.
//   the claim        `TARGET_FAMILY_LABELS`: the families the per-turn line says it prints as rows. A family the line
//                    never claims has no sentence whose state could be dropped, so it is not judged here.
//   the renderer     `ROW_TILE_FIELD_PAIRS` (what places a row) and `ROW_STATE_FIELDS` (what the line declares it states
//                    beside one) - both read from the renderer's own source, so the crossing is with what it reads.
//
// AND THE VERDICT IS READ OFF THE RENDERER, NEVER OFF THE DECLARATION: a row carrying the address and ONE state field is
// composed through `nearbyTargetFamilies`, and the field's own probe value has to appear in the sentence. A table that
// claims a value reaches the line is exactly the defect it was written to prevent.
//
// TWO CLASSES ARE JUDGED, and they are what `C - P > 0` is about:
//
//   declared         every family in `ROW_STATE_FIELDS`, against every statable field its row carries.
//   place-and-state  a family whose row is its address and ONE other field and nothing else - no id, no name, no handle,
//                    no footprint. Two tiles of such a family render as the same words, so the state is the whole of what
//                    the row publishes, and the line dropping it is not a judgement but a loss.
//
// WHAT THIS GATE DOES NOT JUDGE, printed rather than hidden: the families whose rows carry an id or a name AND a statable
// field (`siloTargets`' hay, `fenceGateTargets`' isOpen, `cropTargets`' watered...). Whether the per-turn line owes that
// value a word beside the tile is a product decision, and it is the same deferral `tools/check-inventory-row-field-
// rendering.mjs` records; they are counted as `undeclared` so a lane can pick one up, and never failed here.

/** The wire's own declaration of one family's row: each field and the type the document gives it. */
type WireRowFields = ReadonlyMap<string, ReadonlyMap<string, string>>;

/**
 * Every family the wire publishes as an array of `$ref` rows, with each field's declared type.
 *
 * THROWS rather than returning an empty map: a gate that examined nothing agrees with itself, and an unreadable document
 * is a premise this reading could not measure rather than a clean tree.
 */
function wireRowFields(): WireRowFields {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as {
    $defs?: Record<string, { properties?: Record<string, unknown> }>;
  };
  const families = schema.$defs?.snapshot?.properties as
    | Record<string, { type?: string; items?: { $ref?: string } }>
    | undefined;
  if (families === undefined)
    throw new Error("the wire schema declares no `$defs.snapshot.properties`: this gate reads it by shape");
  const records = new Map<string, ReadonlyMap<string, string>>();
  for (const [family, spec] of Object.entries(families)) {
    if (spec?.type !== "array") continue;
    const reference = spec.items?.$ref;
    if (typeof reference !== "string") continue;
    const record = schema.$defs?.[reference.slice(reference.lastIndexOf("/") + 1)]?.properties;
    if (record === undefined) continue;
    const fields = new Map<string, string>();
    for (const [field, declaration] of Object.entries(record)) {
      const type = (declaration as { type?: unknown } | null)?.type;
      fields.set(field, typeof type === "string" ? type : "record");
    }
    records.set(family, fields);
  }
  if (records.size === 0) throw new Error("the wire publishes no `$ref` row family: this gate has no population");
  return records;
}

/** The address of a row in every spelling the renderer places one through: `x`/`y`, `sourceX`/`sourceY`. */
const ROW_ADDRESS_FIELDS: ReadonlySet<string> = new Set(ROW_TILE_FIELD_PAIRS.flat());

/** A field that names the row itself: the id an action copies into `expectedTargetId`. */
const ROW_IDENTITY_FIELD = /Id$/u;

/** A field that names what the row IS in words: `kind` and the name beside it. */
const ROW_NAME_FIELDS: ReadonlySet<string> = new Set(["kind", "displayName", "name"]);

/** The footprint and the map a row is on: printed as `[w×h]` or not at all, and never a state. */
const ROW_FRAME_FIELDS: ReadonlySet<string> = new Set(["w", "h", "location"]);

/**
 * The connected strip a row belongs to: `blockX`/`blockY`/`blockW`/`blockH` on a `soilTiles` row.
 *
 * A FRAME, not a state. The four numbers say where the piece of ground is and how big it is (` 块 3×20@(62,17)`), the same
 * kind of fact `w`/`h` state for one object - so a family that carries them is still "a place and a state" and the state
 * is still owed a word beside the tile. Counting them as states would ask the line to print a north-west corner beside
 * every tile of a strip, which is the repetition `blockSuffix` exists to avoid.
 */
const ROW_BLOCK_FIELDS: ReadonlySet<string> = new Set(["blockX", "blockY", "blockW", "blockH"]);

/** The item handle a pack-shaped row copies out of itself. */
const ROW_HANDLE_FIELDS: ReadonlySet<string> = new Set(["slot", "qualifiedItemId", "stack"]);

/** The wire types a row line can state: `stateSuffix` prints ONE scalar beside the tile. */
const STATABLE_TYPES: ReadonlySet<string> = new Set(["boolean", "integer", "number", "string"]);

/** What one row carries beside its address, in the renderer's terms: not its place, id, name, footprint or handle. */
function besideTheAddress(fields: ReadonlyMap<string, string>): readonly string[] {
  return [...fields.keys()].filter(
    (field) =>
      !(
        ROW_ADDRESS_FIELDS.has(field) ||
        ROW_IDENTITY_FIELD.test(field) ||
        ROW_NAME_FIELDS.has(field) ||
        ROW_FRAME_FIELDS.has(field) ||
        ROW_BLOCK_FIELDS.has(field) ||
        ROW_HANDLE_FIELDS.has(field)
      ),
  );
}

/** The fields of a row that could be a state the line states: what it carries beside its address, in a scalar. */
function statableFieldsOf(fields: ReadonlyMap<string, string>): readonly string[] {
  return besideTheAddress(fields).filter((field) => STATABLE_TYPES.has(fields.get(field) ?? "record"));
}

/**
 * The families whose row is A PLACE AND A STATE AND NOTHING ELSE: exactly one field beside the address, and it is a
 * scalar. A row with an id, a name, a handle or a footprint is excluded, because those rows are told apart by something
 * other than their state and whether the line owes that state a word is a product decision.
 */
function placeAndStateFamilies(records: WireRowFields): readonly string[] {
  const families: string[] = [];
  for (const [family, fields] of records) {
    const beside = [...fields.keys()].filter((field) => !ROW_ADDRESS_FIELDS.has(field));
    if (beside.length !== 1) continue;
    const field = beside[0] ?? "";
    if (ROW_IDENTITY_FIELD.test(field)) continue;
    if (ROW_NAME_FIELDS.has(field) || ROW_FRAME_FIELDS.has(field) || ROW_HANDLE_FIELDS.has(field)) continue;
    if (ROW_BLOCK_FIELDS.has(field)) continue;
    if (!STATABLE_TYPES.has(fields.get(field) ?? "record")) continue;
    families.push(family);
  }
  return families.sort();
}

/** A value distinctive enough that finding it in the line is the line printing THAT field, not a coincidence. */
function probeFor(field: string, type: string): Readonly<{ value: unknown; spelling: string }> {
  if (type === "boolean") return { value: true, spelling: "true" };
  if (type === "integer" || type === "number") return { value: 4242, spelling: "4242" };
  if (type === "string") return { value: "state_probe", spelling: "state_probe" };
  throw new Error(`\`${field}\` is declared \`${type}\`, which no row line can state: this gate has no probe for it`);
}

/** The address pair this family's rows carry: the first spelling of `ROW_TILE_FIELD_PAIRS` it publishes whole. */
function probeAddress(family: string, fields: ReadonlyMap<string, string>): Readonly<Record<string, number>> {
  for (const [xField, yField] of ROW_TILE_FIELD_PAIRS)
    if (fields.has(xField) && fields.has(yField)) return { [xField]: 91, [yField]: 92 };
  throw new Error(`\`${family}\` carries no address pair: the line cannot place a row of it at all`);
}

/**
 * Whether the composed line STATES one field of one family: a row carrying the address and nothing but that field is
 * rendered through the real composer, and the field's own probe value has to appear in the sentence.
 *
 * MEASURED ON THE RENDERER, NEVER ON THE DECLARATION. The declaration is the claim; the sentence is what a model reads,
 * and a claim checked against itself is the defect this gate exists for.
 */
function stateIsStated(family: string, fields: ReadonlyMap<string, string>, field: string): boolean {
  const fieldType = fields.get(field) ?? "record";
  const addr = probeAddress(family, fields);
  if (fieldType === "boolean") {
    const bare =
      nearbyTargetFamilies({ tile: { x: 90, y: 92 }, [family]: [addr] } as unknown as Snapshot).find(
        (entry) => entry.family === family,
      )?.rendered ?? "";
    const truthy =
      nearbyTargetFamilies({
        tile: { x: 90, y: 92 },
        [family]: [{ ...addr, [field]: true }],
      } as unknown as Snapshot).find((entry) => entry.family === family)?.rendered ?? "";
    const falsy =
      nearbyTargetFamilies({
        tile: { x: 90, y: 92 },
        [family]: [{ ...addr, [field]: false }],
      } as unknown as Snapshot).find((entry) => entry.family === family)?.rendered ?? "";
    const label = ROW_STATE_FIELDS[family]?.label;
    return (
      truthy !== bare &&
      falsy === bare &&
      !/\b(?:true|false)\b/u.test(truthy) &&
      (label === undefined || truthy.includes(label))
    );
  }
  const probe = probeFor(field, fieldType);
  const row = { ...addr, [field]: probe.value };
  const snapshot = { tile: { x: 90, y: 92 }, [family]: [row] } as unknown as Snapshot;
  const rendered = nearbyTargetFamilies(snapshot).find((entry) => entry.family === family)?.rendered ?? "";
  return new RegExp(`(?:^|[^A-Za-z0-9_])${probe.spelling}(?:$|[^A-Za-z0-9_])`, "u").test(rendered);
}

/** One reading of the gate: what it crossed, what printed, what did not, and the families it deferred by declaration. */
type RowStateReading = Readonly<{
  families: readonly string[];
  carried: number;
  printed: number;
  missing: readonly string[];
  undeclared: readonly string[];
}>;

/**
 * The crossing itself, over the families `declarations` judges plus the place-and-state families the wire derives. Taking
 * the declaration as an argument is what lets the falsifier below replay a table that judges less.
 */
function rowStateReading(declarations: Readonly<Record<string, Readonly<{ field: string }>>>): RowStateReading {
  const records = wireRowFields();
  const families = [...new Set([...Object.keys(declarations), ...placeAndStateFamilies(records)])].sort();
  const missing: string[] = [];
  let carried = 0;
  let printed = 0;
  for (const family of families) {
    const fields = records.get(family);
    if (fields === undefined) {
      missing.push(
        `a_row_states_the_state_its_producer_carries:${family} (the wire publishes no row record for this family)`,
      );
      continue;
    }
    const declared = declarations[family]?.field;
    const stated = statableFieldsOf(fields);
    if (declared !== undefined && !stated.includes(declared))
      missing.push(
        `a_row_states_the_state_its_producer_carries:${family}:${declared} (declared, and this row does not carry it as a state)`,
      );
    for (const field of stated) {
      carried += 1;
      if (stateIsStated(family, fields, field)) printed += 1;
      else missing.push(`a_row_states_the_state_its_producer_carries:${family}:${field}`);
    }
  }
  const judged = new Set(families);
  const undeclared = Object.keys(TARGET_FAMILY_LABELS)
    .filter((family) => !judged.has(family) && statableFieldsOf(records.get(family) ?? new Map()).length > 0)
    .sort();
  return Object.freeze({
    families: Object.freeze(families),
    carried,
    printed,
    missing: Object.freeze(missing),
    undeclared: Object.freeze(undeclared),
  });
}

test("a_row_states_the_state_its_producer_carries: every row states the state its producer publishes", () => {
  const reading = rowStateReading(ROW_STATE_FIELDS);
  const named = reading.undeclared.slice(0, 6).join(", ");
  const rest = reading.undeclared.length - Math.min(reading.undeclared.length, 6);
  console.log(
    `a_row_states_the_state_its_producer_carries: families ${String(reading.families.length)} · ` +
      `fields carried ${String(reading.carried)} · fields printed ${String(reading.printed)} · ` +
      `undeclared ${String(reading.undeclared.length)}${named === "" ? "" : ` (${named}${rest > 0 ? `, +${String(rest)}` : ""})`}`,
  );
  // Refuse to pass on nothing: a crossing that examined no family or no field agrees with every assertion below.
  assert.ok(
    reading.families.length > 0 && reading.carried > 0,
    `blocked: examined ${String(reading.families.length)} families and ${String(reading.carried)} fields, which is not a population`,
  );
  assert.deepEqual(
    reading.missing,
    [],
    `a row line drops a state its own producer publishes: ${reading.missing.join(" | ")}`,
  );
});

test("a_row_states_the_state_its_producer_carries: the soil family is a SITE now, and the tilled tile states its own state", () => {
  // THE SOIL ROW IS A PLACE AND A FRAME NOW, not a state: `soilTiles` names ground a hoe can open, so a tilled tile is
  // `hoeDirtTargets`' subject and this family never publishes one. The four `block*` numbers are the strip the tile belongs
  // to - a frame, not a state - so the statable field left is the ground itself (`surface`). The derived place-and-state
  // class is INCLUSION-checked, never equality, so a family that leaves it is judged by the gate above rather than frozen
  // here.
  const fields = wireRowFields().get("soilTiles");
  assert.ok(fields !== undefined, "blocked: the wire publishes no soilTile row record");
  assert.deepEqual(
    statableFieldsOf(fields),
    ["surface"],
    "the ground a site stands on is the one state the row carries; the strip's box is a frame, and whether the tile is already tilled is `hoeDirtTargets`' fact",
  );
  const derived = placeAndStateFamilies(wireRowFields());
  assert.ok(
    derived.length > 0 || Object.keys(ROW_STATE_FIELDS).length > 0,
    "blocked: neither the derived class nor a declaration judges a single family",
  );
  const line = nearbyTargetFamilies({
    tile: { x: 62, y: 18 },
    soilTiles: [
      { x: 62, y: 18 },
      { x: 62, y: 19 },
      { x: 62, y: 20 },
    ],
  } as unknown as Snapshot).find((entry) => entry.family === "soilTiles");
  assert.equal(
    line?.rendered,
    "可锄的地 (62,18) (62,19) (62,20)",
    "the site rows are the ground the Hoe still admits, and the family says so",
  );
  // THE `round80` LESSON SURVIVES THE SPLIT, on the family that now owns the state it was about: a TILLED tile may never be
  // called hoeable, because that is what sent her back to hoe a block that was already worked (thirty rows answered
  // `hoeDirt: true` and the line said 「可锄」 over all of them). The site family is not that family any more - it publishes
  // only ground the Hoe still admits - so the assertion moves to the row the lesson was about.
  const tilled = nearbyTargetFamilies({
    tile: { x: 62, y: 18 },
    hoeDirtTargets: [{ targetId: "hoe_62_18", location: "Farm", x: 62, y: 18, watered: false, crop: false }],
  } as unknown as Snapshot).find((entry) => entry.family === "hoeDirtTargets");
  assert.equal(
    tilled?.rendered?.includes("可锄"),
    false,
    `the tilled family may never call its own row hoeable: ${String(tilled?.rendered)}`,
  );
  assert.match(
    tilled?.rendered ?? "",
    /地块 \(62,18\) 已锄/u,
    "an empty tilled tile still says which of the two states it is in, so it cannot read as untouched ground",
  );
});

/**
 * THE STRIP, ON THE LINE: `soilTiles` publishes points and a task asks for a rectangle, so the row's connected box prints
 * once per distinct box - and a one-tile box prints nothing, because the bare coordinate already said it.
 *
 * Measured `round92`: she was asked for one 3-tile-wide, twenty-long strip and planted 34 times scattered across an 18x10
 * area, because the only shape in her hands was the extent of the list. The box is the Mod's own measurement
 * (`blockW`/`blockH`), so this asserts the line PRINTS it rather than deriving anything from the rows themselves.
 */
test("a soil row's connected strip prints once, and a one-tile strip stays silent", () => {
  const strip = nearbyTargetFamilies({
    tile: { x: 62, y: 18 },
    soilTiles: [
      { x: 62, y: 18, hoeDirt: false, blockX: 62, blockY: 17, blockW: 3, blockH: 20 },
      { x: 63, y: 18, hoeDirt: false, blockX: 62, blockY: 17, blockW: 3, blockH: 20 },
      { x: 64, y: 18, hoeDirt: true, blockX: 62, blockY: 17, blockW: 3, blockH: 20 },
    ],
  } as unknown as Snapshot).find((entry) => entry.family === "soilTiles");
  assert.equal(
    strip?.rendered,
    "可锄的地 (62,18) (63,18) (64,18) 块 3×20@(62,17)",
    `the strip prints once, after the tiles it contains: ${String(strip?.rendered)}`,
  );
  const single = nearbyTargetFamilies({
    tile: { x: 62, y: 18 },
    soilTiles: [{ x: 62, y: 18, hoeDirt: false, blockX: 62, blockY: 18, blockW: 1, blockH: 1 }],
  } as unknown as Snapshot).find((entry) => entry.family === "soilTiles");
  assert.equal(
    single?.rendered,
    "可锄的地 (62,18)",
    "a one-tile box is the row's own tile, and repeating it beside the coordinate would spend the line on the common case",
  );
});

/**
 * THE ROUND98 ROW, and the reason the ground is ON the site row at all: the greenhouse's stone doorstep and a field tile
 * would be the same row to a reader who cannot see which ground it is.
 *
 * Measured `round98` (2026-11-23): the doorstep at `29,17` answered `hoeDirt: true, crop: null` exactly as a plot does,
 * a cauliflower grew there, and the companion then sowed on the bare dirt it left (`plan_507`). The ground was a doorway
 * for the whole of that day and no sentence she read said so. The owner prints in parentheses because "which building's
 * porch" is the next question, and a `not_measured:<x>,<y>:<why>` answer prints verbatim: the tile was not measured, and
 * saying so is the point of publishing it. A row that carries no surface (a Mod older than the field) stays silent rather
 * than reading as `土地`.
 */
test("a soil row prints the ground it stands on before its state, and the building that owns it", () => {
  const line = nearbyTargetFamilies({
    tile: { x: 29, y: 17 },
    soilTiles: [
      { x: 29, y: 17, hoeDirt: true, surface: "stone", surfaceOwner: "Greenhouse" },
      { x: 29, y: 20, hoeDirt: true, surface: "dirt" },
      { x: 29, y: 21, surface: "not_measured:29,21:off_map" },
      { x: 29, y: 22 },
    ],
  } as unknown as Snapshot).find((entry) => entry.family === "soilTiles");
  assert.equal(
    line?.rendered,
    "可锄的地 (29,17) 石地(温室) (29,20) 泥地 (29,21) not_measured:29,21:off_map (29,22)",
    `the surface decides, so it prints before the state it explains: ${String(line?.rendered)}`,
  );
  // THE PLANTING FAMILY CARRIES THE SAME WORD OFF THE SAME FIELD, family-neutrally: a suffix that needed a per-family
  // entry would be the second spelling this unit is about.
  const seed = nearbyTargetFamilies({
    tile: { x: 29, y: 17 },
    seedTargets: [
      {
        targetId: "seed_1",
        slot: 2,
        x: 29,
        y: 17,
        qualifiedItemId: "(O)474",
        displayName: "花椰菜种子",
        canPlantThisSeedHere: true,
        crop: false,
        surface: "stone",
        surfaceOwner: "Greenhouse",
      },
    ],
  } as unknown as Snapshot).find((entry) => entry.family === "seedTargets");
  assert.equal(
    seed?.rendered,
    "可播种的地 (29,17) 石地(温室)",
    `a seed row says what its ground is with the same words a soil row does: ${String(seed?.rendered)}`,
  );
});

test("every tilled-tile family prints its ground, not only the two that carried it first", () => {
  // THE CLASS, not the two instances. `soilTiles` and `seedTargets` printed their `surface` first, and the other six
  // families that publish a HoeDirt fact - a crop, a pick, a scythe crop, a fertilizer, a clear, a dug spot - read exactly
  // as a field tile did. They reach this sentence through ONE family-neutral suffix, so this test drives the renderer the
  // way the wire does: six families, one doorstep each. It reds if any of them stops reaching the line, and it is the
  // text half of `check-stardew-observation-gap`'s row half (which can only see the wire).
  const doorstep = { x: 29, y: 17, surface: "stone", surfaceOwner: "Greenhouse" };
  // ONE CROP FAMILY NOW: the harvest row and the water row are the same `HoeDirt`+`Crop` entity, so the two fixtures this
  // test used to hand the renderer are two rows of one family.
  const families = nearbyTargetFamilies({
    tile: { x: 29, y: 17 },
    cropTargets: [
      {
        targetId: "harvest_1",
        cropId: "24",
        qualifiedHarvestItemId: "(O)190",
        displayName: "花椰菜",
        regrowsAfterHarvest: false,
        readyForHarvest: true,
        harvestMethod: "scythe",
        ...doorstep,
      },
    ],
    fertilizerTargets: [
      {
        targetId: "fertilizer_1",
        slot: 1,
        qualifiedItemId: "(O)368",
        displayName: "基础肥料",
        canApplyFertilizer: true,
        ...doorstep,
      },
    ],
    hoeDirtTargets: [{ targetId: "hoedirt_1", location: "Farm", watered: false, crop: false, ...doorstep }],
    artifactSpotResultTargets: [{ targetId: "dug_1", location: "Farm", crop: false, ground: true, ...doorstep }],
  } as unknown as Snapshot);
  const rendered = new Map(families.map((entry) => [entry.family, entry.rendered]));
  assert.deepEqual(
    [...rendered].map(([family, line]) => [family, line]),
    [
      ["cropTargets", "作物 花椰菜 (29,17) 需镰刀 石地(温室)"],
      ["fertilizerTargets", "可施肥的地 (29,17) 石地(温室)"],
      ["hoeDirtTargets", "地块 (29,17) 已锄 石地(温室)"],
      ["artifactSpotResultTargets", "挖开过的土堆 (29,17) 石地(温室)"],
    ],
    `every family that publishes a HoeDirt fact says which ground it is about: ${JSON.stringify(Object.fromEntries(rendered))}`,
  );
});

test("a_row_states_the_state_its_producer_carries: a declaration the line does not print is REFUSED by that check", () => {
  const reading = rowStateReading({ fertilizerTargets: { field: "canApplyFertilizer" } });
  assert.deepEqual(
    reading.missing,
    ["a_row_states_the_state_its_producer_carries:fertilizerTargets:canApplyFertilizer"],
    `a declared state the line drops must be refused by name: ${reading.missing.join(" | ")}`,
  );
});

/**
 * THE HOUR ARRIVES WITH THE DOOR, AND THE COUNTER SAYS WHEN IT IS OPEN.
 *
 * Measured `round96` (and again in `round97`): a companion walked to Pierre's door before nine and was refused
 * `door_gate_refused` twice, the receipt's own words being the engine's sign 「上锁了……（营业时间：9:00~21:00）」. The
 * sentence existed in the GAME and not in her world: `doorTargets` published the tile and no hour, so the fact arrived
 * only after the walk. The pair `opensAt`/`closesAt` is the world's own declaration in the engine's 24h clock
 * (`LockedDoorWarp`'s tokens on a door, the owner entry's `TIME` clause on a counter), and this line is where she reads
 * it - so the assertion is on the composed sentence, not on the field.
 *
 * TWO ABSENCES, TOLD APART, and neither is a guessed hour: a doorway that declares no schedule prints nothing at all,
 * and a tile that declares one whose numbers could not be read prints the Mod's own reason verbatim.
 */
/**
 * A DOOR ROW SAYS WHOSE DOOR IT IS AND WHETHER IT OPENS.
 *
 * <p>
 * MEASURED `multiplayer-loop-460e2549` frame 562. The four rows of one farm snapshot were the ruined greenhouse's
 * doorway (listed FIRST, at `28,15`), the farmhouse's, a cabin's and a barn's - and the line printed four bare tiles:
 * `门 (28,15) 门 (64,14) 门 (52,15) 门 (68,21)`. The destinations were on the wire in identities a model cannot use
 * (`FarmHouse9efb61e8-…`, `Barn57eb60f0-…`) and in no sentence at all. At 21:50 she wrote
 * `d.sourceX === 52 || d.sourceY === 15`, took the first row at `y = 15`, walked to the greenhouse's door and took a
 * `door_gate_refused`.
 * </p>
 *
 * <p>
 * THREE ANSWERS, NOT TWO, for the same reason the window has two absences: `能进`, `进不去(reason)`, and
 * `能否进入未测`. A door nobody measured is not a door known to be locked - the first is a reason to go and look, the
 * second is a reason to wait - so collapsing them is the same defect as a defaulted hour.
 * </p>
 */
test("a_door_row_says_whose_door_it_is_and_whether_it_opens", () => {
  const lineOf = (row: Record<string, unknown>): string | undefined =>
    nearbyTargetFamilies({ tile: { x: 52, y: 16 }, doorTargets: [row] } as unknown as Snapshot).find(
      (entry) => entry.family === "doorTargets",
    )?.rendered;

  assert.equal(
    lineOf({
      sourceX: 28,
      sourceY: 15,
      targetLocation: "Greenhouse",
      targetX: 10,
      targetY: 23,
      displayName: "Greenhouse",
      buildingType: "Greenhouse",
      enterable: false,
      notEnterableReason: "greenhouse_ruined",
    }),
    "门 (28,15) →Greenhouse 进不去(温室未修复)",
    "the row she mistook for a cabin's must say it is the greenhouse's AND that it cannot be entered, so the walk is visibly pointless",
  );
  assert.equal(
    lineOf({
      sourceX: 52,
      sourceY: 15,
      targetLocation: "FarmHouse9efb61e8-5dd2-4a23-a6ed-e13b9e6d249d",
      targetX: 9,
      targetY: 11,
      displayName: "Cabin",
      buildingType: "Cabin",
      enterable: true,
    }),
    "门 (52,15) →Cabin 能进",
    "the GUID identity is not what prints: the building's own readable name is, and the kind adds no second word for it",
  );
  assert.equal(
    lineOf({ sourceX: 64, sourceY: 14, targetLocation: "FarmHouse", targetX: 9, targetY: 11, enterable: true }),
    "门 (64,14) →FarmHouse 能进",
    "a doorway into the farm's own house names itself: the identity already reads as a place, so no label was published and none is invented",
  );
  assert.equal(
    lineOf({
      sourceX: 68,
      sourceY: 21,
      targetLocation: "Barn57eb60f0-4b1d-4188-962d-9a1efbb67069",
      targetX: 2,
      targetY: 3,
      displayName: "Barn",
      buildingType: "Barn",
      enterable: true,
    }),
    "门 (68,21) →Barn 能进",
  );
  // ⛔ THE ONE THAT MUST NOT BECOME `false`: a gate the Mod cannot read says so in its own words.
  assert.equal(
    lineOf({ sourceX: 32, sourceY: 14, targetLocation: "CommunityCenter", targetX: 32, targetY: 23 }),
    "门 (32,14) →CommunityCenter 能否进入未测",
    "an unmeasured gate is not a locked one: `ccDoorUnlock` is engine code this row does not restate",
  );
  // A REASON THIS BUILD HAS NOT MET PRINTS VERBATIM, in the Mod's own words (`SURFACE_LABELS`' rule).
  assert.equal(
    lineOf({
      sourceX: 33,
      sourceY: 14,
      targetLocation: "Town",
      targetX: 1,
      targetY: 1,
      enterable: false,
      notEnterableReason: "some_new_gate",
    }),
    "门 (33,14) →Town 进不去(some_new_gate)",
  );
  // ⛔ NEGATIVE: the door sentence is the DOOR family's alone. `warps` is not a nearby target family at all - a warp
  // is a map edge printed by the exit vocabulary, not a doorway - so even a producer that sent the members on a warp row
  // would find no sentence here to grow them into.
  const warpFamily = nearbyTargetFamilies({
    tile: { x: 52, y: 16 },
    warps: [
      {
        sourceX: 52,
        sourceY: 17,
        targetLocation: "Town",
        targetX: 1,
        targetY: 1,
        displayName: "Cabin",
        buildingType: "Cabin",
        enterable: false,
        notEnterableReason: "greenhouse_ruined",
      },
    ],
  } as unknown as Snapshot).find((entry) => entry.family === "warps");
  assert.equal(
    warpFamily,
    undefined,
    "a warp row has no sentence on this line, so the door vocabulary cannot leak into one",
  );
});

test("a_door_that_opens_later_states_the_hour_before_the_walk", () => {
  const doorOf = (row: Record<string, unknown>): string | undefined =>
    nearbyTargetFamilies({ tile: { x: 10, y: 12 }, doorTargets: [row] } as unknown as Snapshot).find(
      (entry) => entry.family === "doorTargets",
    )?.rendered;

  assert.equal(
    doorOf({
      sourceX: 9,
      sourceY: 12,
      targetLocation: "SeedShop",
      targetX: 3,
      targetY: 11,
      opensAt: 900,
      closesAt: 2100,
    }),
    "门 (9,12) →SeedShop 能否进入未测 营业 09:00–21:00",
    "the 08:00 walk of round96 must be visibly pointless from the row she already holds",
  );
  assert.equal(
    doorOf({ sourceX: 9, sourceY: 12, targetLocation: "SeedShop", targetX: 3, targetY: 11 }),
    "门 (9,12) →SeedShop 能否进入未测",
    "a doorway that declares no hours says nothing about hours - absence is not `not measured`",
  );
  assert.equal(
    doorOf({
      sourceX: 9,
      sourceY: 12,
      targetLocation: "SeedShop",
      targetX: 3,
      targetY: 11,
      hoursUnknown: "declared_window_unreadable",
    }),
    "门 (9,12) →SeedShop 能否进入未测 营业时间未测(declared_window_unreadable)",
    "a declared window this build could not state says so: a wrong hour is worse than none",
  );
  // ONE END ALONE IS NOT A WINDOW: the wire refuses the shape, so the line does too rather than printing `营业 9:00–`.
  assert.equal(
    doorOf({ sourceX: 9, sourceY: 12, targetLocation: "SeedShop", targetX: 3, targetY: 11, opensAt: 900 }),
    "门 (9,12) →SeedShop 能否进入未测",
  );

  const shop = nearbyTargetFamilies({
    tile: { x: 10, y: 12 },
    shopTargets: [
      {
        targetId: "shop_0123456789abcdef",
        shopId: "SeedShop",
        ownerName: "Pierre",
        location: "SeedShop",
        ownerTileX: 4,
        ownerTileY: 17,
        ownerInReach: false,
        stockCount: 0,
        stockItemIds: [],
        opensAt: 900,
        closesAt: 1600,
      },
    ],
  } as unknown as Snapshot).find((entry) => entry.family === "shopTargets");
  assert.equal(
    shop?.rendered,
    "商店 (4,17) 营业 09:00–16:00",
    "a counter is placed at the tile its keeper stands on - the tile the actor must reach - so its window can be read on the line at all",
  );
});

/**
 * THE BUILDING SHE IS STANDING AGAINST, ON THE LINE, WITH THE SPACE IT TAKES.
 *
 * Measured `round98` (2026-11-23), owner's own reading: 「Agent 在 13x13 的视野里，对眼前的这座建筑物是"全盲"的！她根本不知道
 * 自己正站在一座建筑物跟前」. Her reading at `(30,18)` named a ripe cauliflower, a bush and a tilled tile, and no
 * greenhouse - so the porch tile at `(29,17)` was, as far as any sentence she read went, field.
 *
 * The family was not missing from the wire: `farmBuildingTargets` carries a `built` row for every standing building, and
 * `farmBuildingTargetsOmitted` says how many the Mod's cap left out. What the line did with that row was print its
 * LEFT-TOP CORNER - `温室 (25,10)` - eight tiles from her, which is why a radius on the origin would have dropped the
 * building she was standing against while keeping a coop across the farm.
 *
 * So the assertions below are the two halves the owner asked for: the footprint she is near prints with its bounds and
 * its door, and the same farm seen from a field corner prints no building at all. The refusal on the last case is the
 * property this test exists for - a building row that prints as a bare tile hides the only fact that answers "is this
 * tile a porch" - and it names the row it refused.
 *
 * THE DOOR AND THE PORCH ARE THE ROW'S OWN FACTS NOW (`humanDoor`, `ownTiles`). They used to be a JOIN - a `doorTargets`
 * row standing inside a footprint was read as that building's entrance - and the join printed `没有门` for the grammar of
 * the ruined greenhouse whose doorway she was standing beside, because no `doorTargets` row fell inside it. The wire
 * answers both questions now, and this test holds the line to printing them.
 */
test("a_building_she_stands_against_prints_its_footprint_and_one_across_the_farm_does_not", () => {
  const greenhouse = {
    targetId: "built_greenhouse",
    kind: "built",
    location: "Farm",
    x: 25,
    y: 10,
    buildingType: "Greenhouse",
    displayName: "温室",
    buildCost: 0,
    buildDays: 0,
    buildingId: "1",
    daysOfConstructionLeft: 0,
    w: 7,
    h: 6,
    // The engine's own answers for the standard Farm's greenhouse: `Data/Buildings` declares `HumanDoor 3,5`, and its
    // own tile data calls `27..29 x 16..17` stone - the rows that read as `Diggable` farm soil to a producer asking the map.
    humanDoor: { x: 28, y: 15 },
    ownTiles: [
      { x: 27, y: 16 },
      { x: 28, y: 16 },
      { x: 29, y: 16 },
      { x: 27, y: 17 },
      { x: 28, y: 17 },
      { x: 29, y: 17 },
    ],
  };
  const barn = {
    targetId: "built_barn",
    kind: "built",
    location: "Farm",
    x: 67,
    y: 18,
    buildingType: "Barn",
    displayName: "谷仓",
    buildCost: 0,
    buildDays: 0,
    buildingId: "2",
    daysOfConstructionLeft: 0,
    w: 7,
    h: 4,
    humanDoor: { x: 70, y: 21 },
  };
  const site = {
    targetId: "site_coop_0123456789abcdef",
    kind: "build_site",
    location: "Farm",
    x: 33,
    y: 14,
    buildingType: "Coop",
    displayName: "鸡舍",
    buildCost: 4000,
    buildDays: 3,
    buildingId: "none",
    daysOfConstructionLeft: -1,
    w: 6,
    h: 3,
  };
  /** A building whose own `Data/Buildings` entry declares no human door: a silo is touched from the ring around it. */
  const silo = {
    targetId: "built_silo",
    kind: "built",
    location: "Farm",
    x: 28,
    y: 22,
    buildingType: "Silo",
    displayName: "筒仓",
    buildCost: 100,
    buildDays: 0,
    buildingId: "3",
    daysOfConstructionLeft: 0,
    w: 3,
    h: 3,
  };
  const lineOf = (snapshot: Record<string, unknown>): string =>
    nearbyTargetFamilies(snapshot as unknown as Snapshot).find((entry) => entry.family === "farmBuildingTargets")
      ?.rendered ?? "";

  // (30,18): the footprint reaches to y=15, so the greenhouse is three tiles from her and the barn twenty-nine.
  const here = lineOf({
    tile: { x: 30, y: 18 },
    discoveryRadius: 6,
    farmBuildingTargets: [greenhouse, barn, site],
  });
  assert.ok(
    here.includes("温室 (25,10 到 31,15)"),
    `the building she is standing against must print the space it takes, not its corner: ${JSON.stringify(here)}`,
  );
  assert.equal(
    here.includes("谷仓"),
    false,
    `a building past the Mod's own six-tile envelope is a place she cannot see from here: ${JSON.stringify(here)}`,
  );
  assert.match(here, /（另有 1 处在 6 格外没列）/u, `the line says how many it cut: ${JSON.stringify(here)}`);
  // THE SITE IS NOT A BARN: `build_site` is a free footprint the named type could go on (`protocol.ts:1333`), so it
  // prints the word for what it is instead of reading as a structure that is already standing there.
  assert.ok(
    here.includes("鸡舍 (空地 33,14 到 38,16)"),
    `a commission site must not read as a building that exists: ${JSON.stringify(here)}`,
  );
  // THE DOOR AND THE PORCH, ON THE ROW, WITHOUT SPENDING AN OBSERVE. `round98`: she stood beside the greenhouse's
  // doorway and the line said `没有门`, and nothing on it said the rows under her feet were the building's own - so a
  // cauliflower went into the stone step. The extent prints as the `到` region `footprintSuffix` already uses, which is
  // the shape a reader can compare against the tile she stands on.
  assert.ok(
    here.includes("温室 (25,10 到 31,15) 门 (28,15) 脚前石阶 27,16 到 29,17"),
    `a building's own door and its own rows must be printed beside its footprint: ${JSON.stringify(here)}`,
  );
  // THE DOOR IS THE ROW'S OWN FACT, NOT A JOIN: the barn carries `humanDoor` and prints it, whatever `doorTargets` says.
  const withBarn = lineOf({ tile: { x: 68, y: 20 }, discoveryRadius: 6, farmBuildingTargets: [barn] });
  assert.ok(
    withBarn.includes("谷仓 (67,18 到 73,21) 门 (70,21)"),
    `a building's own door must be printed beside its footprint: ${JSON.stringify(withBarn)}`,
  );
  // ABSENT IS "THE MOD ANSWERED NO DOOR", and a structure whose door could not be read says so rather than staying
  // silent - the zero-means-three-things rule, kept at the row. The engine answers its own origin corner for a type that
  // declares no door (`humanDoor` is a `NetPoint` starting at `0,0`), and `Building.isActionableTile` acts on exactly that
  // tile (Building.cs:1088), so this branch is for the member the Mod did not send - not for a building type the engine
  // has no door for.
  const noDoor = lineOf({ tile: { x: 29, y: 24 }, discoveryRadius: 6, farmBuildingTargets: [silo] });
  assert.ok(
    noDoor.includes("筒仓 (28,22 到 30,24) 没有门"),
    `a building with no door must say so on its own row: ${JSON.stringify(noDoor)}`,
  );
  // THE MOD'S OWN CAP ON THE PORCH, SAID BESIDE IT: a list bounded at eight that drops rows without counting them would
  // read as a structure whose porch is exactly those tiles.
  const longPorch = lineOf({
    tile: { x: 29, y: 24 },
    farmBuildingTargets: [
      {
        ...silo,
        ownTiles: [
          { x: 27, y: 25 },
          { x: 28, y: 25 },
        ],
        ownTilesOmitted: 2,
      },
    ],
  });
  assert.ok(
    longPorch.includes("脚前石阶 27,25 到 28,25（另有 2 格没列）"),
    `the porch's own cap must be stated on the line: ${JSON.stringify(longPorch)}`,
  );

  // (45,34): the field corner. Nothing of this farm is within the envelope, so no building prints - and the line still
  // says which absence this is rather than staying silent about a family that published three rows.
  const far = lineOf({
    tile: { x: 45, y: 34 },
    discoveryRadius: 6,
    farmBuildingTargets: [greenhouse, barn, site],
  });
  for (const name of ["温室", "谷仓", "鸡舍"])
    assert.equal(
      far.includes(name),
      false,
      `a field tile twenty tiles from any building must print no building: ${JSON.stringify(far)}`,
    );
  assert.match(far, /都不在 6 格内/u, `the far line names the envelope that emptied it: ${JSON.stringify(far)}`);

  // THE MOD'S OWN CAP, SAID BESIDE THE ROWS IT COUNTS: sixteen is the family's whole budget, so a farm at the cap would
  // otherwise read as a farm with exactly sixteen buildings.
  const capped = lineOf({
    tile: { x: 30, y: 18 },
    farmBuildingTargets: [greenhouse],
    farmBuildingTargetsOmitted: 4,
  });
  assert.match(
    capped,
    /（Mod 那边还有 4 处没发出来）/u,
    `a bounded building list states the rows that never arrived: ${JSON.stringify(capped)}`,
  );
});

// THE HONEST ZERO NEEDS A NEXT STEP. paired-verify-51 asked 42..61 x 17..19 from (45,9) with kinds and was told
// `59 格未覆盖` - true, and useless without the surface's own way to answer those tiles: the same rectangle
// without `kinds` is read per tile by the Mod.
test("an uncovered selection names the way to cover it", () => {
  const snapshot = {
    revision: 9,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 45, y: 9 },
    soilTiles: [{ x: 45, y: 10, tillable: true }],
    minecartTargets: [{ targetId: "cart", x: 60, y: 19 }],
  } as unknown as Snapshot;
  const answer = selectObservedRows(
    snapshot,
    { predicates: [{ x: { from: 42, to: 61 }, y: { from: 17, to: 19 }, kinds: ["soilTiles"] }], tiles: [] },
    24,
  );
  assert.equal(answer.tiles.unreadable, 60);
  assert.match(answer.text, /未覆盖的格这次没有看过，不等于空/u, `it must not read as absence: ${answer.text}`);
  assert.match(answer.text, /去掉 kinds/u, `it must name the step that would answer them: ${answer.text}`);
});

test("rectangle summary distinguishes concrete ground surface and soil exceptions without derived caps", () => {
  const baseTile = (x: number, y: number, tillable: boolean, hoed = false, surface = "soil") => ({
    x,
    y,
    occupant: "none",
    occupantKind: "none",
    tillable,
    hoed,
    watered: false,
    crop: null,
    passable: true,
    surface,
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
  });
  const result = {
    status: "answered",
    detail: null,
    x: 47,
    y: 7,
    w: 3,
    h: 1,
    location: "Farm",
    revision: 82,
    areaLimit: 1024,
    rows: [
      baseTile(47, 7, true, false, "soil"),
      baseTile(48, 7, false, false, "grass"),
      baseTile(49, 7, false, true, "soil"),
    ],
    omitted: 0,
  } as unknown as TileAreaResult;
  const answer = selectTileAreaRows(
    result,
    { predicates: [{ x: { from: 47, to: 49 }, y: { from: 7, to: 7 } }], tiles: [] },
    64,
    { x: 48, y: 9 },
  );
  // THE SHAPE IS THE READING: three tiles are one row of characters, and the two ground classes are named once each.
  assert.match(answer.text, /^7: \.  \S+  o$/mu, `one row, three tiles: ${answer.text}`);
  assert.match(answer.text, /图例：[^\n]*\. 土地\(可锄\)/u, `bare soil is the legend's own class: ${answer.text}`);
  // THE EXCEPTION IS THE ONE TILE THAT KEEPS A LINE: grass was never tillable, and that fact is not a symbol.
  assert.match(answer.text, /草地 1 格：\(48,7\) 不可锄/u);
  // AND A HOMOGENEOUS CLASS IS NOT REPEATED PER COORDINATE: the tilled tile is the grid's `o`.
  assert.equal(answer.text.includes("(49,7)"), false, `a tilled tile is not a line: ${answer.text}`);
  assert.equal(
    answer.text.includes("最多可耕"),
    false,
    "rectangle answer reports raw facts without derived cap guesses",
  );
  assertReportsWithoutInstructing(answer.text, "sparse raw tile summary");
});

test("selectObservedRows explains map-wide non-fishability when waterTargets is empty and fishingAdmitsHere is false", () => {
  const snapshot = {
    schema: "gamebuddy-bridge/v1",
    revision: 91,
    location: "Farm",
    tile: { x: 70, y: 27 },
    discoveryRadius: 6,
    stamina: 200,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: ["fish_here"],
    catalogRevision: 1,
    enabledActionIds: ["fish_here"],
    presentationLocale: "zh-CN",
    timeOfDay: 1100,
    dayOfMonth: 5,
    seasonIndex: 0,
    year: 1,
    waterTargets: [],
    fishingAdmitsHere: false,
  } as unknown as Snapshot;
  const answer = selectObservedRows(snapshot, { predicates: [{ kinds: ["waterTargets"] }], tiles: [] }, 6);
  assert.match(answer.text, /当前地图不允许钓鱼（fishingAdmitsHere=false）/u);
  assertReportsWithoutInstructing(answer.text, "waterTargets disallowed selection");
});

/**
 * Every state word the merged rows added, pinned as the TEXT a reader gets.
 *
 * <p>
 * The gate that measures rendering (`gates/stardew/check-stardew-row-rendering.mjs`) proves each published field is NAMED
 * by its renderer, which is how thirteen fields were found unread. It cannot prove the word is right, reachable, or the
 * one a reader needs: `Tree.health` was named the moment the reachability question was asked, and a row that printed
 * 「剩10斧」 on an undamaged tree would have satisfied it. These cases are the other half - the row, the state, and the
 * exact line - so a branch that stops printing, or prints the wrong phase, fails here by name.
 * </p>
 */
test("a_row_states_the_state_its_producer_carries: the merged rows print each phase they can be in", () => {
  const render = (families: Record<string, unknown>): string => {
    const line = nearbyTargetFamilies({ tile: { x: 10, y: 10 }, ...families } as unknown as Snapshot);
    return line.map((entry) => `${entry.family}:${entry.rendered}`).join("\n");
  };
  const tree = (fields: Record<string, unknown>): Record<string, unknown> => ({
    targetId: "tree_10_10",
    location: "Farm",
    x: 10,
    y: 10,
    treeType: "Oak",
    growthStage: 5,
    health: 10,
    stump: false,
    moss: false,
    tapped: false,
    hasSeed: false,
    shakenToday: false,
    ...fields,
  });

  // ONE ROW, EVERY PHASE. Stumps, saplings, mossy and shakeable trees were four families, so the row said which one it was by
  // being in one of them; merged, these are the readings that keep each phase visible.
  assert.match(render({ treeChopSourceTargets: [tree({ growthStage: 2 })] }), /树 \(10,10\) Oak · 树苗/u);
  assert.match(render({ treeChopSourceTargets: [tree({ health: 3 })] }), /树 \(10,10\) Oak · 剩3斧/u);
  assert.match(
    render({ treeChopSourceTargets: [tree({})] }),
    /树 \(10,10\) Oak$/u,
    "an undamaged mature tree prints no durability: ten of ten is not a state that asks for a swing",
  );
  assert.match(render({ treeChopSourceTargets: [tree({ hasSeed: true })] }), /可摇种子/u);
  assert.match(
    render({ treeChopSourceTargets: [tree({ hasSeed: true, shakenToday: true })] }),
    /种子已摇/u,
    "a seed that has already been shaken is told apart from one still worth shaking",
  );
  assert.match(render({ treeChopSourceTargets: [tree({ soaked: true, stump: true })] }), /树墩[^\n]*可斧清/u);
  assert.match(render({ treeChopSourceTargets: [tree({ tapped: true })] }), /已挂树液器/u);

  // THE SITE AND THE TILE. Ground the Hoe still admits and a tilled tile with nothing on it were the same words.
  assert.match(render({ soilTiles: [{ x: 10, y: 10 }] }), /soilTiles:可锄的地 \(10,10\)/u);
  assert.match(
    render({
      hoeDirtTargets: [{ targetId: "hoe_10_10", location: "Farm", x: 10, y: 10, watered: false, crop: false }],
    }),
    /hoeDirtTargets:地块 \(10,10\) 已锄/u,
    "an empty tilled tile says the Hoe was here, which is what separates it from untouched ground",
  );

  // THE ROWS THAT GAINED THEIR FIRST STATE WORD. Each of these families published a fact the line never printed.
  assert.match(
    render({
      grassTargets: [
        { targetId: "grass_10_10", location: "Farm", x: 10, y: 10, grassType: "Blue Grass", numberOfWeeds: 3 },
      ],
    }),
    /草丛 \(10,10\) Blue Grass · ×3/u,
  );
  assert.match(
    render({
      debrisTargets: [
        {
          targetId: "debris_10_10",
          slot: 0,
          x: 10,
          y: 10,
          parentSheetIndex: 600,
          toolKind: "pickaxe",
          requiredUpgradeLevel: 0,
          health: 2,
          w: 2,
          h: 2,
        },
      ],
    }),
    /杂草碎石 \(10,10 到 11,11\) 剩2下/u,
  );
  assert.match(
    render({
      worldObjectTargets: [
        {
          targetId: "furniture_10_10",
          kind: "furniture",
          location: "Farm",
          x: 10,
          y: 10,
          slot: 0,
          qualifiedItemId: "(F)1",
          displayName: "Oak Chair",
          rotation: 1,
          rotations: 4,
          w: 1,
          h: 1,
        },
      ],
    }),
    /可交互的物件 Oak Chair \(10,10\) 朝1/u,
  );
  // A TILE THE HELD ITEM COULD GO ON IS NOT THE ITEM. Measured 2026-12-04 (`multiplayer-loop-dd3a784b`, day 4): three
  // `placement_candidate` rows for the furnace she had just crafted printed as `熔炉 (2,10)` and she believed three
  // furnaces were standing by the stove, so she never placed one and every `machine_load` on those tiles was refused.
  assert.match(
    render({
      worldObjectTargets: [
        {
          targetId: "placement_2_10",
          kind: "placement_candidate",
          location: "FarmHouse",
          x: 2,
          y: 10,
          slot: 3,
          qualifiedItemId: "(BC)13",
          displayName: "Furnace",
        },
      ],
    }),
    /可交互的物件 Furnace \(2,10\) 空位·可放Furnace/u,
  );
  // THE KINDS THAT ARE A PLACE stay sparse: a thing standing there says nothing extra.
  assert.match(
    render({
      worldObjectTargets: [
        {
          targetId: "pedestal_4_10",
          kind: "empty_pedestal",
          location: "FarmHouse",
          x: 4,
          y: 10,
          slot: 0,
          qualifiedItemId: "(F)1305",
          displayName: "Stone Pedestal",
        },
      ],
    }),
    /可交互的物件 Stone Pedestal \(4,10\) 空基座·可放/u,
  );
  assert.match(
    render({
      itemTargets: [
        {
          displayName: "Daffodil",
          targetId: "forage_10_10",
          x: 10,
          y: 10,
          kind: "forage",
          qualifiedItemId: "(O)18",
          stack: 2,
        },
      ],
    }),
    /可捡的东西 Daffodil \(野物 10,10\) ×2/u,
  );
  // ONE FAMILY, TWO DIRECTIONS, AND THE LINE HAS TO SAY WHICH. MEASURED round f4c1fc76 (2026-12-08): a floor published its
  // way out and its way down under one family with nothing between them, the companion pressed the exit ladder with
  // `use_mine_ladder`, and `deepestMineAtLeast: 2` was unreachable - 293 `mineLevel` readings, every one `1`.
  const mineFloor = render({
    mineEntranceTargets: [
      { targetId: "mine_entrance_0000000000000010", x: 10, y: 3, kind: "exit" },
      { targetId: "mine_entrance_0000000000000008", x: 8, y: 9, kind: "descent" },
    ],
  });
  assert.match(mineFloor, /出矿梯→use_mine_ladder 10,3/u, "the way out names the action that owns it");
  assert.match(mineFloor, /下层梯→enter_mine 8,9/u, "the way down names the action that owns it");
  assert.match(
    render({
      petTargets: [
        {
          targetId: "animal_10_10",
          x: 10,
          y: 10,
          kind: "farm_animal",
          type: "Cow",
          friendship: 200,
          pettedToday: false,
          stationary: true,
          wasAutoPet: false,
        },
      ],
    }),
    /\(牲畜 10,10\) Cow · 友谊200/u,
    "friendship is the number that decides whether petting the animal is worth the walk",
  );
  // THE DAY'S PET, IN WORDS, on the two markers the row carries: the family publishes every creature in the window, so
  // `摸过了` is what stops a second walk to the same animal, and `自动摸过` says the auto-petter already paid the day (a
  // manual pet still lands, for less). Neither prints on an animal nobody petted today. The kind word beside the tile is
  // what tells the caller which native seam answers the row.
  assert.match(
    render({
      petTargets: [
        {
          targetId: "animal_10_10",
          x: 10,
          y: 10,
          kind: "farm_animal",
          type: "Cow",
          friendship: 215,
          pettedToday: true,
          stationary: true,
          wasAutoPet: false,
        },
      ],
    }),
    /\(牲畜 10,10\) Cow · 摸过了 · 友谊215/u,
  );
  assert.match(
    render({
      petTargets: [
        {
          targetId: "animal_10_10",
          x: 10,
          y: 10,
          kind: "farm_animal",
          type: "Cow",
          friendship: 207,
          pettedToday: false,
          stationary: true,
          wasAutoPet: true,
        },
      ],
    }),
    /\(牲畜 10,10\) Cow · 自动摸过 · 友谊207/u,
  );
  // The household pet half of the same family: its own kind word, and a species the caller can read without knowing
  // which of the two engine collections it came from.
  assert.match(
    render({
      petTargets: [
        {
          targetId: "pet_10_10",
          x: 10,
          y: 10,
          kind: "pet",
          type: "Dog",
          friendship: 40,
          pettedToday: false,
          stationary: true,
        },
      ],
    }),
    /\(宠物 10,10\) Dog · 友谊40/u,
  );
});

/**
 * THE BODY LINE NAMES A POSITION, NEVER THE PROGRAM HANDLE.
 *
 * <p>
 * MEASURED `multiplayer-loop-e5a70509` (round 34): `gates/product/check-agent-input-hygiene.mjs --run` found ten separate lines
 * she read carrying `plan_31_4dba51ca84e90872` - the programme's own content-addressed handle. Nothing she can call takes it: the
 * takeover question is a boolean and no tool argument names a programme, so the handle was a machine token with no next step
 * attached, printed beside the two facts that do answer something (her description of the work, and the steps left).
 * </p>
 *
 * red-proof: before this unit the badge printed `program.programId`, so the first assertion below fails with the handle in the
 * line - which is exactly the text the gate quoted.
 */
test("the body line names a position, never the program handle", () => {
  const line = formatBodyState({ actionable: true, actorDispositionKind: "idle" }, true, {
    programmes: [
      {
        programId: "plan_31_4dba51ca84e90872",
        priority: "background",
        elapsedMs: 19_000,
        intent: "清门口3x20长地杂物",
        trunkSummary: "cut_weeds×5 -> cut_grass×3",
        remaining: 15,
        total: 22,
        settled: 7,
        readAgeMs: 400,
        nodes: [],
        omitted: 0,
        unsettledTiles: [],
      },
      {
        programId: "plan_83_d5724e83915f770e",
        priority: "foreground",
        elapsedMs: 0,
        intent: "给新种下的作物浇水",
        trunkSummary: "water_crop×24",
        remaining: 24,
        total: 24,
        settled: 0,
        readAgeMs: 400,
        nodes: [],
        omitted: 0,
        unsettledTiles: [],
      },
    ],
    omittedProgrammes: 0,
  });

  assert.doesNotMatch(line, /plan_\d+_/u, "a programme handle must not reach the line she reads");
  assert.match(line, /程序#1/u, "the primary programme is named by its position");
  assert.match(line, /程序#2/u, "a second programme is distinguishable from the first");
  assert.match(line, /清门口3x20长地杂物/u, "her own description of the work still travels");
  assert.match(line, /15\/22/u, "and so does the step count that says how much is left");
});

test("nearbyTargetFamilies surfaces placed_furniture seats ahead of farm weeds and stones in worldObjectTargets", () => {
  const families = nearbyTargetFamilies({
    tile: { x: 45, y: 9 },
    location: "Farm",
    worldObjectTargets: [
      {
        targetId: "weed_1",
        kind: "non_removable_object",
        location: "Farm",
        x: 45,
        y: 8,
        slot: -1,
        displayName: "杂草",
        w: 1,
        h: 1,
      },
      {
        targetId: "weed_2",
        kind: "non_removable_object",
        location: "Farm",
        x: 46,
        y: 8,
        slot: -1,
        displayName: "杂草",
        w: 1,
        h: 1,
      },
      {
        targetId: "rock_1",
        kind: "removable_object",
        location: "Farm",
        x: 46,
        y: 9,
        slot: 2,
        displayName: "Diamond Stone",
        w: 1,
        h: 1,
      },
      {
        targetId: "rock_2",
        kind: "removable_object",
        location: "Farm",
        x: 46,
        y: 10,
        slot: 2,
        displayName: "Diamond Stone",
        w: 1,
        h: 1,
      },
      {
        targetId: "rock_3",
        kind: "removable_object",
        location: "Farm",
        x: 43,
        y: 8,
        slot: 2,
        displayName: "石头",
        w: 1,
        h: 1,
      },
      {
        targetId: "rock_4",
        kind: "removable_object",
        location: "Farm",
        x: 43,
        y: 10,
        slot: 2,
        displayName: "石头",
        w: 1,
        h: 1,
      },
      {
        targetId: "chair_1",
        kind: "placed_furniture",
        location: "Farm",
        x: 50,
        y: 11,
        slot: -1,
        qualifiedItemId: "(F)0",
        displayName: "橡木椅子",
        rotation: 0,
        rotations: 4,
        w: 1,
        h: 1,
      },
    ],
  } as unknown as Snapshot);
  const rendered = families.find((entry) => entry.family === "worldObjectTargets")?.rendered ?? "";
  assert.match(rendered, /可交互的物件.*橡木椅子 \(50,11\)/u);
});

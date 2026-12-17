/**
 * The one declarative scenario shape consumed by Stage A-E of the Stardew headless action runner.
 *
 * A generator writes JSON in this shape; the runner validates it here and forwards it unchanged to the worker,
 * which applies the named fixture template and the bounded arrange overrides. No field may carry test code.
 */

export const SCENARIO_SCHEMA_VERSION = 1;
export const DETERMINISTIC_FRAME_MS = 16;

const TOP_LEVEL_KEYS = new Set([
  "version",
  "scenarioId",
  "fixtureTemplate",
  "arrangeOverrides",
  "seed",
  "tickClock",
  "actorSchedule",
  "actionSteps",
  "interruptSchedule",
  "expectedInvariants",
]);

const FIXTURE_TEMPLATES = new Set(["farm_bare", "farm_content"]);

const ARRANGE_OVERRIDE_KEYS = new Set([
  "actor",
  "clock",
  "packItems",
  "packTools",
  "diggableTiles",
  "waterTiles",
  "walls",
  "objects",
  "menu",
  "overnightMenus",
  "interruptions",
]);

const MENU_KINDS = new Set(["item_list_event", "dialogue", "level_up", "shop"]);

const INVARIANT_KINDS = new Set(["receipt_terminal", "tile_feature"]);
const TILE_INVARIANT_FEATURES = new Set(["soil_target_present", "soil_target_absent"]);

const OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/u;

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isTile(value) {
  return isRecord(value) && isInteger(value.x) && isInteger(value.y) && value.x >= 0 && value.y >= 0;
}

function validateOverride(name, value, errors) {
  if (!ARRANGE_OVERRIDE_KEYS.has(name)) {
    errors.push(`arrange_overrides_unknown_key:${name}`);
    return;
  }
  const requireArray = () => {
    if (!Array.isArray(value)) errors.push(`arrange_override_not_array:${name}`);
  };
  const requireTiles = () => {
    requireArray();
    if (!Array.isArray(value)) return;
    value.forEach((tile, index) => {
      if (!isTile(tile)) errors.push(`arrange_override_tile_invalid:${name}[${String(index)}]`);
    });
  };
  switch (name) {
    case "actor":
      if (!isTile(value)) errors.push("arrange_override_tile_invalid:actor");
      return;
    case "clock": {
      if (!isRecord(value)) {
        errors.push("arrange_override_clock_invalid");
        return;
      }
      for (const key of Object.keys(value)) {
        if (!["timeOfDay", "dayOfMonth", "seasonIndex", "year"].includes(key) || !isInteger(value[key])) {
          errors.push(`arrange_override_clock_invalid:${key}`);
        }
      }
      if (value.seasonIndex !== undefined && (value.seasonIndex < 0 || value.seasonIndex > 3))
        errors.push("arrange_override_clock_invalid:seasonIndex");
      return;
    }
    case "packItems":
      requireArray();
      if (!Array.isArray(value)) return;
      value.forEach((entry, index) => {
        if (
          !isRecord(entry) ||
          !isInteger(entry.slot) ||
          entry.slot < 0 ||
          entry.slot >= 36 ||
          typeof entry.qualifiedItemId !== "string" ||
          entry.qualifiedItemId.length === 0 ||
          !isInteger(entry.stack) ||
          entry.stack < 1
        )
          errors.push(`arrange_override_pack_item_invalid:[${String(index)}]`);
      });
      return;
    case "packTools":
      requireArray();
      if (!Array.isArray(value)) return;
      value.forEach((entry, index) => {
        if (
          !isRecord(entry) ||
          !isInteger(entry.slot) ||
          entry.slot < 0 ||
          entry.slot >= 36 ||
          typeof entry.kind !== "string" ||
          entry.kind.length === 0 ||
          typeof entry.qualifiedItemId !== "string" ||
          entry.qualifiedItemId.length === 0
        )
          errors.push(`arrange_override_pack_tool_invalid:[${String(index)}]`);
      });
      return;
    case "diggableTiles":
    case "waterTiles":
    case "walls":
      requireTiles();
      return;
    case "objects":
      requireArray();
      if (!Array.isArray(value)) return;
      value.forEach((entry, index) => {
        if (!isRecord(entry) || !isTile(entry) || typeof entry.kind !== "string" || entry.kind.length === 0)
          errors.push(`arrange_override_object_invalid:[${String(index)}]`);
      });
      return;
    case "menu":
      validateMenu(value, "menu", errors);
      return;
    case "overnightMenus":
      requireArray();
      if (!Array.isArray(value)) return;
      value.forEach((entry, index) => validateMenu(entry, `overnightMenus[${String(index)}]`, errors));
      return;
    case "interruptions":
      requireArray();
      if (!Array.isArray(value)) return;
      value.forEach((entry, index) => {
        const path = `interruptions[${String(index)}]`;
        if (
          !isRecord(entry) ||
          !isInteger(entry.seed) ||
          !isInteger(entry.minFrame) ||
          !isInteger(entry.maxFrame) ||
          entry.minFrame < 1 ||
          entry.maxFrame < entry.minFrame
        ) {
          errors.push(`arrange_override_interruption_invalid:${path}`);
          return;
        }
        validateMenu(entry.menu, `${path}.menu`, errors);
      });
      return;
    default:
      return;
  }
}

function validateMenu(menu, path, errors) {
  if (!isRecord(menu) || !MENU_KINDS.has(menu.kind)) {
    errors.push(`arrange_override_menu_invalid:${path}`);
    return;
  }
  if (menu.kind === "dialogue") {
    for (const key of Object.keys(menu)) {
      if (!["kind", "text", "question"].includes(key)) errors.push(`arrange_override_menu_unknown_key:${path}:${key}`);
    }
    if (menu.text !== undefined && typeof menu.text !== "string") errors.push(`arrange_override_menu_invalid:${path}`);
    if (
      menu.question !== undefined &&
      (!Array.isArray(menu.question) ||
        menu.question.length === 0 ||
        menu.question.some((entry) => typeof entry !== "string" || entry.length === 0))
    )
      errors.push(`arrange_override_menu_invalid:${path}`);
    return;
  }
  if (menu.kind === "level_up") {
    for (const key of Object.keys(menu)) {
      if (!["kind", "skill", "level", "professionChooser", "pending"].includes(key))
        errors.push(`arrange_override_menu_unknown_key:${path}:${key}`);
    }
    if (!isInteger(menu.skill) || !isInteger(menu.level) || menu.level < 1 || menu.level > 10)
      errors.push(`arrange_override_menu_invalid:${path}`);
    for (const key of ["professionChooser", "pending"]) {
      if (menu[key] !== undefined && typeof menu[key] !== "boolean")
        errors.push(`arrange_override_menu_invalid:${path}`);
    }
    return;
  }
  for (const key of Object.keys(menu)) {
    if (key !== "kind") errors.push(`arrange_override_menu_unknown_key:${path}:${key}`);
  }
}

function validateActionStep(step, index, errors) {
  if (!isRecord(step)) {
    errors.push(`action_step_invalid:[${String(index)}]`);
    return;
  }
  for (const key of Object.keys(step)) {
    if (!["id", "actionId", "intent", "script", "args"].includes(key))
      errors.push(`action_step_unknown_key:[${String(index)}]:${key}`);
  }
  for (const key of ["id", "actionId", "intent", "script"]) {
    if (typeof step[key] !== "string" || step[key].length === 0)
      errors.push(`action_step_missing_string:[${String(index)}]:${key}`);
  }
  if (typeof step.id === "string" && !OPAQUE_ID.test(step.id)) errors.push(`action_step_id_invalid:[${String(index)}]`);
  if (typeof step.script === "string" && step.script.length > 8192)
    errors.push(`action_step_script_too_long:[${String(index)}]`);
}

function validateInvariant(invariant, index, errors) {
  if (!isRecord(invariant) || typeof invariant.kind !== "string" || !INVARIANT_KINDS.has(invariant.kind)) {
    errors.push(`expected_invariant_invalid:[${String(index)}]`);
    return;
  }
  if (invariant.kind === "receipt_terminal") {
    if (
      typeof invariant.stepId !== "string" ||
      !["succeeded", "failed", "rejected", "cancelled", "uncertain", "blocked", "expired"].includes(invariant.state) ||
      typeof invariant.reasonCode !== "string" ||
      invariant.reasonCode.length === 0
    )
      errors.push(`expected_invariant_receipt_terminal_invalid:[${String(index)}]`);
    return;
  }
  if (invariant.kind === "tile_feature") {
    if (!isTile(invariant) || !TILE_INVARIANT_FEATURES.has(invariant.feature))
      errors.push(`expected_invariant_tile_feature_invalid:[${String(index)}]`);
  }
}

/** Returns `{ ok, errors }` over the single scenario representation; never mutates the input. */
export function validateScenario(scenario) {
  const errors = [];
  if (!isRecord(scenario)) return { ok: false, errors: ["scenario_not_object"] };
  for (const key of Object.keys(scenario)) {
    if (!TOP_LEVEL_KEYS.has(key)) errors.push(`scenario_unknown_key:${key}`);
  }
  if (scenario.version !== SCENARIO_SCHEMA_VERSION)
    errors.push(`scenario_version_unsupported:${String(scenario.version)}`);
  if (typeof scenario.scenarioId !== "string" || !OPAQUE_ID.test(scenario.scenarioId))
    errors.push("scenario_id_invalid");
  if (!FIXTURE_TEMPLATES.has(scenario.fixtureTemplate))
    errors.push(`scenario_fixture_template_unknown:${String(scenario.fixtureTemplate)}`);
  if (!isInteger(scenario.seed)) errors.push("scenario_seed_invalid");
  const tickClock = scenario.tickClock;
  if (!isRecord(tickClock) || tickClock.frameMs !== DETERMINISTIC_FRAME_MS)
    errors.push("scenario_tickClock_not_deterministic");
  for (const key of Object.keys(tickClock ?? {})) {
    if (key !== "frameMs") errors.push(`scenario_tickClock_unknown_key:${key}`);
  }
  if (scenario.arrangeOverrides !== undefined) {
    if (!isRecord(scenario.arrangeOverrides)) errors.push("scenario_arrangeOverrides_not_object");
    else {
      for (const [key, value] of Object.entries(scenario.arrangeOverrides)) validateOverride(key, value, errors);
    }
  }
  for (const key of ["actorSchedule", "interruptSchedule"]) {
    if (scenario[key] !== undefined && !Array.isArray(scenario[key])) errors.push(`scenario_${key}_not_array`);
  }
  if (scenario.actionSteps !== undefined) {
    if (!Array.isArray(scenario.actionSteps)) errors.push("scenario_actionSteps_not_array");
    else scenario.actionSteps.forEach((step, index) => validateActionStep(step, index, errors));
  }
  if (scenario.expectedInvariants !== undefined) {
    if (!Array.isArray(scenario.expectedInvariants)) errors.push("scenario_expectedInvariants_not_array");
    else scenario.expectedInvariants.forEach((invariant, index) => validateInvariant(invariant, index, errors));
  }
  return { ok: errors.length === 0, errors };
}

export function assertValidScenario(scenario) {
  const verdict = validateScenario(scenario);
  if (!verdict.ok) throw new Error(`scenario_invalid:${verdict.errors.join(",")}`);
  return scenario;
}

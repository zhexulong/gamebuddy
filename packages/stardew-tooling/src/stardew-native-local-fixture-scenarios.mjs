/**
 * The scenario-override authorities: which scenarios the Mod arms, and which contract actions each fixture world arms.
 *
 * The armed list is read from `ModConfig.cs` rather than copied here; the action arming comes from the fixture
 * library's own selectors, so an override cannot name a world the Mod refuses or a world that does not arm the
 * contract's action.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureActions, fixtureScenario } from "./stardew-native-local-player-fixture.mjs";

const MOD_CONFIG_PATH = resolve(
  fileURLToPath(new URL("../../..", import.meta.url)),
  "integrations",
  "stardew",
  "ModConfig.cs",
);

/** One declared `string[] NAME = new[] { ... }` literal list, or `null` when the declaration is absent. */
function declaredStringArray(source, name) {
  const declaration = new RegExp(`string\\[\\]\\s+${name}\\s*=\\s*new(?:\\s+string)?\\s*\\[\\s*\\]`, "u").exec(
    source,
  );
  if (declaration === null) return null;
  const open = source.indexOf("{", declaration.index + declaration[0].length);
  const close = source.indexOf("}", open + 1);
  if (open < 0 || close < 0) return null;
  return [...source.slice(open + 1, close).matchAll(/"([^"]*)"/gu)].map((match) => match[1]);
}

let defaultNativeLocalFixtureScenarios = null;

/** The Mod's `NativeLocalFixtureScenarios` declaration: the armed universe an override may name. */
export function readNativeLocalFixtureScenarios({ modConfigPath = null } = {}) {
  if (modConfigPath === null && defaultNativeLocalFixtureScenarios !== null)
    return defaultNativeLocalFixtureScenarios;
  const source = readFileSync(modConfigPath ?? MOD_CONFIG_PATH, "utf8").replace(/\/\/[^\n]*/gu, "");
  const scenarios = declaredStringArray(source, "NativeLocalFixtureScenarios");
  if (scenarios === null || scenarios.length === 0)
    throw new Error("native_local_fixture_scenarios_missing");
  const frozen = Object.freeze(scenarios);
  if (modConfigPath === null) defaultNativeLocalFixtureScenarios = frozen;
  return frozen;
}

export function isKnownNativeLocalFixtureScenario(scenario) {
  return typeof scenario === "string" && readNativeLocalFixtureScenarios().includes(scenario);
}

let fixtureScenarioActionArms = null;

/** Every scenario the selectors can arm, mapped to the actions its fixture action sets include. */
function scenarioActionArms() {
  if (fixtureScenarioActionArms !== null) return fixtureScenarioActionArms;
  const arms = new Map();
  // source-invariant: fixtureActions declares each selector key as an `action === "<key>"` branch.
  // source-expiry: replace with the selector table when the if-chain becomes data.
  for (const match of fixtureActions.toString().matchAll(/action === "([a-z0-9_]+)"/gu)) {
    const key = match[1];
    let actions;
    try {
      actions = fixtureActions(key);
    } catch {
      continue;
    }
    const scenario = fixtureScenario(actions, key);
    let armed = arms.get(scenario);
    if (armed === undefined) arms.set(scenario, (armed = new Set()));
    for (const action of actions) armed.add(action);
  }
  fixtureScenarioActionArms = arms;
  return arms;
}

/** Whether the fixture library selects `scenario` for an action set that includes `action`. */
export function fixtureScenarioArmsAction(scenario, action) {
  return typeof scenario === "string" && typeof action === "string"
    ? scenarioActionArms().get(scenario)?.has(action) === true
    : false;
}

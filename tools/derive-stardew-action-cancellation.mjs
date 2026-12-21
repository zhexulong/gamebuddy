// Machine-checkable statement of design/10 §6.1's supportsCancellation rule:
// a Stardew action is cancellable iff its handler (or a helper it calls) assigns
// one of the execution slots the controller's Cancel() checks. The slot list is
// read from the same controller source that implements CancelActiveExecution, so
// the rule cannot drift from the authority.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const INTEGRATIONS = resolve(fileURLToPath(new URL("../integrations/stardew", import.meta.url)));
const PARTIAL_DIR = INTEGRATIONS;

/** Slots the ExecutionManager.CancelActiveExecution()/Cancel() actually check. */
export const CANCEL_LANES = Object.freeze([
  "Active",
  "Travel",
  "Pet",
  "AnimalProduct",
  "ItemUse",
  "ItemPickup",
  "Navigate",
  "ToolApproach",
  "MountTransport",
  "Fishing",
  "ContainerLock",
]);

const SLOT_ASSIGN_RE =
  /\bthis\.slots\.(Active|Travel|Pet|AnimalProduct|ItemUse|ItemPickup|Navigate|ToolApproach|MountTransport|Fishing|ContainerLock)\s*\.\s*Assign\s*\(/gu;

function loadPartialTexts() {
  const files = readdirSync(PARTIAL_DIR).filter(
    (f) => f.startsWith("farmhandexecutioncontroller") && f.endsWith(".cs"),
  );
  return new Map(files.map((f) => [f, readFileSync(resolve(PARTIAL_DIR, f), "utf8")]));
}

function bodyOf(text, methodStart) {
  const open = text.indexOf("{", methodStart);
  if (open < 0) return "";
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  return text.slice(open);
}

/** Every direct slot assignment and this.Method() call in one method body, per file. */
function scanFile(file, text) {
  const methods = new Map();
  const declaration =
    /^    (?:public|private|internal|protected)\s+(?:static\s+)?[\w<>,.?\[\]\s]+\s+(\w+)\s*\([^)]*\)\s*(?:\{|=>)/gmu;
  for (const match of text.matchAll(declaration)) {
    const name = match[1];
    if (!name || name === "if" || name === "for") continue;
    const body = bodyOf(text, match.index);
    const slots = [...new Set([...body.matchAll(SLOT_ASSIGN_RE)].map((entry) => entry[1]))];
    const calls = [...new Set([...body.matchAll(/\bthis\.(\w+)\s*\(/gu)].map((entry) => entry[1]))].filter(
      (callee) => callee !== name,
    );
    methods.set(name, { file, slots, calls });
  }
  return methods;
}

function collectMethods(texts) {
  const all = new Map();
  for (const [file, text] of texts) {
    for (const [name, entry] of scanFile(file, text)) {
      if (!all.has(name)) all.set(name, entry);
    }
  }
  return all;
}

function slotsReached(methods, name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const entry = methods.get(name);
  if (!entry) return [];
  const slots = new Set(entry.slots);
  for (const callee of entry.calls) {
    for (const slot of slotsReached(methods, callee, seen)) slots.add(slot);
  }
  return [...slots];
}

export function deriveCancellableHandlers() {
  const methods = collectMethods(loadPartialTexts());
  const rows = [];
  for (const [name, entry] of methods) {
    if (!/^RequestLocal\w+$/u.test(name)) continue;
    const slots = slotsReached(methods, name).filter((slot) => CANCEL_LANES.includes(slot));
    const direct = entry.calls.find((callee) => {
      const target = methods.get(callee);
      return target !== undefined && slotsReached(methods, callee).some((slot) => CANCEL_LANES.includes(slot));
    });
    const via = direct !== undefined && entry.slots.length === 0 ? direct : undefined;
    rows.push({ handler: name, file: entry.file, cancellable: slots.length > 0, slots, via });
  }
  return rows;
}

/**
 * The wire actions that are cancellable, projected from the handler derivation.
 * The actionId is the RequestLocal suffix mapped to the Mod registration id;
 * the mapping is one-directional only for known renames.
 */
export function deriveCancellableActionIds() {
  const rename = new Map([
    ["Move", "move_to_tile"],
    ["EnterExit", "enter_exit"],
    ["PickupItem", "pickup_item"],
    ["UseItem", "use_item"],
    ["CollectAnimalProduct", "collect_animal_product"],
    ["PetAnimal", "pet_animal"],
    ["HouseholdPet", "pet_animal"],
    ["FishHere", "fish_here"],
    ["UseWarpItem", "use_warp_item"],
    ["MountTransport", "mount_transport"],
    ["EnterMine", "enter_mine"],
    ["UseMineLadder", "use_mine_ladder"],
    ["SelectMineElevatorFloor", "select_mine_elevator_floor"],
    ["MinecartRide", "ride_minecart"],
    ["UseObelisk", "use_obelisk"],
  ]);
  return [
    ...new Set(
      deriveCancellableHandlers()
        .filter((row) => row.cancellable)
        .map((row) => {
          const name = row.handler.replace(/^RequestLocal/, "");
          return rename.get(name) ?? name[0].toLowerCase() + name.slice(1);
        }),
    ),
  ].sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = deriveCancellableHandlers();
  for (const row of rows) {
    console.log(
      `${row.handler.padEnd(34)} ${row.cancellable ? "YES" : "no "}  ${row.slots.join(",")}${row.via ? `  (via ${row.via})` : ""}`,
    );
  }
}

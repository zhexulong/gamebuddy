import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  DEFAULT_ACTION_POLICY,
  parseActionPolicy,
  RETIRED_ACTION_POLICY_MIGRATIONS,
  searchActionsFromModCatalog,
  searchActionsWithMatch,
  visibleActionsFromModCatalog,
} from "./games/stardew/tools/action-registry.js";
import type { ActionRegistration } from "./games/stardew/bridge/protocol.js";
import { publishedDescriptor, TEST_MOD_REGISTRATIONS } from "./games/stardew/stardew-test-fixtures.js";

test("action visibility requires the authenticated Mod catalog", () => {
  const capabilities = ["move_to_tile", "equip_tool", "enter_exit"];

  assert.deepEqual(visibleActionsFromModCatalog([], capabilities), []);
  assert.deepEqual(
    visibleActionsFromModCatalog(TEST_MOD_REGISTRATIONS, capabilities).map((entry) => entry.actionId),
    ["move_to_tile", "equip_tool", "enter_exit"],
  );
});

test("the Mod-owned family and lifecycle constrain local typed adapters", () => {
  const capabilities = ["move_to_tile", "equip_tool"];
  const catalog = [
    {
      actionId: "move_to_tile",
      familyId: "Mod_declared_family",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
      descriptor: publishedDescriptor("move_to_tile"),
    },
    {
      actionId: "equip_tool",
      familyId: "body_tools",
      identityVersion: 1,
      lifecycle: "experimental" as const,
      kind: "execution" as const,
    },
  ];

  const visible = visibleActionsFromModCatalog(catalog, capabilities);
  assert.deepEqual(
    visible.map((entry) => entry.actionId),
    ["move_to_tile"],
  );
  assert.equal(visible[0]?.familyId, "Mod_declared_family");
  assert.equal(visible[0]?.identityVersion, 1);
  assert.deepEqual(searchActionsFromModCatalog(catalog, capabilities, "body_tools"), []);
});

test("visible action adapters reject Mod registrations with an unsupported identityVersion", () => {
  const capabilities = ["move_to_tile"];
  const supported = {
    actionId: "move_to_tile",
    familyId: "movement_navigation",
    identityVersion: 1,
    lifecycle: "published" as const,
    kind: "execution" as const,
    descriptor: publishedDescriptor("move_to_tile"),
  };
  const unsupported = {
    actionId: "move_to_tile",
    familyId: "movement_navigation",
    identityVersion: 2,
    lifecycle: "published" as const,
    kind: "execution" as const,
    descriptor: publishedDescriptor("move_to_tile"),
  };

  // An unsupported identity version is dropped even when family/lifecycle/capability
  // all admit it; the Host adapter can only execute the identity versions it knows.
  assert.deepEqual(visibleActionsFromModCatalog([unsupported], capabilities), []);
  assert.deepEqual(searchActionsFromModCatalog([unsupported], capabilities, "move_to_tile"), []);

  // The same action at a supported identityVersion remains visible.
  const visible = visibleActionsFromModCatalog([supported, unsupported], capabilities);
  assert.deepEqual(
    visible.map((entry) => entry.actionId),
    ["move_to_tile"],
  );
  assert.equal(visible[0]?.identityVersion, 1);
});

test("policy only subtracts from the current Mod catalog", () => {
  const policy = { ...DEFAULT_ACTION_POLICY, deniedActions: ["equip_tool"] } as const;
  const visible = visibleActionsFromModCatalog(TEST_MOD_REGISTRATIONS, ["move_to_tile", "equip_tool"], policy);
  assert.deepEqual(
    visible.map((entry) => entry.actionId),
    ["move_to_tile"],
  );

  const unknownDeny = parseActionPolicy({ policyVersion: 1, deniedActions: ["future_action"], deniedFamilies: [] });
  assert.deepEqual(
    visibleActionsFromModCatalog(TEST_MOD_REGISTRATIONS, ["move_to_tile"], unknownDeny).map((entry) => entry.actionId),
    ["move_to_tile"],
  );
});

test("a complete descriptor is a shape, not a proof: the action is visible on its own lifecycle or not at all", () => {
  const capabilities = ["express_emote", "face_direction"];
  const catalog = [
    {
      actionId: "express_emote",
      familyId: "expression",
      identityVersion: 1,
      lifecycle: "experimental" as const,
      kind: "execution" as const,
      descriptor: Object.freeze({
        arguments: Object.freeze([
          Object.freeze({ name: "emote", type: "string", enum: Object.freeze(["happy", "sad"]) }),
        ]),
        effect: "write",
        postcondition: "emote_started",
        nativeBinding: "Farmer.doEmote",
      }),
    },
    {
      actionId: "face_direction",
      familyId: "movement_navigation",
      identityVersion: 1,
      lifecycle: "experimental" as const,
      kind: "execution" as const,
      descriptor: Object.freeze({
        arguments: Object.freeze([
          Object.freeze({ name: "direction", type: "string", enum: Object.freeze(["up", "down"]) }),
        ]),
        effect: "write",
        postcondition: "actor_facing_matches",
        nativeBinding: "Farmer.faceDirection",
      }),
    },
  ];

  // `experimental` carries no proof of its own, and neither adapter declares it experimental-by-its-own-declaration
  // (`declaredExperimental`), so the catalog gate refuses them: a complete descriptor says the Host can build a typed
  // tool, never that a live run ever succeeded. The visibility this pair does have would come from the action's own
  // declaration, not from its descriptor.
  assert.deepEqual(
    visibleActionsFromModCatalog(catalog, capabilities),
    [],
    "an experimental action with a complete descriptor and no declaration of its own must not be handed to the Agent",
  );

  // The same registrations at `published` are admitted, so what the refusal above reads is the lifecycle and not the
  // descriptor: the descriptors did not change.
  const published = catalog.map((entry) => ({ ...entry, lifecycle: "published" as const }));
  assert.deepEqual(
    visibleActionsFromModCatalog(published, capabilities)
      .map((entry) => entry.actionId)
      .sort(),
    ["express_emote", "face_direction"],
  );
});

test("live_verified actions are visible without being candidates", () => {
  // live_verified means the action already ran on its required target topology
  // and produced a native receipt/postcondition. That is enough to be visible;
  // it does not require the experimental candidate admission path (which exists
  // for actions whose descriptor completeness must still be proven at runtime),
  // and it does not require full publication.
  const capabilities = ["equip_tool", "harvest_crop"];
  const liveVerified = [
    {
      actionId: "equip_tool",
      familyId: "body_tools",
      identityVersion: 1,
      lifecycle: "live_verified" as const,
      kind: "execution" as const,
      descriptor: publishedDescriptor("equip_tool"),
    },
    {
      actionId: "harvest_crop",
      familyId: "farming_crops",
      identityVersion: 1,
      lifecycle: "live_verified" as const,
      kind: "execution" as const,
      descriptor: publishedDescriptor("harvest_crop"),
    },
  ];
  assert.deepEqual(
    visibleActionsFromModCatalog(liveVerified, capabilities)
      .map((entry) => entry.actionId)
      .sort(),
    ["equip_tool", "harvest_crop"],
  );

  // The same registrations at experimental lifecycle stay invisible: visibility
  // tracks the real live evidence, not merely the catalog entry existing.
  const stillExperimental = liveVerified.map((entry) => ({ ...entry, lifecycle: "experimental" as const }));
  assert.deepEqual(visibleActionsFromModCatalog(stillExperimental, capabilities), []);
});

test("incomplete candidate descriptors stay invisible", () => {
  const catalog = [
    {
      actionId: "express_emote",
      familyId: "expression",
      identityVersion: 1,
      lifecycle: "experimental" as const,
      kind: "execution" as const,
      descriptor: Object.freeze({
        arguments: Object.freeze([]),
        effect: "write",
        postcondition: "emote_started",
        nativeBinding: "Farmer.doEmote",
      }),
    },
  ];
  assert.deepEqual(visibleActionsFromModCatalog(catalog, ["express_emote"]), []);
});

test("the descriptor completeness gate also holds at live_verified", () => {
  // live_verified records that a run succeeded on the required topology; it does
  // not guarantee the Mod still sends a usable argument shape. A descriptor-
  // derived action must pass completeness on every admission path, so a live run
  // can never make a malformed argument surface visible.
  const withDescriptor = (descriptor: object) => [
    {
      actionId: "express_emote",
      familyId: "expression",
      identityVersion: 1,
      lifecycle: "live_verified" as const,
      kind: "execution" as const,
      descriptor: Object.freeze(descriptor),
    },
  ];
  const complete = {
    arguments: Object.freeze([{ name: "emote", type: "string", enum: ["happy"] }]),
    effect: "write",
    postcondition: "emote_started",
    nativeBinding: "Farmer.doEmote",
  };
  assert.deepEqual(
    visibleActionsFromModCatalog(withDescriptor(complete), ["express_emote"]).map((e) => e.actionId),
    ["express_emote"],
  );

  // Each of these drops one required fact, so all must stay invisible even though
  // the lifecycle is live_verified.
  const incompleteVariants = {
    "no emote enum": { ...complete, arguments: Object.freeze([{ name: "emote", type: "string" }]) },
    "no native binding": { ...complete, nativeBinding: undefined },
    "no postcondition": { ...complete, postcondition: undefined },
    "read effect": { ...complete, effect: "read" },
  };
  for (const [label, descriptor] of Object.entries(incompleteVariants)) {
    assert.deepEqual(
      visibleActionsFromModCatalog(withDescriptor(descriptor), ["express_emote"]),
      [],
      `expected live_verified ${label} to stay invisible`,
    );
  }
});

test("retired action identifiers require an explicit fail-closed migration", () => {
  assert.deepEqual(RETIRED_ACTION_POLICY_MIGRATIONS.collect_resource, ["chop_tree", "break_rock", "pickup_item"]);
  assert.throws(
    () => parseActionPolicy({ policyVersion: 1, deniedActions: ["collect_resource"], deniedFamilies: [] }),
    /retired_action_policy_identifier_requires_explicit_migration/,
  );
});

test("interaction search matches the target vocabulary the adapter itself declares", () => {
  // A live trace showed the Agent searching "jodi" / "npc gift" and getting an
  // empty list while the catalog plainly listed the npc interaction, so it
  // concluded the capability did not exist and went looking across maps. The
  // search string omitted the adapter's own declared target kinds. This uses a
  // published adapter so the assertion is about the search string alone.
  const capabilities = ["move_to_tile"];
  const catalog = [
    {
      actionId: "move_to_tile",
      familyId: "movement_navigation",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
      descriptor: publishedDescriptor("move_to_tile"),
    },
  ];
  assert.deepEqual(
    searchActionsFromModCatalog(catalog, capabilities, "tile").map((entry) => entry.actionId),
    ["move_to_tile"],
  );
  // A term matching nothing in actionId/family/label/description/targetKinds
  // still returns nothing; this must not become a match-everything search.
  assert.deepEqual(searchActionsFromModCatalog(catalog, capabilities, "zzz"), []);
});

test("interaction search matches per word, and says when it had to match any of them", () => {
  // The audit's live trace shows the caller searching multi-word phrases ("Jodi npc gift", "npc gift"): a single substring
  // test matched none of them as a whole string, so the search answered "no such capability" while the surface had one.
  const capabilities = ["move_to_tile"];
  const catalog = [
    {
      actionId: "move_to_tile",
      familyId: "movement_navigation",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
      descriptor: publishedDescriptor("move_to_tile"),
    },
  ];
  for (const query of ["move tile", "tile move", "ME TO TILE", "  tile  "]) {
    const result = searchActionsWithMatch(catalog, capabilities, query);
    assert.deepEqual(
      result.actions.map((entry) => entry.actionId),
      ["move_to_tile"],
      `query ${JSON.stringify(query)} should match`,
    );
    assert.equal(result.match, "all_words");
  }

  // THE GUARANTEE THAT COST A MORNING, changed on purpose. "A word that hits nothing narrows the result to nothing" was
  // true and useless: measured `multiplayer-loop-4a659d64` (2026-12-05), `clear weed stone chop` names three jobs that
  // live on three actions, so every word narrowed the answer to an empty list and she stopped believing the surface could
  // clear, break or chop anything. The conjunction is tried first; when it is empty the union is returned with
  // `match: "any_word"`, so the caller sees which of her words the surface knows.
  const partial = searchActionsWithMatch(catalog, capabilities, "tile zzz");
  assert.equal(partial.match, "any_word");
  assert.deepEqual(
    partial.actions.map((entry) => entry.actionId),
    ["move_to_tile"],
  );

  // AND THE OTHER HALF OF THE OLD GUARANTEE STANDS: words the surface knows nothing about still answer nothing, so this
  // did not become a match-everything search.
  assert.deepEqual(searchActionsFromModCatalog(catalog, capabilities, "zzz warf"), []);
});

test("interaction search resolves every Mod-cleared occupantKind published for observation tiles", async () => {
  let directory = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(directory, "integrations", "stardew", "action-development"))) {
    const parent = dirname(directory);
    if (parent === directory) throw new Error("repository_root_not_found");
    directory = parent;
  }
  const { checkStardewClearingVocabulary } = (await import(
    pathToFileURL(join(directory, "gates", "stardew", "audit-stardew-clearing-vocabulary.mjs")).href
  )) as { checkStardewClearingVocabulary: () => { cleared: readonly string[] } };
  const vocab = checkStardewClearingVocabulary();
  assert.ok(vocab.cleared.length > 0, "population of Mod-cleared occupant kinds must be non-empty");

  const surfacePath = join(
    directory,
    "integrations",
    "stardew",
    "action-development",
    "contracts",
    "generated",
    "action-surface.v1.json",
  );
  const surface = JSON.parse(readFileSync(surfacePath, "utf8")) as {
    actions: readonly {
      actionId: string;
      identityVersion: number;
      lifecycle: string;
      kind: string;
      argumentSchema?: Record<string, { type: string; enum?: readonly string[] }>;
      effect?: "read" | "write";
      postcondition?: { name?: string };
      nativeBinding?: string;
      label?: string;
      targetKinds?: readonly string[];
    }[];
  };
  const catalog: ActionRegistration[] = surface.actions.map((action) => ({
    actionId: action.actionId,
    familyId: action.actionId,
    identityVersion: action.identityVersion,
    lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
    kind: action.kind as ActionRegistration["kind"],
    descriptor: {
      arguments: Object.entries(action.argumentSchema ?? {}).map(([name, schema]) => ({
        name,
        type: schema.type,
        ...(schema.enum === undefined ? {} : { enum: schema.enum }),
      })),
      ...(action.effect === undefined ? {} : { effect: action.effect }),
      ...(action.postcondition?.name === undefined ? {} : { postcondition: { name: action.postcondition.name } }),
      ...(action.nativeBinding === undefined ? {} : { nativeBinding: action.nativeBinding }),
      ...(action.label === undefined ? {} : { label: action.label }),
      ...(action.targetKinds === undefined ? {} : { targetKinds: action.targetKinds }),
    },
  }));
  const capabilities = surface.actions.map((a) => a.actionId);

  const missing: string[] = [];
  for (const occupantKind of vocab.cleared) {
    const matched = searchActionsWithMatch(catalog, capabilities, occupantKind);
    if (matched.actions.length === 0) missing.push(occupantKind);
  }
  assert.deepEqual(missing, [], `every cleared occupantKind must match >=1 searchable action: ${missing.join(", ")}`);
  const twigMatches = searchActionsWithMatch(catalog, capabilities, "twig").actions.map((a) => a.actionId);
  assert.ok(twigMatches.includes("remove_placed_item"), `twig must resolve remove_placed_item, got ${twigMatches}`);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  formatGameEnvironmentFacts,
  LOCATION_NAMES_ZH,
  type GameEnvironmentFactsSource,
} from "../game-world-vocabulary.js";
import { selectAuthoredContextVolatileSourceRefs } from "./chat-thread-store.js";
import { buildGameSurfaceAuthoredCatalog } from "./catalog-service.js";
import { STARDEW_AMBER_COMPANION_PRESET } from "../extensions/stardew/default-companion-preset.js";
import { worldBookMetadata } from "../worldbook.js";

const BOOK = STARDEW_AMBER_COMPANION_PRESET.worldBook;

function gameCatalog() {
  return buildGameSurfaceAuthoredCatalog(
    {
      continuityId: "continuity-worldbook-location",
      sessionId: "session-worldbook-location",
      surface: "game",
      threadId: "thread-worldbook-location",
      profile: { profileId: "profile-worldbook-location", revision: 1, canonicalHash: "a".repeat(64) },
    },
    { book: BOOK, metadata: worldBookMetadata(BOOK) },
    { char: STARDEW_AMBER_COMPANION_PRESET.profile.identity.name },
  );
}

function turnTextFor(location: string): string {
  const name = LOCATION_NAMES_ZH[location];
  assert.ok(name !== undefined && name.length > 0, `LOCATION_NAMES_ZH must name ${location}`);
  const text = formatGameEnvironmentFacts(
    { location, tile: { x: 0, y: 0 } } as unknown as GameEnvironmentFactsSource,
    true,
  );
  assert.ok(text.includes(`位置: ${name}`), `turn text must print 位置: ${name}; got ${text}`);
  return text;
}

function selectedEntryIds(text: string): readonly string[] {
  const catalog = gameCatalog();
  const keywordEntries = BOOK.entries.filter(
    (entry) =>
      entry.enabled !== false &&
      (entry.surface === undefined || entry.surface === "both" || entry.surface === "game") &&
      entry.constant !== true,
  );
  assert.equal(
    catalog.volatileSources.length,
    keywordEntries.length,
    "volatile candidates must correspond one-to-one with the book's keyword-gated game entries",
  );
  const selectedIds = new Set(
    selectAuthoredContextVolatileSourceRefs(text, "", catalog.volatileSources).refs.map((ref) => ref.sourceId),
  );
  return keywordEntries
    .filter((_, index) => selectedIds.has(`${BOOK.worldBookId}_entry_${index + 1}`))
    .map((entry) => entry.entryId);
}

test("wb-entry-01 is location-gated, not a global constant, so lorebook_constant carries no farm-chore bias into town maps", () => {
  const farmEntry = BOOK.entries.find((entry) => entry.entryId === "wb-entry-01");
  assert.ok(farmEntry !== undefined, "the default companion worldbook must keep wb-entry-01");
  assert.notEqual(
    farmEntry.constant,
    true,
    "wb-entry-01 must not be constant: true, or every map carries farm-chore bias in m[0] lorebook_constant",
  );

  const stable = gameCatalog()
    .stableSources.filter((source) => source.kind === "lorebook_constant")
    .map((source) => source.content)
    .join("\n");
  assert.equal(stable.includes(farmEntry.title), false, "wb-entry-01 title must not ride lorebook_constant");
  assert.equal(
    stable.includes("break_resource_clump"),
    false,
    "wb-entry-01 body must not ride lorebook_constant into Town/Saloon/Mine",
  );

  for (const location of ["Town", "Saloon", "Mine"] as const) {
    const selected = selectedEntryIds(turnTextFor(location));
    assert.equal(
      selected.includes("wb-entry-01"),
      false,
      `${location} (${LOCATION_NAMES_ZH[location]}) must not activate the farm-chore entry wb-entry-01`,
    );
  }
});

test("volatile Worldbook selection activates each map's setting from 位置: <canonical name>", () => {
  const required = [
    ["Town", "wb-entry-06"],
    ["Saloon", "wb-entry-06"],
    ["SeedShop", "wb-entry-06"],
    ["Farm", "wb-entry-01"],
    ["Mine", "wb-entry-09"],
    ["FarmHouse", "wb-entry-07"],
    ["Beach", "wb-entry-20"],
    ["Forest", "wb-entry-20"],
    ["Blacksmith", "wb-entry-21"],
  ] as const;
  for (const [location, entryId] of required) {
    const selected = selectedEntryIds(turnTextFor(location));
    assert.equal(
      selected.includes(entryId),
      true,
      `${location} (${LOCATION_NAMES_ZH[location]}) must activate ${entryId}; selected [${selected.join(", ")}]`,
    );
  }
});

test("wb-entry-06 is reachable from canonical location names and spoken aliases", () => {
  const canonicalLocations = ["Town", "SeedShop", "Saloon", "Backwoods", "Mountain", "JoshHouse"] as const;
  for (const location of canonicalLocations) {
    const selected = selectedEntryIds(turnTextFor(location));
    assert.equal(
      selected.includes("wb-entry-06"),
      true,
      `canonical location ${location} (${LOCATION_NAMES_ZH[location]}) must trigger wb-entry-06; selected [${selected.join(", ")}]`,
    );
  }

  const spokenAliases = [
    ["杂货店", "刚才在杂货店门口停了一会儿。"],
    ["后山", "刚才去后山转了一圈。"],
    ["木匠", "刚才和木匠说了两句话。"],
    ["威利", "刚才在码头碰到威利。"],
  ] as const;
  for (const [alias, text] of spokenAliases) {
    const selected = selectedEntryIds(text);
    assert.equal(
      selected.includes("wb-entry-06"),
      true,
      `spoken alias ${alias} must trigger wb-entry-06; selected [${selected.join(", ")}]`,
    );
  }
});

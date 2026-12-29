import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { validateIdentityProfile } from "../identity-profile.js";
import { candidateToIdentityProfile, previewStCard } from "../st-card-import.js";
import { validateWorldBook, worldBookMetadata } from "../worldbook.js";
import { buildGameSurfaceAuthoredCatalog } from "./catalog-service.js";
import {
  boundedVisibleTail,
  DEFAULT_WORLDBOOK_SCAN_DEPTH,
  selectAuthoredContextVolatileSourceRefs,
} from "./chat-thread-store.js";
import { ST_CARD_DECODER_LIMITS_V1 } from "./compatibility-manifest.v1.js";
import { STARDEW_AMBER_COMPANION_PRESET } from "../extensions/stardew/default-companion-preset.js";
import { validatePresetDocument } from "./preset-document.js";

/**
 * The reviewed preset card is a dev seed OUTSIDE every generation, and the raw
 * bytes must never ship inside one (the release-persona-hygiene gate refuses a
 * card-shaped file by name and a card payload by bytes). What ships instead is
 * `default-companion-preset.ts`, which carries this exact converter's output.
 *
 * That makes the compiled file a copy that can go stale the moment the card is
 * edited. This test is the anti-drift guard: it recompiles the card through the
 * SAME product functions (`previewStCard` + `candidateToIdentityProfile`) and
 * fails if the shipped copy no longer equals them.
 *
 * Two measurements live here, each named for the text it actually reads:
 *
 *  - COMMITTED parity (the gate). The shipped preset is produced from the
 *    committed card + world book — `host/scripts/compile-default-companion-preset.mjs
 *    --committed` exists for exactly that reason, because the working tree of the
 *    assets dir is routinely owned by a lane editing the terminology. So the gate
 *    reads that same text with `git show HEAD:...` and NEVER the file on disk. A
 *    lane that edits the card commits the card edit AND the regenerated preset in
 *    the same commit; until then this parity test stays red for them on purpose.
 *    If git cannot be reached the gate fails with `committed_asset_unreadable`
 *    instead of falling back to the working tree, because such a fallback makes
 *    the gate compare the working tree against itself and enforce nothing.
 *
 *  - WORKING-TREE parity (an editing-time check, not the gate). While a card edit
 *    is in flight, "the preset matches the files on disk" is the question that
 *    separates "I regenerated after my edit" from "I forgot to"; it is named for
 *    the text it reads and it is never the assertion that guards a release.
 */
function presetDirectory(): string {
  for (const candidate of [process.cwd(), resolve(process.cwd(), ".."), resolve(process.cwd(), "..", "..")]) {
    if (existsSync(join(candidate, "assets", "tavern", "presets", "default-companion", "card.json")))
      return join(candidate, "assets", "tavern", "presets", "default-companion");
  }
  throw new Error("reviewed_preset_card_not_findable");
}

function repositoryRoot(): string {
  return resolve(presetDirectory(), "..", "..", "..");
}

/** The COMMITTED text of one preset asset, read from git at HEAD. */
function committedAsset(name: string): unknown {
  const spec = `HEAD:assets/tavern/presets/default-companion/${name}`;
  let bytes: string;
  try {
    bytes = execFileSync("git", ["show", spec], { cwd: repositoryRoot(), encoding: "utf8" });
  } catch (error) {
    throw new Error(
      `committed_asset_unreadable: git could not show ${spec} (${error instanceof Error ? error.message : String(error)}); ` +
        "reading the file on disk here would compare the working tree against itself",
    );
  }
  return JSON.parse(bytes);
}

/** The WORKING TREE's text of one preset asset. */
async function workingTreeAsset(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(presetDirectory(), name), "utf8"));
}

/** The COMMITTED bytes of one preset asset, read from git at HEAD. */
function committedBytes(name: string): Buffer {
  const spec = `HEAD:assets/tavern/presets/default-companion/${name}`;
  try {
    return execFileSync("git", ["show", spec], { cwd: repositoryRoot() });
  } catch (error) {
    throw new Error(
      `committed_asset_unreadable: git could not show ${spec} (${error instanceof Error ? error.message : String(error)}); ` +
        "reading the file on disk here would compare the working tree against itself",
    );
  }
}

/** The WORKING TREE's bytes of one preset asset. */
async function workingTreeBytes(name: string): Promise<Buffer> {
  return readFile(join(presetDirectory(), name));
}

/** What the product converter produces for a given card + world book. */
function convertedPreset(card: unknown, rawBook: unknown, rawGenerationPreset?: unknown) {
  const preview = previewStCard(card, "gamebuddy.companion.default");
  const profile = validateIdentityProfile(candidateToIdentityProfile(preview, 1));
  const candidate = preview.profileCandidate;
  // The generator folds the card's declared scan window into the shipped book
  // exactly the way card-import provisioning writes `worldbook.json`
  // (`new-companion-service.ts`). This must be the SAME fold or the gate
  // compares a generator that carried it against a reference that never did.
  const worldBook = validateWorldBook({
    ...(rawBook as Record<string, unknown>),
    ...(preview.worldBookScanDepth === undefined ? {} : { scanDepth: preview.worldBookScanDepth }),
  });
  const generationPreset = rawGenerationPreset === undefined ? undefined : validatePresetDocument(rawGenerationPreset);
  const scenario =
    typeof preview.scenario === "string" && preview.scenario.trim() !== "" ? preview.scenario : undefined;
  const greetings: Array<Readonly<{ label: string; text: string }>> = [];
  if (typeof candidate.firstGreeting === "string" && candidate.firstGreeting.trim() !== "")
    greetings.push(Object.freeze({ label: "Default", text: candidate.firstGreeting }));
  (candidate.alternateGreetings ?? []).forEach((text, index) => {
    if (typeof text === "string" && text.trim() !== "")
      greetings.push(Object.freeze({ label: `Alternate ${index + 1}`, text }));
  });
  return {
    profile,
    worldBook,
    generationPreset,
    scenario,
    postHistoryInstructions: preview.postHistoryInstructions,
    greetings,
  };
}

/**
 * Every field the compiled module carries is a copy of a file in the preset
 * directory, so each one is compared against the source the caller read: a stale
 * copy of ANY of them - persona, book, scenario, openings, picture - is the same
 * defect this file exists to catch.
 */
function assertPresetMatches(expected: ReturnType<typeof convertedPreset>, avatarBase64: string): void {
  assert.deepEqual(STARDEW_AMBER_COMPANION_PRESET.profile, expected.profile);
  assert.deepEqual(STARDEW_AMBER_COMPANION_PRESET.worldBook, expected.worldBook);
  if (expected.generationPreset !== undefined) {
    assert.deepEqual(STARDEW_AMBER_COMPANION_PRESET.generationPreset, expected.generationPreset);
  }
  // The card's scenario is not profile text (the decoder keeps it candidate-only),
  // so it has its own field on the preset — and it must be the card's own text,
  // because `default-companion-seed.ts` installs the durable scenario record from it.
  assert.deepEqual(STARDEW_AMBER_COMPANION_PRESET.scenario, expected.scenario);
  // The card's closing direction travels with the preset for the same reason the
  // scenario does: it is a durable record under her own root, and without it on the
  // preset the seed has nothing to write - so a shipped companion would never end a
  // reply the way her card asked, while every imported card would.
  assert.deepEqual(STARDEW_AMBER_COMPANION_PRESET.postHistoryInstructions, expected.postHistoryInstructions);
  assert.deepEqual(STARDEW_AMBER_COMPANION_PRESET.greetings, expected.greetings);
  // Her picture travels the same way and carries the same anti-drift rule: the
  // base64 the generated module holds must be the file's own bytes, or a fresh
  // root would seed a picture the owner never approved.
  assert.equal(STARDEW_AMBER_COMPANION_PRESET.avatarBase64, avatarBase64);
}

test("the shipped compiled preset equals the product converter's output for the COMMITTED card", () => {
  const card = committedAsset("card.json") as { data: { scenario: string } };
  const expected = convertedPreset(card, committedAsset("worldbook.json"));
  assert.equal(expected.profile.identity.name, "琥珀");
  assertPresetMatches(expected, committedBytes("avatar.png").toString("base64"));
  // The card's own scenario travels with the compiled preset verbatim — it is the
  // value the fresh-root seed turns into the companion's durable scenario record.
  assert.equal(STARDEW_AMBER_COMPANION_PRESET.scenario, card.data.scenario);
  assert.ok((STARDEW_AMBER_COMPANION_PRESET.scenario ?? "").includes("星露谷"));
});

/** The one bound the decoder applies to this field; the preset must never exceed it. */
const POST_HISTORY_INSTRUCTIONS_MAX_BYTES = ST_CARD_DECODER_LIMITS_V1.postHistoryInstructionsBytes;

test("the committed card's post_history_instructions rides the compiled preset verbatim", () => {
  const card = committedAsset("card.json") as { data: { post_history_instructions?: string } };
  const declared = card.data.post_history_instructions;
  assert.ok(declared !== undefined, "the reviewed card must declare the field this test is about");
  // Verbatim, byte for byte: the preset carries the author's own text, and the
  // rendering happens in the reader (`catalog-service.ts`) rather than here.
  assert.equal(STARDEW_AMBER_COMPANION_PRESET.postHistoryInstructions, declared);
  assert.equal(
    Buffer.byteLength(STARDEW_AMBER_COMPANION_PRESET.postHistoryInstructions ?? "", "utf8"),
    Buffer.byteLength(declared, "utf8"),
  );
  assert.ok(
    Buffer.byteLength(declared, "utf8") <= POST_HISTORY_INSTRUCTIONS_MAX_BYTES,
    "the card's field must fit the decoder's own bound, or the decoder would have refused it",
  );
});

test("a card that declares no post_history_instructions leaves the preset member absent", () => {
  // Absent stays absent: the seed writes no record at all for such a card, which is
  // the distinct fact `readCompanionPostHistoryInstructions` reports as `null`.
  const withoutField = convertedPreset(
    { spec: "chara_card_v2", data: { name: "Rin", description: "A quiet companion." } },
    committedAsset("worldbook.json"),
  );
  assert.equal(withoutField.postHistoryInstructions, undefined);
  // The decoder is the only place this field's bound lives, so an over-long field is
  // dropped by name there and never truncated into a shorter closing direction than
  // the author wrote - the preset then has nothing to carry either.
  const tooLong = convertedPreset(
    {
      spec: "chara_card_v2",
      data: { name: "Rin", post_history_instructions: "x".repeat(POST_HISTORY_INSTRUCTIONS_MAX_BYTES + 1) },
    },
    committedAsset("worldbook.json"),
  );
  assert.equal(tooLong.postHistoryInstructions, undefined);
});

test("the card's own system_prompt is carried into the shipped profile as characterVoice", () => {
  const card = committedAsset("card.json") as { data: { system_prompt?: string } };
  const profile = convertedPreset(card, committedAsset("worldbook.json")).profile;
  // The card's performance directive must reach the model on the DEFAULT path
  // exactly the way an imported card's directive does. It is compared against the
  // card's OWN field rather than against a phrase quoted here: a literal rule name
  // in this file is a second copy of card text, and it silently stops testing
  // anything the moment the card is rewritten (this case quoted 动率先于言 until
  // that rule was removed as the cause of replies reading as action reports).
  assert.ok(profile.characterVoice !== undefined);
  assert.deepEqual(profile.characterVoice, { text: card.data.system_prompt, source: "card" });
  assert.equal(profile.characterVoice.text, STARDEW_AMBER_COMPANION_PRESET.profile.characterVoice?.text);
  // profileId attribution: `.default` belongs to the SHIPPED preset (this
  // parity test's identity); `.imported` belongs to the ST-card IMPORT path,
  // which carries a different profileId by construction. Both flows share the
  // same profileId-free characterVoice semantics — the import-path half is
  // asserted by st-card-import.test.ts, this half by the deepEqual above.
  assert.equal(STARDEW_AMBER_COMPANION_PRESET.profile.profileId, "gamebuddy.companion.default");
  assert.equal(profile.profileId, "gamebuddy.companion.default");
});

/**
 * The card's own machine field for her farmer sprite (`extensions.gamebuddy.stardew.farmer_appearance`),
 * as the committed card declares it.
 */
type StardewFarmerAppearance = Readonly<{
  hair: number;
  hair_color: Readonly<{ r: number; g: number; b: number }>;
  shirt: string;
  pants: string;
  boots: string;
  hat: string;
}>;

function committedAppearance(): StardewFarmerAppearance {
  const card = committedAsset("card.json") as {
    data: { extensions?: { gamebuddy?: { stardew?: { farmer_appearance?: StardewFarmerAppearance } } } };
  };
  const appearance = card.data.extensions?.gamebuddy?.stardew?.farmer_appearance;
  assert.ok(appearance !== undefined, "the reviewed card must declare the machine field this test is about");
  return appearance;
}

test("the card's prompt prose states no sprite texture code, because the machine field is where those live", () => {
  // The persona text is prompt text, not metadata: `description` becomes
  // `profile.persona.core`, which `renderIdentityProfile` prints into the Tier-1 prefix of
  // BOTH surfaces as `Core disposition: …`. The shipped card shipped the sprite mapping
  // inside it - `Hairstyle #12（茶褐色短发，RGB: 139, 90, 43）` and the four garment ids -
  // so the model read texture ids as part of who she is and could say them out loud.
  //
  // Nothing reads those ids: `extensions` rides to `card-extensions.json` as inert data
  // (`companion-card-export.ts`) and the shipped preset does not carry `extensions` at
  // all, while the Mod's own C# never reads `farmer_appearance`. The values survive in
  // the machine field, which is the only place a machine could want them.
  const appearance = committedAppearance();
  const promptText = STARDEW_AMBER_COMPANION_PRESET.profile.persona?.core ?? "";
  assert.notEqual(promptText, "", "the card's persona text is what reaches the prompt");
  // Derived from the card's OWN machine field rather than from a code quoted here, so a
  // card that changes her hair fails this line by naming the value that leaked.
  const codes = [
    `#${appearance.hair}`,
    `RGB: ${appearance.hair_color.r}, ${appearance.hair_color.g}, ${appearance.hair_color.b}`,
    appearance.shirt,
    appearance.pants,
    appearance.boots,
    appearance.hat,
  ];
  for (const code of codes)
    assert.ok(
      !promptText.includes(code),
      `the card's prompt prose restates the machine value ${JSON.stringify(code)}, which the player can hear her say`,
    );
});

test("the shipped compiled preset also matches the WORKING-TREE card and world book (editing-time check, not committed parity)", async () => {
  assertPresetMatches(
    convertedPreset(
      await workingTreeAsset("card.json"),
      await workingTreeAsset("worldbook.json"),
      await workingTreeAsset("preset-master.json"),
    ),
    (await workingTreeBytes("avatar.png")).toString("base64"),
  );
});

test("the card's declared scan_depth rides the compiled preset into its worldBook.scanDepth", () => {
  const card = committedAsset("card.json") as { data: { character_book?: { scan_depth?: unknown } } };
  const declared = (card.data.character_book as { scan_depth?: unknown } | undefined)?.scan_depth;
  const decoder = previewStCard(card, "gamebuddy.companion.default");
  // The import chain: card `character_book.scan_depth` → decoder
  // `preview.worldBookScanDepth` → the compiled preset's book. The declared
  // value must reach the shipped artifact, not stay a decoder-private datum.
  assert.equal(decoder.worldBookScanDepth, 4);
  assert.equal(STARDEW_AMBER_COMPANION_PRESET.worldBook.scanDepth, decoder.worldBookScanDepth);
  assert.equal(STARDEW_AMBER_COMPANION_PRESET.worldBook.scanDepth, declared);
});

test("a book without a declared scan depth still falls back to the documented default, never the whole transcript", () => {
  const messages: ReadonlyArray<Readonly<{ text: string }>> = [{ text: "一" }, { text: "两" }, { text: "三" }];
  // A book that declares nothing carries no fallback value in its artifact,
  // and the documented default is exactly the tail the selector scans.
  const bookWithoutDepth = validateWorldBook({
    schemaVersion: 1,
    worldBookId: "wb-without-depth",
    revision: 1,
    alwaysOnPremise: "",
    entries: [],
  });
  assert.equal(bookWithoutDepth.scanDepth, undefined);
  assert.equal(DEFAULT_WORLDBOOK_SCAN_DEPTH, 2);
  assert.equal(boundedVisibleTail(messages, DEFAULT_WORLDBOOK_SCAN_DEPTH), "两\n三");
  // A declared depth of 1 narrows the window to exactly the newest message;
  // a book declaring 2 widens it by exactly its declared amount.
  assert.equal(boundedVisibleTail(messages, 1), "三");
});

test("personal backstory worldbook entries stay off the always-on prefix and activate only on matching chat keywords", () => {
  const backstoryIds = ["wb-entry-13", "wb-entry-14", "wb-entry-15", "wb-entry-16", "wb-entry-17", "wb-entry-18"];
  const book = STARDEW_AMBER_COMPANION_PRESET.worldBook;
  for (const entryId of backstoryIds) {
    const entry = book.entries.find((item) => item.entryId === entryId);
    assert.ok(entry !== undefined, `missing backstory entry ${entryId}`);
    assert.notEqual(entry.constant, true, `${entryId} must stay keyword-gated (constant: false)`);
    assert.equal(entry.scope, "companion", `${entryId} belongs to companion backstory scope`);
    assert.ok((entry.keys?.length ?? 0) > 0, `${entryId} must declare trigger keys`);
  }

  const catalog = buildGameSurfaceAuthoredCatalog(
    {
      continuityId: "continuity-backstory-test",
      sessionId: "session-backstory-test",
      surface: "game",
      threadId: "thread-backstory-test",
      profile: { profileId: "profile-backstory-test", revision: 1, canonicalHash: "a".repeat(64) },
    },
    { book, metadata: worldBookMetadata(book) },
    { char: STARDEW_AMBER_COMPANION_PRESET.profile.identity.name },
  );

  // None of the personal backstory entries leak into stable (always-on) context.
  const stableText = catalog.stableSources.map((source) => source.content).join("\n");
  for (const entryId of backstoryIds) {
    const entry = book.entries.find((item) => item.entryId === entryId)!;
    assert.equal(stableText.includes(entry.title), false, `${entryId} leaked into stableSources`);
  }

  const keywordEntries = book.entries.filter((entry) => entry.constant !== true);
  const selectedIdsFor = (playerText: string): readonly string[] => {
    const picked = selectAuthoredContextVolatileSourceRefs(playerText, "", catalog.volatileSources).refs;
    const pickedOrderKeys = new Set(picked.map((ref) => ref.totalOrderKey));
    return keywordEntries
      .filter((entry) => {
        const candidate = catalog.volatileSources.find((item) => item.content.includes(entry.content));
        return candidate !== undefined && pickedOrderKeys.has(candidate.totalOrderKey);
      })
      .map((entry) => entry.entryId);
  };

  // Routine Stardew farm turn must trigger zero personal backstory entries.
  const farmTurnIds = selectedIdsFor("我先把南边这些石头敲了，再给防风草浇水，顺手收进木头");
  for (const entryId of backstoryIds) {
    assert.equal(farmTurnIds.includes(entryId), false, `routine farm turn falsely triggered ${entryId}`);
  }

  // Conversational backstory turns activate the primary half and keep deeper split entries sealed until resting/night/rain cues.
  assert.ok(selectedIdsFor("还记得小时候我们翻墙偷摘野桑葚吗").includes("wb-entry-13"));
  assert.equal(selectedIdsFor("还记得小时候我们翻墙偷摘野桑葚吗").includes("wb-entry-13b"), false);
  assert.ok(selectedIdsFor("你腰间那个旧搪瓷咖啡杯还是大学那会儿留着的？").includes("wb-entry-14"));
  assert.equal(selectedIdsFor("你腰间那个旧搪瓷咖啡杯还是大学那会儿留着的？").includes("wb-entry-14b"), false);
  assert.ok(selectedIdsFor("想起以前在写字楼天天加班改图真像上辈子").includes("wb-entry-15"));
  assert.equal(selectedIdsFor("想起以前在写字楼天天加班改图真像上辈子").includes("wb-entry-15b"), false);
  assert.ok(selectedIdsFor("刚搬来接手爷爷这片地时你后悔过吗").includes("wb-entry-16"));
  assert.equal(selectedIdsFor("刚搬来接手爷爷这片地时你后悔过吗").includes("wb-entry-16b"), false);
  assert.ok(selectedIdsFor("改天给你烤份黑莓脆皮乐配绿茶吧").includes("wb-entry-17"));
  assert.equal(selectedIdsFor("改天给你烤份黑莓脆皮乐配绿茶吧").includes("wb-entry-17b"), false);
  assert.ok(selectedIdsFor("镇上的人和莉亚、格斯平时处得怎么样").includes("wb-entry-18"));
  assert.equal(selectedIdsFor("镇上的人和莉亚、格斯平时处得怎么样").includes("wb-entry-18b"), false);

  // When a layered backstory topic coincides with a quiet/night/rain admission cue, the matching deep entry opens.
  assert.ok(selectedIdsFor("下雨夜里坐在屋里喝杯歇着，想起以前写字楼辞职那晚").includes("wb-entry-15b"));
});

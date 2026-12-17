import { inflateSync } from "node:zlib";
import { readCardBehaviourHooks as readCardHooks } from "./behaviour-hooks.js";
import type { IdentityProfile } from "./identity-profile.js";
import { isLeftLiteralStandardMacro, renderWorldBookText, unrenderedMacros } from "./tavern/macro-engine.js";
import { ST_CARD_DECODER_LIMITS_V1 } from "./tavern/compatibility-manifest.v1.js";
import { isCompletePngFile } from "./tavern/companion-avatar/index.js";
import { MAX_WORLDBOOK_SCAN_DEPTH, type WorldBookEntry } from "./worldbook.js";
import type { StCardImportOmittedMacro } from "./tavern/types.js";
import type { StCardFieldClassification } from "./st-card-field-classifications.generated.js";
import type { StCardPersonaField } from "./st-card-persona-fields.generated.js";

const MAX_JSON_DEPTH = ST_CARD_DECODER_LIMITS_V1.jsonDepth;
const MAX_JSON_NODES = ST_CARD_DECODER_LIMITS_V1.jsonNodes;
const MAX_PNG_CHUNKS = ST_CARD_DECODER_LIMITS_V1.pngChunks;
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
/** Bounded rejection code for a malformed `alternate_greetings` entry. */
const INVALID_ALTERNATE_GREETINGS = "invalid_alternate_greetings";
/** How many macros one report row lists. The row is still emitted when it carries more than this. */
const MAX_REPORTED_MACROS = 8;
/**
 * The most characters of a macro token one report row carries.
 *
 * `unrenderedMacros` returns whatever a card wrote between its braces, so a card can author a token far longer than any
 * real macro. The wire bound has to hold for those too, or one pathological field would fail the whole staged response
 * instead of being reported as the loss it is.
 */
const MAX_REPORTED_MACRO_TOKEN_CHARS = 64;

/**
 * Bounded reasons an import can LOSE card material it was handed.
 *
 * A loss is a deliberate, bounded decision inside a field the card did supply - a cap (the key list), a label the
 * speaker parser does not accept, content beyond the declared entry bound. Unlike `dispositions` (whole fields
 * accepted, kept opaque or refused) a loss is *within* an accepted field, so it needs a count as well as a reason.
 *
 * A MACRO is not one of these reasons, and the absence is the rule: which macro this product can fill is a fact about
 * the reader's table and the turn's context, not about the card, so a world-book entry carrying `{{time}}` or
 * `{{random::a::b}}` is carried verbatim and each reader decides (see `extractCharacterBook` below). The one entry-level
 * reason left is content this decoder physically cannot read.
 *
 * The rule is "no import loss is silent": `st-card-import.test.ts` declares one
 * fixture card per reason below and fails if a fixture's loss is not reported with
 * its exact count, if a reported reason is not one the gate declares, or if the
 * reported counts do not account for every droppable item in the card. A new drop
 * that reports nothing, or reports a reason with no fixture, turns the gate red.
 *
 * The reasons below that name a SETTING are not caps like the others: each says the durable
 * `WorldBookEntry` has no member for something the card stated, so the entry itself is kept and only the
 * setting is lost. They are here rather than under a store change because carrying any of them is a
 * prompt-layout decision (an entry interleaved into the message list at a depth with a role, a regex
 * evaluator, a chained scan pass), not a field to copy - and a setting nobody can honour is worse than
 * one the import has said it cannot.
 *
 * An at-depth entry is the one setting the import REMAPS instead of only refusing: the exact `depth` and
 * `role` are never reproduced (that stays its own row, `worldbook_entry_position_unsupported`, so nothing
 * here can read as depth fidelity), and the entry is placed in the cache-safe region its own fields choose
 * - `worldbook_entry_depth_remapped_to_prefix` for background she always carries,
 * `worldbook_entry_depth_remapped_to_per_turn` for one that appears when its words do. The TAIL
 * (`postHistoryInstructions`) is deliberately not one of those regions: it is sent on every request and
 * shares one 4 KiB bound with the player's closing direction, so an entry that should appear only when it
 * is triggered would spend every turn's bytes and could displace the closing direction itself.
 */
const ST_CARD_IMPORT_LOSS_REASONS = [
  "unparsed_example_blocks",
  "worldbook_keys_truncated",
  "worldbook_entry_content_unreadable",
  /**
   * The card placed the entry AT A DEPTH in the message history (`position: "at_depth"` with its
   * `depth` and `role`) and this product has no such seam: an entry reaches the prompt either as
   * part of the always-on background block or as a per-turn volatile source. This row says the requested
   * DEPTH is not honoured; where the entry went instead is the `_remapped_` row below it, never this one.
   */
  "worldbook_entry_position_unsupported",
  /**
   * An at-depth entry the card declared always-on (`constant: true`) or gave no trigger words for: it can
   * never be selected per turn, so it is carried as reviewed always-on background and rides the stable
   * prefix (`constant: true` on the durable entry).
   */
  "worldbook_entry_depth_remapped_to_prefix",
  /**
   * An at-depth entry the card gated behind trigger words: it stays a per-turn volatile candidate and
   * appears on the turns whose words it answers, outside the cached prefix.
   */
  "worldbook_entry_depth_remapped_to_per_turn",
  /**
   * The card's trigger list is a list of REGEX SOURCES (`use_regex: true`) and this product matches
   * trigger words literally. Executing a card-authored regex is prohibited outright
   * (`COMPATIBILITY_MANIFEST_V1.prohibitedExecution`), so the sources are carried verbatim, readable
   * and exportable, and the matching rule is what is lost.
   */
  "worldbook_regex_keys_unsupported",
  /**
   * The card asked for this entry to wait for a CHAINED pass (`delay_until_recursion: true`). Nothing
   * here scans one entry's content for another entry's keys, so an entry that waits for such a pass
   * can never be activated at all.
   */
  "worldbook_recursion_only_entry_unreachable",
  /**
   * The card asked for CASE-SENSITIVE trigger matching (`extensions.case_sensitive: true`, which is the only
   * spelling SillyTavern reads): this product selects an entry with `corpus.includes(key)` against the transcript
   * text it is handed, and has no case-sensitivity setting to honour in either direction. The trigger words are
   * carried verbatim and stay readable and exportable; the matching RULE is what is lost.
   */
  "worldbook_case_sensitivity_unsupported",
  "character_voice_too_long",
  "post_history_instructions_too_long",
  "unrenderable_post_history_instructions",
] as const;
export type StCardImportLossReason = (typeof ST_CARD_IMPORT_LOSS_REASONS)[number];
export type StCardImportLoss = Readonly<{
  /** The card field the material came from, e.g. `mes_example`. */
  field: string;
  reason: StCardImportLossReason;
  /** How many items were lost, always at least 1. */
  count: number;
  /**
   * The macros behind a FIELD-level loss: one field the catalogue will omit as a whole, as
   * `post_history_instructions` is. The field has no title of its own - `field` already names it -
   * so `count` is 1 here and always will be: one field is one loss.
   */
  macros?: readonly StCardImportOmittedMacro[];
}>;

/** What a loss row can name about the items it lost: the macros of the one field it lost. */
type StCardImportLossNamedItems = Readonly<{
  macros?: readonly StCardImportOmittedMacro[];
}>;

/** The one channel an import reports a loss through. */
type StCardImportLossLedger = Readonly<{
  record(field: string, reason: StCardImportLossReason, count: number, named?: StCardImportLossNamedItems): void;
  entries(): readonly StCardImportLoss[];
}>;
function createLossLedger(): StCardImportLossLedger {
  const entries: StCardImportLoss[] = [];
  return Object.freeze({
    record(field: string, reason: StCardImportLossReason, count: number, named?: StCardImportLossNamedItems): void {
      if (count > 0)
        entries.push(
          Object.freeze({
            field,
            reason,
            count,
            ...(named?.macros === undefined || named.macros.length === 0
              ? {}
              : { macros: Object.freeze([...named.macros]) }),
          }),
        );
    },
    entries: (): readonly StCardImportLoss[] => Object.freeze([...entries]),
  });
}

type StCardImportClassification = StCardFieldClassification;
export type StCardImportDisposition = Readonly<{
  field: string;
  classification: StCardImportClassification;
  reason: string;
}>;
export type StCardImportCandidate = Readonly<{
  profileCandidate: StCardImportPreview["profileCandidate"];
  /** Candidate-only scenario retained for review/import reporting; never profile input. */
  scenario?: string;
  /**
   * The card's standard `system_prompt` (v2/v3), carried as bounded candidate
   * text and copied into the profile as the companion's `characterVoice` so the
   * card's own performance directive reaches the model. Rendered AFTER the Host
   * floor, in its own labelled section, and never able to loosen it.
   */
  systemPrompt?: string;
  /**
   * The card's standard `post_history_instructions` (v2/v3), carried verbatim as
   * bounded candidate text so the service can keep it as the companion's own
   * durable record. It is the card's closing direction - the ST spec injects it
   * AFTER the history - so it is stored beside her scenario and her openings and
   * is deliberately not a profile field and not prompt input here.
   */
  postHistoryInstructions?: string;
  /**
   * The card's open-by-design `extensions` object, carried verbatim (bounded and
   * deep-frozen) so a consumer can read `extensions.gamebuddy.stardew` — the
   * companion's Stardew sprite mapping and stamina thresholds. Never interpreted
   * as instructions and never executed.
   */
  extensions?: Readonly<Record<string, unknown>>;
  /**
   * The card's fields this product does not interpret, carried verbatim (bounded and deep-frozen) so the
   * service can keep them as her own `card-metadata.json` and the export can write them back. This is where
   * the compatibility manifest's `preserved_opaque` classification is performed rather than merely reported.
   */
  preservedFields?: Readonly<Record<string, unknown>>;
  worldBookCandidates: readonly WorldBookEntry[];
  /**
   * The card's own `character_book.scan_depth`, when it declared a usable one.
   * It bounds how many of the newest visible messages per-turn World Info
   * selection scans, and rides the book into `worldbook.json`; absent means the
   * Host applies its documented default depth.
   */
  worldBookScanDepth?: number;
}>;
export type StCardImportReport = Readonly<{
  source: "json" | "png";
  format?: "st-v2" | "st-v3";
  candidate?: StCardImportCandidate;
  /** Soft hints for a frontend notice (never a gate) - see StCardImportPreview. */
  softHints: readonly Readonly<{ field: StCardPersonaField; chars: number }>[];
  /** Bounded, counted losses. An import that drops material says so here. */
  losses: readonly StCardImportLoss[];
  dispositions: readonly StCardImportDisposition[];
}>;

export type StCardImportPreview = Readonly<{
  format: "st-v2" | "st-v3";
  profileCandidate: Readonly<{
    profileId: string;
    identity: Readonly<{ name: string; role: string; continuity: string }>;
    persona?: IdentityProfile["persona"];
    examples: readonly Readonly<{ user: string; companion: string }>[];
    firstGreeting?: string;
    /**
     * The card's declarative behaviour hooks, lifted out of `extensions.gamebuddy.stardew.behaviour_hooks` because they are a PROFILE fact
     * (what the body may do on its own) rather than inert card data. Absent is the empty set, which is the card an older
     * author wrote.
     */
    behaviourHooks?: readonly Readonly<{
      point: string;
      actionId: string;
      edge: "enter" | "leave";
      debounceMs: number;
    }>[];
    /** The card's other openings, beside the default. These are Thread History
     *  (a new chat's first assistant message), never Stable Prefix Context. */
    alternateGreetings?: readonly string[];
  }>;
  /** Candidate-only scenario is deliberately outside the profile candidate. */
  scenario?: string;
  /** The card's standard `system_prompt`, review-visible candidate data that
   *  becomes the companion's `characterVoice` (rendered after the floor, at the
   *  reader, like every other authored field). */
  systemPrompt?: string;
  /** The card's standard `post_history_instructions`, carried verbatim and bounded. */
  postHistoryInstructions?: string;
  /** The card's open-by-design `extensions` object, carried inert and verbatim. */
  extensions?: Readonly<Record<string, unknown>>;
  /** The card's fields this product does not interpret, carried inert and verbatim. */
  preservedFields?: Readonly<Record<string, unknown>>;
  worldBookCandidates: readonly WorldBookEntry[];
  /** The card's own `character_book.scan_depth`, when it declared a usable one. */
  worldBookScanDepth?: number;
  unsupportedFields: readonly string[];
  /** The bounded, counted losses this card's import took - never silent. */
  losses: readonly StCardImportLoss[];
  /** Soft hints for a frontend notice (never a gate): unusually long persona
   *  fields that may raise per-turn token use. The player decides. */
  softHints: readonly Readonly<{ field: StCardPersonaField; chars: number }>[];
}>;

/**
 * Safely decodes a bounded ST V2/V3 JSON payload or PNG metadata. The result
 * consists exclusively of inert data candidates; no field is executed, placed
 * into a prompt, fetched, or otherwise interpreted as instructions.
 */
export function decodeStCard(input: string | Uint8Array): StCardImportReport {
  const bytes = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  const source = isPng(bytes) ? "png" : "json";
  const maxInputBytes =
    source === "png" ? ST_CARD_DECODER_LIMITS_V1.inputBytesPng : ST_CARD_DECODER_LIMITS_V1.inputBytesJson;
  if (bytes.byteLength > maxInputBytes) return rejectedStCardImport(source, "input", "input_too_large");
  const json = source === "png" ? extractPngCardJson(bytes) : decodeUtf8(bytes);
  if (json === undefined)
    return rejectedStCardImport(source, source === "png" ? "png_metadata" : "input", "missing_or_invalid_card_payload");
  if (!hasSafeJsonShape(json)) return rejectedStCardImport(source, "input", "json_limits_exceeded");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return rejectedStCardImport(source, "input", "invalid_json");
  }
  if (!isRecord(value)) return rejectedStCardImport(source, "root", "card_must_be_an_object");
  return reportFromValue(value, source);
}

/**
 * A PNG card whose image the import could not keep, and why. This is the one
 * avatar fact the player is told about, because a companion who silently has no
 * picture reads as a card that never had one.
 *
 * There is no `too large` member on purpose: the avatar is the card file, so the
 * decoder's own PNG ceiling (`ST_CARD_DECODER_LIMITS_V1.inputBytesPng`, which is
 * also `MAX_COMPANION_AVATAR_BYTES`) bounds both, and a card past it is refused
 * whole - by name, as `input_too_large`, before any avatar question arises.
 */
export type StCardAvatarDropReason = "avatar_malformed";

/**
 * The card's own picture, decided from the bytes the card arrived as.
 *
 * The avatar IS the card: for a PNG card the image and the `tEXt` chunk carrying
 * the card are the same object, so there is nothing to extract - only a decision
 * about whether these bytes are a picture at all. A `.json` card has none
 * (`absent`), and a PNG that is not a structurally complete container (`no IHDR
 * first, no IEND, a chunk length past the end of the file`) is dropped by name
 * rather than stored as a file no browser could render. That last case is real:
 * the decoder finds its `tEXt` chunk wherever it lies, so a card can be perfectly
 * importable while its image is not a picture.
 */
export type StCardAvatarDecision =
  | Readonly<{ state: "present"; bytes: Uint8Array }>
  | Readonly<{ state: "absent" }>
  | Readonly<{ state: "dropped"; reason: StCardAvatarDropReason }>;

export function stCardAvatar(input: string | Uint8Array): StCardAvatarDecision {
  const bytes = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  if (!isPng(bytes)) return Object.freeze({ state: "absent" });
  return isCompletePngFile(bytes)
    ? Object.freeze({ state: "present", bytes })
    : Object.freeze({ state: "dropped", reason: "avatar_malformed" });
}

/** Backwards-compatible preview helper for already-decoded JSON values. */
export function previewStCard(value: unknown, fallbackProfileId = "gamebuddy.companion.imported"): StCardImportPreview {
  if (!isRecord(value)) throw new Error("invalid_st_card");
  return previewFromValue(value, fallbackProfileId);
}

/**
 * Maps an imported candidate's static persona, identity and the card's own
 * performance directive into a Host IdentityProfile, ensuring 100% Prefix Caching
 * in m[0].
 *
 * The profile carries the AUTHOR's text, macros and all - `{{char}}`, `{{user}}`,
 * `{{scenario}}` - exactly as the decoder read it, because the durable record is
 * what the card export writes back and a frozen rendering is a different character
 * in any other Tavern. Rendering happens at the READER: `renderIdentityProfile`
 * renders the whole profile through ONE macro table when it builds a prompt, and
 * `companion-profile-service` does the same for the surface a player reads.
 * Those two are the only places a card's macros resolve, so the companion's name
 * and the run's word for the player are decided by the run that reads, not the run
 * that imported - and they cannot disagree with each other.
 *
 * The same rule already governs `scenario`, `post_history_instructions` and every
 * world-book body, which is why those survive an export unchanged.
 */
export function candidateToIdentityProfile(
  previewOrCandidate: StCardImportPreview | StCardImportCandidate,
  revision = 1,
): IdentityProfile {
  const profileCandidate =
    "profileCandidate" in previewOrCandidate
      ? previewOrCandidate.profileCandidate
      : (previewOrCandidate as StCardImportPreview).profileCandidate;
  const persona =
    profileCandidate.persona === undefined
      ? undefined
      : Object.freeze({
          ...(profileCandidate.persona.core === undefined ? {} : { core: profileCandidate.persona.core }),
          ...(profileCandidate.persona.interactionStyle === undefined
            ? {}
            : { interactionStyle: profileCandidate.persona.interactionStyle }),
          ...(profileCandidate.persona.expressionStyle === undefined
            ? {}
            : { expressionStyle: profileCandidate.persona.expressionStyle }),
        });
  const examples =
    profileCandidate.examples === undefined || profileCandidate.examples.length === 0
      ? undefined
      : Object.freeze(
          profileCandidate.examples.map((example) =>
            Object.freeze({ user: example.user, companion: example.companion }),
          ),
        );
  // The card's own performance directive, verbatim; provenance is `card` until the
  // player edits it.
  const characterVoice =
    typeof previewOrCandidate.systemPrompt === "string" && previewOrCandidate.systemPrompt.length > 0
      ? Object.freeze({ text: previewOrCandidate.systemPrompt, source: "card" as const })
      : undefined;
  return Object.freeze({
    schemaVersion: 1,
    profileId: profileCandidate.profileId,
    revision,
    identity: Object.freeze({
      name: profileCandidate.identity.name,
      role: profileCandidate.identity.role,
      continuity: profileCandidate.identity.continuity,
    }),
    ...(persona === undefined ? {} : { persona }),
    ...(examples === undefined ? {} : { examples }),
    ...(characterVoice === undefined ? {} : { characterVoice }),
    // The card's hooks reach the PROFILE, which is where the Stardew side reads them from when it pushes the table to a
    // running world: without this hop the export/import round trip would carry them and the runtime would still see none.
    ...(profileCandidate.behaviourHooks === undefined ? {} : { behaviourHooks: profileCandidate.behaviourHooks }),
  });
}

function reportFromValue(value: Record<string, unknown>, source: "json" | "png"): StCardImportReport {
  let preview: StCardImportPreview;
  try {
    preview = previewFromValue(value, "gamebuddy.companion.imported");
  } catch (error) {
    // A malformed alternates entry rejects the whole decode with one bounded
    // code: a partial variant list would be a half-written greeting record.
    if (error instanceof Error && error.message === INVALID_ALTERNATE_GREETINGS)
      return rejectedStCardImport(source, "alternate_greetings", INVALID_ALTERNATE_GREETINGS);
    throw error;
  }
  const data = isRecord(value.data) ? value.data : value;
  const accepted = [
    "name",
    "description",
    "personality",
    "scenario",
    "first_mes",
    "first_message",
    "mes_example",
    "alternate_greetings",
    "character_book",
    "system_prompt",
    "post_history_instructions",
    "extensions",
  ].filter((field) => data[field] !== undefined);
  const dispositions: StCardImportDisposition[] = accepted.map((field) =>
    disposition(field, "accepted_typed", "bounded_inert_candidate"),
  );
  // The fields this product does not interpret are now actually kept, not only classified. `preserved_opaque` was a
  // disposition with no record behind it: the import reported that the author's `creator_notes`, `tags`, `creator` and
  // `character_version` were preserved while keeping none of their text. The value is the card's own, copied verbatim,
  // bounded by one constant and frozen, so the export can write it back unchanged.
  const preservedFields: Record<string, unknown> = {};
  for (const field of Object.keys(data).sort()) {
    if (isExecutableControlField(field)) {
      dispositions.push(disposition(field, "dropped_unsupported", "executable_or_prompt_control_field"));
      continue;
    }
    if (accepted.includes(field) || field === "spec") continue;
    dispositions.push(disposition(field, "preserved_opaque", "not_interpreted"));
    preservedFields[field] = data[field];
  }
  return Object.freeze({
    source,
    format: preview.format,
    candidate: Object.freeze({
      profileCandidate: preview.profileCandidate,
      ...(preview.scenario === undefined ? {} : { scenario: preview.scenario }),
      ...(preview.systemPrompt === undefined ? {} : { systemPrompt: preview.systemPrompt }),
      ...(preview.postHistoryInstructions === undefined
        ? {}
        : { postHistoryInstructions: preview.postHistoryInstructions }),
      ...(preview.extensions === undefined ? {} : { extensions: preview.extensions }),
      ...(Object.keys(preservedFields).length === 0 ? {} : { preservedFields: Object.freeze(preservedFields) }),
      worldBookCandidates: preview.worldBookCandidates,
      ...(preview.worldBookScanDepth === undefined ? {} : { worldBookScanDepth: preview.worldBookScanDepth }),
    }),
    softHints: preview.softHints,
    losses: preview.losses,
    dispositions: Object.freeze(dispositions),
  });
}

function previewFromValue(value: Record<string, unknown>, fallbackProfileId: string): StCardImportPreview {
  const data = isRecord(value.data) ? value.data : value;
  const losses = createLossLedger();
  const spec = typeof value.spec === "string" ? value.spec : typeof data.spec === "string" ? data.spec : undefined;
  const format = spec === "chara_card_v3" || spec === "ccv3" ? "st-v3" : "st-v2";
  const declaredName = boundedText(data.name, ST_CARD_DECODER_LIMITS_V1.nameBytes);
  const name = declaredName ?? "Imported Companion";
  const description = boundedMultilineText(data.description, ST_CARD_DECODER_LIMITS_V1.textBytes);
  const personality = boundedMultilineText(data.personality, ST_CARD_DECODER_LIMITS_V1.textBytes);
  const scenario = boundedMultilineText(data.scenario, ST_CARD_DECODER_LIMITS_V1.textBytes);
  const greeting =
    boundedMultilineText(data.first_mes, ST_CARD_DECODER_LIMITS_V1.textBytes) ??
    boundedMultilineText(data.first_message, ST_CARD_DECODER_LIMITS_V1.textBytes);
  const alternateGreetings = readAlternateGreetings(data.alternate_greetings);
  const parsedExamples = parseExamples(
    boundedMultilineText(data.mes_example, ST_CARD_DECODER_LIMITS_V1.examplesBytes),
    declaredName,
    losses,
  );
  // No few-shot is manufactured when the card wrote no `mes_example`. This used
  // to fold the whole opening (`first_mes`) into one example row as a "voice
  // anchor", which taught the wrong register: an opening is scene-setting prose
  // (200-500 characters on real cards), so a few-shot that IS the opening
  // teaches the model that a reply is that long, and short conversations came
  // back as long, self-narrating turns. The card format splits the two jobs -
  // `first_mes` is a Non-Permanent Token sent once when a chat opens,
  // `mes_example` is the few-shot channel - and the Host floor already carries
  // the register (`buildCompanionSystemPrompt`: first person, "Do not write long
  // speeches or essays; match the player's energy and pacing"). Like a persona
  // dimension the card never wrote, a few-shot the card never wrote is absent
  // rather than Host-authored. The opening itself is not lost: `greeting` below
  // is still the candidate's `firstGreeting`, which provisions the companion's
  // greeting set and its Message 0, and so is no import loss.
  // The card's OWN material and nothing else. `description` is who she is
  // (core); `personality` is how she treats the player (interactionStyle). The
  // ST v2/v3 spec has no expression-style field at all, so a card that never
  // wrote one simply carries none. This used to pad both missing dimensions
  // with English Host prose ("Respect the player's agency…", "Use natural
  // player-facing language…"), which rendered into the Tier-1 prefix of a
  // Chinese companion as a stiff English framework. The Host composes the
  // floor (buildCompanionSystemPrompt); a card's persona is only what the card
  // wrote.
  // Each dimension carries the card field it came from and nothing else. A card that wrote
  // only `personality` therefore keeps it as `personality` (the profile's `interactionStyle`)
  // instead of having it moved into `core`: that merge read the same on the prompt, but the
  // profile stopped recording which field the text came from, and the export writes `core`
  // back as `description` - so her author's `personality` would leave her as a description
  // nobody wrote.
  const persona: IdentityProfile["persona"] =
    description === undefined && personality === undefined
      ? undefined
      : Object.freeze({
          ...(description === undefined ? {} : { core: description }),
          ...(personality === undefined ? {} : { interactionStyle: personality }),
        });
  const worldBook = extractCharacterBook(data.character_book, format, name, losses, scenario);
  const worldBookCandidates = worldBook.entries;
  // `system_prompt` is a standard v2/v3 card field: it carries the card's own
  // performance directive (the `characterVoice` the profile renders after the
  // floor) and is review-visible. It is bounded tighter than the generic text
  // ceiling because it lands in the stable Tier-1 prefix on every turn; a longer
  // directive is refused, never truncated, and the refusal is counted below.
  const rawSystemPrompt = boundedMultilineText(data.system_prompt, ST_CARD_DECODER_LIMITS_V1.textBytes);
  const systemPrompt =
    rawSystemPrompt !== undefined && utf8Bytes(rawSystemPrompt) > ST_CARD_DECODER_LIMITS_V1.cardVoiceBytes
      ? undefined
      : rawSystemPrompt;
  if (rawSystemPrompt !== undefined && systemPrompt === undefined)
    losses.record("system_prompt", "character_voice_too_long", 1);
  // `post_history_instructions` is the card's own closing direction. It is carried
  // verbatim (macros and all: rendering is not this decoder's job) so the service
  // can keep it as her own durable record. A longer one is refused by name, never
  // truncated: half a closing direction is a different instruction from the one
  // the author wrote.
  const rawPostHistoryInstructions = boundedMultilineText(
    data.post_history_instructions,
    ST_CARD_DECODER_LIMITS_V1.textBytes,
  );
  const postHistoryInstructions =
    rawPostHistoryInstructions !== undefined &&
    utf8Bytes(rawPostHistoryInstructions) > ST_CARD_DECODER_LIMITS_V1.postHistoryInstructionsBytes
      ? undefined
      : rawPostHistoryInstructions;
  if (rawPostHistoryInstructions !== undefined && postHistoryInstructions === undefined)
    losses.record("post_history_instructions", "post_history_instructions_too_long", 1);
  // A closing direction that carries a macro this product deliberately leaves literal (`{{time}}`) is
  // omitted WHOLE at assembly (catalog-service's `survivingMacros`), so the review says so here, while
  // the player can still edit the card: the record is stored verbatim and nothing else can report it.
  //
  // Classification, not a render. `isLeftLiteralStandardMacro` is exactly the bucket that survives
  // EVERY table this product builds, so this seam needs no second copy of the macro table and cannot
  // disagree with the catalogue's own answer; `{{char}}`/`{{user}}` ARE filled at render, and naming
  // either as a loss would be a false statement about the card the player wrote.
  if (postHistoryInstructions !== undefined) {
    const leftLiteral = unrenderedMacros(postHistoryInstructions).filter(isLeftLiteralStandardMacro);
    if (leftLiteral.length > 0)
      losses.record("post_history_instructions", "unrenderable_post_history_instructions", 1, {
        macros: Object.freeze(
          leftLiteral.slice(0, MAX_REPORTED_MACROS).map((token) =>
            Object.freeze({
              token:
                token.length <= MAX_REPORTED_MACRO_TOKEN_CHARS ? token : token.slice(0, MAX_REPORTED_MACRO_TOKEN_CHARS),
              standard: true,
            }),
          ),
        ),
      });
  }
  const extensions = readInertExtensions(data.extensions);
  // The card's hooks travel in `extensions` on the wire because the character-card format has no field of its own; the
  // SHAPE is checked here (four fields, an edge, a positive debounce) and the vocabulary is judged where the Mod's surface
  // is in scope. Anything that is not an array is not a hook table, and the review step shows none.
  const behaviourHooks = readCardBehaviourHooks(extensions);
  const unsupportedFields = Object.keys(data).filter(isExecutableControlField).sort();
  // Product policy: limits only prevent physical blowup, never the player's
  // choices. Description text loads losslessly. A soft hint (not a gate) is
  // surfaced for unusually long persona fields so a frontend can show a brief
  // "this description is long (N chars), it may raise per-turn token use"
  // notice; the player decides and continues.
  const LONG_FIELD_SOFT_HINT_CHARS = 4_000;
  const longPersonaFields: Array<{ field: StCardPersonaField; chars: number }> =
    persona === undefined
      ? []
      : (
          [
            ["core", persona.core],
            ["interactionStyle", persona.interactionStyle],
            ["expressionStyle", persona.expressionStyle],
          ] as const
        )
          .flatMap(([field, text]) => (text === undefined ? [] : [[field, text.length] as const]))
          .filter(([, length]) => length > LONG_FIELD_SOFT_HINT_CHARS)
          .map(([field, length]) => Object.freeze({ field, chars: length }));
  return Object.freeze({
    format,
    profileCandidate: Object.freeze({
      profileId: idFromName(name, fallbackProfileId),
      identity: Object.freeze({
        name,
        role: "the player's game companion",
        continuity: "Maintain one continuous shared experience with the player across chat and game surfaces.",
      }),
      ...(persona === undefined ? {} : { persona }),
      // THE CARD'S HOOKS ARE A PROFILE FACT, not inert card data: they decide what the body may do on its own, so they
      // are lifted out of `extensions` (where the export writes them, because the card format has no field of its own)
      // and carried on the profile candidate the review step shows. A card that wrote none carries no field, which is
      // the empty set - and whatever else the extensions object holds keeps travelling to `card-extensions.json`
      // untouched.
      ...(behaviourHooks === undefined ? {} : { behaviourHooks }),
      examples: Object.freeze(parsedExamples),
      ...(greeting === undefined ? {} : { firstGreeting: greeting }),
      ...(alternateGreetings === undefined ? {} : { alternateGreetings }),
    }),
    softHints: Object.freeze(longPersonaFields),
    losses: losses.entries(),
    ...(scenario === undefined ? {} : { scenario }),
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(postHistoryInstructions === undefined ? {} : { postHistoryInstructions }),
    ...(extensions === undefined ? {} : { extensions }),
    worldBookCandidates: Object.freeze(worldBookCandidates),
    ...(worldBook.scanDepth === undefined ? {} : { worldBookScanDepth: worldBook.scanDepth }),
    unsupportedFields: Object.freeze(unsupportedFields),
  });
}

/**
 * Decodes a card's alternate openings (ST v2/v3 `data.alternate_greetings`, a
 * `string[]`; neither spec attaches a per-entry label). These belong to Thread
 * History - the first assistant message of a new chat - and never to the Stable
 * Prefix Context, so they leave the decoder beside the default opening and no
 * further. An absent or empty list carries no field (a card without alternates
 * decodes byte-identically to before); any malformed entry fails closed with a
 * single bounded code so no half-written variant list can be produced.
 */
function readAlternateGreetings(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(INVALID_ALTERNATE_GREETINGS);
  const greetings = value.map((entry) => {
    const text = boundedMultilineText(entry, ST_CARD_DECODER_LIMITS_V1.textBytes);
    if (text === undefined) throw new Error(INVALID_ALTERNATE_GREETINGS);
    return text;
  });
  return greetings.length === 0 ? undefined : Object.freeze(greetings);
}

function extractPngCardJson(bytes: Uint8Array): string | undefined {
  let offset = 8;
  for (let count = 0; offset + 12 <= bytes.length && count < MAX_PNG_CHUNKS; count++) {
    const length = readU32(bytes, offset);
    const type = ascii(bytes.subarray(offset + 4, offset + 8));
    offset += 8;
    if (length > ST_CARD_DECODER_LIMITS_V1.inputBytesPng || offset + length + 4 > bytes.length) return undefined;
    const chunk = bytes.subarray(offset, offset + length);
    offset += length + 4;
    const text =
      type === "tEXt"
        ? pngText(chunk)
        : type === "zTXt"
          ? pngCompressedText(chunk)
          : type === "iTXt"
            ? pngInternationalText(chunk)
            : undefined;
    if (text !== undefined) {
      const kw = text.keyword.toLowerCase();
      if (kw === "chara" || kw === "ccv3" || kw === "character") return decodeCharaValue(text.value);
    }
    if (type === "IEND") break;
  }
  return undefined;
}
function decodeCharaValue(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return trimmed;
  const cleaned = trimmed.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(cleaned) || cleaned.length % 4 !== 0) return undefined;
  return decodeUtf8(Buffer.from(cleaned, "base64"));
}
function pngText(chunk: Uint8Array): { keyword: string; value: string } | undefined {
  const split = chunk.indexOf(0);
  return split < 1
    ? undefined
    : { keyword: ascii(chunk.subarray(0, split)), value: decodeUtf8(chunk.subarray(split + 1)) ?? "" };
}
function pngCompressedText(chunk: Uint8Array): { keyword: string; value: string } | undefined {
  const split = chunk.indexOf(0);
  if (split < 1 || split + 2 > chunk.length) return undefined;
  const compressionMethod = chunk[split + 1];
  if (compressionMethod !== 0) return undefined;
  try {
    const payload = inflateSync(chunk.subarray(split + 2), {
      maxOutputLength: ST_CARD_DECODER_LIMITS_V1.inflateMaxOutputBytes,
    });
    return { keyword: ascii(chunk.subarray(0, split)), value: decodeUtf8(payload) ?? "" };
  } catch {
    return undefined;
  }
}
function pngInternationalText(chunk: Uint8Array): { keyword: string; value: string } | undefined {
  const first = chunk.indexOf(0);
  if (first < 1 || first + 3 > chunk.length) return undefined;
  const compressed = chunk[first + 1] === 1;
  if (chunk[first + 2] !== 0) return undefined;
  let offset = first + 3;
  for (let fields = 0; fields < 2; fields++) {
    const end = chunk.indexOf(0, offset);
    if (end < offset) return undefined;
    offset = end + 1;
  }
  try {
    const payload = compressed
      ? inflateSync(chunk.subarray(offset), {
          maxOutputLength: ST_CARD_DECODER_LIMITS_V1.inflateMaxOutputBytes,
        })
      : chunk.subarray(offset);
    return { keyword: ascii(chunk.subarray(0, first)), value: decodeUtf8(payload) ?? "" };
  } catch {
    return undefined;
  }
}
function hasSafeJsonShape(text: string): boolean {
  let depth = 0;
  let nodes = 0;
  let quoted = false;
  let escaped = false;
  for (const char of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      nodes++;
    } else if (char === "{" || char === "[") {
      if (++depth > MAX_JSON_DEPTH) return false;
    } else if (char === "}" || char === "]") depth--;
    if (nodes > MAX_JSON_NODES || depth < 0) return false;
  }
  return !quoted && depth === 0;
}
function rejectedStCardImport(source: "json" | "png", field: string, reason: string): StCardImportReport {
  return Object.freeze({
    source,
    softHints: Object.freeze([]),
    losses: Object.freeze([]),
    dispositions: Object.freeze([disposition(field, "rejected_invalid", reason)]),
  });
}
function disposition(
  field: string,
  classification: StCardImportClassification,
  reason: string,
): StCardImportDisposition {
  return Object.freeze({ field, classification, reason });
}
function playableKeys(value: unknown): Readonly<{ keys: readonly string[]; dropped: number }> {
  if (!Array.isArray(value)) return Object.freeze({ keys: Object.freeze([]), dropped: 0 });
  const usable = value.flatMap((key) => (typeof key === "string" ? [key.trim()] : [])).filter((key) => key.length > 0);
  const keys = Object.freeze(
    usable.filter((key) => key.length <= MAX_WORLDBOOK_KEY_CHARS).slice(0, MAX_WORLDBOOK_KEYS),
  );
  // The card's own trigger words the entry could not carry: the per-word bound
  // and the 16-key cap are bounded decisions, but a dropped trigger word is what
  // makes a keyword-gated entry unreachable, so the count is reported.
  return Object.freeze({ keys, dropped: usable.length - keys.length });
}
/** The card's keys one world-book entry carries. A cap, not a schema limit. */
const MAX_WORLDBOOK_KEYS = 16;
const MAX_WORLDBOOK_KEY_CHARS = 64;

/**
 * The card's `selectiveLogic`, SillyTavern's four modes for the secondary keys
 * (0 = AND ANY, 1 = NOT ALL, 2 = NOT ANY, 3 = AND ALL), or nothing when the card
 * declared none - the selector then applies its own documented default.
 */
function readSelectiveLogic(value: unknown): 0 | 1 | 2 | 3 | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 3
    ? (value as 0 | 1 | 2 | 3)
    : undefined;
}

/**
 * The entry's `extensions` object, which is where SillyTavern keeps its OWN settings.
 *
 * A card written by SillyTavern carries `position` (numeric), `depth`, `role`, `selectiveLogic`,
 * `case_sensitive`, `delay_until_recursion` and the recursion flags inside `entry.extensions`, and reads them back from
 * there (`ref/external/SillyTavern/public/scripts/world-info.js:5626-5670`); the spec's top-level `case_sensitive` is
 * ignored by that reader entirely. Reading only the top level therefore imported every ST-authored card with those
 * settings silently flattened - and recorded not one ledger row, which is the part that made it a lie rather than a
 * limitation. Top-level values are still accepted as a fallback, because cards written by other tools (and this
 * product's own earlier exports) put them there.
 */
function entryExtensions(raw: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const value = raw.extensions;
  return isRecord(value) ? value : {};
}

/** The first value an entry declares for one setting, from ST's own location and then from the spec's top level. */

/**
 * Whether the card placed this entry AT A DEPTH in the message history, which is a different mechanism
 * from "somewhere in her background".
 *
 * `position: "at_depth"` is the card format's own spelling and `position: 4` is SillyTavern's internal
 * numeric form, which real exported cards carry: both mean "inject this entry as a message of `role`,
 * `depth` messages from the end of the chat". That is a seam this product does not have - an entry
 * reaches the prompt either inside the always-on background block or as a per-turn volatile source
 * (`catalog-service.ts`), never interleaved into the message list - so the placement is REMAPPED
 * (`depthRemapRegion`) and the depth itself recorded as not honoured.
 *
 * The remaining positions (`before_char`, `after_char`, and SillyTavern's 0-3) all choose a place
 * relative to the character card, and this product has no character-card block to be before or after:
 * every entry joins the book's one background block, so there is no choice there to lose. `depth` and
 * `role` alone are reported because neither means anything outside an at-depth entry.
 */
function isSupportedTurnTailDepthPlacement(
  raw: Readonly<Record<string, unknown>>,
  extensions: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean {
  const position = extensions.position ?? raw.position;
  const depth = extensions.depth ?? raw.depth;
  const role = extensions.role ?? raw.role;
  return (
    raw.constant !== true &&
    keys.length > 0 &&
    (position === "at_depth" || position === 4) &&
    (depth === undefined || depth === 0) &&
    role === undefined
  );
}

function declaresDepthPlacement(
  raw: Readonly<Record<string, unknown>>,
  extensions: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean {
  if (isSupportedTurnTailDepthPlacement(raw, extensions, keys)) return false;
  return (
    raw.position === "at_depth" ||
    raw.position === 4 ||
    raw.depth !== undefined ||
    raw.role !== undefined ||
    // ST's own spelling of the same placement, read from where ST writes it (`world-info.js:5626-5670`).
    extensions.position === 4 ||
    extensions.depth !== undefined ||
    extensions.role !== undefined
  );
}

/** One book's at-depth placements, counted as each is decided: how many were placed, and where each went. */
type DepthPlacementTally = { placed: number; prefix: number; perTurn: number };

/**
 * Which cache-safe region an at-depth entry is remapped into, decided from the CARD's own fields.
 *
 * An entry the card marked `constant: true`, or one whose trigger list came out empty (`playableKeys`),
 * was meant to stand in every conversation: SillyTavern's `keys` are what gates an entry and `at_depth`
 * only says where a standing entry goes, so such an entry can never be selected per turn and becomes
 * always-on background - the stable prefix. An entry WITH trigger words is situational, so it stays a
 * per-turn volatile candidate and appears on the turns whose words it answers. Neither region
 * reproduces `depth` or `role`; that shortfall is its own ledger row (`worldbook_entry_position_unsupported`).
 */
function depthRemapRegion(raw: Readonly<Record<string, unknown>>, keys: readonly string[]): "prefix" | "per_turn" {
  return raw.constant === true || keys.length === 0 ? "prefix" : "per_turn";
}

/**
 * Counts one entry's at-depth placement and returns the region it is remapped into, or nothing when the card
 * placed it nowhere in particular. The counting lives here rather than in the entry loop so `extractCharacterBook`
 * keeps its own complexity to the card's shapes instead of to the ledger's three rows.
 */
function tallyDepthPlacement(
  tally: DepthPlacementTally,
  raw: Readonly<Record<string, unknown>>,
  extensions: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): "prefix" | "per_turn" | undefined {
  if (!declaresDepthPlacement(raw, extensions, keys)) return undefined;
  tally.placed += 1;
  const region = depthRemapRegion(raw, keys);
  if (region === "prefix") tally.prefix += 1;
  else tally.perTurn += 1;
  return region;
}

function extractCharacterBook(
  value: unknown,
  format: "st-v2" | "st-v3",
  charName: string,
  losses: StCardImportLossLedger,
  scenario: string | undefined,
): Readonly<{ entries: readonly WorldBookEntry[]; scanDepth?: number }> {
  if (!isRecord(value) || utf8Bytes(JSON.stringify(value)) > ST_CARD_DECODER_LIMITS_V1.characterBookBytes)
    return Object.freeze({ entries: Object.freeze([]) });
  // The card's own recent-message scan window. Only a usable positive integer
  // inside the Host bound is carried; anything else leaves the book undeclared
  // and the Host applies its documented default depth rather than a widened one.
  const declaredScanDepth = value.scan_depth;
  const scanDepth =
    typeof declaredScanDepth === "number" &&
    Number.isSafeInteger(declaredScanDepth) &&
    declaredScanDepth >= 1 &&
    declaredScanDepth <= MAX_WORLDBOOK_SCAN_DEPTH
      ? declaredScanDepth
      : undefined;
  const entries = Array.isArray(value.entries)
    ? value.entries
    : isRecord(value.entries)
      ? Object.values(value.entries)
      : undefined;
  if (entries === undefined) return Object.freeze({ entries: Object.freeze([]) });
  const candidates: WorldBookEntry[] = [];
  let unreadableContent = 0;
  let truncatedKeys = 0;
  let truncatedSecondaryKeys = 0;
  const depthPlacement: DepthPlacementTally = { placed: 0, prefix: 0, perTurn: 0 };
  let regexKeyEntries = 0;
  let recursionOnlyEntries = 0;
  let caseSensitiveEntries = 0;
  entries.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    // The card's own `enabled: false` is the author switching one entry off. That is a state
    // of the entry, not a reason to lose it: the reviewed book is the player's too, and an
    // entry dropped here could never be switched back on. It is imported disabled, and a
    // disabled entry reaches no context at all (`worldbook.ts`, `catalog-service.ts`).
    const disabled = raw.enabled === false;
    const content = boundedMultilineText(raw.content, ST_CARD_DECODER_LIMITS_V1.characterBookEntryBytes);
    if (content === undefined) {
      // Content the card DID write but this import cannot read: beyond the
      // declared entry bound, the wrong type, or carrying control characters.
      if (raw.content !== undefined) unreadableContent += 1;
      return;
    }
    const authoredTitle =
      boundedText(raw.comment, ST_CARD_DECODER_LIMITS_V1.characterBookTitleBytes) ??
      boundedText(raw.name, ST_CARD_DECODER_LIMITS_V1.characterBookTitleBytes) ??
      `Imported background ${index + 1}`;
    // Card macros are part of the format, and rendering them is the READER's job, not this
    // decoder's: every reader renders at its own seam (`worldbook.ts:231-232` for the World Info
    // tools, `catalog-service.ts:630-631` for the authored-context catalog,
    // `companion-world-book-service.ts:155` for the surface), and the world book's own edit path
    // already keeps the authored body for exactly this reason
    // (`companion-world-book-service.ts:346`). Storing the rendered text here froze ONE run's
    // rendering into her book - `{{char}}` became 琥珀 - and the card export writes that stored
    // text straight back, so a re-exported card no longer said `{{char}}` and was no longer the
    // same character in another Tavern.
    //
    // The entry is stored VERBATIM, whatever macros it carries - and this decoder renders it for no
    // reason, not even as a probe. A probe asked "can this be rendered?" with one table and one
    // context, and answered for every reader at once: a card writing `现在是{{time}}` or
    // `{{random::安静::话多}}` - both legal Tavern macros, `random` among them implemented by this
    // product's own evaluator (`preset-macros.ts`) - lost the whole entry, and an entry mentioning
    // `{{description}}` lost it too because this probe held the card's name but not its description.
    // The question has no answer here: which macro a reader can fill is a fact about THAT reader's
    // table and THAT turn's context, so each seam decides (`worldbook.ts` keeps a bucket-2 macro
    // literal rather than dropping the player's entry; the Game catalog omits a source it cannot
    // publish, named at that seam). Nothing is lost at import, so nothing is reported as lost.
    const title = renderWorldBookText(authoredTitle, { char: charName, scenario });
    // The card's OWN trigger words. The title is the author-facing `comment` ("大肥鱼家族"), while a
    // player says "大肥鱼"; volatile selection matches `corpus.includes(key)`, so dropping `keys` made
    // every keyword-gated entry unreachable no matter how correct the rest of the chain was.
    //
    // Carried only when the card actually supplied usable words: the worldbook validator treats an
    // EMPTY key list as invalid, so a card declaring `keys: []` must read as "no trigger words"
    // (the field stays absent) rather than as a malformed entry.
    const { keys, dropped } = playableKeys(raw.keys);
    truncatedKeys += dropped;
    // The card's SECONDARY trigger words and the logic that combines them. Reading only
    // `keys` and dropping these made an authored "only when this other word is also said"
    // rule unreachable: the selector implements all four modes, but no imported entry
    // ever reached it with a secondary gate.
    const { keys: secondaryKeys, dropped: droppedSecondaryKeys } = playableKeys(raw.secondary_keys);
    truncatedSecondaryKeys += droppedSecondaryKeys;
    // SillyTavern's own settings, read from where SillyTavern writes them: `entry.extensions`
    // (`ref/external/SillyTavern/public/scripts/world-info.js:5626-5670`). A top-level value is still honoured, because
    // cards written by other tools put it there, and ST's own `originalData` round trip can leave both spellings on one
    // entry; the `extensions` copy wins because that is the one ST itself reads back.
    const extensions = entryExtensions(raw);
    const selectiveLogic = readSelectiveLogic(extensions.selectiveLogic) ?? readSelectiveLogic(raw.selectiveLogic);
    // Three SETTINGS of this entry that no member of `WorldBookEntry` can hold, each counted so the ledger
    // names it instead of the entry arriving flattened. They are counted, not resolved: the entry is the
    // player's either way, and none of these is a reason to lose it.
    //
    // The two recursion flags the format also carries are deliberately NOT among them. `exclude_recursion`
    // ("do not scan this entry's content for other entries' keys") and `prevent_recursion` ("do not
    // activate this entry from another entry") forbid something no selector in this product does, so an
    // entry that asks for either already has exactly what it asked for. `delay_until_recursion` is the
    // opposite request - "activate me only on a chained pass" - and with no chained pass it can never be
    // activated at all, which IS a loss.
    // An at-depth entry is remapped into the region its own fields choose: standing background rides the
    // stable prefix, a triggered one stays a per-turn candidate. `depth` and `role` are still named as a
    // loss of their own below - the entry is delivered, just not where the card put it.
    const depthRemap = tallyDepthPlacement(depthPlacement, raw, extensions, keys);
    const tailDepthPlacement = isSupportedTurnTailDepthPlacement(raw, extensions, keys);
    if (raw.use_regex === true) regexKeyEntries += 1;
    if (extensions.delay_until_recursion === true || raw.delay_until_recursion === true) recursionOnlyEntries += 1;
    // CASE-SENSITIVE MATCHING IS THE ONE SETTING WITH NO MEMBER IN `WorldBookEntry` AND NO SUBSTITUTE: this product's
    // selection is `corpus.includes(key)`, which is case-sensitive by accident of the corpus it is handed and case-blind
    // by every other measure. A card that asked for either polarity is therefore counted here under the field ST itself
    // reads (the spec's top-level `case_sensitive` is ignored by ST, so a card writing only that one asked for nothing).
    if (extensions.case_sensitive === true) caseSensitiveEntries += 1;
    candidates.push(
      Object.freeze({
        entryId: `st-${format}-${index + 1}`,
        title,
        content,
        scope: "setting" as const,
        provenance: "st-card-import" as const,
        tokenBudget: "small" as const,
        // The card's own always-on flag survives the projection: a card author
        // who wrote `constant: true` means "the companion always carries this",
        // and that review-visible membership is what the Game surface later
        // materializes into the m[0] lorebook_constant source. Keyword-gated
        // entries (constant false) stay behind the lookup tools.
        // An at-depth entry with no trigger words is the same fact stated as a placement instead of a flag,
        // so the remap sets it here: it becomes the always-on background it asked to be, in the prefix.
        ...(raw.constant === true || depthRemap === "prefix" ? { constant: true } : {}),
        // Absent means enabled, so only the switched-off state is stored: an entry the card
        // shipped live carries no field to disagree with it.
        ...(disabled ? { enabled: false } : {}),
        ...(keys.length === 0 ? {} : { keys }),
        ...(secondaryKeys.length === 0 ? {} : { secondaryKeys }),
        ...(selectiveLogic === undefined ? {} : { selectiveLogic }),
        ...(tailDepthPlacement ? { position: "at_depth" as const, depth: 0 } : {}),
      }),
    );
  });
  losses.record("character_book.entries", "worldbook_entry_content_unreadable", unreadableContent);
  losses.record("character_book.keys", "worldbook_keys_truncated", truncatedKeys);
  losses.record("character_book.secondary_keys", "worldbook_keys_truncated", truncatedSecondaryKeys);
  losses.record("character_book.position", "worldbook_entry_position_unsupported", depthPlacement.placed);
  losses.record("character_book.position", "worldbook_entry_depth_remapped_to_prefix", depthPlacement.prefix);
  losses.record("character_book.position", "worldbook_entry_depth_remapped_to_per_turn", depthPlacement.perTurn);
  losses.record("character_book.keys", "worldbook_regex_keys_unsupported", regexKeyEntries);
  losses.record(
    "character_book.delay_until_recursion",
    "worldbook_recursion_only_entry_unreachable",
    recursionOnlyEntries,
  );
  losses.record("character_book.case_sensitive", "worldbook_case_sensitivity_unsupported", caseSensitiveEntries);
  return Object.freeze({
    entries: Object.freeze(candidates),
    ...(scanDepth === undefined ? {} : { scanDepth }),
  });
}
/**
 * How one example block is separated from the next.
 *
 * `<START>` is the spec's own explicit separator, so a card that wrote one is
 * split on it alone. A card without `<START>` separates blocks with a new
 * speaker turn, and the boundary is the next USER label (the labels this decoder
 * accepts). It is deliberately NOT a blank line: an example reply may span
 * paragraphs, and the old `\n{2,}` split cut such a reply in two and recorded its
 * tail as an unparsed block. For the same reason it is not the companion's label
 * either - splitting there would divide the very pair the decoder needs and lose
 * every clean card.
 *
 * A block is NOT one exchange. The ST format lets one `<START>` block hold a card's
 * whole form teaching - several back-and-forth turns - so `parseExamples` walks every
 * speaker of a block and this boundary only has to be wide enough not to cut one in two.
 */
const EXAMPLE_BLOCK_SEPARATOR = /<START>/u;
/** The ST spec's own two speakers, as the label alternations the example parser builds from. */
const EXAMPLE_USER_LABELS = "\\{\\{user\\}\\}|You|User";
const EXAMPLE_COMPANION_LABELS = "\\{\\{char\\}\\}|Character|Assistant";
/**
 * What separates a speaker's label from the line they say.
 *
 * A Chinese-authored card writes the full-width colon (`{{user}}：你好`) - it is the normal
 * punctuation in that community's cards - and only the half-width one was accepted, so the label
 * matched no speaker at all and the card's every `<START>` block was dropped whole as
 * `unparsed_example_blocks`. The two are the same separator to a reader, so both are accepted.
 *
 * It is ONE constant because three places read it - the turn's own label, the lookahead that ends the
 * turn, and the block boundary a card without `<START>` is split on. Widened in one and not the
 * others, a block that mixed the two separators parsed halfway: the turn ran past the labels after
 * it and swallowed their text.
 */
const EXAMPLE_SPEAKER_COLON = "[:：]";
const EXAMPLE_TURN_BOUNDARY = new RegExp(
  `(?=(?:^|\\n)\\s*(?:${EXAMPLE_USER_LABELS})\\s*${EXAMPLE_SPEAKER_COLON})`,
  "iu",
);

/**
 * Escapes a card-authored string for literal use inside a RegExp source.
 *
 * Without it a card named `A.B` makes `.` a wildcard that accepts `AxB: ...` as
 * her own label, and a card named `Amber (she/her)` has its parentheses read as a
 * group so her real label never matches. The escaped set is exactly the RegExp
 * syntax characters, which is also what keeps the pattern valid under the `u`
 * flag (an unescaped `{` is an "incomplete quantifier" there).
 */
function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** One speaker's turn of one block: who spoke, and what the block gave them to say. */
type ExampleTurn = Readonly<{ speaker: "user" | "companion"; text: string }>;

/**
 * The one regex a block is walked with, speaker by speaker.
 *
 * The player's labels are capture group 1 and the companion's group 2, and exactly one of
 * the two is defined per match, so a turn is identified by which alternative matched rather
 * than by where it sits in the text. The text of a turn runs to the next accepted speaker
 * label, which is what keeps a reply that spans paragraphs whole.
 *
 * The companion's labels are the spec's own (`{{char}}`/`Character`/`Assistant`) plus the
 * card's declared name, because real cards label her with it: `琥珀: "早安"` and
 * `Amber: "morning"` are the shape the Chinese and English communities both ship, and the
 * name is the very label the profile renders her own examples under. Reading only the spec
 * labels dropped every such block as `unparsed_example_blocks`, so the companion lost all of
 * her few-shot dialogue. The name is RegExp-escaped (see `escapeRegExpLiteral`).
 *
 * The player keeps the spec's own labels only. A v2/v3 card carries no player name at all -
 * `{{user}}` is resolved by the chat front end at render time - so there is no name to add,
 * and a card that labels the player with one it invented loses that block as before.
 */
function exampleTurnPattern(declaredName: string | undefined): RegExp {
  const companionLabels =
    declaredName === undefined
      ? EXAMPLE_COMPANION_LABELS
      : `${EXAMPLE_COMPANION_LABELS}|${escapeRegExpLiteral(declaredName)}`;
  const anySpeaker = `(?:(?:${EXAMPLE_USER_LABELS})|(?:${companionLabels}))`;
  return new RegExp(
    `(?:(?:${EXAMPLE_USER_LABELS})\\s*${EXAMPLE_SPEAKER_COLON}\\s*([\\s\\S]*?)(?=${anySpeaker}\\s*${EXAMPLE_SPEAKER_COLON}|$))|(?:(?:${companionLabels})\\s*${EXAMPLE_SPEAKER_COLON}\\s*([\\s\\S]*?)(?=${anySpeaker}\\s*${EXAMPLE_SPEAKER_COLON}|$))`,
    "giu",
  );
}

/** Every accepted speaker turn of one block, in the order the block wrote them. */
function exampleTurns(part: string, pattern: RegExp): readonly ExampleTurn[] {
  const turns: ExampleTurn[] = [];
  for (const match of part.matchAll(pattern)) {
    // A label with nothing under it carries nothing, and is not a turn: keeping it would let
    // an empty line decide where the exchange around it breaks.
    const text = (match[1] ?? match[2] ?? "").trim();
    if (text.length === 0) continue;
    turns.push(Object.freeze({ speaker: match[1] === undefined ? "companion" : "user", text }));
  }
  return Object.freeze(turns);
}

/**
 * The exchanges one block's turns make, and whether the block was read whole.
 *
 * Turns are paired two at a time in the order the block wrote them, and a pair takes
 * whichever speaker came first, so a block that opens with her line - the shape real cards
 * ship (`琥珀: "早安"\nYou: 嗯。`) - pairs her line with the player's answer instead of
 * losing it.
 *
 * Consecutive lines by the COMPANION are one utterance, and are joined before pairing. A card that
 * writes
 *
 *     {{char}}: *拉开门*
 *     {{char}}: 进来坐吧
 *     You: 好
 *
 * is teaching her register across two lines of the same speech - an action beat, then the line. Reading
 * the second line as "the block stopped alternating" threw the whole block away, which is the sample a
 * card exists to teach, and the opposite of what the loss ledger is for. Joining keeps every character
 * the author wrote and adds only the line break between them.
 *
 * Two lines by the PLAYER in a row stay a loss, deliberately. Her two lines are one utterance; his two
 * lines are two separate messages, and the (user, companion) pair this decoder produces has no boundary
 * to put between them - inventing one would be the silent reshaping the ledger exists to prevent.
 *
 * A block that ends mid-exchange, or that carries no accepted speaker at all, is still reported by
 * `parseExamples` as lost.
 */
function pairExampleTurns(turns: readonly ExampleTurn[]): Readonly<{
  exchanges: readonly Readonly<{ user: string; companion: string }>[];
  complete: boolean;
}> {
  const merged: ExampleTurn[] = [];
  for (const turn of turns) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.speaker === "companion" && turn.speaker === "companion")
      merged[merged.length - 1] = Object.freeze({ speaker: "companion", text: `${last.text}\n${turn.text}` });
    else merged.push(turn);
  }
  const exchanges: Readonly<{ user: string; companion: string }>[] = [];
  let index = 0;
  while (index + 1 < merged.length) {
    const first = merged[index]!;
    const second = merged[index + 1]!;
    // Only the player's repeated line can still reach this after the join above; her repeats were
    // merged, so a block that stops alternating is a block whose player spoke twice with no answer
    // between, and there is nothing honest to pair it with.
    if (first.speaker === second.speaker)
      return Object.freeze({ exchanges: Object.freeze(exchanges), complete: false });
    const user = first.speaker === "user" ? first : second;
    const companion = first.speaker === "companion" ? first : second;
    exchanges.push(Object.freeze({ user: user.text, companion: companion.text }));
    index += 2;
  }
  // No turn at all is the one shape with nothing to read, so it is not "complete"; a
  // leftover turn is a block that ended mid-exchange.
  return Object.freeze({ exchanges: Object.freeze(exchanges), complete: merged.length > 0 && index === merged.length });
}

function parseExamples(
  value: string | undefined,
  declaredName: string | undefined,
  losses: StCardImportLossLedger,
): readonly Readonly<{ user: string; companion: string }>[] {
  if (value === undefined) return [];
  const pattern = exampleTurnPattern(declaredName);
  const blocks = (value.includes("<START>") ? value.split(EXAMPLE_BLOCK_SEPARATOR) : value.split(EXAMPLE_TURN_BOUNDARY))
    .map((part) => part.trim())
    .filter(Boolean);
  const parsed: Readonly<{ user: string; companion: string }>[] = [];
  let lostBlocks = 0;
  for (const part of blocks) {
    const { exchanges, complete } = pairExampleTurns(exampleTurns(part, pattern));
    parsed.push(...exchanges);
    if (!complete) lostBlocks += 1;
  }
  // The accepted speaker labels are the ST spec's own two speakers - `{{user}}`/
  // `You`/`User` for the player and `{{char}}`/`Character`/`Assistant` for the
  // companion, case-insensitively - plus the card's own declared name for the
  // companion. A card whose examples use any other label - a player name the card
  // invented, a third participant - loses that block, and a card's own form
  // teaching may be nothing BUT those blocks, so the loss is reported with its
  // count rather than vanishing.
  //
  // The count is BLOCKS: a block that yielded its first exchange and then ran out of
  // alternating turns is one lost block, not a loss per turn, because the block is the
  // unit the card wrote and the exchange it did yield is still carried above.
  losses.record("mes_example", "unparsed_example_blocks", lostBlocks);
  return Object.freeze(parsed);
}
/**
 * Fields whose values are executable or prompt-placement controls: the Host
 * never interprets them and a companion surface must never execute them. These
 * are the only fields the decoder drops.
 *
 * `system_prompt`, `post_history_instructions` and `extensions` are deliberately
 * NOT here: `system_prompt` is a standard card field carried as the companion's
 * `characterVoice` (and review-visible), `post_history_instructions` is her own
 * closing direction carried as her own record, `extensions` is open by design and
 * carried verbatim, and any other field that maps nowhere is classified
 * `preserved_opaque` rather than silently dropped.
 */
function isExecutableControlField(key: string): boolean {
  return /^(?:regex(?:es)?|macros?|stscript|script|quick_?repl(?:ies)?|html|prompt_?order)$/iu.test(key);
}

/**
 * Carries a card's open-by-design `extensions` object as bounded inert data.
 *
 * The value is JSON round-tripped and deep-frozen, so it is a private copy that
 * cannot be mutated back into the import, and its text is bounded by the same
 * 8192-character ceiling a reviewed candidate field carries.
 */
const MAX_INERT_EXTENSIONS_CHARS = ST_CARD_DECODER_LIMITS_V1.cardExtensionsJsonChars;
/**
 * The hooks a card carries under its open-by-design `extensions`, or `undefined` when it carries none.
 *
 * <p>
 * It reads the SHAPE only, and it is deliberately tolerant at this boundary: the import's job is to carry what the card
 * wrote, and refusing an import over a hook belongs to the review step that can name the field. A malformed table is
 * reported as no hooks - which is the empty set an old card has - rather than crashing a decode.
 * </p>
 */
function readCardBehaviourHooks(
  extensions: Readonly<Record<string, unknown>> | undefined,
): readonly Readonly<{ point: string; actionId: string; edge: "enter" | "leave"; debounceMs: number }>[] | undefined {
  const raw = readCardHooks(extensions);
  if (!Array.isArray(raw)) return undefined;
  const hooks: { point: string; actionId: string; edge: "enter" | "leave"; debounceMs: number }[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as Record<string, unknown>;
    const point = candidate["point"];
    const actionId = candidate["actionId"];
    const edge = candidate["edge"];
    const debounceMs = candidate["debounceMs"];
    if (typeof point !== "string" || typeof actionId !== "string") continue;
    if (edge !== "enter" && edge !== "leave") continue;
    if (typeof debounceMs !== "number" || !Number.isSafeInteger(debounceMs) || debounceMs <= 0) continue;
    hooks.push({ point, actionId, edge, debounceMs });
  }
  return hooks.length === 0 ? undefined : Object.freeze(hooks);
}

function readInertExtensions(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!isRecord(value) || Object.keys(value).length === 0) return undefined;
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (text.length === 0 || text.length > MAX_INERT_EXTENSIONS_CHARS) return undefined;
  return deepFreezeInert(JSON.parse(text)) as Readonly<Record<string, unknown>>;
}
function deepFreezeInert(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value as Record<string, unknown>)) deepFreezeInert(child);
  return Object.freeze(value);
}
function idFromName(name: string, fallback: string): string {
  const id = name
    .toLocaleLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 96);
  return id.length > 0 ? `gamebuddy.companion.${id}` : fallback;
}
function boundedText(value: unknown, max: number): string | undefined {
  return typeof value === "string" &&
    utf8Bytes(value) > 0 &&
    utf8Bytes(value) <= max &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(value)
    ? value
    : undefined;
}
function boundedMultilineText(value: unknown, max: number): string | undefined {
  return typeof value === "string" &&
    utf8Bytes(value) > 0 &&
    utf8Bytes(value) <= max &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)
    ? value
    : undefined;
}
function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}
function decodeUtf8(value: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    return undefined;
  }
}
function isPng(value: Uint8Array): boolean {
  return value.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, index) => value[index] === byte);
}
function readU32(value: Uint8Array, offset: number): number {
  return ((value[offset]! << 24) >>> 0) + (value[offset + 1]! << 16) + (value[offset + 2]! << 8) + value[offset + 3]!;
}
function ascii(value: Uint8Array): string {
  return String.fromCharCode(...value);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

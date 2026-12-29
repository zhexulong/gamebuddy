import { createHash } from "node:crypto";
import { join } from "node:path";
import { canonicalJson, type TavernArtifactStore } from "./artifact-store.js";
import { ST_CARD_DECODER_LIMITS_V1 } from "./compatibility-manifest.v1.js";
import {
  hasUnrenderedMacro,
  namedMacros,
  renderMacros,
  renderWorldBookText,
  survivingMacros,
  type MacroTable,
} from "./macro-engine.js";
import { readCompanionPostHistoryInstructions } from "./post-history-instructions.js";
import type { GameSessionPresetPrompt } from "./preset-game-session.js";
import { decidePresetTailBlock } from "./preset-tail-block.js";
import type {
  ChatThread,
  TavernStableArtifactBinding,
  TavernStableManagedWorldInfoBinding,
  TavernStableWorldBookBinding,
  TavernStableWorldInfoBinding,
} from "./chat-thread-store.js";
import { type TavernPaths, tavernRevisionPath } from "./tavern-paths.js";
import { type DialogueExamples, type Scenario, type UserPersona, validateTavernArtifact } from "./types.js";
import {
  isWorldBookSurfaceVisible,
  type WorldBookBinding,
  type WorldBookPosition,
  type WorldBookSurface,
} from "../worldbook.js";

export type TavernStableContextBinding = Readonly<{
  continuityId: string;
  sessionId: string;
  surface: "tavern" | "game";
  threadId: string;
  profile: Readonly<{ profileId: string; revision: number; canonicalHash: string }>;
}>;
export type TavernAuthoredContextCatalog = Readonly<{
  version: "gamebuddy-authored-context-catalog/v2";
  scope: TavernStableContextBinding;
  canonicalHash: string;
  /**
   * The card's closing direction (`post_history_instructions`), as her own record holds
   * it, rendered through the run's macro table.
   *
   * It rides BESIDE the body `canonicalHash` covers, which is where the fork reads it
   * (`gamebuddy-stable-context-source.ts`): the text renders after the transcript, so it
   * must not be able to bust the cached m[0] prefix. An edit therefore reaches the next
   * materialization with the hash unchanged - freshness comes from re-materializing her
   * record and replacing the publication, never from the hash moving.
   */
  postHistoryInstructions?: string;
  stableSources: readonly Readonly<{
    sourceId: string;
    kind: "persona" | "scenario" | "dialogue_examples" | "lorebook_constant";
    revision: string;
    canonicalHash: string;
    content: string;
    budgetTokens: number;
    totalOrderKey: string;
    provenance: string;
  }>[];
  volatileSources: readonly Readonly<{
    sourceId: string;
    kind: "lorebook_entry";
    revision: string;
    canonicalHash: string;
    content: string;
    budgetTokens: number;
    totalOrderKey: string;
    provenance: string;
    /** Selection-only metadata; stripped before durable turn persistence. */
    selectionKeys: readonly string[];
    secondaryKeys?: readonly string[];
    selectiveLogic?: 0 | 1 | 2 | 3;
    position?: WorldBookPosition;
    depth?: number;
  }>[];
}>;
export type TavernCompanionWorldBookSource = Readonly<{
  binding: TavernStableWorldBookBinding;
  alwaysOnPremise: string;
  premiseSurface?: WorldBookSurface;
  /** Reviewed always-on entries (card `constant: true`); ride the stable source. */
  constantEntries?: readonly Readonly<{
    entryId: string;
    title: string;
    content: string;
    surface?: WorldBookSurface;
  }>[];
  /** Keyword-gated entries; stay out of the stable prefix, become volatile candidates. */
  keywordEntries?: readonly Readonly<{
    entryId: string;
    title: string;
    content: string;
    surface?: WorldBookSurface;
    keys?: readonly string[];
    /** The card's secondary gate; only meaningful beside `keys` and applied through `selectiveLogic`. */
    secondaryKeys?: readonly string[];
    selectiveLogic?: 0 | 1 | 2 | 3;
    position?: WorldBookPosition;
    depth?: number;
  }>[];
}>;
/** Managed World Info is source-aware and uses exact repository revision content. */
export type TavernManagedWorldInfoSource = Readonly<{
  binding: TavernStableManagedWorldInfoBinding;
  content: string;
}>;
type TavernWorldInfoSource = TavernCompanionWorldBookSource | TavernManagedWorldInfoSource;
/**
 * The two World Info layers one Chat turn assembles. They coexist and neither
 * displaces the other: layer 1 is the companion's own reviewed Card book - part
 * of who she is, always applied - and layer 2 is the managed library item this
 * Chat attached, which the World Info panel's Attach/Detach governs.
 */
export type TavernWorldInfoLayers = Readonly<{
  companionWorldBook?: TavernCompanionWorldBookSource;
  managedWorldInfo?: TavernManagedWorldInfoSource;
}>;

/**
 * Derives the only Host-publishable Tavern stable snapshot from exact selected
 * artifact revisions. Missing selected revisions and thread/binding mismatches reject
 * before any model turn; absent selections produce an explicit empty tombstone rather
 * than invented sources. Authored text is rendered through the run's macro table, so
 * no `{{user}}`/`{{char}}` placeholder is published as the companion's own context.
 *
 * Both World Info layers materialize here when their source is supplied. Layer 1
 * (the companion's own book) is emitted first, so its position and total order key
 * never depend on whether the player attached anything; layer 2 (the attached
 * managed item) follows. There is no cross-source budget over the assembled prefix, and no
 * per-source cap either: a persona, a scenario and a world book of any combined size
 * publish together, in full, as they do in the reference - the model's own context window
 * is the budget for the prefix as a whole, and each authored field is already bounded by
 * the artifact contract at authoring time. Keyword-gated entries of either layer become
 * volatile candidates and keep the per-turn key matching in
 * `selectAuthoredContextVolatileSourceRefs` (chat-thread-store.ts).
 *
 * Her card's closing direction is read here too, as her own record rather than as an
 * authored source: it renders after the transcript, so it is emitted beside the body
 * `canonicalHash` covers. A record that names another companion fails closed inside
 * the reader; a record that is absent leaves the member absent.
 */
export async function materializeTavernAuthoredStableCatalog(
  paths: TavernPaths,
  store: TavernArtifactStore,
  thread: ChatThread,
  binding: TavernStableContextBinding,
  macros: MacroTable,
  layers: TavernWorldInfoLayers = {},
): Promise<TavernAuthoredContextCatalog> {
  return materializeTavernAuthoredContextCatalog(paths, store, thread, binding, macros, layers);
}

export async function materializeTavernAuthoredContextCatalog(
  paths: TavernPaths,
  store: TavernArtifactStore,
  thread: ChatThread,
  binding: TavernStableContextBinding,
  macros: MacroTable,
  layers: TavernWorldInfoLayers = {},
): Promise<TavernAuthoredContextCatalog> {
  if (
    thread.companionId !== paths.companionId ||
    thread.continuityId !== paths.continuityId ||
    binding.continuityId !== paths.continuityId ||
    binding.surface !== "tavern" ||
    binding.threadId !== thread.chatThreadId ||
    binding.profile.profileId !== thread.profileId ||
    binding.profile.revision !== thread.profileRevision ||
    binding.profile.canonicalHash !== thread.profileCanonicalHash
  )
    throw new Error("tavern_stable_context_binding_mismatch");
  assertWorldInfoLayer(thread.companionWorldBookBinding, layers.companionWorldBook);
  assertWorldInfoLayer(thread.managedWorldInfoBinding, layers.managedWorldInfo);
  const selectedBindings = thread.stableArtifactBindings ?? [];
  if (
    (thread.personaId !== undefined &&
      !selectedBindings.some((selected) => selected.kind === "persona" && selected.sourceId === thread.personaId)) ||
    (thread.scenarioId !== undefined &&
      !selectedBindings.some((selected) => selected.kind === "scenario" && selected.sourceId === thread.scenarioId))
  )
    throw new Error("tavern_stable_context_source_binding_missing");
  const sources: Array<TavernAuthoredContextCatalog["stableSources"][number]> = [];
  for (const [index, selected] of selectedBindings.entries()) {
    const { artifact, canonicalHash } = await readBoundStableArtifact(store, paths, selected);
    const content =
      selected.kind === "persona"
        ? personaStableContent(artifact as UserPersona, macros)
        : selected.kind === "scenario"
          ? renderMacros((artifact as Scenario).text, macros)
          : dialogueExamplesProse(artifact as DialogueExamples);
    // A persona and a scenario are each ONE bound authored source, so a macro the run's table
    // cannot fill costs that source as a whole. That is a real loss and it is the smaller of the
    // two: the companion chats WITHOUT her persona's prose or her scenario rather than not at all.
    // The bucket decides which, exactly as it does for her closing direction and for a Game source:
    // a standard SillyTavern macro (`{{time}}`) is a card doing the normal thing and is dropped by
    // name, while a token this product does not recognise still fails closed. The persona's fields
    // arrive already bounded by the artifact contract at authoring time (`persona-management.ts`:
    // 128 for the name, 4_096 for the description), so the render is bounded by the same discipline
    // as every other authored field.
    const surviving = selected.kind === "dialogue_examples" ? undefined : survivingMacros(content);
    if (surviving !== undefined) {
      if (surviving.unrecognised.length > 0)
        throw new Error(
          `tavern_stable_context_unrecognised_${selected.kind}_macro: ${selected.kind} ${selected.sourceId} carries ${namedMacros(surviving.unrecognised)}, which is not a macro this product recognises`,
        );
      process.stderr.write(
        `[authored-context] omitting ${selected.kind} ${selected.sourceId}: it carries ${namedMacros(surviving.standard)}, a standard SillyTavern macro this engine cannot fill\n`,
      );
      continue;
    }
    sources.push(
      source(
        selected.kind,
        selected.sourceId,
        selected.revision,
        canonicalHash,
        content,
        String(index + 1).padStart(4, "0"),
      ),
    );
  }
  const companionWorldBook =
    layers.companionWorldBook === undefined ? undefined : chatSurfaceCompanionBook(layers.companionWorldBook);
  const companionConstant =
    companionWorldBook === undefined
      ? undefined
      : publishableStableWorldInfoSource(companionWorldBook, String(sources.length + 1).padStart(4, "0"));
  if (companionConstant !== undefined) sources.push(companionConstant);
  const managedConstant =
    layers.managedWorldInfo === undefined
      ? undefined
      : publishableStableWorldInfoSource(layers.managedWorldInfo, String(sources.length + 1).padStart(4, "0"));
  if (managedConstant !== undefined) sources.push(managedConstant);
  // Per-turn candidates of BOTH layers ride one selection list, so their total order
  // keys must stay one strictly increasing sequence: layer 1 is numbered first and
  // layer 2 continues after it. Each keeps its own trigger keys.
  const companionVolatile =
    companionWorldBook === undefined
      ? []
      : deriveVolatileWorldInfoSources(
          companionWorldBook,
          companionConstant?.sourceId ?? companionWorldBook.binding.worldBookId,
          0,
        );
  const managedVolatile =
    layers.managedWorldInfo === undefined
      ? []
      : deriveVolatileWorldInfoSources(
          layers.managedWorldInfo,
          managedConstant?.sourceId ?? layerSourceId(layers.managedWorldInfo),
          companionVolatile.length,
        );
  const volatileSources = Object.freeze([...companionVolatile, ...managedVolatile]);
  // Her card's closing direction is a fact about how she ends a reply, so it is read here,
  // where the rest of her authored context is read, and it is emitted beside the hashed
  // body: the fork appends it after the transcript, outside the cached prefix.
  const postHistoryInstructions = await authoredPostHistoryInstructions(store, paths.companionRoot, macros);
  const body = {
    version: "gamebuddy-authored-context-catalog/v2" as const,
    scope: binding,
    stableSources: sources,
    volatileSources,
  };
  return Object.freeze({
    ...body,
    canonicalHash: hash(canonicalJson(body)),
    ...(postHistoryInstructions === undefined ? {} : { postHistoryInstructions }),
    stableSources: Object.freeze(sources),
    volatileSources: Object.freeze(volatileSources),
  });
}
/**
 * Her card's closing direction, or `undefined` when the card declared none.
 *
 * Absence is ordinary - most cards say nothing - and it stays absence: the member is not
 * emitted at all, so a companion without the record publishes a catalogue byte-identical
 * to the one published before this field existed.
 *
 * The authored text is rendered through the run's macro table and the bound is applied to
 * the RENDERED bytes, so `{{user}}`/`{{char}}` resolve instead of reaching the model as
 * placeholders and a rendering that grew past the one shared 4 KB bound is refused by
 * name rather than sent truncated (a shortened closing direction would read as the
 * author's own words). The fork applies the same 4 KB bound to what it accepts, so a
 * value that passes here cannot be refused there.
 *
 * A macro the table cannot fill is decided by `survivingMacros`: a standard SillyTavern one
 * (`{{time}}`) costs her the closing direction, named, because that is a card doing the
 * normal thing; a token this product does not recognise still fails closed.
 */
async function authoredPostHistoryInstructions(
  store: TavernArtifactStore,
  companionRoot: string,
  macros: MacroTable,
): Promise<string | undefined> {
  const authored = await readCompanionPostHistoryInstructions(store, companionRoot);
  if (authored === null) return undefined;
  const rendered = renderMacros(authored, macros);
  const surviving = survivingMacros(rendered);
  if (surviving !== undefined && surviving.unrecognised.length > 0)
    throw new Error(
      `tavern_stable_context_unrecognised_post_history_macro: post_history_instructions carries ${namedMacros(surviving.unrecognised)}, which is not a macro this product recognises`,
    );
  if (surviving !== undefined) {
    // A standard macro this engine deliberately leaves literal (`{{time}}` - see
    // `LEFT_LITERAL_STANDARD_MACROS` for the reason it cannot be filled here) is a card doing
    // the normal thing, and this field is optional: her closing direction is dropped and the
    // loss is named instead of the whole catalogue becoming unbuildable over it. The rule the
    // refusal protected still holds - no literal `{{...}}` is published as her own words.
    process.stderr.write(
      `[authored-context] omitting post_history_instructions: it carries ${namedMacros(surviving.standard)}, a standard SillyTavern macro this engine cannot fill\n`,
    );
    return undefined;
  }
  if (Buffer.byteLength(rendered, "utf8") > ST_CARD_DECODER_LIMITS_V1.postHistoryInstructionsBytes)
    throw new Error("tavern_stable_context_post_history_too_long");
  return rendered;
}
/**
 * The content a layer will PUBLISH is `deriveStableWorldInfoContent`, not the raw
 * premise: a reviewed card import lands its backdrop as the book's constant entries
 * and writes an empty `alwaysOnPremise` (`new-companion-service.ts`), so gating on
 * the premise alone refused every turn of a card-provisioned companion - the book
 * was bound, the entries were on disk, and the materialization failed closed before
 * it ever reached them. A book with neither a premise nor any always-on entry still
 * has no publishable content and is still refused here. A thread binding and a layer
 * source are all-or-nothing together, per layer.
 */
function assertWorldInfoLayer(
  threadBinding: TavernStableWorldInfoBinding | undefined,
  layer: TavernWorldInfoSource | undefined,
): void {
  if ((threadBinding === undefined) !== (layer === undefined))
    throw new Error("tavern_stable_context_worldbook_binding_mismatch");
  if (layer === undefined) return;
  if (
    !sameWorldInfoBinding(threadBinding!, layer.binding) ||
    ("source" in layer.binding && hash(worldInfoContent(layer)) !== layer.binding.canonicalHash)
  )
    throw new Error("tavern_stable_context_worldbook_binding_mismatch");
  const hasStableContent = validSourceContent(deriveStableWorldInfoContent(layer));
  const hasVolatileOnly =
    !("content" in layer) && layer.keywordEntries !== undefined && layer.keywordEntries.length > 0;
  if (!hasStableContent && !hasVolatileOnly) throw new Error("tavern_stable_context_worldbook_binding_mismatch");
}
/** One layer's always-on content as its own `lorebook_constant` stable source. */
function stableWorldInfoSource(
  layer: TavernWorldInfoSource,
  totalOrderKey: string,
): TavernAuthoredContextCatalog["stableSources"][number] {
  if ("content" in layer)
    return source(
      "lorebook_constant",
      managedWorldInfoSourceId(layer.binding),
      layer.binding.revision,
      layer.binding.canonicalHash,
      deriveStableWorldInfoContent(layer),
      totalOrderKey,
      `managed-world-info/${layer.binding.publicTitle}/revision/${layer.binding.revision}/canonical/${layer.binding.canonicalHash}`,
    );
  return source(
    "lorebook_constant",
    layer.binding.worldBookId,
    layer.binding.revision,
    layer.binding.canonicalHash,
    deriveStableWorldInfoContent(layer),
    totalOrderKey,
    `worldbook/${layer.binding.worldBookId}/revision/${layer.binding.revision}/canonical/${layer.binding.canonicalHash}/provenance/${layer.binding.provenance}`,
  );
}
function chatSurfaceCompanionBook(source: TavernCompanionWorldBookSource): TavernCompanionWorldBookSource {
  const constantEntries = source.constantEntries?.filter((entry) => isWorldBookSurfaceVisible(entry.surface, "chat"));
  const keywordEntries = source.keywordEntries?.filter((entry) => isWorldBookSurfaceVisible(entry.surface, "chat"));
  return Object.freeze({
    binding: source.binding,
    alwaysOnPremise: isWorldBookSurfaceVisible(source.premiseSurface, "chat") ? source.alwaysOnPremise : "",
    ...(constantEntries === undefined ? {} : { constantEntries }),
    ...(keywordEntries === undefined ? {} : { keywordEntries }),
  });
}
function publishableStableWorldInfoSource(
  layer: TavernWorldInfoSource,
  totalOrderKey: string,
): TavernAuthoredContextCatalog["stableSources"][number] | undefined {
  return validSourceContent(deriveStableWorldInfoContent(layer))
    ? stableWorldInfoSource(layer, totalOrderKey)
    : undefined;
}
function layerSourceId(layer: TavernWorldInfoSource): string {
  return "content" in layer ? managedWorldInfoSourceId(layer.binding) : layer.binding.worldBookId;
}
function source(
  kind: "persona" | "scenario" | "dialogue_examples" | "lorebook_constant",
  sourceId: string,
  revision: number,
  artifactHash: string,
  content: string,
  totalOrderKey: string,
  provenance = `tavern-artifact/${kind}/${sourceId}/revision/${revision}/canonical/${artifactHash}`,
): TavernAuthoredContextCatalog["stableSources"][number] {
  const budgetTokens = Math.ceil(content.length / 4);
  if (!validSourceContent(content) || budgetTokens <= 0) throw new Error("tavern_stable_context_invalid_source");
  return Object.freeze({
    sourceId,
    kind,
    revision: String(revision),
    canonicalHash: hash(content),
    content,
    budgetTokens,
    totalOrderKey,
    provenance,
  });
}
function sameWorldInfoBinding(left: TavernStableWorldInfoBinding, right: TavernStableWorldInfoBinding): boolean {
  if ("source" in left || "source" in right)
    return (
      "source" in left &&
      "source" in right &&
      left.source === "managed_world_info" &&
      right.source === "managed_world_info" &&
      left.publicTitle === right.publicTitle &&
      left.revision === right.revision &&
      left.canonicalHash === right.canonicalHash
    );
  return (
    left.worldBookId === right.worldBookId &&
    left.revision === right.revision &&
    left.canonicalHash === right.canonicalHash &&
    left.provenance === right.provenance
  );
}
function managedWorldInfoSourceId(binding: TavernStableManagedWorldInfoBinding): string {
  return `managed_world_info_${createHash("sha256")
    .update(`${binding.publicTitle}\u001f${binding.revision}\u001f${binding.canonicalHash}`, "utf8")
    .digest("hex")
    .slice(0, 32)}`;
}
function worldInfoContent(source: TavernWorldInfoSource): string {
  return "content" in source ? source.content : source.alwaysOnPremise;
}

function deriveStableWorldInfoContent(sourceValue: TavernWorldInfoSource): string {
  const rawContent = worldInfoContent(sourceValue);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    // Native WorldBook: a raw text premise, PLUS the reviewed constant entries
    // the import folded in. Both are Tier 2 always-on: stable across the whole
    // session, 100% prefix-cache eligible - and published whole, at whatever size
    // the player authored.
    if (
      "constantEntries" in sourceValue &&
      sourceValue.constantEntries !== undefined &&
      sourceValue.constantEntries.length > 0
    )
      return authoredProse([
        sourceValue.alwaysOnPremise,
        ...sourceValue.constantEntries.flatMap((entry) => [authoredHeading(entry.title), entry.content]),
      ]);
    return rawContent;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return rawContent;
  const publicTitle = typeof parsed.publicTitle === "string" ? parsed.publicTitle : undefined;
  const summary = typeof parsed.summary === "string" ? parsed.summary : undefined;
  const constantEntries = parsed.entries.filter(
    (entry) => isRecord(entry) && entry.constant === true && entry.enabled !== false,
  );
  if (constantEntries.length === 0) return authoredProse([authoredHeading(publicTitle), summary]);
  return authoredProse([
    authoredHeading(publicTitle),
    ...constantEntries.flatMap((entry) => [
      authoredHeading(typeof entry.publicTitle === "string" ? entry.publicTitle : undefined),
      typeof entry.summary === "string" ? entry.summary : undefined,
    ]),
  ]);
}
/**
 * The player's own side of the scene, as authored: her name and the answer to
 * 「你希望伙伴如何认识你」. Both fields are bounded by the artifact contract at authoring
 * time, and both render through the run's macro table, so `{{user}}`/`{{char}}` in a
 * description resolve instead of reaching the model as placeholders.
 */
function personaStableContent(persona: UserPersona, macros: MacroTable): string {
  return authoredProse([
    authoredHeading(renderMacros(persona.name, macros)),
    persona.description === undefined ? undefined : renderMacros(persona.description, macros),
  ]);
}

/**
 * One bound authored artifact, read from the exact revision its binding names and verified against it.
 *
 * A binding is `{ kind, sourceId, revision, canonicalHash }` (`chat-thread-store.ts`), and where an artifact of that
 * kind lives is THIS module's knowledge. It is exported because a second reader now needs the same three facts: the
 * preset's `{{persona}}` and `{{scenario}}` are the chat thread's bound artifacts (`preset-request-segments.ts`),
 * and a second spelling of "which file a persona lives in" is how the catalogue and the preset end up describing two
 * different characters while both look correct.
 *
 * The hash check is what makes the read EXACT: `revision` alone would silently carry a rewritten artifact whose bytes
 * no longer match what the thread bound.
 */
export async function readBoundStableArtifact(
  store: TavernArtifactStore,
  paths: Pick<TavernPaths, "playerRoot" | "companionRoot">,
  selected: TavernStableArtifactBinding,
): Promise<Readonly<{ artifact: UserPersona | Scenario | DialogueExamples; canonicalHash: string }>> {
  const directory =
    selected.kind === "persona"
      ? join(paths.playerRoot, "personas", selected.sourceId)
      : selected.kind === "scenario"
        ? join(paths.companionRoot, "scenarios", selected.sourceId)
        : join(paths.companionRoot, "dialogue-examples", selected.sourceId);
  const envelope = await store.read(tavernRevisionPath(directory, selected.revision), validateTavernArtifact);
  if (envelope.canonicalHash !== selected.canonicalHash) throw new Error("tavern_stable_context_source_hash_mismatch");
  // The kind is what the binding and the artifact must agree on, and the check IS the narrowing: an artifact whose own
  // identifier is not the `sourceId` the thread bound is not that source, whatever file it was found in.
  const artifact = envelope.artifact;
  const bound =
    selected.kind === "persona" && "personaId" in artifact && artifact.personaId === selected.sourceId
      ? (artifact as UserPersona)
      : selected.kind === "scenario" && "scenarioId" in artifact && artifact.scenarioId === selected.sourceId
        ? (artifact as Scenario)
        : selected.kind === "dialogue_examples" && "examplesId" in artifact && artifact.examplesId === selected.sourceId
          ? (artifact as DialogueExamples)
          : undefined;
  if (bound === undefined) throw new Error("tavern_stable_context_source_mismatch");
  return Object.freeze({ artifact: bound, canonicalHash: envelope.canonicalHash });
}
/**
 * The card's own example exchanges, as prose.
 *
 * The artifact stores them as `blocks`; the model reads each one the way the card wrote it,
 * one exchange per paragraph, rather than as an array inside a record.
 */
function dialogueExamplesProse(examples: DialogueExamples): string {
  return authoredProse(examples.blocks);
}

/** One authored title as a Markdown heading, or nothing when the source has no title. */
function authoredHeading(title: string | undefined): string | undefined {
  return title === undefined || title.trim().length === 0 ? undefined : `## ${title}`;
}
/**
 * Authored prose paragraphs joined with one blank line; an absent or empty part contributes
 * nothing.
 *
 * Every authored stable source publishes through here rather than as `canonicalJson` of the
 * store's own shape. A source is introduced to the model as canon - "everything below is the
 * established background setting" - so what it reads has to be what the player wrote: the
 * durable record's identity (`worldBookId`, `entryId`, `personaId`, a `blocks` array, and
 * escaped quotes) is bookkeeping, not lore. Every identity and revision stays in the record
 * and in the catalog source metadata (`sourceId`, `revision`, `canonicalHash`, `provenance`);
 * only the rendering changed.
 */
function authoredProse(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => part !== undefined && part.trim().length > 0).join("\n\n");
}
function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
/**
 * One layer's keyword-gated entries as per-turn candidates. `ordinalOffset` is the
 * number of candidates the layers before this one already contributed, so the
 * combined list keeps ONE strictly increasing total order key sequence.
 */
function deriveVolatileWorldInfoSources(
  sourceValue: TavernWorldInfoSource,
  parentSourceId: string,
  ordinalOffset: number,
): TavernAuthoredContextCatalog["volatileSources"] {
  // NATIVE WorldBook first: a companion's own book IS parseable JSON, so a JSON-parse-first order would
  // send it down the managed-World-Info branch and never reach the keyword entries at all. That ordering
  // was the reason keyword-gated facts could not reach the context no matter how correct the rest of the
  // chain was (and why the historical note read "per-session catalog makes every turn refuse").
  if (
    "keywordEntries" in sourceValue &&
    sourceValue.keywordEntries !== undefined &&
    sourceValue.keywordEntries.length > 0
  ) {
    const revision = sourceValue.binding.revision;
    const canonical = sourceValue.binding.canonicalHash;
    return Object.freeze(
      sourceValue.keywordEntries.flatMap((entry, index) => {
        const content = entry.content;
        if (!validSourceContent(content)) throw new Error("tavern_volatile_context_invalid_source");
        const sourceId = `${parentSourceId}_entry_${index + 1}`;
        return [
          Object.freeze({
            sourceId,
            kind: "lorebook_entry" as const,
            revision: String(revision),
            canonicalHash: hash(content),
            content,
            budgetTokens: Math.ceil(content.length / 4),
            totalOrderKey: String(ordinalOffset + index + 1).padStart(4, "0"),
            provenance: `tavern-world-book-entry/${sourceId}/revision/${revision}/canonical/${canonical}`,
            // The card's own trigger words when it has them; the title is only a fallback.
            selectionKeys: Object.freeze(
              entry.keys !== undefined && entry.keys.length > 0 ? [...entry.keys] : [entry.title],
            ),
            // The card's secondary gate rides with them: the selection applies it only after
            // a primary word matched, so dropping it here would select an entry in exactly
            // the situations its author excluded.
            ...(entry.secondaryKeys === undefined ? {} : { secondaryKeys: Object.freeze([...entry.secondaryKeys]) }),
            ...(entry.selectiveLogic === undefined ? {} : { selectiveLogic: entry.selectiveLogic }),
            ...(entry.position === undefined ? {} : { position: entry.position }),
            ...(entry.depth === undefined ? {} : { depth: entry.depth }),
          }),
        ];
      }),
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(worldInfoContent(sourceValue));
  } catch {
    // A native WorldBook carries a raw prose premise, not managed JSON. A managed World Info
    // source is always canonical JSON, so corrupt content is unreadable rather than empty.
    if ("content" in sourceValue) throw new Error("tavern_volatile_context_invalid_source");
    return Object.freeze([]);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    if ("content" in sourceValue) throw new Error("tavern_volatile_context_invalid_source");
    return Object.freeze([]);
  }
  // A NATIVE book is JSON too (it has `entries`), but its entries are `{entryId,title,content,…}`, not
  // `{publicTitle,summary,…}`. Without this shape test the managed branch below would THROW on a native book
  // and the throw would be swallowed into "no volatile sources" — the silent half of this defect.
  if (
    parsed.entries.some(
      (entry: unknown) =>
        !isRecord(entry) || typeof entry.publicTitle !== "string" || typeof entry.summary !== "string",
    )
  ) {
    if ("content" in sourceValue) throw new Error("tavern_volatile_context_invalid_source");
    return Object.freeze([]);
  }
  const revision = sourceValue.binding.revision;
  const canonical = sourceValue.binding.canonicalHash;
  return Object.freeze(
    parsed.entries.flatMap((entry, index) => {
      if (!isRecord(entry)) throw new Error("tavern_volatile_context_invalid_source");
      // An always-on entry rides the stable source, and a disabled one rides nothing.
      if (entry.constant === true || entry.enabled === false) return [];
      if (typeof entry.publicTitle !== "string" || typeof entry.summary !== "string")
        throw new Error("tavern_volatile_context_invalid_source");
      const content = entry.summary;
      if (!validSourceContent(content)) throw new Error("tavern_volatile_context_invalid_source");
      const sourceId = `${parentSourceId}_entry_${index + 1}`;
      const provenance = `tavern-world-info-entry/${sourceId}/revision/${revision}/canonical/${canonical}`;
      const selectionKeys = Array.isArray(entry.keys) && entry.keys.length > 0 ? entry.keys : [entry.publicTitle];
      if (selectionKeys.some((key) => typeof key !== "string" || key.trim().length === 0))
        throw new Error("tavern_volatile_context_invalid_source");
      const secondaryKeys =
        Array.isArray(entry.secondaryKeys) && entry.secondaryKeys.length > 0 ? entry.secondaryKeys : undefined;
      if (secondaryKeys && secondaryKeys.some((key: unknown) => typeof key !== "string" || key.trim().length === 0)) {
        throw new Error("tavern_volatile_context_invalid_source");
      }
      if (
        entry.selectiveLogic !== undefined &&
        !(
          typeof entry.selectiveLogic === "number" && ([0, 1, 2, 3] as readonly number[]).includes(entry.selectiveLogic)
        )
      ) {
        throw new Error("tavern_volatile_context_invalid_source");
      }
      const selectiveLogic =
        typeof entry.selectiveLogic === "number" && ([0, 1, 2, 3] as readonly number[]).includes(entry.selectiveLogic)
          ? (entry.selectiveLogic as 0 | 1 | 2 | 3)
          : undefined;
      return [
        Object.freeze({
          sourceId,
          kind: "lorebook_entry" as const,
          revision: String(revision),
          canonicalHash: hash(content),
          content,
          budgetTokens: Math.ceil(content.length / 4),
          totalOrderKey: String(ordinalOffset + index + 1).padStart(4, "0"),
          provenance,
          selectionKeys: Object.freeze([...selectionKeys]),
          ...(secondaryKeys !== undefined ? { secondaryKeys: Object.freeze([...secondaryKeys]) } : {}),
          ...(selectiveLogic !== undefined ? { selectiveLogic } : {}),
        }),
      ];
    }),
  );
}
function validSourceContent(value: string): boolean {
  return typeof value === "string" && value.length > 0 && !/[\u0000\u007f]/u.test(value);
}
function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Game-surface authored context.
 *
 * The reviewed always-on WorldBook is the companion's world backdrop: it
 * belongs in the Tier 2 m[0] baseline as the existing typed
 * `lorebook_constant` stable source — not in the Tier 1 system prompt, and not
 * behind a lookup tool the model has to remember to call. Only reviewed
 * always-on background (the card's `constant` entries plus the WorldBook's own
 * always-on premise) earns a permanent seat; the card's keyword-gated entries
 * become per-turn volatile candidates, exactly as they do on the Chat surface,
 * so the companion sharing the farm is told what her own card says about the
 * rain, the stamina, the season and the town when those are what is happening
 * now instead of waiting for the model to choose a lookup tool.
 *
 * The companion's own scenario rides that same Tier 2 stable layer, the way it
 * does on the Chat surface: her card's farm-opening background is the Stardew
 * premise and the pair's bond, not tavern fiction leaking into the game's
 * physical world. It is authored context for the Game exactly as it is for
 * Chat, rendered through the run's macro table, and a macro the run cannot fill is
 * decided the way a book entry's is (dropped and named), never published raw.
 *
 * The catalog reuses the tavern hashing and budget rules so the vendor
 * `gamebuddy-authored-context-catalog/v2` validator accepts it unchanged, and
 * the volatile half is built by the SAME `deriveVolatileWorldInfoSources` the
 * Chat surface uses: the Game scope invents no second selection rule. The
 * volatile total order keys continue AFTER the stable source so the catalog
 * keeps one strictly increasing sequence.
 *
 * `presetPostHistory` is the one fact that does NOT come from the card: the
 * generation preset's own post-history entry, when the runtime was provisioned
 * with one and it sits at the tail. It is the second branch of R-2 - render a
 * low-priority tail block - taken on material this product can trace to a file
 * it ships, while the card's own `post_history_instructions` stays unpublished
 * on this surface. See `presetTailBlock` for the publication rules and
 * `prompt-field-delivery.private.test.ts` for the two assertions that hold them.
 */
/** The companion's own scenario as the Game catalog consumes it. */
export type GameSurfaceScenarioSource = Readonly<{
  scenarioId: string;
  revision: number;
  /** The durable record's own canonical hash. */
  canonicalHash: string;
  /** Authored text verbatim; this catalog renders its macros. */
  text: string;
}>;

export function buildGameSurfaceAuthoredCatalog(
  binding: TavernStableContextBinding,
  worldBook: WorldBookBinding | undefined,
  macros: Readonly<{ char: string | null }> = { char: null },
  scenario?: GameSurfaceScenarioSource,
  activatedWorldInfo?: TavernManagedWorldInfoSource,
  presetPostHistory?: GameSessionPresetPrompt,
): TavernAuthoredContextCatalog {
  if (binding.surface !== "game") throw new Error("game_authored_context_surface_mismatch");
  const sources: Array<TavernAuthoredContextCatalog["stableSources"][number]> = [];
  let volatileSources: TavernAuthoredContextCatalog["volatileSources"] = Object.freeze([]);
  if (worldBook !== undefined) {
    // An entry the macro set cannot fully render is dropped instead of shipped
    // with a raw `{{...}}` placeholder as the companion's authored context. The
    // rule covers both halves: the always-on entries and the keyword-gated ones.
    const renderedEntries = worldBook.book.entries.flatMap((entry) => {
      // A disabled entry is background the player switched off: it stays in her book and reaches
      // neither the always-on block nor the per-turn candidates. A Chat-only entry likewise stays
      // out of the Game catalog.
      if (entry.enabled === false || !isWorldBookSurfaceVisible(entry.surface, "game")) return [];
      const title = renderWorldBookText(entry.title, macros);
      const content = renderWorldBookText(entry.content, macros);
      return hasUnrenderedMacro(title) || hasUnrenderedMacro(content) ? [] : [Object.freeze({ entry, title, content })];
    });
    const constantEntries = renderedEntries
      .filter(({ entry }) => entry.constant === true)
      .map(({ title, content }) => ({ title, content }));
    const keywordEntries = renderedEntries
      .filter(({ entry }) => entry.constant !== true)
      .map(({ title, content, entry }) => ({
        entryId: entry.entryId,
        title,
        content,
        // The card's own trigger words ride along; the title is only a fallback.
        ...(entry.keys === undefined || entry.keys.length === 0 ? {} : { keys: entry.keys }),
        ...(entry.secondaryKeys === undefined || entry.secondaryKeys.length === 0
          ? {}
          : { secondaryKeys: entry.secondaryKeys }),
        ...(entry.selectiveLogic === undefined ? {} : { selectiveLogic: entry.selectiveLogic }),
        ...(entry.position === undefined ? {} : { position: entry.position }),
        ...(entry.depth === undefined ? {} : { depth: entry.depth }),
      }));
    const alwaysOnPremise = isWorldBookSurfaceVisible(worldBook.book.premiseSurface, "game")
      ? renderWorldBookText(worldBook.book.alwaysOnPremise, macros)
      : "";
    sources.push(
      source(
        "lorebook_constant",
        worldBook.book.worldBookId,
        worldBook.metadata.revision,
        worldBook.metadata.canonicalHash,
        authoredProse([
          alwaysOnPremise,
          ...constantEntries.flatMap((entry) => [authoredHeading(entry.title), entry.content]),
        ]),
        "0001",
        `game-worldbook/${worldBook.book.worldBookId}/revision/${worldBook.metadata.revision}/canonical/${worldBook.metadata.canonicalHash}`,
      ),
    );
    if (keywordEntries.length > 0)
      volatileSources = deriveVolatileWorldInfoSources(
        Object.freeze({
          binding: Object.freeze({
            worldBookId: worldBook.metadata.worldBookId,
            revision: worldBook.metadata.revision,
            canonicalHash: worldBook.metadata.canonicalHash,
            // The companion's own book reaches the Game the same way it reaches a Chat - as
            // the reviewed import's durable artifact - so it carries the same provenance.
            provenance: "reviewed-import" as const,
          }),
          alwaysOnPremise,
          keywordEntries: Object.freeze(keywordEntries),
        }),
        worldBook.book.worldBookId,
        sources.length,
      );
  }
  // The scenario is Tier 2 stable background like the book's always-on entries.
  // It is added AFTER the book source and its per-turn candidates so the book and
  // the volatile layer keep their exact bytes and total order keys; the
  // scenario's own key continues the one increasing sequence. A scenario is ONE
  // bound source, so it cannot be dropped entry by entry the way a book can: a macro
  // it carries is decided once, for the source as a whole (see the pass below).
  if (scenario !== undefined)
    sources.push(
      source(
        "scenario",
        scenario.scenarioId,
        scenario.revision,
        scenario.canonicalHash,
        renderWorldBookText(scenario.text, macros),
        String(sources.length + volatileSources.length + 1).padStart(4, "0"),
      ),
    );
  // The continuity's activated library item is the same layer 2 the Chat surface
  // materializes, read from the one activation record instead of a Chat thread: a Game
  // session has no thread to bind through. It is added AFTER the book, its candidates and
  // the scenario so those keep their exact bytes and total order keys, and its own keys
  // continue the one increasing sequence. Its keyword-gated entries join the same per-turn
  // candidate list, so the Game scope invents no second selection rule.
  if (activatedWorldInfo !== undefined) {
    const managed = stableWorldInfoSource(
      activatedWorldInfo,
      String(sources.length + volatileSources.length + 1).padStart(4, "0"),
    );
    sources.push(managed);
    volatileSources = Object.freeze([
      ...volatileSources,
      ...deriveVolatileWorldInfoSources(activatedWorldInfo, managed.sourceId, sources.length + volatileSources.length),
    ]);
  }
  // Rendering upstream is not enough discipline for this invariant: a hand-placed
  // or hand-edited worldbook reaches this function unchanged, and an unresolved
  // macro must never be published as the companion's authored context.
  const publishable: typeof sources = [];
  for (const item of sources) {
    const surviving = survivingMacros(item.content);
    if (surviving === undefined) {
      publishable.push(item);
      continue;
    }
    if (surviving.unrecognised.length > 0)
      throw new Error(
        `game_authored_context_unrecognised_macro: source ${item.sourceId} (${item.kind}) carries ${namedMacros(surviving.unrecognised)}, which is not a macro this product recognises`,
      );
    // A standard macro this engine deliberately leaves literal (`{{date}}`) is the card doing
    // the normal thing at a seam with no clock, so this source is omitted and NAMED rather
    // than taking the whole Game catalogue down with it. The invariant the refusal protected
    // still holds: nothing carrying a literal `{{...}}` is published as her authored context.
    process.stderr.write(
      `[authored-context] omitting authored context source ${item.sourceId} (${item.kind}): it carries ${namedMacros(surviving.standard)}, a standard SillyTavern macro this engine cannot fill\n`,
    );
  }
  const body = {
    version: "gamebuddy-authored-context-catalog/v2" as const,
    scope: binding,
    stableSources: publishable,
    volatileSources,
  };
  // The TAIL BLOCK, and which tail block is the decision (`design/research/game-airp-review-2026-10-21.md` R-2).
  //
  // R-2 asked whether the Game surface should keep its closing-direction channel opaque or render a low-priority
  // tail block. It is rendered here, and the material it renders is the PRESET's - the enabled `jailbreak` entry of
  // the generation preset this runtime was provisioned with - because that is the half whose provenance this product
  // controls: the text came from a file under `assets/tavern/presets/**`, it is framing for how she talks, and it is
  // not a field of a card whose author this product never reviewed. The card's own `post_history_instructions`
  // stays unpublished on this surface, and `prompt-field-delivery.private.test.ts` holds both halves at once - the pair is
  // the decision, not a coincidence.
  const tailBlock = presetTailBlock(presetPostHistory);
  return Object.freeze({
    ...body,
    canonicalHash: hash(canonicalJson(body)),
    ...(tailBlock === undefined ? {} : { postHistoryInstructions: tailBlock }),
    stableSources: Object.freeze(publishable),
    volatileSources: Object.freeze(volatileSources),
  });
}

/**
 * The preset's post-history entry as the catalog publishes it, or `undefined` when it must not be published.
 *
 * The decision is `decidePresetTailBlock`, which the run's own publication line reads too - so "published" and
 * "refused, because ..." cannot be two opinions about one entry. A refusal is NAMED here and the session keeps
 * running: unlike the card's own closing direction, which this product reviews and therefore refuses hard, a preset is
 * third-party input and the player's world must not fail to load because one of its tokens is unfamiliar.
 */
function presetTailBlock(prompt: GameSessionPresetPrompt | undefined): string | undefined {
  const decision = decidePresetTailBlock(prompt);
  if (decision.kind === "published") return decision.text;
  if (decision.kind === "refused")
    process.stderr.write(
      `[authored-context] omitting the preset's post-history tail: ${decision.reason} (${decision.detail})\n`,
    );
  return undefined;
}

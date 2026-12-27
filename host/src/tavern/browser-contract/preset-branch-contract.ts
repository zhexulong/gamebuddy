import { type TSchema, Type } from "typebox";
import { PRESET_ENTRY_SEGMENTS } from "../preset-placement.js";

const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });

/**
 * The longest identifier this contract accepts for one world-book entry a player may switch on or off.
 *
 * <p>
 * IT IS NAMED BECAUSE THE FIELD'S CEILING IS A FACT OF THIS FIELD. A bare `maxLength: 256` in the schema below was paired by
 * `gates/meta/audit-totality.mjs` with the nearest writer constant that named an "identifier" by its own name - which is
 * `MAX_IDENTIFIER_LENGTH = 128` in `host/src/companion-interruption.ts`, a STOP/source-event id. That pairing was a false
 * one (two different identifiers in two unrelated modules), and it read as a blocking `bounds` disagreement: "the wire can
 * only truncate what the writer allows". Naming the cap here states the fact in the module that owns it, so the audit's
 * survey classifies it as a cap whose declaration exists rather than as one an unrelated constant governs.
 * </p>
 * <p>
 * The NUMBER IS UNCHANGED - a Tavern world-book entry's own id is well under it - and a test pins the two mirrors of this
 * field to one value.
 * </p>
 */
export const MAX_PRESET_ENTRY_IDENTIFIER_LENGTH = 256;

/**
 * The longest preset name this wire publishes, and the ceiling the preset document's validator refuses a longer one at.
 *
 * A preset's name is SillyTavern's own top-level `name` - a label the panel shows beside the preset, not authored text -
 * and it carries the ceiling every other name on this wire carries. It is declared here, where it is published, and
 * imported by the WRITER so the document a store accepts and the body a panel draws cannot disagree about it. The
 * version of this fact that used to exist was `maxLength: 256` here and nothing at the writer: a preset whose name was
 * longer imported cleanly, and the read's own schema check then answered the whole listing with
 * `preset_assembly_read_unavailable`.
 */
export const PRESET_NAME_CHARS = 128;

export const PresetBranchEntryV1Schema = strictObject({
  identifier: Type.String({ minLength: 1, maxLength: MAX_PRESET_ENTRY_IDENTIFIER_LENGTH }),
  name: Type.Union([Type.String({ minLength: 1, maxLength: PRESET_NAME_CHARS }), Type.Null()]),
  enabled: Type.Boolean(),
  segment: Type.Union(PRESET_ENTRY_SEGMENTS.map((segment) => Type.Literal(segment))),
  depth: Type.Union([Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), Type.Null()]),
});

export const PresetAssemblyBranchesV1Schema = strictObject({
  shared: Type.Array(PresetBranchEntryV1Schema),
  chat: Type.Array(PresetBranchEntryV1Schema),
  game: Type.Array(PresetBranchEntryV1Schema),
  hasExplicitGameBranch: Type.Boolean(),
});

export type PresetBranchEntryV1 = Readonly<{
  identifier: string;
  name: string | null;
  enabled: boolean;
  segment: (typeof PRESET_ENTRY_SEGMENTS)[number];
  depth: number | null;
}>;
export type PresetAssemblyBranchesV1 = Readonly<{
  shared: readonly PresetBranchEntryV1[];
  chat: readonly PresetBranchEntryV1[];
  game: readonly PresetBranchEntryV1[];
  hasExplicitGameBranch: boolean;
}>;

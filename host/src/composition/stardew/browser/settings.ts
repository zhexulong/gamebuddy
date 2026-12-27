import { type Static, type TSchema, Type } from "typebox";
import { Compile, type Validator } from "typebox/compile";
import type { ComposedReferenceGameBrowserLifecycleActivationAdmission } from "../../../composed-reference-game-browser.js";
import type { GameProblemCode, GameSettingsCapabilityV1 } from "../../../game-browser-contract/index.js";
import { SettingsRevisionConflict } from "../../../settings/settings-revision-conflict.js";
import {
  STARDEW_PLAYER_WINDOW_MODES,
  type StardewPlayerWindowMode,
} from "../../../stardew-player-window-modes.generated.js";

const ApiVersion = Type.Literal(1);
const NonNegativeGeneration = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const SAFE_ID = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]{1,128}$" });
const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });

/**
 * One action family the player may switch off.
 *
 * The catalogue is the Mod's own: `DeniedActionFamilies` is validated against
 * `FarmhandActionCatalog` and the Mod refuses the WHOLE policy when one entry names
 * a family it does not declare, so this route can only ever offer ids from that
 * catalogue (`host/src/games/stardew/stardew-action-families.ts` derives it from
 * the Mod source, and `stardew-action-families.private.test.ts` holds the two equal).
 *
 * No count of the actions inside a family is published: the only source for one is
 * the Mod's live catalog, which is absent exactly when the player is most likely to
 * be editing settings (no world running), and a number that silently read 0 then
 * would be a lie about the family rather than a fact about the session.
 */
const StardewActionFamilyV1Schema = strictObject({
  familyId: SAFE_ID,
  denied: Type.Boolean(),
});

export { STARDEW_PLAYER_WINDOW_MODES, type StardewPlayerWindowMode };

const StardewPlayerWindowModeV1Schema = Type.Unsafe<StardewPlayerWindowMode>({
  type: "string",
  enum: [...STARDEW_PLAYER_WINDOW_MODES],
});

/**
 * The player-owned Stardew settings projection.
 *
 * `revision` is the durable record's compare-and-swap token: every write sends the
 * revision it read, and a write that arrives after someone else's is refused with
 * `stardew_settings_revision_conflict` rather than overwriting it.
 *
 * `appliesToRunningGame` is the honest per-field answer to "did that just change
 * anything?", and it is the reason the surface can promise anything at all:
 *  - the action policy is pushed to a RUNNING Mod as a `farmhand_action_policy_request`
 *    frame on the authenticated bridge, and the Mod replays its capability as a
 *    `catalog_update`, so a change reaches a running game within a turn of the pipe
 *    rather than on a timer;
 *  - the co-op night floor is read once at embodiment initialisation
 *    (`ConfigureLifecycleMinimumFarmers`), so a change takes effect the next time the
 *    world loads and its own sentence says so.
 */
export const StardewPlayerSettingsV1Schema = strictObject({
  apiVersion: ApiVersion,
  revision: NonNegativeGeneration,
  families: Type.Array(StardewActionFamilyV1Schema, { maxItems: 64 }),
  advanceDayMinimumOnlineFarmers: Type.Integer({ minimum: 1, maximum: 4 }),
  /**
   * Where the answer really takes effect. `next_world_load` is the co-op floor's own
   * fact, never a hedge: the Mod reads that field once, and a control that said
   * "saved" without saying that would be promising a live change it cannot make.
   */
  /**
   * How the companion's own game window behaves. Always present: a record that never named one projects the product
   * default (`background`), so the surface never has to render a third "no answer" state beside the two it offers.
   */
  windowMode: StardewPlayerWindowModeV1Schema,
  /** Individual action ids withheld on top of the families. Absent means none. */
  deniedActions: Type.Optional(Type.Array(SAFE_ID, { maxItems: 512 })),
  appliesToRunningGame: strictObject({
    actionPolicy: Type.Literal("within_seconds"),
    advanceDayMinimumOnlineFarmers: Type.Literal("next_world_load"),
    /**
     * The Mod reads its config once, at `Entry`, and the composer's `config.json` is what carries this field, so a
     * save reaches a RUNNING world at its next load - not before. It used to say `within_seconds`, which was a promise
     * nothing on either side kept.
     */
    windowMode: Type.Literal("next_world_load"),
    /** Per-action denials ride the same policy document the families do. */
    deniedActions: Type.Literal("within_seconds"),
  }),
});

/**
 * One settings save. It replaces both player-owned values together, because the
 * surface edits them together; every field is required, so no write depends on what
 * a previous write happened to leave behind.
 */
export const StardewPlayerSettingsCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedRevision: NonNegativeGeneration,
  deniedActionFamilies: Type.Array(SAFE_ID, { maxItems: 64 }),
  advanceDayMinimumOnlineFarmers: Type.Integer({ minimum: 1, maximum: 4 }),
  /**
   * Absent leaves whatever the record holds - a client that does not know the field cannot clear it - and naming it sets it.
   * There is no "clear" verb here on purpose: every record already answers with a concrete mode.
   */
  windowMode: Type.Optional(StardewPlayerWindowModeV1Schema),
  deniedActions: Type.Optional(Type.Array(SAFE_ID, { maxItems: 512 })),
});

export const StardewPlayerSettingsReadCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
});

export const StardewPlayerSettingsValidatorsV1: Readonly<{
  StardewPlayerSettingsV1Schema: Validator;
  StardewPlayerSettingsCommandV1Schema: Validator;
  StardewPlayerSettingsReadCommandV1Schema: Validator;
}> = Object.freeze({
  StardewPlayerSettingsV1Schema: Compile(StardewPlayerSettingsV1Schema),
  StardewPlayerSettingsCommandV1Schema: Compile(StardewPlayerSettingsCommandV1Schema),
  StardewPlayerSettingsReadCommandV1Schema: Compile(StardewPlayerSettingsReadCommandV1Schema),
});

export type StardewPlayerSettingsV1 = Static<typeof StardewPlayerSettingsV1Schema>;
export type StardewPlayerSettingsReadCommandV1 = Static<typeof StardewPlayerSettingsReadCommandV1Schema>;
export type StardewPlayerSettingsCommandV1 = Static<typeof StardewPlayerSettingsCommandV1Schema>;

class StardewBrowserSettingsCommandInvalid extends Error {}
class StardewBrowserSettingsResultInvalid extends Error {}

/**
 * The bounded code a settings route refusal answers with.
 *
 * `stardew_settings_revision_conflict` is the one refusal the player can act on: the
 * record moved under them, so the next step is to read it again. It is mapped from the
 * store's own typed conflict rather than from a message, so no other failure can ever
 * be mistaken for it.
 */
export function stardewSettingsProblemCode(error: unknown): GameProblemCode {
  // source-expiry: wave3-problem-vocabulary-split
  if (error instanceof SettingsRevisionConflict) return "stardew_settings_revision_conflict";
  return "state_unavailable";
}

export type StardewBrowserSettingsSeam = Readonly<{
  readPlayerSettings(admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<unknown>;
  updatePlayerSettings(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: StardewPlayerSettingsCommandV1,
  ): Promise<unknown>;
}>;

export function createStardewBrowserSettings(seam: StardewBrowserSettingsSeam): GameSettingsCapabilityV1 {
  return Object.freeze({
    // source-expiry: wave3-settings-extension-split
    operationIds: ["game.stardew.settings.read", "game.stardew.settings.update"] as const,
    // source-expiry: wave3-settings-extension-split
    routePath: "/api/composed-reference-game/v1/game/stardew/settings",
    async read(admission) {
      const result = await seam.readPlayerSettings(
        admission as ComposedReferenceGameBrowserLifecycleActivationAdmission,
      );
      if (!StardewPlayerSettingsValidatorsV1.StardewPlayerSettingsV1Schema.Check(result))
        throw new StardewBrowserSettingsResultInvalid();
      return result;
    },
    async update(admission, command) {
      if (!StardewPlayerSettingsValidatorsV1.StardewPlayerSettingsCommandV1Schema.Check(command))
        throw new StardewBrowserSettingsCommandInvalid();
      const result = await seam.updatePlayerSettings(
        admission as ComposedReferenceGameBrowserLifecycleActivationAdmission,
        command as StardewPlayerSettingsCommandV1,
      );
      if (!StardewPlayerSettingsValidatorsV1.StardewPlayerSettingsV1Schema.Check(result))
        throw new StardewBrowserSettingsResultInvalid();
      return result;
    },
    problemCode(error) {
      if (error instanceof StardewBrowserSettingsCommandInvalid) return "malformed_request";
      return stardewSettingsProblemCode(error);
    },
  });
}

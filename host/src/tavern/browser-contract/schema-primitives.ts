import { type TSchema, Type } from "typebox";
import { Format } from "typebox/format";
import { BEHAVIOUR_HOOK_LIMITS } from "../../behaviour-hooks.js";
import { MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS, MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS } from "../../voice.js";

export { MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS, MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS };

export const TAVERN_BROWSER_API_V1 = "tavern_browser_api/v1" as const;
export const TAVERN_BROWSER_API_VERSION = 1 as const;

/**
 * Ceiling for NFC UTF-8 text the browser may send (message text and other player-authored
 * strings). Exported because a transport body limit has to be derived from it rather than
 * guessed: the check runs on the DECODED string, so a valid body can be up to six times this
 * (JSON escapes one character as `\uXXXX`).
 */
export const MAX_TEXT_UTF8_BYTES = 16_384;
/**
 * The most characters the player's own Game prompt addition may hold.
 *
 * ONE bound, and this is its authority. A free-text field the player types into needs a ceiling
 * for two concrete reasons, neither of them theoretical:
 *
 *  - it is written into the system prompt of every Game session that follows, so an unbounded
 *    field would let a settings control displace the Host floor by sheer length - the floor is
 *    an addition's surroundings, not a competing one, and the prompt has a real token bill;
 *  - it is stored in a JSON record read at every Game session start, so the ceiling is also the
 *    size of that read.
 *
 * 2000 characters is roughly the length of the floor and the interaction conduct together, so a
 * player can say what they want at least as fully as the Host says what it requires, and no
 * further. It is counted in UTF-16 code units, which is what the browser's own `maxLength` and
 * `String.length` count, so the textarea, the counter the player reads and this wire all refuse
 * the same input at the same point.
 *
 * `dialogue-web/src/management-pipeline-api.ts` mirrors the number as
 * `MAX_GAME_PROMPT_ADDITION_CHARS`; a test there pins the two to one value.
 */
export const MAX_GAME_PROMPT_ADDITION_CHARS = 2000;
const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const OPAQUE_HANDLE_PATTERN = "^[A-Za-z0-9_-]{22,128}$";
// A model id and a thinking level are the player's own input (design/28 §2.3.1):
// a general bounded string, never a closed union and never a catalog membership
// test. The recommended catalog is guidance only.
export const MODEL_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._:/\\-]{0,127}$";
/**
 * The model id ceiling this contract uses wherever a model id appears. The pattern above already
 * enforces it (`{0,127}` after one leading character), and it is the same ceiling
 * `PLAYER_MODEL_ID_PATTERN` in `host/src/runtime-identity.ts` enforces, so a listing id that the
 * product would refuse as a model id can never reach the wire.
 */
export const MODEL_ID_MAX_LENGTH = 128;
export const THINKING_LEVEL_PATTERN = "^[A-Za-z][A-Za-z0-9_-]{0,31}$";
const IDEMPOTENCY_KEY_PATTERN = "^[A-Za-z0-9_-]{22}$";

/** Pure validators registered once for schemas compiled by this module. */
const hasUnpairedUtf16Surrogate = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return true;
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (nextCodeUnit < 0xdc00 || nextCodeUnit > 0xdfff) return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
};
const isNfcUtf8Text = (value: string): boolean =>
  !hasUnpairedUtf16Surrogate(value) &&
  value === value.normalize("NFC") &&
  new TextEncoder().encode(value).byteLength <= MAX_TEXT_UTF8_BYTES;
const isMemoryText = (value: string): boolean =>
  !hasUnpairedUtf16Surrogate(value) &&
  value === value.normalize("NFC") &&
  new TextEncoder().encode(value).byteLength <= 4096;
/**
 * The player's Game prompt addition, bounded in the SAME unit the browser counts.
 *
 * `Type.String({ maxLength })` counts Unicode code points, while the textarea's `maxLength` and
 * the player-facing counter count UTF-16 code units. A field holding 2000 astral characters is
 * 2000 code points and 4000 code units, so a `maxLength` schema would accept text the browser's
 * own control refuses to produce, and the two halves of one bound would disagree about the same
 * string. This format is the bound spelled once, in the unit the player types in.
 *
 * A lone surrogate is refused here rather than downstream: the value is written into a prompt and
 * into a JSON record, and half a code point is not text either one can carry.
 */
const isGamePromptAdditionText = (value: string): boolean =>
  !hasUnpairedUtf16Surrogate(value) && value.length <= MAX_GAME_PROMPT_ADDITION_CHARS;
export const IDENTITY_PROFILE_TEXT_MAX_LENGTH = 262_144;
const isIdentityProfileText = (value: string): boolean =>
  !hasUnpairedUtf16Surrogate(value) &&
  value === value.normalize("NFC") &&
  value.length <= IDENTITY_PROFILE_TEXT_MAX_LENGTH;
const isCanonicalUnpaddedBase64Url = (value: string): boolean => {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return false;
  const finalValue = BASE64URL_ALPHABET.indexOf(value.at(-1)!);
  return value.length % 4 === 0 || (value.length % 4 === 2 ? finalValue % 16 === 0 : finalValue % 4 === 0);
};
Format.Set("tavern-browser-nfc-utf8-text-v1", isNfcUtf8Text);
Format.Set("tavern-browser-memory-text-v1", isMemoryText);
Format.Set("tavern-browser-game-prompt-addition-v1", isGamePromptAdditionText);
Format.Set("tavern-browser-identity-profile-text-v1", isIdentityProfileText);
Format.Set("tavern-browser-canonical-base64url-v1", isCanonicalUnpaddedBase64Url);

export const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });
export const ApiVersion = Type.Literal(TAVERN_BROWSER_API_VERSION);
export const OpaqueHandle = Type.String({
  minLength: 22,
  maxLength: 128,
  pattern: OPAQUE_HANDLE_PATTERN,
  format: "tavern-browser-canonical-base64url-v1",
});
export const IdempotencyKey = Type.String({
  minLength: 22,
  maxLength: 22,
  pattern: IDEMPOTENCY_KEY_PATTERN,
  format: "tavern-browser-canonical-base64url-v1",
});
export const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const PositiveGeneration = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const BoundedText = Type.String({ minLength: 1, format: "tavern-browser-nfc-utf8-text-v1" });
export const MemoryText = Type.String({ minLength: 1, format: "tavern-browser-memory-text-v1" });
/** Player display title: NFC bounded text, 1..120 chars (exact store ceiling). */
export const TitleText = Type.String({ minLength: 1, maxLength: 120, format: "tavern-browser-nfc-utf8-text-v1" });

export const MAX_BEHAVIOUR_HOOKS = BEHAVIOUR_HOOK_LIMITS.maxHooks;

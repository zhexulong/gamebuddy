/**
 * The transport's own ceiling on one companion presentation, and the only ceiling a delivered line meets.
 *
 * <p>
 * It is READ, not chosen. The Mod refuses a longer request (`integrations/stardew/BridgeSession.cs`
 * `MaximumPresentationTextLength`, answered with `companion_presentation_text_too_long:<length>:<maximum>`), and the wire
 * schema states the same maximum (`protocol/bridge-v1.schema.json`, `$defs/companionPresentationRequest.properties.text
 * .maxLength`). This declaration is the Host's one copy of it: the envelope validator (`protocol.ts`) and the Game
 * surface's delivery budget (`companion-delivery-pacing.ts`, `GAME_DELIVERY_PACING.lengthBudget`) both read it, and
 * `tools/check-delivery-truncation-bound.mjs` holds it equal to the Mod's constant and the schema's, so the three
 * cannot drift apart in silence.
 * </p>
 *
 * <p>
 * Counted the way each side counts it: `string.Length` in the Mod and `.length` here, both UTF-16 code units.
 * </p>
 */
export const MAX_COMPANION_PRESENTATION_TEXT_CHARS = 4_000;

declare const transportCharBudgetBrand: unique symbol;

/**
 * The most characters one delivered piece may carry.
 *
 * <p>
 * Only `transportCharBudget` mints one: the Game surface's is the presentation transport's own ceiling, read from
 * `MAX_COMPANION_PRESENTATION_TEXT_CHARS` rather than chosen at the delivery layer. A number invented there deletes
 * speech the transport would have carried - 80 did, cutting 3,920 characters the chat line was built to keep - so a
 * bare `{ maxChars: 80 }` is a type error at every budget consumer.
 * </p>
 */
export type TransportCharBudget = Readonly<{ maxChars: number }> & {
  readonly [transportCharBudgetBrand]: never;
};

/**
 * The only factory for a `TransportCharBudget`: a caller may narrow the ceiling for a measured surface capacity or
 * reserve room for a leading sound, but the value never exceeds the transport's own bound.
 */
export function transportCharBudget(limit: number = MAX_COMPANION_PRESENTATION_TEXT_CHARS): TransportCharBudget {
  const maxChars = Math.max(1, Math.min(limit, MAX_COMPANION_PRESENTATION_TEXT_CHARS));
  return Object.freeze({ maxChars }) as TransportCharBudget;
}

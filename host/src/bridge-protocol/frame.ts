/**
 * The wire's own size bounds: how many bytes one frame may cost, and how long one argument's sentence may be.
 *
 * <p>
 * A bound is a fact the transport and the schema must agree on, and the transport is kernel code that may not import a
 * game's protocol module. Both numbers live here and the game's protocol re-exports them, so each is still declared once.
 * </p>
 */

/**
 * The frame bound, mirroring `BridgeProtocol.MaximumMessageBytes` (C#).
 *
 * <p>
 * DECLARED HERE, in the vocabulary module every wire module may import, because the bound has more than one consumer:
 * `protocol.ts` refuses a frame above it, the transport refuses to write one, and the tile-area answer's row cap is this
 * number divided by the Mod's own per-tile budget. A bound and its quotient read from one declaration.
 * </p>
 *
 * <p>
 * RAISED 2026-10-07 from 32 KiB, which the published catalog had outgrown: it crossed the old bound at 70 registered
 * actions and every live gate began failing with `message_too_large`, because every runner's first call is hello. Both
 * sides of the pipe MUST move together, or one end will reject what the other accepts. Not a security boundary - the
 * frame travels over a local, authenticated, owner-scoped named pipe - its job is to bound one allocation per frame.
 * </p>
 */
export const MAX_MESSAGE_BYTES = 128 * 1024;

/**
 * An argument's own sentence, on the wire and in the artifact: 512 is what hello_ack carries once 106 registrations are in
 * the frame (71 sentences at 2,048 would be 145,408 characters of prose), and the Mod's
 * `FarmhandActionArgument.MaximumDescriptionLength` is held to it by `argument-description-bound-agreement.test.ts`.
 */
export const MAX_ARGUMENT_DESCRIPTION_LENGTH = 512;

/**
 * The wire vocabulary the kernel speaks, in one import.
 *
 * <p>
 * Every module here is a fact both sides of the bridge name - the frame's bounds, the execution vocabulary, the
 * observation snapshot, the ActionProgram node states, and the answer to a content-table query. A kernel module imports
 * this barrel instead of reaching into `extensions/stardew/bridge/`; the game's protocol re-exports the same declarations, so
 * the Stardew schema is still one module from the game side.
 * </p>
 */

export * from "./program-node-vocabulary.js";
export * from "./content-table.js";
export * from "./execution-vocabulary.js";
export * from "./frame.js";
export * from "./observation-look.js";
export * from "./observation-snapshot.js";

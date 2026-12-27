/**
 * The suffixes the eval probes append when resolving a source module from a compiled-style specifier.
 * One list: the Historian probe and the long-context recall runner both install the same source loader.
 */
export const SOURCE_MODULE_RESOLUTION_SUFFIXES = Object.freeze([".ts", "/index.ts", ".mjs", ".js"]);

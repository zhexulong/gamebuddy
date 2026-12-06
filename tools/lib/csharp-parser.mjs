import { createRequire } from "node:module";
import { Language, Parser } from "web-tree-sitter";

const require = createRequire(import.meta.url);

let cachedLanguage;

/** Loads and caches the pinned `tree-sitter-c-sharp` language + parser instance. */
export async function createCsharpParser() {
  if (!cachedLanguage) {
    await Parser.init();
    const grammarPath = require.resolve("@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm");
    cachedLanguage = await Language.load(grammarPath);
  }
  const parser = new Parser();
  parser.setLanguage(cachedLanguage);
  return parser;
}

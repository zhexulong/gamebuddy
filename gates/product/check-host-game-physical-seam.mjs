/**
 * red-proof: inject  a extensions/stardew module importing bootstrap/roots/stardew-private-mod-profile-staging ->
 *                    verdict `blocked`, violation `game_imports_generic_layer` naming that importer, target and
 *                    line 1, exit 1 (tools/check-host-game-physical-seam.mjs)
 * red-proof: history the tree at 65dcc6b3, where the wire awaited `deployCompanionGameMod` from the composition root ->
 *   `bootstrap_names_game_symbol` naming `host/src/bootstrap/wire/desktop-runtime-bootstrap.internal.ts` line 14,
 *   identifier `deployCompanionGameMod`, token `game`, plus `bootstrap_calls_game_typed_value` on its call site at
 *   line 172, verdict `blocked` (re-run of the checker over `git archive HEAD host/src`)
 * red-proof: inject  an `import type` from `../extensions/stardew/...` into host/src/game-browser ->
 *   `game_browser_imports_game` naming the importer and target, verdict `blocked`, exit 1
 * red-proof: inject  a host/src/game-browser tree naming the game identity ->
 *   `game_browser_names_game_identity` naming that entry, verdict `blocked`, exit 1
 */

export const gateDeclaration = {
  id: "check-host-game-physical-seam",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { builtinModules, createRequire } from "node:module";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repositoryRoot as findRepositoryRoot } from "../../tools/lib/repository-root.mjs";

const requireFromHost = createRequire(resolve(findRepositoryRoot(import.meta.url), "host/package.json"));
const ts = requireFromHost("typescript");
const repositoryRoot = findRepositoryRoot(import.meta.url);
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const IGNORED_DIRECTORIES = new Set([
  ".worktrees",
  "dist",
  "dist-test",
  "node_modules",
  "fixtures",
  "test-support",
  "test-fixtures",
  "__fixtures__",
  "fixture",
  "generated",
]);
const GENERIC_LAYERS = new Set(["bootstrap", "containment", "composition"]);
// ADR-0007's frozen dependency direction separates the two generic layers that
// must never reach a game from the composition root that must:
//
//   bootstrap/{entry,wire,roots} -> composition/private platform assembly only
//   composition -> containment/runtime/core + one selected game adapter
//   bootstrap/**, containment/runtime/** -/-> any game
//
// The direction matters, so the checker keeps two predicates rather than one:
//   - `genericPath` (all three layers) answers "is this a generic target a game
//     may not reach?" — a game still must not import composition either.
//   - `gameFreeGenericPath` (bootstrap, containment) answers "is this an
//     importer that may not reach a game?" — composition is the composition
//     root and must reach exactly one selected game adapter.
const GAME_FREE_GENERIC_LAYERS = new Set(["bootstrap", "containment"]);
// ADR-0007 states `extensions/stardew` must never import the generic layers: no
// generic containment contract remains for it to reach, and the old staging
// provenance allowance was retired with the private bootstrap composer.
const STARDew_REGISTRATION = "extensions/stardew/stardew-installation-registration.internal";
const STARDew_REGISTRATION_OWNER = "extensions/stardew/player-launched-installation-owner";
const STARDew_REGISTRATION_OWNER_FACADE = "withStardewLifecycleInstallationRegistrationOwner";
const RAW_STARDew_MODULES = [
  "windows-stardew-folder-picker",
  "windows-stale-lock-reclaimer",
  "windows-reparse-inspector",
];
const NODE_BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
// `containment/runtime/README.md`:6-7 -- "Does not know: Game names, game rules,
// installation or recipe facts" -- so a source of that layer must not NAME a game
// either, not merely be unable to import one. The port used to declare
// `FarmhandBridgeConnectionNotAvailableError`, a refusal about one game's bridge
// connection authority, inside the layer every game shares.
//
// The vocabulary is derived rather than listed, because a written list only ever
// covers the games that already existed: every directory under `games/` is a game
// identity, and the game's own proper nouns are the residue a directory walk cannot
// see -- words only one game's world uses.
const GENERIC_RUNTIME_PREFIX = "containment/runtime/";
const GAME_PROPER_NOUNS = Object.freeze(["cabin", "farmhand", "junimo", "pelican"]);
// `host/src/composition/README.md`: "bootstrap/**, containment/runtime/** ─/→ any game, Mod, action or game
// recipe". A game identity (`stardew`, derived from `games/`) and a proper noun (`cabin`, ...) are not the only
// words that sentence forbids, and reading import PATHS alone could not see the one call that broke it: the wire
// awaited `deployCompanionGameMod` from the generic composition root, so the target of the import was a generic
// layer module, the identity never appeared, and the gate reported `passed` over a bootstrap that staged a game
// installation at boot. The concept the sentence names - a game, a Mod - is therefore vocabulary here too, and
// the layer it is answered against is the wire: `containment/runtime` is spelled with those words on purpose (its
// game-facing contract is `game-runtime.ts`) and its own identifier rule above already covers it.
const WIRE_LAYER = "bootstrap";
const WIRE_FORBIDDEN_NOUNS = Object.freeze(["game", "mod"]);
const GAME_BROWSER_LAYER = "game-browser";
function shown(path, root = repositoryRoot) {
  return relative(root, path).replaceAll("\\", "/");
}
// Test-only sources are excluded from the production seam: `.test.*`,
// `.test-support.*`, `.test-support-internal.*`, `.test-fixtures.*` and any
// `*-fixture-*.ts` / `fixture-*.ts` helper. The last two are included because a
// module that exists only to hold fixtures for a test is not a production
// module: treating them as production reported their own test-only imports
// (and a deliberate `import()` of a mocked module URL) as seam violations.
function isTest(path) {
  const normalized = path.replaceAll("\\", "/");
  if (/(?:^|[/.])(?:[^/]*\.test(?:-support(?:-internal)?)?|(?:[^/]*\.)?test-fixtures)\.[cm]?[jt]sx?$/.test(normalized))
    return true;
  return /(?:^|[/-])(?:fixture|fixtures)[-/][^/]*\.[cm]?[jt]sx?$/.test(normalized);
}
function isInside(path, root) {
  const r = relative(root, path);
  return r === "" || (r !== ".." && !r.startsWith(`..${path.includes("\\") ? "\\" : "/"}`) && !/^[A-Za-z]:/.test(r));
}
function filesUnder(directory, integrity, root) {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const lexical = join(directory, entry.name);
    let stat;
    try {
      stat = lstatSync(lexical);
    } catch {
      integrity.push({ path: lexical, detail: "source_entry_cannot_be_inspected" });
      continue;
    }
    if (stat.isSymbolicLink()) {
      integrity.push({ path: lexical, detail: "symlink_or_reparse_source_is_not_allowed" });
      continue;
    }
    if (stat.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) result.push(...filesUnder(lexical, integrity, root));
      continue;
    }
    if (!SOURCE_EXTENSIONS.includes(extname(entry.name)) || isTest(lexical)) continue;
    let canonical;
    try {
      canonical = realpathSync(lexical);
    } catch {
      integrity.push({ path: lexical, detail: "source_canonical_path_unavailable" });
      continue;
    }
    if (!isInside(canonical, root) || canonical !== lexical)
      integrity.push({ path: lexical, detail: "source_canonical_path_escapes_scoped_root" });
    else result.push(canonical);
  }
  return result;
}
function resolveSource(importer, specifier, sourceRoot) {
  const raw = resolve(dirname(importer), specifier);
  if (!isInside(raw, sourceRoot)) return { kind: "escaped", base: raw };
  const extension = extname(raw).toLowerCase();
  const explicit = SOURCE_EXTENSIONS.includes(extension);
  const base = explicit ? raw.slice(0, -extension.length) : raw;
  const alternatives =
    explicit && extension !== ".js"
      ? [raw]
      : [
          ...SOURCE_EXTENSIONS.map((item) => `${base}${item}`),
          ...SOURCE_EXTENSIONS.map((item) => join(base, `index${item}`)),
        ];
  const existing = [...new Set(alternatives)].filter(
    (candidate) =>
      existsSync(candidate) && !isTest(candidate) && SOURCE_EXTENSIONS.includes(extname(candidate).toLowerCase()),
  );
  if (existing.length !== 1) return { kind: existing.length === 0 ? "missing" : "ambiguous", candidates: existing };
  let canonical;
  try {
    canonical = realpathSync(existing[0]);
  } catch {
    return { kind: "canonical-unavailable" };
  }
  if (!isInside(canonical, sourceRoot) || canonical !== existing[0]) return { kind: "unsafe", target: canonical };
  return { kind: "resolved", target: canonical };
}
function layer(path, root) {
  return relative(resolve(root, "host/src"), path).replaceAll("\\", "/").split("/")[0];
}
function gamePath(path, root) {
  const p = relative(resolve(root, "host/src"), path).replaceAll("\\", "/");
  const parts = p.split("/");
  return parts.length >= 3 && parts[0] === "extensions";
}
function gameFreeGenericPath(path, root) {
  return GAME_FREE_GENERIC_LAYERS.has(layer(path, root));
}
function sourcePath(path, root) {
  return relative(resolve(root, "host/src"), path)
    .replaceAll("\\", "/")
    .replace(/\.[^.]+$/, "");
}
function isStardewRegistration(path, root) {
  return sourcePath(path, root) === STARDew_REGISTRATION;
}
function isStardewRegistrationOwner(path, root) {
  return sourcePath(path, root) === STARDew_REGISTRATION_OWNER;
}
/**
 * The game identities this tree ships, read from `games/` itself so a second game is
 * covered the day its directory exists. An unreadable directory derives nothing,
 * which the report shows as an empty identity set rather than as a clean seam.
 */
function gameIdentities(sourceRoot) {
  try {
    return readdirSync(join(sourceRoot, "extensions"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name.toLowerCase())
      .sort();
  } catch {
    return [];
  }
}
/** Camel, Pascal, snake and kebab spellings all split to the same words. */
function vocabularyTokens(text) {
  return text
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
}
/**
 * Every name the source declares or writes, split into words and answered against the
 * forbidden vocabulary. Identifiers and string literals are the semantic surface a
 * consumer reads; comments are excluded on purpose, so a comment that explains what
 * the layer does NOT know stays writable.
 */
function namedGameVocabulary(file, forbidden) {
  const found = [];
  file.forEachChild(function visit(node) {
    if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const token = vocabularyTokens(node.text).find((candidate) => forbidden.has(candidate));
      if (token !== undefined)
        found.push({
          identifier: node.text,
          token,
          line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        });
    }
    ts.forEachChild(node, visit);
  });
  return found;
}
function namedGameIdentifiers(file, gameIdentityTokens) {
  const found = [];
  file.forEachChild(function visit(node) {
    if (ts.isIdentifier(node)) {
      const token = vocabularyTokens(node.text).find((candidate) => gameIdentityTokens.has(candidate));
      if (token !== undefined)
        found.push({
          identifier: node.text,
          token,
          line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        });
    }
    ts.forEachChild(node, visit);
  });
  return found;
}
function violation(kind, importer, specifier, target, line, detail, root) {
  return {
    kind,
    importer: shown(importer, root),
    specifier,
    target: target ? shown(target, root) : null,
    line,
    detail,
  };
}
function scriptKind(path) {
  return [".js", ".jsx", ".mjs", ".cjs"].includes(extname(path)) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}
/** The name an imported binding carries into the importing file, and where it came from. */
function importedBindings(file) {
  const bindings = new Map();
  file.forEachChild(function visit(node) {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (clause !== undefined && clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          bindings.set(element.name.text, {
            imported: (element.propertyName ?? element.name).text,
            specifier: node.moduleSpecifier.text,
            line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  });
  return bindings;
}
/**
 * The declared return type of one exported declaration, as written.
 *
 * It is read off the declaration rather than resolved through the type checker: the question is whether the
 * importer can NAME a game, a Mod or an installation, and an annotation that spells one already answers it. A
 * declaration whose type is inferred reports `null`, which is the honest reading - nothing was written down to
 * judge - and an inferred game type therefore reaches the call-site rule only through its own name.
 */
function declaredReturnType(file, name) {
  let declared = null;
  file.forEachChild(function visit(node) {
    if (declared !== null) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      declared = node.type?.getText() ?? null;
      return;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const initializer = node.initializer;
      if (initializer !== undefined && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)))
        declared = initializer.type?.getText() ?? null;
      return;
    }
    ts.forEachChild(node, visit);
  });
  return declared;
}
function architectureBareSpecifier(specifier) {
  const first = specifier.replace(/^node:/, "").split(/[\\/]/)[0];
  return (
    specifier.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(specifier) ||
    specifier.startsWith("host/") ||
    GENERIC_LAYERS.has(first) ||
    first === "extensions" ||
    RAW_STARDew_MODULES.includes(first)
  );
}
function registrationFacadeUsage(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false;
    if (clause.name || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))) return true;
    return Boolean(
      clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.some(
          (element) => (element.propertyName ?? element.name).text === STARDew_REGISTRATION_OWNER_FACADE,
        ),
    );
  }
  if (ts.isExportDeclaration(node)) {
    if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) return true;
    return (
      ts.isNamedExports(node.exportClause) &&
      node.exportClause.elements.some(
        (element) => (element.propertyName ?? element.name).text === STARDew_REGISTRATION_OWNER_FACADE,
      )
    );
  }
  // Import-equals and require expose the module object, so the facade cannot be
  // ruled out statically and must remain owner-only.
  return ts.isImportEqualsDeclaration(node) || ts.isCallExpression(node);
}

function resolutionViolationKind(kind) {
  if (kind === "escaped") return "relative_import_escapes_source_root";
  if (kind === "ambiguous") return "ambiguous_relative_import";
  return "unresolved_relative_import";
}

function collectModuleReferences(file) {
  const references = [];
  const lineOf = (node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  file.forEachChild(function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
        references.push({
          specifier: node.moduleSpecifier.text,
          line: lineOf(node),
          registrationFacadeUsage: registrationFacadeUsage(node),
        });
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expression = node.moduleReference.expression;
      references.push({
        specifier: ts.isStringLiteral(expression) ? expression.text : null,
        line: lineOf(node),
        registrationFacadeUsage: registrationFacadeUsage(node),
      });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      const argument = node.arguments[0];
      references.push({
        callKind: node.expression.kind === ts.SyntaxKind.ImportKeyword ? "import" : "require",
        expression: argument ? argument.getText(file) : null,
        specifier: argument && ts.isStringLiteral(argument) ? argument.text : null,
        line: lineOf(node),
        registrationFacadeUsage: registrationFacadeUsage(node),
      });
    } else if (
      ts.isImportTypeNode(node) &&
      node.argument &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      references.push({
        specifier: node.argument.literal.text,
        line: lineOf(node),
        registrationFacadeUsage: registrationFacadeUsage(node),
      });
    }
    ts.forEachChild(node, visit);
  });
  return references;
}

function checkGenericRuntimeVocabulary({ root, genericRuntimeFiles, forbiddenVocabulary, violations }) {
  for (const path of genericRuntimeFiles) {
    const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, scriptKind(path));
    for (const hit of namedGameVocabulary(file, forbiddenVocabulary))
      violations.push({
        ...violation(
          "generic_runtime_names_game",
          path,
          null,
          null,
          hit.line,
          "containment_runtime_must_not_name_a_game",
          root,
        ),
        token: hit.token,
        identifier: hit.identifier,
      });
  }
}

function reportNonRelativeReference(candidate, importer, reference, violations) {
  if (!NODE_BUILTINS.has(reference.specifier) && architectureBareSpecifier(reference.specifier))
    violations.push(
      violation(
        "unresolved_non_relative_import",
        importer,
        reference.specifier,
        null,
        reference.line,
        "non_relative_internal_architecture_edge_is_not_allowed",
        candidate.root,
      ),
    );
}

function reportUnresolvedRelativeReference(candidate, importer, reference, resolution, violations) {
  const { root, gameBrowserImporter, gameFreeImporter } = candidate;
  const lexicalTarget = resolve(dirname(importer), reference.specifier);
  if (resolution.kind === "missing" && gameFreeImporter && gamePath(lexicalTarget, root))
    violations.push(
      violation(
        "generic_layer_imports_game",
        importer,
        reference.specifier,
        lexicalTarget,
        reference.line,
        "bootstrap_containment_and_composition_must_not_import_games",
        root,
      ),
    );
  else if (resolution.kind === "missing" && gameBrowserImporter && gamePath(lexicalTarget, root)) {
    candidate.gameBrowserState.gameImports += 1;
    violations.push(
      violation(
        "game_browser_imports_game",
        importer,
        reference.specifier,
        lexicalTarget,
        reference.line,
        "game_browser_must_not_import_games",
        root,
      ),
    );
  } else
    violations.push(
      violation(
        resolutionViolationKind(resolution.kind),
        importer,
        reference.specifier,
        resolution.target ?? null,
        reference.line,
        `relative_source_${resolution.kind}`,
        root,
      ),
    );
}

function reportResolvedReference(candidate, importer, reference, resolution, violations) {
  const { root, gameBrowserImporter, gameFreeImporter, importerIsGame } = candidate;
  const target = resolution.target;
  if (
    isStardewRegistration(target, root) &&
    reference.registrationFacadeUsage &&
    !isStardewRegistrationOwner(importer, root)
  ) {
    violations.push(
      violation(
        "stardew_registration_import_not_owner",
        importer,
        reference.specifier,
        target,
        reference.line,
        "stardew_installation_registration_owner_facade_must_have_one_lifecycle_consumer",
        root,
      ),
    );
    return;
  }
  const targetIsGame = gamePath(target, root);
  if (importerIsGame && gameFreeGenericPath(target, root))
    violations.push(
      violation(
        "game_imports_generic_layer",
        importer,
        reference.specifier,
        target,
        reference.line,
        "games_must_not_import_bootstrap_containment_or_composition",
        root,
      ),
    );
  else if (gameFreeImporter && targetIsGame)
    violations.push(
      violation(
        "generic_layer_imports_game",
        importer,
        reference.specifier,
        target,
        reference.line,
        "bootstrap_containment_and_composition_must_not_import_games",
        root,
      ),
    );
  else if (gameBrowserImporter && targetIsGame) {
    candidate.gameBrowserState.gameImports += 1;
    violations.push(
      violation(
        "game_browser_imports_game",
        importer,
        reference.specifier,
        target,
        reference.line,
        "game_browser_must_not_import_games",
        root,
      ),
    );
  }
}

function readDeclaredDynamicExtensionImports(root) {
  const configPath = resolve(root, "host/production-artifact.config.json");
  if (!existsSync(configPath)) return [];
  try {
    const closure = JSON.parse(readFileSync(configPath, "utf8")).externalRuntimeClosure;
    if (!Array.isArray(closure?.dynamicExtensionImports)) return [];
    return closure.dynamicExtensionImports.filter(
      (entry) =>
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        entry.module === "extension-loader.js" &&
        entry.expression === "entrypointUrl.href" &&
        Number.isSafeInteger(entry.occurrence) &&
        entry.occurrence >= 0,
    );
  } catch {
    return [];
  }
}

function reportReference(candidate, importer, reference, violations) {
  const { root, canonicalRoot } = candidate;
  if (reference.specifier === null) {
    if (reference.callKind === "import" && typeof reference.expression === "string") {
      const module = `${sourcePath(importer, root)}.js`;
      const key = `${module}\u0000${reference.expression}`;
      const occurrence = candidate.dynamicOccurrences.get(key) ?? 0;
      candidate.dynamicOccurrences.set(key, occurrence + 1);
      const declared = candidate.declaredDynamicExtensionImports.some(
        (entry) =>
          entry.module === module && entry.expression === reference.expression && entry.occurrence === occurrence,
      );
      if (declared) return;
    }
    violations.push(
      violation(
        "unresolved_dynamic_import",
        importer,
        null,
        null,
        reference.line,
        "dynamic_imports_are_not_statically_resolvable",
        root,
      ),
    );
    return;
  }
  if (!reference.specifier.startsWith(".")) {
    reportNonRelativeReference(candidate, importer, reference, violations);
    return;
  }
  const resolution = resolveSource(importer, reference.specifier, canonicalRoot);
  if (resolution.kind !== "resolved") {
    reportUnresolvedRelativeReference(candidate, importer, reference, resolution, violations);
    return;
  }
  reportResolvedReference(candidate, importer, reference, resolution, violations);
}

function checkImporterSyntaxVocabulary({
  root,
  canonicalRoot,
  productionFiles,
  gameIdentityTokens,
  violations,
  gameBrowserState,
}) {
  const candidate = {
    root,
    canonicalRoot,
    gameBrowserState,
    gameBrowserImporter: false,
    gameFreeImporter: false,
    importerIsGame: false,
    declaredDynamicExtensionImports: readDeclaredDynamicExtensionImports(root),
    dynamicOccurrences: new Map(),
  };
  for (const importer of productionFiles) {
    const source = readFileSync(importer, "utf8");
    const file = ts.createSourceFile(importer, source, ts.ScriptTarget.Latest, true, scriptKind(importer));
    const gameBrowserImporter = layer(importer, root) === GAME_BROWSER_LAYER;
    if (gameBrowserImporter) {
      for (const hit of namedGameIdentifiers(file, gameIdentityTokens)) {
        gameBrowserState.namedIdentifiers.add(hit.identifier);
        violations.push({
          ...violation(
            "game_browser_names_game_identity",
            importer,
            null,
            null,
            hit.line,
            `game_browser_must_not_name_game_identity_${hit.token}`,
            root,
          ),
          identifier: hit.identifier,
          token: hit.token,
        });
      }
    }
    candidate.gameBrowserImporter = gameBrowserImporter;
    candidate.gameFreeImporter = gameFreeGenericPath(importer, root);
    candidate.importerIsGame = gamePath(importer, root);
    for (const reference of collectModuleReferences(file)) reportReference(candidate, importer, reference, violations);
  }
}

function callExpressionsIn(file) {
  const calls = [];
  file.forEachChild(function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.push(node);
    ts.forEachChild(node, visit);
  });
  return calls;
}

function checkWireVocabulary({ root, canonicalRoot, wireFiles, identities, violations }) {
  const wireVocabulary = new Set([...identities, ...GAME_PROPER_NOUNS, ...WIRE_FORBIDDEN_NOUNS]);
  const parsedTargets = new Map();
  const targetOf = (path) => {
    const cached = parsedTargets.get(path);
    if (cached !== undefined) return cached;
    const parsed = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      scriptKind(path),
    );
    parsedTargets.set(path, parsed);
    return parsed;
  };
  let wireCallSites = 0;
  for (const path of wireFiles) {
    const file = targetOf(path);
    const bindings = importedBindings(file);
    for (const binding of bindings.values()) {
      const token = vocabularyTokens(binding.imported).find((candidate) => wireVocabulary.has(candidate));
      if (token === undefined) continue;
      violations.push({
        ...violation(
          "bootstrap_names_game_symbol",
          path,
          binding.specifier,
          null,
          binding.line,
          "bootstrap_wire_must_not_name_a_game_mod_or_installation",
          root,
        ),
        identifier: binding.imported,
        token,
      });
    }
    for (const call of callExpressionsIn(file)) {
      const binding = bindings.get(call.expression.text);
      if (binding === undefined) continue;
      wireCallSites += 1;
      const resolution = resolveSource(path, binding.specifier, canonicalRoot);
      if (resolution.kind !== "resolved") continue;
      const declared = declaredReturnType(targetOf(resolution.target), binding.imported);
      if (declared === null) continue;
      const token = vocabularyTokens(declared).find((candidate) => wireVocabulary.has(candidate));
      if (token === undefined) continue;
      violations.push({
        ...violation(
          "bootstrap_calls_game_typed_value",
          path,
          binding.specifier,
          resolution.target,
          file.getLineAndCharacterOfPosition(call.getStart(file)).line + 1,
          `bootstrap_wire_calls_a_value_whose_declared_type_names_${token}`,
          root,
        ),
        identifier: binding.imported,
        declared,
        token,
      });
    }
  }
  return { files: wireFiles.length, callSites: wireCallSites };
}

export function checkHostGamePhysicalSeam({ root = repositoryRoot } = {}) {
  const actualSourceRoot = resolve(root, "host/src");
  const canonicalRoot = (() => {
    if (!existsSync(actualSourceRoot)) return actualSourceRoot;
    try {
      return realpathSync(actualSourceRoot);
    } catch {
      return actualSourceRoot;
    }
  })();
  const integrity = [];
  const allFiles = filesUnder(actualSourceRoot, integrity, canonicalRoot);
  const productionFiles = allFiles.filter((path) => !isTest(path));
  if (productionFiles.length === 0 && integrity.length === 0) {
    return Object.freeze({
      verdict: "blocked",
      blocked: [
        `host_game_physical_seam_read_nothing: examined 0 production module(s) under ${shown(actualSourceRoot, root)}`,
      ],
      inspectedFiles: [],
      violations: [],
    });
  }
  const violations = integrity.map(({ path, detail }) =>
    violation("unsafe_source_path", path, null, null, 0, detail, root),
  );
  const genericRuntimeFiles = productionFiles.filter((path) =>
    sourcePath(path, root).startsWith(GENERIC_RUNTIME_PREFIX),
  );
  const identities = gameIdentities(resolve(root, "host/src"));
  const blocked = [];
  if (
    genericRuntimeFiles.length === 0 &&
    productionFiles.some((path) => sourcePath(path, root).startsWith("containment/"))
  )
    blocked.push(
      `generic_runtime_vocabulary_read_nothing: examined 0 production source(s) under host/src/${GENERIC_RUNTIME_PREFIX}`,
    );
  const gameBrowserFiles = productionFiles.filter((path) => layer(path, root) === GAME_BROWSER_LAYER);
  const gameBrowserRoot = join(actualSourceRoot, GAME_BROWSER_LAYER);
  if (existsSync(gameBrowserRoot) && gameBrowserFiles.length === 0)
    blocked.push(
      `game_browser_seam_read_nothing: examined 0 production source(s) under ${shown(gameBrowserRoot, root)}`,
    );
  const gameBrowserState = { examined: gameBrowserFiles.length, gameImports: 0, namedIdentifiers: new Set() };
  const forbiddenVocabulary = new Set([...identities, ...GAME_PROPER_NOUNS]);
  checkGenericRuntimeVocabulary({ root, genericRuntimeFiles, forbiddenVocabulary, violations });
  checkImporterSyntaxVocabulary({
    root,
    canonicalRoot,
    productionFiles,
    gameIdentityTokens: new Set(identities),
    violations,
    gameBrowserState,
  });
  const wire = checkWireVocabulary({
    root,
    canonicalRoot,
    wireFiles: productionFiles.filter((path) => layer(path, root) === WIRE_LAYER),
    identities,
    violations,
  });
  violations.sort(
    (a, b) =>
      (a.target === null && a.kind === "game_imports_desktop_raw_module" ? -1 : 0) -
        (b.target === null && b.kind === "game_imports_desktop_raw_module" ? -1 : 0) ||
      a.importer.localeCompare(b.importer) ||
      a.line - b.line ||
      String(a.specifier).localeCompare(String(b.specifier)),
  );
  return {
    verdict: violations.length === 0 && blocked.length === 0 ? "passed" : "blocked",
    inspectedFiles: productionFiles.map((path) => shown(path, root)).sort(),
    violations,
    blocked,
    vocabulary: { examined: genericRuntimeFiles.length, gameIdentities: identities },
    wire,
    gameBrowser: {
      examined: gameBrowserState.examined,
      gameImports: gameBrowserState.gameImports,
      namedIdentifiers: [...gameBrowserState.namedIdentifiers].sort(),
    },
  };
}

function reportExitCode(report) {
  if (report.verdict === "passed") return 0;
  return (report.blocked?.length ?? 0) > 0 ? 2 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const report = checkHostGamePhysicalSeam();
  if (report.verdict !== "passed") console.error(JSON.stringify(report, null, 2));
  else
    console.log(
      `host game physical seam: passed (${report.inspectedFiles.length} production files; generic runtime vocabulary read ${report.vocabulary.examined} source(s) against ${report.vocabulary.gameIdentities.length} game identit${report.vocabulary.gameIdentities.length === 1 ? "y" : "ies"} plus ${GAME_PROPER_NOUNS.length} game noun(s); wire read ${report.wire.files} file(s) and ${report.wire.callSites} imported call site(s); gameBrowser examined ${report.gameBrowser.examined} source(s), ${report.gameBrowser.gameImports} game import(s))`,
    );
  process.exitCode = reportExitCode(report);
}

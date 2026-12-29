#!/usr/bin/env node
/**
 * Every route `dialogue-web` reads on its own origin must be served by the Host that answers it.
 *
 * WHY THIS EXISTS. `dialogue-web/src/preset-assembly-surface.ts` read `GET /api/tavern/v1/presets` and the panel
 * rendered a read-failure banner against a real Host, because `host/src` served no such route. The Host had the
 * projection (`presetAssemblySurface()` in `host/src/preset-assembly-surface.ts`) and the browser had the read and the
 * whole surface, and the only thing that ever answered the route was a Playwright `page.route(...)` stub in
 * `dialogue-web/tests/preset-assembly-surface.spec.ts`. Every gate in the tree was green: the spec passed because the
 * double answered, and no gate asked whether a producer existed at all. A route is the one fact that crosses two
 * languages and two build roots, and it had two hand-written halves with nothing comparing them.
 *
 * POPULATION, from both authorities on every run. Neither side is listed here.
 *
 *   FRONTEND - every route literal in `dialogue-web/src/**\/*.{ts,tsx}`: a quoted string or template literal whose
 *   value starts with `/api/`, wherever it sits (`fetch(\`/api/...\`)`, `exchange(fetchLike, "GET", "/api/...")`, a
 *   named constant like `PRESET_ASSEMBLY_ROUTE`). Comments are blanked before the scan, so a route discussed in prose
 *   is not a read. A literal passed to a prefix/suffix matcher (`path.startsWith("/api/platform/")`) selects a scope
 *   or dispatcher rather than naming a fetch target, so it is not a read. A template placeholder (`${turnHandle}`) is
 *   normalised to a `:param` segment, the same shape the contract declares, and is expanded against a closed union
 *   when one is declared locally or imported (`type ShellAction = (typeof SHELL_ACTIONS)[number]`).
 *
 *   HOST - the routes the Host's own registration names, read out of `host/src/**\/*.ts` with test files and
 *   `test-fixtures/` left out:
 *     1. every `path:` or `routePath:` field, whose VALUE is resolved through the Host's own constants before it is
 *        compared: a literal (`path: "/api/..."`, the router table `RouteDescriptors` in
 *        `host/src/tavern/browser-contract/index.ts`, published as `TavernBrowserContractV1.routes`) and a name
 *        (`path: STATE_PATH`, the composed game broker's twenty-one routes, declared once and registered by name);
 *     2. every exact `url.pathname === "/api/..."` comparison, and the same comparison through a route constant
 *        (`const BOOTSTRAP_PATH = "/api/..."` then `pathname === BOOTSTRAP_PATH`), which is how the two dispatchers
 *        and the composed broker decide what they own;
 *     3. an anchored route regex handler (`/^\/api\/tavern\/v1\/chats\/([A-Za-z0-9_-]{22,128})\/messages$/u`);
 *     4. a `pathname ===` comparison for each member of a closed route array (the shell control actions:
 *        `SHELL_ACTIONS.find((action) => pathname === `${SHELL_CONTROL_ROUTE_PREFIX}${action}`)`).
 *   THE VALUE IS RESOLVED, NOT MATCHED. Reading only a literal `path: "/api/..."` reported all nineteen reads of
 *   `/api/composed-reference-game/v1/*` unserved while the Host answered every one of them (measured 2026-11-12): the
 *   broker declares its routes once (`const STATE_PATH = "/api/composed-reference-game/v1/state"`, then
 *   `` const GAME_LAUNCH_PATH = `${GAME_PATH}/launch` ``) and registers them as `path: GAME_LAUNCH_PATH`. So each
 *   field is evaluated through the Host's constant map, and a field the resolver CANNOT evaluate while it could name
 *   a route - it writes `/api/` in an expression it cannot fold, or refers to a declared string constant - is printed
 *   as `registration_unreadable` with its file and line. An unreadable member is named, never matched by guess and
 *   never silently dropped. A field that names no route (an interface's `path: string;`, `path: value.evidence.path`,
 *   `path: join(root, ...)`) is not in this population, and the shape of the declaration - not a list of type names -
 *   is what tells them apart.
 *   A `pathname.startsWith("/api/tavern/")` comparison is NOT a producer: it chooses which dispatcher attempts a
 *   path, and that dispatcher still answers 404 for anything it does not match exactly
 *   (`host/src/tavern/composed-reference-game-static-shell-composition.ts:316-321` routes on prefixes and
 *   `declaresRoute` then matches exact route paths). Counting a prefix as a producer would make this gate blind to
 *   the very defect it was written for - `/api/tavern/v1/presets` sits under `/api/tavern/`.
 *   Which composition MOUNTS a declared route (profile `routeIds`) is a different fact with its own owner,
 *   `host/src/composition/desktop-presentation-admission-owner.private.test.ts`; this gate does not restate it.
 *
 * THE SUBTLE RULE. A route whose ONLY non-comment occurrences outside `dialogue-web/src` are in a spec or test file
 * counts as UNSERVED, and the report names that stub. A `page.route(...)` handler, a fixture server, a Host test's
 * fake dispatcher - each is a test double, and a test double is evidence of ABSENCE, not of presence: it proves the
 * route was never served by anything but the test. This is the rule the defect above needed, because a stub is
 * exactly what made the missing producer invisible.
 *
 * READINGS. Both directions are reported, with numbers:
 *
 *   frontend_reads_route_no_host_serves: <route>  read at <file:line>     violation, exit 1
 *   host_route_never_read: <route>                                        advisory only - other clients exist
 *   registration_unreadable: `path: <expression>` at <file:line>          a `path:`/`routePath:` field this gate could not resolve
 *
 * The population comes first: `examined N frontend route literal(s) and M host route(s)`, then N distinct reads and
 * M declarations and how many registrations could not be read. A zero population on the frontend side is
 * `frontend_route_population_empty` and exits 1: a gate that scanned nothing agrees with itself. A Host side that
 * cannot be parsed is `not_measured` with the reason named and exits 1 - the producer half is the comparison, and
 * without it there is no verdict to print.
 *
 *   node tools/check-frontend-reads-have-producers.mjs              the verdict; exit 1 on any violation
 *   node tools/check-frontend-reads-have-producers.mjs --advisory   violations only, no host_route_never_read lines
 *
 * The last line is the JSON self-report `tools/lib/harness-conformance.mjs` reads, so this gate is registered as
 * self-verifying rather than excused.
 *
 * red-proof: history  the tree at HEAD `f383b9bb`, measured by this gate before the presets route landed - `examined 101
 *   frontend route literal(s) and 76 host route(s)`, exit 1, three violations:
 *
 *     frontend_reads_route_no_host_serves: /api/tavern/v1/presets  read at
 *       dialogue-web/src/preset-assembly-surface.ts:62
 *       the literal is a named constant; it is used at dialogue-web/src/preset-assembly-surface.ts:76
 *       stub_only: every other non-comment mention is a spec or a test - a stub is evidence of absence
 *       also named in dialogue-web/tests/preset-assembly-surface.spec.ts:252 (test double)
 *
 *   beside `/api/tavern/v1/settings/ui-language` (stub_only, one Playwright stub) and `/api/tavern/v1/world-info/export`
 *   (named nowhere else in the tree at all). The whole class, not one instance.
 * red-proof: history  the same read after those three routes landed in `host/src` - `examined 101 frontend route literal(s) and
 *   79 host route(s)`, `"violations":[]`, exit 0. Red before, green after, same command: the gate measured the tree
 *   rather than a list someone maintained.
 * red-proof: inject a read of a route only a spec stubs -> named as a violation with `stub_only` evidence, exit 1.
 * red-proof: inject a route registered ONLY in a `host/src/**\/*.test.ts` fake dispatcher -> still a violation: the
 *   test double is not a producer.
 * red-proof: inject an empty `dialogue-web/src` -> `frontend_route_population_empty`, exit 1.
 * red-proof: inject a `dialogue-web/src` read with the Host's registration positions removed ->
 *   `host_route_population_not_measured`, exit 1, naming what could not be read.
 * red-proof: inject a union member with no producer (`trash` removed from the Host's retention routes) -> the read is
 *   a violation naming `unserved member: /api/tavern/v1/chats/:chatHandle/trash`, which the shape alone would pass.
 * red-proof: history  the composed game surface, measured before `path:` values were resolved - `examined 106 frontend
 *   route literal(s) and 62 host route(s)`, exit 1, nineteen violations, every one an
 *   `/api/composed-reference-game/v1/*` read the Host serves through `path: STATE_PATH`-style constants. After the
 *   resolver: `examined 106 frontend route literal(s) and 82 host route(s)`, `"violations":[]`, exit 0 - the twenty
 *   routes the broker declares once are exactly the twenty the reader was missing.
 * red-proof: inject one of those constants written wrong (`STATE_PATH` -> `.../state-typo`) -> the read of
 *   `/api/composed-reference-game/v1/state` is a violation naming that route, exit 1; the same for the template shape
 *   (`GAME_LAUNCH_PATH` -> `` `${GAME_PATH}/launch-typo` `` -> `/api/composed-reference-game/v1/game/launch`).
 * red-proof: inject a registration the resolver cannot fold (`` path: `${BASE}/${suffix}` ``) -> printed as
 *   `registration_unreadable` with its expression and file:line, never matched by guess and never dropped.
 * red-proof: inject an interface's `path: string;` beside a local helper `const string = (): string => ...` -> not a
 *   registration, so the population is unchanged and no unreadable line is printed for it.
 */

export const gateDeclaration = {
  id: "check-frontend-reads-have-producers",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const ROOT = repositoryRoot(import.meta.url);

const WEB = "dialogue-web/src";
const HOST = "host/src";

/**
 * Where a route can be named outside the frontend, and what is not source.
 *
 * The three roots are measured, not assumed: `git grep -l '/api/'` over this tree answers 84 files in `dialogue-web`,
 * 39 in `host` and 22 in `tools`, and nothing in any other root. `integrations/stardew` speaks the Mod's named-pipe
 * protocol and never names a browser route; `design/` is a mounted docs repository. Both are outside the population,
 * which is stated here rather than discovered by an empty scan.
 */
const SCAN_ROOTS = ["dialogue-web", "host", "tools"];

/**
 * Directories that hold no source: dependencies, build output, and the scratch trees builds leave behind.
 *
 * `host/` holds 52 directories named `dist-*` on a working checkout, all of them emitted JavaScript, and
 * `dialogue-web/.build-staging` holds compiled bundles. A route named only inside a build artifact is a copy of a
 * source route, so counting it would make every read look served by the compiler's output rather than by the Host.
 */
const SCAN_SKIP =
  /^(?:node_modules|\.git|\.worktrees|vendor|\.tmp.*|scratch|tmp|dist.*|build|\.build.*|out|coverage|generations|\.cache)$/u;
const SCAN_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|md|json|ya?ml)$/u;

/**
 * What the tree-wide scan will not read: a lockfile, or anything past a megabyte.
 *
 * A route a player can reach is named in code or in prose, never inside a dependency graph - and a scan that reads
 * every lockfile once per unserved route turns a static gate into a minute of I/O. The cap is measured, not guessed:
 * the largest file in `dialogue-web`, `host` or `tools` that names a `/api/` route is 408 KB
 * (`host/src/stardew-production-lifecycle-coordinator.internal.test.ts`, measured 2026-11-10).
 */
const SCAN_SKIP_FILE = /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|[^/]+\.lock)$/u;
const SCAN_MAX_BYTES = 1_048_576;

/** A test double: a Playwright spec or a Host test. Named so the report can say which one answered instead. */
const TEST_FILE = /(?:\.spec|\.test)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;

const ROUTE_PREFIX = "/api/";

/**
 * Blank the comments out of a source file, keeping every offset and newline in place.
 *
 * A route written in prose (`* GET /api/tavern/v1/draft` in a doc comment) is a description, not a read, and the
 * frontend api modules document their routes exactly that way: `management-pipeline-api.ts` holds 23 route lines inside
 * comments (measured 2026-11-10), and counting them would report every documented route as read by a client that only
 * described it. String bodies are skipped so a `"//"` inside a literal cannot open a comment. Same length in, same
 * length out: a line number stays the line number the editor shows.
 */
function stripComments(source) {
  const out = source.split("");
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") out[index++] = " ";
      continue;
    }
    if (char === "/" && next === "*") {
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        if (source[index] !== "\n") out[index] = " ";
        index += 1;
      }
      out[index] = " ";
      out[index + 1] = " ";
      index += 2;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === char) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  return out.join("");
}

function lineAt(text, index) {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) if (text[cursor] === "\n") line += 1;
  return line;
}

function walk(root, directory, out = []) {
  const rooted = join(root, directory);
  if (!existsSync(rooted)) return out;
  for (const entry of readdirSync(rooted).sort()) {
    if (SCAN_SKIP.test(entry)) continue;
    const relative = directory === "." ? entry : `${directory}/${entry}`;
    // A directory that vanished between the listing and the stat (a concurrent build removing `dist-test`, a broken
    // link in a sibling worktree) is not source this gate examines. Throwing here made a routes gate look like a
    // broken Node install, so the absence is skipped rather than trusted.
    let stats;
    try {
      stats = statSync(join(root, relative));
    } catch {
      continue;
    }
    if (stats.isDirectory()) walk(root, relative, out);
    else out.push(relative);
  }
  return out;
}

/** `{ file, text }` for every file under `directory` this gate reads, comments already blanked. */
function sources(root, directory, { extensions = /\.tsx?$/u, skip = () => false } = {}) {
  return walk(root, directory)
    .filter((file) => extensions.test(file) && !SCAN_SKIP_FILE.test(file))
    .filter((file) => !skip(file))
    .map((file) => ({ file, text: join(root, file) }))
    .filter(({ text: path }) => {
      try {
        return statSync(path).size <= SCAN_MAX_BYTES;
      } catch {
        return false;
      }
    })
    .map(({ file, text: path }) => ({ file, text: stripComments(readFileSync(path, "utf8")) }));
}

/** A route literal passed to a prefix/suffix matcher classifies a path; it is not a fetch target. */
const MATCHER_CONTEXT = /\.(?:startsWith|endsWith|includes|indexOf)\(\s*$/u;

/** The raw route string of every literal in `text` whose value starts with `/api/`, with where it sits. */
function routeLiterals(text) {
  const found = [];
  for (const match of text.matchAll(/(["'`])(\/api\/[^"'`\n]*)\1/gu)) {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    if (MATCHER_CONTEXT.test(before)) continue;
    found.push({ raw: match[2], index: match.index });
  }
  return found;
}

/**
 * A route in the shape the Host declares it: no query, no hash, and every template placeholder a `:name` segment.
 *
 * `\`/api/tavern/v1/turns/${turnHandle}/cancel\`` becomes the shape the contract writes as `:turnHandle`. Keeping the
 * placeholder's NAME is what lets a closed union be expanded against it below; a placeholder that is an expression
 * rather than an identifier is `:param`, which matches one Host segment and nothing more.
 */
function normalizeRoute(raw) {
  return raw
    .split(/[?#]/u)[0]
    .replace(/\$\{([^}]*)\}/gu, (_, inner) => {
      const name = inner.trim();
      return /^[A-Za-z_$][\w$]*$/u.test(name) ? `:${name}` : ":param";
    })
    .replace(/\/+$/u, "");
}

/** Every string literal in `text`, in order. */
function stringLiterals(text) {
  return [...text.matchAll(/"([^"\\]+)"|'([^'\\]+)'/gu)].map((match) => match[1] ?? match[2]);
}

/**
 * The closed set of values a template placeholder can take, read from the source's own declaration.
 *
 * `transitionChatLifecycle(chatHandle, operation: "archive" | "restore" | "trash", ...)` builds
 * `\`/api/tavern/v1/chats/${chatHandle}/${operation}\``, and the Host declares the three concrete paths
 * `/api/tavern/v1/chats/:chatHandle/{archive,restore,trash}`. Treating `:operation` as unconstrained would report this
 * read unserved - a false red on a correct tree - while treating it as matching ANY literal segment would accept a typo.
 * The union is the authority for what the read can be, so it is expanded and every member is matched. A member the Host
 * does not serve is then named on its own, which is stricter than the shape alone could be.
 */
function typescriptImportMap(text) {
  const imports = new Map();
  for (const match of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/gu)) {
    for (const entry of match[1].split(",")) {
      const cleaned = entry.trim().replace(/^type\s+/u, "");
      if (cleaned === "") continue;
      const parts = cleaned.split(/\s+as\s+/u);
      const original = parts[0].trim();
      const local = (parts[1] ?? parts[0]).trim();
      imports.set(local, { original, specifier: match[2] });
    }
  }
  return imports;
}

function resolveFrontendModule(fromFile, specifier, sourcesByFile) {
  if (!specifier.startsWith(".")) return null;
  const base = fromFile.includes("/") ? fromFile.slice(0, fromFile.lastIndexOf("/")) : "";
  const segments = [];
  for (const part of [...base.split("/"), ...specifier.split("/")]) {
    if (part === "" || part === ".") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  const basePath = segments.join("/");
  for (const suffix of ["", ".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"]) {
    const candidate = `${basePath}${suffix}`;
    if (sourcesByFile.has(candidate)) return candidate;
  }
  return null;
}

function localTypeExpression(text, name) {
  const match = new RegExp(`\\btype\\s+${name}\\s*=\\s*([^;]+);`, "u").exec(text);
  return match === null ? null : match[1].trim();
}

function localConstArrayValues(text, name) {
  const match = new RegExp(`\\bconst\\s+${name}\\s*(?::[^=]+)?=\\s*\\[([^\\]]*)\\]`, "u").exec(text);
  if (match === null) return null;
  const items = match[1]
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  if (items.length === 0) return null;
  const values = [];
  for (const item of items) {
    const literal = /^"([^"\\]*)"$|^'([^'\\]*)'$|^`([^`\\$]*)`$/u.exec(item);
    if (literal === null) return null;
    values.push(literal[1] ?? literal[2] ?? literal[3]);
  }
  return values;
}

function resolveTypeExpression(expression, file, sourcesByFile, seen) {
  const trimmed = expression.trim();
  if (trimmed.includes("|")) {
    const values = stringLiterals(trimmed);
    if (values.length > 0) return values;
  }
  const typeofConst = /^\(\s*typeof\s+([A-Za-z_$][\w$]*)\s*\)\s*\[\s*number\s*\]$/u.exec(trimmed);
  if (typeofConst !== null) {
    const text = sourcesByFile.get(file);
    if (text === undefined) return null;
    const localValues = localConstArrayValues(text, typeofConst[1]);
    if (localValues !== null) return localValues;
    const imported = typescriptImportMap(text).get(typeofConst[1]);
    if (imported === undefined) return null;
    const target = resolveFrontendModule(file, imported.specifier, sourcesByFile);
    if (target === null) return null;
    const targetText = sourcesByFile.get(target);
    return targetText === undefined ? null : localConstArrayValues(targetText, imported.original);
  }
  if (/^[A-Za-z_$][\w$]*$/u.test(trimmed)) {
    const key = `${file}:${trimmed}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const text = sourcesByFile.get(file);
    if (text === undefined) return null;
    const local = localTypeExpression(text, trimmed);
    if (local !== null) return resolveTypeExpression(local, file, sourcesByFile, seen);
    const imported = typescriptImportMap(text).get(trimmed);
    if (imported === undefined) return null;
    const target = resolveFrontendModule(file, imported.specifier, sourcesByFile);
    if (target === null) return null;
    const targetText = sourcesByFile.get(target);
    if (targetText === undefined) return null;
    const targetLocal = localTypeExpression(targetText, imported.original);
    return targetLocal === null ? null : resolveTypeExpression(targetLocal, target, sourcesByFile, seen);
  }
  return null;
}

function placeholderValues(text, name, before, file, sourcesByFile) {
  const pattern = new RegExp(`\\b${name}\\s*:\\s*([^,)=\\n]+)`, "gu");
  let chosen = null;
  for (const match of text.matchAll(pattern)) {
    if (match.index >= before) break;
    const declared = match[1].trim();
    // A union written inline. A single quoted value is a command FIELD (`operation: "create"` inside a request body),
    // not the parameter's type, and reading it as one names the wrong operations - which is what made this gate report
    // the Memory mutation verbs as the Chat retention verbs on its first run.
    if (declared.includes("|")) {
      const values = stringLiterals(declared);
      if (values.length > 0) chosen = values;
      continue;
    }
    if (!/^[A-Za-z_$][\w$]*$/u.test(declared)) continue;
    const values = resolveTypeExpression(declared, file, sourcesByFile, new Set());
    if (values !== null && values.length > 0) chosen = values;
  }
  return chosen;
}

/** Cap on the concrete routes one read shape may expand to: a union is a closed set, not a search space. */
const MAX_EXPANSIONS = 16;

/** The concrete routes a read shape can be, with each closed union expanded and every other placeholder left as one. */
function expandRead(route, text, literalIndex, file, sourcesByFile) {
  let candidates = [[]];
  for (const segment of route.split("/")) {
    const values =
      segment.startsWith(":") && segment !== ":param"
        ? placeholderValues(text, segment.slice(1), literalIndex, file, sourcesByFile)
        : null;
    if (values === null) {
      for (const candidate of candidates) candidate.push(segment);
      continue;
    }
    const expanded = [];
    for (const candidate of candidates) for (const value of values) expanded.push([...candidate, value]);
    candidates = expanded.slice(0, MAX_EXPANSIONS);
  }
  return candidates.map((parts) => parts.join("/"));
}

/** The declared route a read shape matches, or `null`. One `:param` segment absorbs exactly one non-empty one. */
function matchDeclared(declared, read) {
  const declaredParts = declared.split("/");
  const readParts = read.split("/");
  if (declaredParts.length !== readParts.length) return null;
  for (let index = 0; index < declaredParts.length; index += 1) {
    if (declaredParts[index].startsWith(":")) {
      if (readParts[index] === "") return null;
      continue;
    }
    if (declaredParts[index] !== readParts[index]) return null;
  }
  return declared;
}

const ROUTE_CONSTANT = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*([^;\n]+)/gu;

/** Split a `+` concatenation outside string and template literals, or `null` when it cannot be read simply. */
function concatenationParts(expression) {
  const parts = [];
  let quote = null;
  let current = "";
  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index];
    if (quote !== null) {
      current += char;
      if (char === "\\") {
        current += expression[index + 1] ?? "";
        index += 1;
      } else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "+") {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (quote !== null) return null;
  parts.push(current.trim());
  return parts;
}

/**
 * A route constant's value, or `null` when it cannot be resolved.
 *
 * Three shapes, all measured in `host/src`: a plain literal (`BOOTSTRAP_PATH`), a template built from another one
 * (`` GAME_LAUNCH_PATH = `${GAME_PATH}/launch` ``), and a concatenation. The composed broker declares twenty of its
 * twenty-one paths in the second shape, which is why a gate that read only plain literals reported the whole composed
 * game surface as unserved - a false red is the same defect as a false green, one layer along.
 */
function evaluateRoute(expression, resolve) {
  const parts = concatenationParts(expression);
  if (parts === null) return null;
  let value = "";
  for (const part of parts) {
    const quote = part[0];
    if ((quote === '"' || quote === "'") && part.length >= 2 && part.endsWith(quote)) {
      value += part.slice(1, -1);
      continue;
    }
    if (quote === "`" && part.length >= 2 && part.endsWith("`")) {
      let unresolved = false;
      const body = part.slice(1, -1).replace(/\$\{([^}]*)\}/gu, (_, inner) => {
        const name = inner.trim();
        const resolved = /^[A-Za-z_$][\w$]*$/u.test(name) ? resolve(name) : undefined;
        if (resolved === undefined) {
          unresolved = true;
          return "";
        }
        return resolved;
      });
      if (unresolved) return null;
      value += body;
      continue;
    }
    if (/^[A-Za-z_$][\w$]*$/u.test(part)) {
      const resolved = resolve(part);
      if (resolved === undefined) return null;
      value += resolved;
      continue;
    }
    return null;
  }
  return value;
}

/**
 * Every route constant `host/src` declares, resolved to its value.
 *
 * The map is built across the whole Host rather than per file, because a dispatcher and its constants need not share a
 * module. A name declared twice with two different values resolves to nothing: an ambiguous name is not a route, and
 * guessing which declaration the dispatcher meant would be the exact drift this gate exists to find.
 *
 * The names a `path:` field can name are returned beside the values, and only those whose every declaration is
 * STRING-SHAPED (it starts with a quote). `host/src/continuity-semantic-store/…internal.ts:818` declares
 * `const string = (): string => {`, a helper whose name is a type keyword, and an interface field `path: string;` is
 * not a registration - the declaration's own shape is what tells the two apart, not a list of type names here.
 */
function stringArrayLiteral(expression) {
  const trimmed = expression.trim().replace(/\s+as\s+const\s*$/u, "");
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (inner === "") return [];
  const values = [];
  for (const item of inner.split(",").map((part) => part.trim())) {
    const literal = /^"([^"\\]*)"$|^'([^'\\]*)'$|^`([^`\\$]*)`$/u.exec(item);
    if (literal === null) return null;
    values.push(literal[1] ?? literal[2] ?? literal[3]);
  }
  return values;
}

function hostRouteConstants(files) {
  const expressions = new Map();
  const arrayExpressions = new Map();
  for (const { text } of files) {
    for (const match of text.matchAll(ROUTE_CONSTANT)) {
      const name = match[1];
      const expression = match[2].trim();
      if (!expressions.has(name)) expressions.set(name, new Set());
      expressions.get(name).add(expression);
    }
    for (const match of text.matchAll(
      /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(\[[\s\S]*?\])\s*(?:as\s+const\s*)?;/gu,
    )) {
      const name = match[1];
      if (!arrayExpressions.has(name)) arrayExpressions.set(name, new Set());
      arrayExpressions.get(name).add(match[2].trim());
    }
  }
  const resolved = new Map();
  const resolve = (name) => resolved.get(name);
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const [name, values] of expressions) {
      if (resolved.has(name) || values.size !== 1) continue;
      const value = evaluateRoute([...values][0], resolve);
      if (value === null) continue;
      resolved.set(name, value);
      progressed = true;
    }
  }
  const arrays = new Map();
  for (const [name, values] of arrayExpressions) {
    if (values.size !== 1) continue;
    const parsed = stringArrayLiteral([...values][0]);
    if (parsed !== null && parsed.length > 0) arrays.set(name, parsed);
  }
  const stringNames = new Set(
    [...expressions].filter(([, values]) => [...values].every((value) => /^["'`]/u.test(value))).map(([name]) => name),
  );
  return { values: resolved, stringNames, arrays };
}

function parseAnchoredRouteRegex(body) {
  const inner = body.slice(1, -1);
  if (inner.includes("|") || inner.includes("(?")) return null;
  if (!inner.startsWith("\\/api\\/")) return null;
  const segments = inner.split("\\/");
  if (segments[0] !== "" || segments.slice(1).some((segment) => segment === "")) return null;
  const parts = [];
  for (const segment of segments.slice(1)) {
    if (/^[A-Za-z0-9_.~@:-]+$/u.test(segment)) {
      parts.push(segment);
      continue;
    }
    if (
      /^\([^()]*\)$/u.test(segment) ||
      /^\[[^\]]*\](?:\{[\d,]+\})?$/u.test(segment) ||
      /^\([^()]*\)\{[\d,]+\}$/u.test(segment)
    ) {
      parts.push(":param");
      continue;
    }
    return null;
  }
  return `/${parts.join("/")}`;
}

function hostRegexRoutes(source) {
  const routes = [];
  for (const match of source.matchAll(/\/(\^(?:[^/\\\n]|\\.)*\$)\/([a-z]*)/gu)) {
    const body = match[1];
    if (!body.startsWith("^\\/api\\/")) continue;
    const route = parseAnchoredRouteRegex(body);
    if (route !== null) routes.push(route);
  }
  return routes;
}

/**
 * One `path:` field's value: the text up to the first `,`, `}` or newline that is not inside a string or template.
 *
 * A registration table writes its fields on one line - `state_read: { method: "GET", path: STATE_PATH, handle: … }` -
 * and reading to the end of that line made the whole object the expression, which resolves to nothing: the same
 * silence the literal-only reader produced, one route along. A template's own `${…}` is inside its quotes, so the
 * scan skips it rather than ending the value at the placeholder's brace.
 */
function pathFieldValue(source, from) {
  let index = from;
  while (index < source.length) {
    const character = source[index];
    if (character === '"' || character === "'" || character === "`") {
      for (index += 1; index < source.length; index += 1) {
        if (source[index] === "\\") index += 1;
        else if (source[index] === character) break;
      }
      index += 1;
      continue;
    }
    if (character === "," || character === "}" || character === "\n") break;
    index += 1;
  }
  return source
    .slice(from, index)
    .trim()
    .replace(/[;\s]+$/u, "");
}

/**
 * Route paths a Host source names in a registration position.
 *
 * A `path:` descriptor field and an exact `pathname ===` comparison are registrations. A `pathname.startsWith(...)` is
 * not: it picks a dispatcher, and that dispatcher still answers 404 for a path it does not match exactly.
 *
 * A REGISTRATION'S VALUE IS RESOLVED, NOT MATCHED. `host/src/composed-reference-game-browser.ts` declares its routes
 * once (`const STATE_PATH = "/api/composed-reference-game/v1/state"`, then `` const GAME_LAUNCH_PATH =
 * `${GAME_PATH}/launch` ``, twenty of the twenty-one in that second shape) and registers them by name
 * (`path: STATE_PATH`). A reader that accepted only a literal `path: "/api/..."` reported all nineteen reads of that
 * surface as `frontend_reads_route_no_host_serves` while the Host answered every one of them (measured 2026-11-12).
 * Every field is therefore evaluated through the Host's own constant map - the resolver `pathname === CONST` already
 * used - before it is compared with a read.
 *
 * A field the resolver cannot evaluate is returned as UNREADABLE when it could name a route: it writes `/api/` inside
 * an expression this gate cannot fold, or it refers to a declared STRING constant it could not follow. An unreadable
 * member is NAMED, never matched by guess and never silently dropped. A field that names something else - an interface's
 * `path: string;`, a parameter's `path: string,`, `path: value.evidence.path`, `path: join(root, …)` - names no route
 * and is not in this population.
 */
function hostRegistrations(source, constants) {
  const declared = [];
  const unreadable = [];
  const register = (route) => declared.push(normalizeRoute(route));
  for (const match of source.matchAll(/\b(path|routePath):\s*/gu)) {
    const field = match[1];
    const expression = pathFieldValue(source, match.index + match[0].length);
    if (expression === "") continue;
    const value = evaluateRoute(expression, (name) => constants.values.get(name));
    if (value !== null) {
      if (value.startsWith(ROUTE_PREFIX)) register(value);
      continue;
    }
    const namesRoute =
      expression.includes(ROUTE_PREFIX) ||
      [...expression.matchAll(/[A-Za-z_$][\w$]*/gu)].some((token) => constants.stringNames.has(token[0]));
    if (namesRoute) unreadable.push({ expression, index: match.index, field });
  }
  for (const match of source.matchAll(/pathname\s*===\s*(["'`])(\/api\/[^"'`\n]*)\1/gu)) register(match[2]);
  for (const match of source.matchAll(/pathname\s*===\s*([A-Za-z_$][\w$]*)/gu)) {
    const resolved = constants.values.get(match[1]);
    if (resolved !== undefined && resolved.startsWith(ROUTE_PREFIX)) register(resolved);
  }
  for (const route of hostRegexRoutes(source)) register(route);
  for (const match of source.matchAll(
    /([A-Za-z_$][\w$]*)\.(?:find|some)\(\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*pathname\s*===\s*`([^`]*)`/gu,
  )) {
    const [, collection, variable, template] = match;
    const members = constants.arrays.get(collection);
    if (members === undefined) {
      const namesRoute =
        template.includes(ROUTE_PREFIX) ||
        [...template.matchAll(/[A-Za-z_$][\w$]*/gu)].some((token) => constants.stringNames.has(token[0]));
      if (namesRoute) unreadable.push({ expression: `\`${template}\``, index: match.index, field: "pathname ===" });
      continue;
    }
    const placeholder = new RegExp(`\\$\\{\\s*${variable}\\s*\\}`, "gu");
    for (const member of members) {
      const concrete = template.replace(placeholder, () => member);
      const value = evaluateRoute(`\`${concrete}\``, (name) => constants.values.get(name));
      if (value !== null && value.startsWith(ROUTE_PREFIX)) register(value);
    }
  }
  return { declared, unreadable };
}

/**
 * The first place a named constant is used after the literal it is declared with, or `null` if it is never used.
 *
 * The literal sits AFTER the name in `const X = "..."`, so a search started at the literal already skips the
 * declaration and lands on the call site - which is the line a reader wants when a route has no producer.
 */
function constantUse(file, text, index, name) {
  if (name === null) return null;
  const pattern = new RegExp(`\\b${name}\\b`, "gu");
  pattern.lastIndex = index;
  const use = pattern.exec(text);
  return use === null ? null : `${file}:${lineAt(text, use.index)}`;
}

/** The frontend's route reads: one entry per literal, with the file:line a reader would open. */
export function frontendRouteReads({ root = ROOT, web = WEB } = {}) {
  const files = sources(root, web);
  const sourcesByFile = new Map(files.map(({ file, text }) => [file, text]));
  const reads = [];
  for (const { file, text } of files) {
    for (const { raw, index } of routeLiterals(text)) {
      const before = text.slice(Math.max(0, index - 120), index);
      const declaration = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*$/u.exec(before);
      const constant = declaration === null ? null : declaration[1];
      reads.push({
        route: normalizeRoute(raw),
        candidates: expandRead(normalizeRoute(raw), text, index, file, sourcesByFile),
        raw,
        file,
        line: lineAt(text, index),
        constant,
        usedAt: constantUse(file, text, index, constant),
      });
    }
  }
  return reads;
}

/** The Host's served routes, the registrations it could not read, and the reason it could not be read at all. */
export function hostServedRoutes({ root = ROOT, host = HOST } = {}) {
  const files = sources(root, host, {
    skip: (file) => TEST_FILE.test(file) || /\/test-fixtures\//u.test(file),
  });
  if (files.length === 0)
    return {
      routes: [],
      sites: new Map(),
      unreadable: [],
      notMeasured: `host_source_population_empty: no source under ${host}`,
    };

  const sites = new Map();
  const unreadable = [];
  const constants = hostRouteConstants(files);
  for (const { file, text } of files) {
    const registration = hostRegistrations(text, constants);
    for (const route of registration.declared) if (!sites.has(route)) sites.set(route, file);
    for (const entry of registration.unreadable)
      unreadable.push({ file, line: lineAt(text, entry.index), expression: entry.expression });
  }
  if (sites.size === 0)
    return {
      routes: [],
      sites,
      unreadable,
      notMeasured:
        `host_registration_positions_not_found: ${files.length} source file(s) under ${host} name no ` +
        "`path:` descriptor and no exact `pathname ===` route, so the producer half of this comparison is unavailable",
    };
  return { routes: [...sites.keys()].sort(), sites, unreadable, notMeasured: null };
}

/**
 * The route as a pattern over source text: a `:param` segment matches the literal handle OR a template placeholder, so
 * a stub written as `page.route("**\/api/x/" + handle)` still counts as a mention of the shape being read.
 */
function routeShape(route) {
  const segments = route
    .split("/")
    .map((segment) => (segment === ":param" ? "[^\"'`\\s/]+" : segment.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")));
  return new RegExp(segments.join("/"), "u");
}

/** Every non-comment occurrence of `route` outside the frontend, each labelled with what kind of file it is in. */
function otherOccurrences(route, treeSources) {
  const found = [];
  const shape = routeShape(route);
  for (const { file, text } of treeSources) {
    const index = shape.exec(text)?.index;
    if (index === undefined) continue;
    found.push({ file, line: lineAt(text, index), testDouble: TEST_FILE.test(file) });
  }
  return found;
}

/**
 * The comparison. Returns the verdict, both readings, and the numbers every line carries.
 *
 * `population` is the frontend literal count the report's non-vacuity rule reads; `hostRoutes` is the producer half.
 */
export function checkFrontendReadsHaveProducers({ root = ROOT, web = WEB, host = HOST } = {}) {
  const reads = frontendRouteReads({ root, web });
  const served = hostServedRoutes({ root, host });
  const result = {
    gate: "frontend-reads-have-producers",
    frontendLiterals: reads.length,
    frontendRoutes: new Set(reads.map((read) => read.route)).size,
    hostRoutes: served.routes.length,
    // Registrations the resolver could not evaluate. They are named in the report because a producer this gate cannot
    // read is not a producer it may claim: the comparison is only as wide as the population it printed.
    unreadableRegistrations: served.unreadable,
    population: reads.length,
    violations: [],
    advisory: [],
    status: "passed",
  };

  if (reads.length === 0) {
    return {
      ...result,
      status: "blocked",
      violations: [
        {
          code: "frontend_route_population_empty",
          detail: `no /api/ route literal in any source under ${web}; a comparison against nothing is not a pass`,
        },
      ],
    };
  }

  if (served.notMeasured !== null) {
    return {
      ...result,
      status: "not_measured",
      violations: [{ code: "host_route_population_not_measured", detail: served.notMeasured }],
    };
  }

  const readFiles = new Set(reads.map((read) => read.file));
  // The tree-wide scan is built once, on the first violation: a run with nothing to explain reads only the two
  // authorities, and a run with six unserved routes does not walk the checkout six times.
  let treeSources = null;
  const tree = () =>
    (treeSources ??= SCAN_ROOTS.flatMap((directory) =>
      sources(root, directory, {
        extensions: SCAN_EXTENSIONS,
        skip: (candidate) => readFiles.has(candidate),
      }),
    ));
  const servedRoutes = new Set(served.routes);
  const unmatched = new Map();
  for (const read of reads) {
    const hits = served.routes.filter((route) =>
      read.candidates.some((candidate) => matchDeclared(route, candidate) !== null),
    );
    // A read is served only when EVERY value it can take is served. A closed union of three operations whose third has
    // no producer is a defect for that third one, not a pass because the other two answered.
    const unserved = read.candidates.filter(
      (candidate) => !served.routes.some((route) => matchDeclared(route, candidate) !== null),
    );
    for (const hit of hits) servedRoutes.delete(hit);
    if (unserved.length === 0) continue;
    if (unmatched.has(read.route)) continue;
    unmatched.set(read.route, { read, unserved });
  }

  for (const [route, { read, unserved }] of unmatched) {
    const others = otherOccurrences(route, tree());
    result.violations.push({
      code: "frontend_reads_route_no_host_serves",
      route,
      readAt: `${read.file}:${read.line}`,
      usedAt: read.usedAt,
      // A read shape that expanded to a closed union names the members with no producer, so the reader sees the value
      // the Host is missing rather than the template that hides it.
      unserved: unserved.length === read.candidates.length ? [] : unserved,
      // The reason this gate exists: when every other mention is a spec or a test, the only thing that ever answered
      // this route was a test double. Naming it is what turns "no producer" into "the stub was the producer".
      stubbedOnly: others.length > 0 && others.every((entry) => entry.testDouble),
      elsewhere: others.map((entry) => `${entry.file}:${entry.line}${entry.testDouble ? " (test double)" : ""}`),
    });
  }

  for (const route of [...servedRoutes].sort()) result.advisory.push({ code: "host_route_never_read", route });
  result.status = result.violations.length === 0 ? "passed" : "failed";
  return result;
}

export function renderFrontendReadsReport(result, out = process.stdout, { advisory = true } = {}) {
  out.write(`examined ${result.frontendLiterals} frontend route literal(s) and ${result.hostRoutes} host route(s)\n`);
  out.write(
    `  ${result.frontendRoutes} distinct route(s) read from ${WEB}, ${result.hostRoutes} declared by ${HOST}, ` +
      `${result.unreadableRegistrations.length} registration(s) unreadable\n`,
  );
  for (const entry of result.unreadableRegistrations)
    out.write(
      `  registration_unreadable: \`${entry.field ?? "path"}: ${entry.expression}\` at ${entry.file}:${entry.line} - this gate cannot ` +
        "resolve it, so it counts as neither served nor unserved\n",
    );
  for (const violation of result.violations) {
    if (violation.code === "frontend_reads_route_no_host_serves") {
      out.write(`${violation.code}: ${violation.route}  read at ${violation.readAt}\n`);
      for (const candidate of violation.unserved) out.write(`  unserved member: ${candidate}\n`);
      if (violation.usedAt !== null && violation.usedAt !== undefined)
        out.write(`  the literal is a named constant; it is used at ${violation.usedAt}\n`);
      if (violation.stubbedOnly)
        out.write("  stub_only: every other non-comment mention is a spec or a test - a stub is evidence of absence\n");
      for (const entry of violation.elsewhere) out.write(`  also named in ${entry}\n`);
      if (violation.elsewhere.length === 0) out.write("  named nowhere else in the tree at all\n");
      continue;
    }
    out.write(`${violation.code}${violation.detail === undefined ? "" : `: ${violation.detail}`}\n`);
  }
  if (advisory)
    for (const entry of result.advisory)
      out.write(`${entry.code}: ${entry.route}  (advisory: other clients read the same Host)\n`);
  out.write(
    `${JSON.stringify({
      gate: result.gate,
      population: result.population,
      frontendRoutes: result.frontendRoutes,
      hostRoutes: result.hostRoutes,
      unreadableRegistrations: result.unreadableRegistrations,
      violations: result.violations,
      advisory: result.advisory.length,
      // The rule this run verified. The harness reads `checks` to tell a gate that asserted something from one that
      // only printed a table, and the status here is the gate's own verdict rather than a second opinion.
      checks: [{ id: "every_frontend_route_read_has_a_host_producer", status: result.status }],
      status: result.status,
    })}\n`,
  );
}

const main = () => {
  const result = checkFrontendReadsHaveProducers();
  renderFrontendReadsReport(result, process.stdout, { advisory: !process.argv.includes("--advisory") });
  return result.status === "passed" ? 0 : 1;
};

if (process.argv[1]?.replaceAll("\\", "/").endsWith("check-frontend-reads-have-producers.mjs")) process.exit(main());

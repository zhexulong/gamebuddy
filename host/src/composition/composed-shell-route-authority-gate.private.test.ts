import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { composeReferenceTavernProfile, TavernBrowserContractV1 } from "../tavern/browser-contract/index.js";
import { composeTavernManagementProfile } from "./desktop-presentation-admission-owner.js";

type RouteReference = Readonly<{ method: string; path: string; evidence: readonly string[] }>;
type ContractRouteReference = Readonly<{ routeId: string; method: string; path: string }>;
type ComposedShellException = Readonly<{
  method: string;
  path: string;
  requiredRouteIds: readonly string[];
}>;

export type RouteAuthorityReport = Readonly<{
  examined: number;
  reachable: readonly RouteReference[];
  exceptionRouted: readonly RouteReference[];
  referenceOwned: readonly Readonly<{ route: RouteReference; routeId: string; reason: string }>[];
  unreachable: readonly Readonly<{ route: RouteReference; reason: string }>[];
}>;

/**
 * The pure reachability comparison the gate itself runs, exported so a unit case
 * can inject a synthetic route and prove the check is the thing refusing it.
 *
 * It mirrors the composed shell's `servesManagementRoute` exactly: a management
 * route is reachable when an explicit composition exception matches it (with the
 * route ids its condition requires), or when the production management profile
 * declares its contract route and the reference profile does not also declare
 * it. A shared contract route is owned by the reference dispatcher; anything
 * else falls through to a silent 404.
 */
export function compareManagementRouteReachability(
  input: Readonly<{
    managementRoutes: readonly RouteReference[];
    contractRoutes: readonly ContractRouteReference[];
    managementRouteIds: readonly string[];
    referenceRouteIds: readonly string[];
    exceptions: readonly ComposedShellException[];
  }>,
): RouteAuthorityReport {
  const managementIds = new Set(input.managementRouteIds);
  const referenceIds = new Set(input.referenceRouteIds);
  const reachable: RouteReference[] = [];
  const exceptionRouted: RouteReference[] = [];
  const referenceOwned: { route: RouteReference; routeId: string; reason: string }[] = [];
  const unreachable: { route: RouteReference; reason: string }[] = [];

  for (const route of input.managementRoutes) {
    const explicit = input.exceptions.find(
      (candidate) =>
        candidate.method === route.method &&
        routePathsMatch(candidate.path, route.path) &&
        candidate.requiredRouteIds.every((routeId) => managementIds.has(routeId)),
    );
    if (explicit !== undefined) {
      exceptionRouted.push(route);
      continue;
    }
    const matchingContractRoutes = input.contractRoutes.filter(
      (candidate) => candidate.method === route.method && routePathsMatch(candidate.path, route.path),
    );
    if (matchingContractRoutes.length === 0) {
      unreachable.push({
        route,
        reason: `no route in TavernBrowserContractV1.routes matches ${route.method} ${route.path}`,
      });
      continue;
    }
    const declaredByManagement = matchingContractRoutes.filter((candidate) => managementIds.has(candidate.routeId));
    if (declaredByManagement.length === 0) {
      unreachable.push({
        route,
        reason: `the production management profile does not declare contract route ${matchingContractRoutes
          .map((candidate) => candidate.routeId)
          .join(",")} for ${route.method} ${route.path}`,
      });
      continue;
    }
    const exclusive = declaredByManagement.find((candidate) => !referenceIds.has(candidate.routeId));
    if (exclusive !== undefined) {
      reachable.push(route);
      continue;
    }
    for (const shared of declaredByManagement) {
      referenceOwned.push({
        route,
        routeId: shared.routeId,
        reason: `route ${shared.routeId} is declared by both profiles, so servesManagementRoute delegates it to the reference dispatcher instead of a 404`,
      });
    }
  }

  return Object.freeze({
    examined: input.managementRoutes.length,
    reachable: Object.freeze(reachable),
    exceptionRouted: Object.freeze(exceptionRouted),
    referenceOwned: Object.freeze(referenceOwned),
    unreachable: Object.freeze(unreachable),
  });
}

function routePathsMatch(expectedRoutePath: string, candidateRoutePath: string): boolean {
  const expected = expectedRoutePath.split("/");
  const actual = candidateRoutePath.split("/");
  return (
    expected.length === actual.length &&
    expected.every((segment, index) =>
      segment.startsWith(":")
        ? actual[index] !== undefined && actual[index] !== "" && actual[index]!.startsWith(":")
        : segment === actual[index],
    )
  );
}

function hostSourcePath(relative: string): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(directory, "src", relative);
    if (existsSync(candidate)) return candidate;
    directory = dirname(directory);
  }
  throw new Error(`host_source_not_found:${relative}`);
}

/** Every literal HTTP route and regex-matched route family the management dispatcher handles. */
export function parseManagementRoutes(source: string): readonly RouteReference[] {
  const routes = new Map<string, { method: string; path: string; evidence: string[] }>();
  const add = (method: string, path: string, evidence: string): void => {
    const key = `${method} ${path}`;
    const existing = routes.get(key);
    if (existing === undefined) routes.set(key, { method, path, evidence: [evidence] });
    else if (!existing.evidence.includes(evidence)) existing.evidence.push(evidence);
  };

  for (const match of source.matchAll(
    /request\.method\s*===\s*"(GET|POST|PUT|DELETE)"\s*&&\s*url\.pathname\s*===\s*"(\/api\/tavern\/v1\/[^"]+)"/gu,
  ))
    add(match[1]!, match[2]!, "literal:request.method+url.pathname");

  for (const match of source.matchAll(/method:\s*"(GET|POST|PUT|DELETE)",\s*path:\s*"(\/api\/tavern\/v1\/[^"]+)"/gu))
    add(match[1]!, match[2]!, "table:managementWriteRoutes");

  for (const fn of source.matchAll(
    /function (match\w+Route)\(method: string \| undefined, pathname: string\): string \| null \{([\s\S]*?)\n\}/gu,
  )) {
    const [, name, body] = fn;
    if (name === undefined || body === undefined) continue;
    if (name === "matchConnectionRoute" || name === "matchRetentionRoute") continue;
    const guard = body.match(/if \(method !== "([A-Z]+)"(?: && method !== "([A-Z]+)")?\) return null;/u);
    assert.ok(guard, `${name}: matcher no longer states its allowed methods, so the route parser cannot see it`);
    const methods = guard[2] === undefined ? [guard[1]!] : [guard[1]!, guard[2]!];
    const regex = body.match(/const match = \/(.+)\/\.exec\(pathname\)/u);
    assert.ok(regex, `${name}: matcher has no /api/tavern/v1/ regex, so the route parser cannot see it`);
    const path = normalizeRouteRegex(regex[1]!);
    for (const method of methods) add(method, path, `matcher:${name}`);
  }

  for (const connection of parseSubrouteTable(source, "CONNECTION_SUBROUTES")) {
    const base = normalizeRouteRegex(extractMatcherRegex(source, "matchConnectionRoute", "matchRetentionRoute"));
    const path = connection.suffix === "" ? base : `${base}/${connection.suffix}`;
    add(connection.method, path, `matcher:matchConnectionRoute:${connection.operationId}`);
  }
  for (const retention of parseSubrouteTable(source, "RETENTION_SUBROUTES")) {
    const base = normalizeRouteRegex(extractMatcherRegex(source, "matchRetentionRoute", "matchCompanionVoiceRoute"));
    add(retention.method, `${base}/${retention.suffix}`, `matcher:matchRetentionRoute:${retention.operationId}`);
  }

  return Object.freeze(
    [...routes.values()]
      .map((route) =>
        Object.freeze({ method: route.method, path: route.path, evidence: Object.freeze(route.evidence) }),
      )
      .sort((left, right) => `${left.method} ${left.path}`.localeCompare(`${right.method} ${right.path}`, "en")),
  );
}

function normalizeRouteRegex(regexBody: string): string {
  let body = regexBody;
  if (body.startsWith("^")) body = body.slice(1);
  if (body.endsWith("$")) body = body.slice(0, -1);
  body = body.replaceAll("\\/", "/");
  body = body.replace(/\(\?:.*\)\?$/u, "");
  body = body.replace(/\([^()]*\|[^()]*\)/gu, "");
  body = body.replace(/\([^()]*\)/gu, ":param");
  return body.replace(/\/+$/u, "");
}

function extractMatcherRegex(source: string, functionName: string, nextFunctionName: string): string {
  const start = source.indexOf(`function ${functionName}`);
  const end = source.indexOf(`function ${nextFunctionName}`, start);
  assert.ok(start >= 0 && end > start, `${functionName}: matcher body not found in dispatcher source`);
  const regex = source.slice(start, end).match(/const match = \/(.+)\/\.exec\(pathname\)/u);
  assert.ok(regex, `${functionName}: matcher has no /api/tavern/v1/ regex`);
  return regex[1]!;
}

function parseSubrouteTable(
  source: string,
  tableName: string,
): readonly Readonly<{ operationId: string; suffix: string; method: string }>[] {
  const start = source.indexOf(`const ${tableName}`);
  const end = source.indexOf("]);", start);
  assert.ok(start >= 0 && end > start, `${tableName}: subroute table not found in dispatcher source`);
  const entries: { operationId: string; suffix: string; method: string }[] = [];
  for (const match of source
    .slice(start, end)
    .matchAll(
      /operationId:\s*"([^"]+)"(?:\s+as\s+const)?,\s*suffix:\s*"([^"]*)"(?:\s+as\s+const)?,\s*method:\s*"(GET|POST|PUT|DELETE)"(?:\s+as\s+const)?/gu,
    ))
    entries.push({ operationId: match[1]!, suffix: match[2]!, method: match[3]! });
  assert.ok(entries.length > 0, `${tableName}: zero subroutes parsed from the dispatch table`);
  return Object.freeze(entries);
}

/** Explicit composed-shell routing exceptions, derived from `servesManagementRoute`. */
export function parseComposedShellRoutingExceptions(source: string): readonly ComposedShellException[] {
  const start = source.indexOf("const servesManagementRoute");
  assert.ok(start >= 0, "composed shell no longer declares servesManagementRoute");
  const end = source.indexOf(";", start);
  assert.ok(end > start, "servesManagementRoute declaration is unterminated");
  const block = source.slice(start, end);
  const exceptions: ComposedShellException[] = [];
  for (const match of block.matchAll(
    /method\s*===\s*"([A-Z]+)"\s*&&\s*pathname\s*===\s*"(\/api\/tavern\/v1\/[^"]+)"((?:\s*&&\s*managementProfile\.routeIds\.includes\("[^"]+"\))*)/gu,
  )) {
    const requiredRouteIds = [...(match[3] ?? "").matchAll(/managementProfile\.routeIds\.includes\("([^"]+)"\)/gu)].map(
      (id) => id[1]!,
    );
    exceptions.push(
      Object.freeze({ method: match[1]!, path: match[2]!, requiredRouteIds: Object.freeze(requiredRouteIds) }),
    );
  }
  return Object.freeze(exceptions);
}

test("the composed shell forwards every management route the dispatcher serves", () => {
  const dispatcherSource = readFileSync(hostSourcePath("tavern-management-dialogue-web.ts"), "utf8");
  const compositionSource = readFileSync(
    hostSourcePath("tavern/composed-reference-game-static-shell-composition.ts"),
    "utf8",
  );
  const managementRoutes = parseManagementRoutes(dispatcherSource);
  assert.ok(managementRoutes.length > 0, "examined 0 route(s): the dispatcher source parser found no routes");
  assert.ok(
    managementRoutes.some((route) => route.evidence.some((entry) => entry.startsWith("literal:"))),
    `examined ${String(managementRoutes.length)} route(s): no literal request.method+url.pathname route was derived`,
  );
  assert.ok(
    managementRoutes.some((route) => route.evidence.some((entry) => entry.startsWith("table:"))),
    `examined ${String(managementRoutes.length)} route(s): no managementWriteRoutes table route was derived`,
  );
  assert.ok(
    managementRoutes.some((route) => route.evidence.some((entry) => entry.startsWith("matcher:"))),
    `examined ${String(managementRoutes.length)} route(s): no regex matcher route was derived`,
  );

  const exceptions = parseComposedShellRoutingExceptions(compositionSource);
  const report = compareManagementRouteReachability({
    managementRoutes,
    contractRoutes: TavernBrowserContractV1.routes,
    managementRouteIds: composeTavernManagementProfile().routeIds,
    referenceRouteIds: composeReferenceTavernProfile().routeIds,
    exceptions,
  });

  console.log(`examined ${String(report.examined)} route(s)`);
  assert.equal(report.examined, managementRoutes.length);
  assert.equal(
    report.unreachable.length,
    0,
    `management route(s) that can fall through servesManagementRoute into a silent 404:\n${report.unreachable
      .map(
        (finding) =>
          `  ${finding.route.method} ${finding.route.path}: ${finding.reason} [${finding.route.evidence.join("; ")}]`,
      )
      .join(
        "\n",
      )}\nEach needs its contract route declared and advertised by the production management profile, or an explicit composed-shell routing exception with its required route id`,
  );
  assert.ok(
    report.reachable.length + report.exceptionRouted.length > 0,
    `examined ${String(report.examined)} route(s): no management route is reachable through the composed shell`,
  );
  assert.ok(
    report.exceptionRouted.length > 0,
    "the explicit composed-shell routing exceptions parsed to zero: POST /api/tavern/v1/chat/import would fall through to the reference dispatcher's 404",
  );
});

test("the pure comparator rejects a synthetic undeclared management route", () => {
  const synthetic: RouteReference = Object.freeze({
    method: "DELETE",
    path: "/api/tavern/v1/injected/undeclared-route",
    evidence: Object.freeze(["synthetic:unit"]),
  });
  const report = compareManagementRouteReachability({
    managementRoutes: Object.freeze([synthetic]),
    contractRoutes: TavernBrowserContractV1.routes,
    managementRouteIds: composeTavernManagementProfile().routeIds,
    referenceRouteIds: composeReferenceTavernProfile().routeIds,
    exceptions: Object.freeze([]),
  });
  assert.equal(report.examined, 1);
  assert.equal(report.unreachable.length, 1);
  assert.equal(report.unreachable[0]!.route, synthetic);
  assert.match(report.unreachable[0]!.reason, /no route in TavernBrowserContractV1\.routes matches DELETE/);

  const chatImport: RouteReference = Object.freeze({
    method: "POST",
    path: "/api/tavern/v1/chat/import",
    evidence: Object.freeze(["synthetic:unit"]),
  });
  const withoutException = compareManagementRouteReachability({
    managementRoutes: Object.freeze([chatImport]),
    contractRoutes: TavernBrowserContractV1.routes,
    managementRouteIds: composeTavernManagementProfile().routeIds,
    referenceRouteIds: composeReferenceTavernProfile().routeIds,
    exceptions: Object.freeze([]),
  });
  assert.equal(withoutException.unreachable.length, 1, "removing the composed-shell exception must expose chat/import");
  const withException = compareManagementRouteReachability({
    managementRoutes: Object.freeze([chatImport]),
    contractRoutes: TavernBrowserContractV1.routes,
    managementRouteIds: composeTavernManagementProfile().routeIds,
    referenceRouteIds: composeReferenceTavernProfile().routeIds,
    exceptions: Object.freeze([
      Object.freeze({ method: "POST", path: "/api/tavern/v1/chat/import", requiredRouteIds: ["chat.export"] }),
    ]),
  });
  assert.deepEqual(withException.unreachable, []);
  assert.equal(withException.exceptionRouted.length, 1);
});

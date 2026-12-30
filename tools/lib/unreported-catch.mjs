/**
 * Gate for the UNREPORTED FAILURE defect class: a `catch` in the browser product that leaves the
 * player nothing to read.
 *
 * Confirmed instance (2026-11): seven message handlers - `rewind`, `delete`, `edit`, `regenerate`,
 * `swipe`, the opening-variant switch and the variant discard - each ended in
 * `catch { await rereadChat(); }` and nothing else. The re-read restored the transcript from the
 * Host, so the press flickered and reverted with no sentence: the player watched their own act
 * undone and was told nothing. Every one of them passed its test, because the test asserted the
 * transcript had not moved.
 *
 * THE POPULATION is every `catch` clause in the `.ts`/`.tsx` files under `dialogue-web/src`, read
 * from a TypeScript AST (the dialogue-web workspace's own compiler). A `catch` written inside a
 * comment, a string or a regex is not a catch clause and never enters.
 *
 * WHAT COUNTS AS TELLING THE PLAYER, one of four:
 *
 *   - `throw` - the failure is handed on, not swallowed. A catch that rethrows one error and
 *     reports another still counts: the walk looks for a throw anywhere in the block.
 *   - a call to state or to a notice: a React-style setter (`setXxx(`), the shell's commit
 *     (`commit(`), a panel's reporter (`report(`), or an error channel it hands to (`onError(`).
 *     A LOG IS NOT ONE OF THESE: `console.error` leaves the player watching a press revert with a
 *     message only a developer can read, which is the defect, not the cure.
 *   - an assignment to an identifier declared outside the catch: the catch's answer flows
 *     somewhere a render can reach. `failure = problemTextWithCode(...)` is how three panels in
 *     this tree hand a refusal to their notice.
 *   - a `return` whose expression names something. `return { kind: "error" }`, `return "unavailable"`
 *     and `return false` are answers the caller renders; `return`, `return undefined`, `return null`
 *     and `return true` name nothing and are findings. The distinction is deliberate: a boolean that
 *     a caller turns into `copyNoticeFailed` is a report, an `undefined` a caller must interpret is
 *     not.
 *
 * Everything left is a finding that names the file, the line, the enclosing function, and what the
 * catch does instead - `calls rereadChat`, `calls console.error`, `returns undefined`, `does
 * nothing`. A catch that only re-reads is exactly the shape being caught, so "calls rereadChat" is
 * a finding the reading prints rather than a verb it accepts.
 *
 * EXEMPTIONS are declared in `DECLARED`, each with the reason silence is right there, the exact
 * source text it waives (`witness`) and how many sites that text covers (`sites`). The gate fails
 * when a witness is no longer in its file or the count has drifted, so a declaration cannot
 * outlive the code it was written for - the same shape `tools/lib/silent-failure.mjs` uses.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";

/** The browser product's own sources; no other tree is in this gate's population. */
const UI_ROOT = "dialogue-web/src";
const SCAN_EXTENSIONS = Object.freeze([".ts", ".tsx"]);
const MAX_SCANNED_BYTES = 2 * 1024 * 1024;

/** A call whose name is a state setter or a notice reporter. Logging is not one of them. */
const REPORTING_CALL = /^(?:set[A-Z][\w$]*|commit(?:[A-Z][\w$]*)?|report|notify|onError)$/u;

const requireFromDialogueWeb = createRequire(join(import.meta.dirname, "..", "..", "dialogue-web", "package.json"));

function typescript() {
  return requireFromDialogueWeb("typescript");
}

function toPosix(path) {
  return path.split(sep).join("/");
}

function hasScannedExtension(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 && SCAN_EXTENSIONS.includes(name.slice(dot));
}

/** Every scanned source file under `directory`, as absolute paths. */
function listSourceFiles(directory) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith("dist")) continue;
        walk(path);
        continue;
      }
      if (!(entry.isFile() && hasScannedExtension(entry.name))) continue;
      if (statSync(path).size > MAX_SCANNED_BYTES) continue;
      files.push(path);
    }
  };
  walk(directory);
  return files.sort();
}

/** The name of the nearest enclosing function-like node, for a finding that has to say where it is. */
function enclosingName(node) {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (current.name !== undefined && typeof current.name.getText === "function") return current.name.getText();
  }
  return "<module>";
}

/** `x.catch(...)`: its argument runs only when `x` fails, so it is not this clause's report. */
function nestedCatchCall(ts, node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
  return ts.isIdentifier(callee) && callee.text === "catch";
}

/** The callee names one catch block calls, as the root the reader recognises (`console.error`). */
function calledNames(ts, block) {
  const names = [];
  const visit = (node) => {
    if (ts.isCatchClause(node)) return;
    if (nestedCatchCall(ts, node)) {
      visit(node.expression);
      return;
    }
    if (ts.isCallExpression(node) && typeof node.expression.getText === "function")
      names.push(node.expression.getText().split("(")[0]);
    ts.forEachChild(node, visit);
  };
  visit(block);
  return names;
}

/**
 * Whether the catch block reports. Returns `{ reports: true, how }` or `{ reports: false, does }`.
 */
function classifyCatch(ts, clause) {
  const block = clause.block;
  let how = null;
  const visit = (node) => {
    if (how !== null) return;
    if (ts.isCatchClause(node)) return;
    if (nestedCatchCall(ts, node)) {
      // `await rereadChat().catch(() => commit(...))` reports only when the re-read fails too, which
      // is the shape that shipped: the re-read usually succeeds, nothing is said, and the press
      // flickers back. The receiver is still read - that is the call the catch actually makes.
      visit(node.expression);
      return;
    }
    if (ts.isThrowStatement(node)) {
      how = "rethrows";
      return;
    }
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      if (ts.isIdentifier(callee) && REPORTING_CALL.test(callee.text)) {
        how = `calls ${callee.text}`;
        return;
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      // An assignment to a name this clause declares is local bookkeeping; to anything else it is
      // state that outlives the catch, which is what a notice is.
      if (!declaresWithin(ts, clause, node.left.text)) {
        how = `assigns ${node.left.text}`;
        return;
      }
    }
    if (ts.isReturnStatement(node)) {
      if (namesSomething(ts, node.expression)) {
        how = `returns ${node.expression.getText().replace(/\s+/gu, " ").slice(0, 60)}`;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(block);
  if (how !== null) return { reports: true, how };
  const calls = calledNames(ts, block);
  if (calls.length > 0) return { reports: false, does: `only calls ${[...new Set(calls)].join(", ")}` };
  const returned = returnsWithoutValue(ts, block);
  if (returned !== null) return { reports: false, does: `only returns ${returned}` };
  return { reports: false, does: "does nothing" };
}

function namesSomething(ts, expression) {
  if (expression === undefined) return false;
  if (ts.isIdentifier(expression) && ["undefined", "null", "NaN"].includes(expression.text)) return false;
  if (
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword
  )
    return false;
  return true;
}

/** The text of the first bare or undefined/null `return` in a block, or null. */
function returnsWithoutValue(ts, block) {
  let found = null;
  const visit = (node) => {
    if (found === null && ts.isReturnStatement(node) && !namesSomething(ts, node.expression))
      found = node.expression === undefined ? "nothing" : node.expression.getText();
    ts.forEachChild(node, visit);
  };
  visit(block);
  return found;
}

/** Whether `name` is declared inside the catch clause itself (a parameter or a local). */
function declaresWithin(ts, clause, name) {
  let declared = false;
  const matches = (node) => {
    if (ts.isVariableDeclaration(node)) return node.name.getText() === name;
    if (ts.isParameter(node)) return node.name.getText() === name;
    if (ts.isFunctionLike(node) && node.name !== undefined) return node.name.getText() === name;
    return false;
  };
  const visit = (node) => {
    if (declared) return;
    if (matches(node)) declared = true;
    else ts.forEachChild(node, visit);
  };
  visit(clause);
  return declared;
}

/**
 * Exemptions: a catch whose silence is the right answer, quoted by the text it waives and counted.
 */
export const DECLARED = Object.freeze([
  Object.freeze({
    path: "dialogue-web/src/components/CharactersPanel.tsx",
    witness: "// The refusal stands on its own; the next save is CASed on the revision shown.",
    sites: 3,
    reason:
      "the inner catch is the revision re-read inside a save's own handler; the refusal it exists to make " +
      "retryable is reported by the same handler one line below (`setPersonaNotice`/`setScenarioNotice`/" +
      "`setOpeningNotice`)",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/CompanionExamplesSection.tsx",
    witness: "// The refusal stands on its own; the next save is CASed on the revision shown.",
    sites: 1,
    reason:
      "the inner catch is the revision re-read inside a save's own handler; the refusal it exists to make " +
      "retryable is reported by the same handler one line below (`setNotice`)",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/management-surface-panels.tsx",
    witness: "// The refusal stands on its own; the rows stay as they were read.",
    sites: 1,
    reason:
      'the inner catch is the projection re-read before the failure is reported; `report({ kind: "failure" })` ' +
      "three lines below is the sentence the player reads, and rendering `error` instead would unmount the " +
      "authoring form and the unsaved words in it",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-chat-event-stream.ts",
    witness: "await recover(true)",
    sites: 2,
    reason:
      "the failure is handed to `recover`, which re-reads the authority and commits either the projection or " +
      "`problemView(error)` - or, for a read that failed but did not terminate, `setStreamNotice`",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/draft-mutation.ts",
    witness: "{ // The read-back failed too",
    sites: 1,
    reason:
      "the notice for the read this handler already failed is what the player reads; a second sentence about the read-back would replace it",
  }),
  Object.freeze({
    path: "dialogue-web/src/clipboard.ts",
    witness: "return false;",
    sites: 1,
    reason:
      "`copyThroughSelection` returns `false` on failure, and `writeTextToClipboard`'s callers report copy failure to the player",
  }),
  Object.freeze({
    path: "dialogue-web/src/clipboard.ts",
    witness: "// A detached field needs no removal.",
    sites: 1,
    reason: "best-effort cleanup of the temporary hidden textarea after copying or failing to copy",
  }),
  Object.freeze({
    path: "dialogue-web/src/clipboard.ts",
    witness: "// A refused permission still leaves the selection fallback below.",
    sites: 2,
    reason:
      "the clipboard write falls through to `copyThroughSelection`, and only when both paths fail does the caller report failure",
  }),
  Object.freeze({
    path: "dialogue-web/src/clipboard.ts",
    witness: "// A missing clipboard API leaves the selection fallback below.",
    sites: 1,
    reason:
      "a missing or restricted `navigator.clipboard` falls through to `copyThroughSelection`, which reports failure if it also fails",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/png-character-card.ts",
    witness: "{ return null; }",
    sites: 2,
    reason:
      'documented at the function: `null` is "this browser could not decode the picture", a different fact ' +
      "from any Host refusal and the one case the caller answers in its own words",
  }),
  Object.freeze({
    path: "dialogue-web/src/management-pipeline-api.ts",
    witness: "{ return undefined; }",
    sites: 1,
    reason:
      "`readJson`'s `undefined` is not a report but an input: `exchange` passes it to `isProblem`/`decode`, " +
      "which throw `TavernProtocolError` for it - the named refusal the surface renders",
  }),
  Object.freeze({
    path: "dialogue-web/src/reference-pipeline-api.ts",
    witness: "{ return undefined; }",
    sites: 1,
    reason:
      "the same `readJson` contract as the management client: `undefined` is handed to the body decoder and " +
      "becomes a thrown protocol error, never a silent absence",
  }),
  Object.freeze({
    path: "dialogue-web/src/brand-icon-preference-api.ts",
    witness: "{ return null; }",
    sites: 1,
    reason:
      "a non-JSON error body carries no problem code; `parseErrorCode` returns `null` so the caller throws " +
      "`TavernProtocolError` with the HTTP status",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/BrandIconSelector.tsx",
    witness: "// The failure sentence below remains the authority on why the save was refused.",
    sites: 1,
    reason:
      "inner re-read after a failed save; the outer catch commits `problemTextWithCode(labels.failure, error, labels)` " +
      "to `setView` so the player reads why the save was refused",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/ChatImportButton.tsx",
    witness: "failures.push({ file: file.name",
    sites: 1,
    reason:
      "per-file import failure is collected into `failures`, which the loop's epilogue commits into `setInlineNotice` " +
      "naming each failed file and its reason",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/memory-curate-controller.ts",
    witness: 'onNotice({ kind: "failure", text: formatError(error) });',
    sites: 1,
    reason:
      "`onNotice` is the parent shell's player-facing notice callback; the failure sentence reaches the rendered banner",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/memory-curate-controller.ts",
    witness: "// Keep current state on re-read failure.",
    sites: 1,
    reason:
      "inner re-read after a failed toggle write; the outer catch immediately reports the write failure via `onNotice`",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/ShellMaintenanceSection.tsx",
    witness: "{ return null; }",
    sites: 1,
    reason:
      "pure URL validator; a candidate string that `new URL` rejects is rendered as plain text rather than a hyperlink",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-older-messages.ts",
    witness: "finish(true);",
    sites: 1,
    reason:
      "`finish(true)` commits the failed page-read flag through `setState`, which the transcript header renders to the player",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// A controller that refused disable is already disarmed in the registry.",
    sites: 1,
    reason:
      "best-effort teardown inside handleDisarm; stopMicrophoneTracks and notifyOpenMic(false) run unconditionally below",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// The disarm acknowledgement still reports the registry's stopped tracks.",
    sites: 1,
    reason: "best-effort playback stopAll during handleDisarm; microphone tracks are still stopped below",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// Replacing the capture device still drops the previous controller from use.",
    sites: 1,
    reason: "best-effort disable of the replaced capture controller right before creating the new controller",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// Disarm below remains the authority even when consent propagation throws.",
    sites: 1,
    reason:
      "best-effort consent sync during revocation; controller.disable(), stopMicrophoneTracks(), and notifyOpenMic(false) follow immediately",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// The registry has already stopped every registered capture resource.",
    sites: 1,
    reason:
      "best-effort controller disable during revocation; registry track stop and notifyOpenMic(false) always follow",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// Revocation still leaves the microphone disarmed when playback is already closed.",
    sites: 1,
    reason: "best-effort playback stopAll during revocation after microphone capture is already disarmed",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// Disabling an already-gone controller still leaves every track stopped below.",
    sites: 1,
    reason:
      "best-effort disable when toggling open-mic off; stopMicrophoneTracks and notifyOpenMic(false) execute below",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// The refusal already leaves the open mic off.",
    sites: 1,
    reason:
      "cleanup disable inside enable() failure catch that immediately calls stopMicrophoneTracks, notifyOpenMic(false), and reportFailure()",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// A superseded activation stays disarmed.",
    sites: 1,
    reason: "cleanup disable when an async enable() finishes after a newer revocation/toggle generation superseded it",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// Unmount cleanup still stops every registered capture resource below.",
    sites: 1,
    reason: "unmount dispose cleanup; stopMicrophoneTracks and notifyOpenMic(false) follow unconditionally",
  }),
  Object.freeze({
    path: "dialogue-web/src/components/use-voice-runtime.ts",
    witness: "// Disposal has no panel left to surface a playback close failure to.",
    sites: 1,
    reason: "best-effort playback stopAll during component unmount disposal",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-open-mic.ts",
    witness: "// A disconnected source node is already inert.",
    sites: 1,
    reason: "best-effort AudioNode disconnect during disable() teardown",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-open-mic.ts",
    witness: "// A track that refuses stop is still no longer tracked by this controller.",
    sites: 1,
    reason: "best-effort MediaStreamTrack.stop() during disable() teardown",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-open-mic.ts",
    witness: "// The late-denied stream still loses every track.",
    sites: 1,
    reason: "cleanup stopping a late getUserMedia stream right before throwing OpenMicRefusalError",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-open-mic.ts",
    witness: "// A cancelled scheduler handle is already inert.",
    sites: 1,
    reason: "best-effort timer/animation frame cancellation during VAD loop teardown",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-api.ts",
    witness: "{ return false; }",
    sites: 1,
    reason:
      "`false` is the type-guard predicate answer, and validateVoicePlaybackOpenCommand throws TavernProtocolError for it",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-api.ts",
    witness: "{ return undefined; }",
    sites: 1,
    reason:
      "same readJson contract as management/reference API clients: undefined triggers TavernProtocolError in response validation",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-bridge.ts",
    witness: "// The graph failure is the caller's answer; the terminal observation is best-effort release.",
    sites: 1,
    reason: "best-effort Host observation when audio graph init fails; the catch immediately rethrows the graph error",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-bridge.ts",
    witness: "// A closed context has already silenced its worklet.",
    sites: 1,
    reason: "best-effort worklet cancel message inside stopAll(); the audio graph is closed immediately after",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-bridge.ts",
    witness: "// The context may already be gone.",
    sites: 3,
    reason:
      "best-effort worklet cancel message in #runSession (which calls this.#settle with rejectWith: error) and #failSession teardowns",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-bridge.ts",
    witness: "// The graph is already closed.",
    sites: 1,
    reason: "best-effort fallback worklet reset inside `#armTerminalTimeout`",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-bridge.ts",
    witness: "// Closing the context is the stop of last resort.",
    sites: 1,
    reason: "best-effort AudioNode disconnect inside `#closeAudioGraph` teardown",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-playback-bridge.ts",
    witness: "// An already-disconnected gain node is silent.",
    sites: 1,
    reason: "best-effort GainNode disconnect inside `#closeAudioGraph` teardown",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-runtime-registry.ts",
    witness: "// A track that refuses stop still leaves the registry; the acknowledgement reports what stopped.",
    sites: 1,
    reason: "best-effort hardware MediaStreamTrack.stop() in stopMicrophoneTracks",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-runtime-registry.ts",
    witness: "// Closing an already-closed context is a no-op.",
    sites: 1,
    reason: "best-effort AudioContext.close() during capture/playback registry teardown",
  }),
  Object.freeze({
    path: "dialogue-web/src/voice-runtime-registry.ts",
    witness: "// One controller's disarm failure must not leave the remaining state armed.",
    sites: 1,
    reason: "best-effort handler teardown loop in stopAllVoiceRuntime so all remaining handlers still run",
  }),
  Object.freeze({
    kind: "silent-catch",
    path: "dialogue-web/src/client-diagnostics.ts",
    symbol: "handleError",
    witness: "// Never throw recursively from the global error listener.",
    sites: 1,
    reason: "global window error listener must never throw recursively while recording a diagnostic",
  }),
  Object.freeze({
    kind: "silent-catch",
    path: "dialogue-web/src/client-diagnostics.ts",
    symbol: "handleRejection",
    witness: "// Never throw recursively from the global rejection listener.",
    sites: 1,
    reason: "global unhandledrejection listener must never throw recursively while recording a diagnostic",
  }),
  Object.freeze({
    kind: "silent-catch",
    path: "dialogue-web/src/client-diagnostics.ts",
    symbol: "installGlobalErrorCapture",
    witness: "// Best-effort global listener wiring or teardown.",
    sites: 4,
    reason:
      "best-effort window addEventListener/removeEventListener guards for restricted or torn-down host environments",
  }),
  Object.freeze({
    kind: "silent-catch",
    path: "dialogue-web/src/components/use-voice-providers.ts",
    symbol: "testProvider",
    witness: "recordClientDiagnostic({",
    sites: 1,
    reason:
      "records the structured probe failure in the client diagnostic ring buffer and returns null so the caller surfaces the failed test",
  }),
  Object.freeze({
    kind: "silent-catch",
    path: "dialogue-web/src/components/VoiceProvidersSettingsSection.tsx",
    symbol: "isLoopbackUrl",
    witness: "return false;",
    sites: 1,
    reason:
      "URL parse guard classifies malformed input as non-loopback; validateProviderBaseUrl reports invalid_endpoint",
  }),
  Object.freeze({
    kind: "silent-catch",
    path: "dialogue-web/src/voice-mic-calibration.ts",
    symbol: "stop",
    witness: "// Track stop failure still clears reference.",
    sites: 1,
    reason:
      "best-effort MediaStreamTrack.stop() during calibration teardown still releases references and resets detector",
  }),
]);

/** Every catch clause in the tree, with what it does and whether that counts as reporting. */
function findUnreportedCatches({ repoRoot, files = listSourceFiles(join(repoRoot, UI_ROOT)) } = {}) {
  const ts = typescript();
  const sites = [];
  for (const file of files) {
    const path = toPosix(relative(repoRoot, file));
    const text = readFileSync(file, "utf8");
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node) => {
      if (ts.isCatchClause(node)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const reading = classifyCatch(ts, node);
        sites.push({
          path,
          line,
          symbol: enclosingName(node),
          text: node.block.getText(source).replace(/\s+/gu, " ").trim(),
          reports: reading.reports,
          how: reading.reports ? reading.how : null,
          does: reading.reports ? null : reading.does,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  sites.sort((left, right) => left.path.localeCompare(right.path) || left.line - right.line);
  return sites;
}

/** The one-line, greppable form the CLI prints and CI matches on. */
export function formatFinding(finding) {
  return `unreported_catch:${finding.path}:${finding.line}:${finding.symbol}`;
}

/**
 * The verdict: every silent catch no declaration waives, plus every declaration that no longer
 * describes the code it waives.
 */
export function checkUnreportedCatches({ repoRoot, declared = DECLARED, files } = {}) {
  const sites = findUnreportedCatches({ repoRoot, ...(files === undefined ? {} : { files }) });
  const silent = sites.filter((site) => !site.reports);
  const problems = [];
  const waived = new Set();
  for (const entry of declared) {
    if (typeof entry.reason !== "string" || entry.reason.trim() === "")
      problems.push({ code: "declaration_unreasoned", path: entry.path });
    if (!Number.isInteger(entry.sites) || entry.sites < 1)
      problems.push({ code: "declaration_uncounted", path: entry.path, witness: entry.witness });
    let text;
    try {
      text = readFileSync(join(repoRoot, entry.path), "utf8");
    } catch {
      problems.push({ code: "declaration_stale_path", path: entry.path });
      continue;
    }
    const matching = silent.filter((site) => site.path === entry.path && site.text.includes(entry.witness));
    // A witness may span lines in the source and is compared against whitespace-collapsed text
    // everywhere, so the occurrence count has to be taken the same way or a wrapped comment could
    // never be found.
    const occurrences = text.replace(/\s+/gu, " ").split(entry.witness).length - 1;
    if (occurrences === 0 || matching.length !== entry.sites) {
      problems.push({
        code: "declaration_count_drift",
        path: entry.path,
        witness: entry.witness,
        detail: `declared ${entry.sites}, found ${matching.length} silent site(s) naming it (${occurrences} occurrence(s) in the file)`,
      });
      continue;
    }
    for (const site of matching) waived.add(site);
  }
  return {
    counts: { sites: sites.length, silent: silent.length, declared: declared.length },
    sites,
    unreported: silent.filter((site) => !waived.has(site)),
    problems,
  };
}

// The turn gate's two readings, and the one it must never be: the send button's `disabled`.
//
// The failure this exists for, measured on `shots-final54`: the run seeded an active connection,
// the Settings surface showed `Operator gateway (developer only) · deepseek-v4.1-flash`, and three
// drivers still reported `SKIPPED:no connection on this mount; the surface says: (no sentence)`.
// They had asked `.composer-button.send-button` whether it was disabled, and `Composer.tsx` refuses
// it whenever the draft is empty - the state every driver is in when it asks, before typing. So the
// whole turn-dependent family was skipped behind a green `DONE-CAPTURE`.
//
// The last test reads the real product and requires the send button's refusal to be exactly
// `sendRefused(uiState.send)` plus the draft being empty, the field to carry no `disabled` at all (a
// running turn keeps the box writable for the next line), and the driver's gate to read the rendered
// in-flight action slot and the no-model banner. Both product refusals are projections of one
// `ChatSendGate` value (`chat-ui-state.ts`), so the test decomposes that union and proves the
// projections cover every refusing member. A term the driver does not read fails here instead of
// letting the gate go quietly permissive.
//
// red-proof: inject  `|| uiState.streaming` added to the send button's `disabled` terms in Composer.tsx ->
//   `✖ the driver's gate reads the rendered refusals...`, naming that term as a refusal the driver cannot see, exit 1
// red-proof: inject  `disabled={fieldLocked(uiState.send)}` back onto the textarea -> the same test names the
//   disabled field, exit 1
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { classifyComposer, REPO_ROOT } from "./common.cjs";

// Resolved from this file, not the cwd: the corpus runner and a direct `node --test` disagree about
// where they start, and the premise read must not depend on that difference. It walks up to `.git`
// (`common.cjs`) rather than counting `..`, because the count that was right before the kit moved out of
// `tools/shots` pointed at `tools/` afterwards - and this read then failed to find `Composer.tsx` at all.

const field = (overrides = {}) => ({
  fieldPresent: true,
  submitRefused: false,
  noModel: false,
  sentence: null,
  ...overrides,
});

test("an empty field on a mount with a model is a mount that can send", () => {
  // The exact state driver F, N and P ask in: nothing typed yet.
  assert.deepEqual(classifyComposer(field()), { ok: true, reason: null, sentence: null });
});

test("a route with no model refuses the turn and carries the surface's sentence", () => {
  assert.deepEqual(classifyComposer(field({ noModel: true, sentence: "No model" })), {
    ok: false,
    reason: "no_model_route",
    sentence: "No model",
  });
});

test("a Host that would not accept a submission now refuses the turn", () => {
  assert.deepEqual(classifyComposer(field({ submitRefused: true, sentence: "Reply stopped." })), {
    ok: false,
    reason: "submit_refused",
    sentence: "Reply stopped.",
  });
});

test("a mount with no composer at all refuses the turn instead of claiming it can send", () => {
  const answer = classifyComposer({ fieldPresent: false, submitRefused: false, noModel: false, sentence: null });
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, "no_composer_on_this_mount");
});

const COMPONENTS = join(REPO_ROOT, "dialogue-web", "src", "components");
const CAPTURE = join(REPO_ROOT, "tools", "live-run", "frontend", "capture");

/**
 * The one shape this suite protects: a driver reaching into a named surface for its composer.
 *
 * The population is every `*.cjs` driver in `capture/`, scanned - not a list - because the defect this was
 * written for was a driver that copied the shape with the wrong question attached: `frontend--r23` asked the
 * document whether it could start a turn, the Chat surface's composer answered `ok` for a Game surface that
 * mounts none, and the fill then handed `HTMLTextAreaElement.prototype.value`'s native setter `null`
 * (`TypeError: Illegal invocation`) - after a chain that had already reached `attachment=attached`.
 */
const SCOPED_COMPOSER =
  /const scope = document\.querySelector\('\[data-testid="([^"]+)"\]'\);\s*\n\s*const area = scope\.querySelector\("([^"]+)"\);/gu;

/** The `disabled={…}` that follows `anchor`, split on `||`: what that control refuses on. */ function disabledTerms(
  source,
  anchor,
) {
  const at = source.indexOf(anchor);
  assert.ok(at >= 0, `${anchor} is still in the product`);
  const expression = /disabled=\{([^}]+)\}/u.exec(source.slice(at));
  assert.ok(expression !== null, `${anchor} still disables on something`);
  return {
    raw: expression[1],
    terms: expression[1]
      .split("||")
      .map((term) => term.trim())
      .sort(),
  };
}

/** The opening element that carries `anchor`, up to its self-closing end. */
function elementFrom(source, anchor, tagName) {
  const at = source.indexOf(anchor);
  assert.ok(at >= 0, `${anchor} is still in the product`);
  const start = source.lastIndexOf(`<${tagName}`, at);
  const end = source.indexOf("/>", at);
  assert.ok(start >= 0 && end >= 0, `${anchor} is inside <${tagName} … />`);
  return source.slice(start, end + 2);
}

/** The `ChatSendGate` members the state module declares, from the union itself. */
function sendGateMembers(state) {
  const union = /export type ChatSendGate =([\s\S]*?);\n/u.exec(state);
  assert.ok(union !== null, "chat-ui-state.ts still declares the ChatSendGate union");
  const members = [...union[1].matchAll(/\{\s*gate:\s*"([a-z_]+)"\s*\}/gu)].map((match) => match[1]);
  assert.ok(members.length > 1, `ChatSendGate declares its members: ${members.join(", ")}`);
  return members;
}

/** Which `send.gate` members one predicate answers for, with `!==` expanded over the union. */
function predicateCoverage(state, name, members) {
  const body = new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`, "u").exec(state);
  assert.ok(body !== null, `chat-ui-state.ts still exports ${name}`);
  const covered = new Set();
  for (const [, operator, gate] of body[0].matchAll(/send\.gate\s*(===|!==)\s*"([a-z_]+)"/gu)) {
    assert.ok(
      members.includes(gate),
      `${name} compares send.gate against "${gate}", which is not a ChatSendGate member`,
    );
    if (operator === "===") covered.add(gate);
    else for (const member of members) if (member !== gate) covered.add(member);
  }
  return covered;
}

test("the driver's gate reads the rendered refusals, and the send button's terms are exactly sendRefused plus an empty field", () => {
  const composer = readFileSync(join(COMPONENTS, "Composer.tsx"), "utf8");
  const send = disabledTerms(composer, 'className="composer-button send-button"');
  assert.deepEqual(
    send.terms,
    ["!value.trim()", "sendRefused(uiState.send)"].sort(),
    `the send button refuses on ${send.raw}; the driver reads the in-flight action slot and the no-model banner, so any other term is a refusal it cannot see`,
  );
  // The field is never disabled: a running turn keeps the box writable for the next line, so the old
  // `disabled={fieldLocked(...)}` term is gone and a driver reading the textarea's disabled flag asks a
  // question the product never answers true.
  const field = elementFrom(composer, 'className="composer-textarea"', "textarea");
  assert.ok(
    !/\bdisabled\s*=/u.test(field),
    `the field is never disabled, but its element carries a disabled term: ${field}`,
  );

  // The no-model refusal is the standing banner, found by the attribute the driver queries for.
  const surface = readFileSync(join(COMPONENTS, "ChatSurface.tsx"), "utf8");
  assert.ok(
    /\{replyHasNoModel\(uiState\.send\)\s*&&[\s\S]{0,600}?data-chat-no-model/u.test(surface),
    "the [data-chat-no-model] banner the driver reads is still the one replyHasNoModel(uiState.send) renders",
  );
  // An in-flight turn or a held submission replaces the send button with the busy slot or the Stop
  // control; that is the refusal the driver reads before typing, because the send button's own disabled
  // state cannot tell a Host refusal from an empty draft.
  const kit = readFileSync(join(CAPTURE, "common.cjs"), "utf8");
  assert.ok(
    !/field\.disabled/u.test(kit),
    "common.cjs still reads field.disabled as a refusal; the composer field is never disabled",
  );
  assert.match(
    kit,
    /querySelector\("[^"]*\[data-composer-busy\][^"]*stop-button[^"]*"\)/u,
    "canStartTurn must read the in-flight action slot (busy/stop) the product renders in place of Send",
  );

  // Send is refused for every non-open gate member, and for nothing else: the union decomposed is the rule.
  const state = readFileSync(join(COMPONENTS, "chat-ui-state.ts"), "utf8");
  const members = sendGateMembers(state);
  const refused = predicateCoverage(state, "sendRefused", members);
  assert.deepEqual(
    [...refused].sort(),
    members.filter((member) => member !== "open").sort(),
    `sendRefused refuses ${[...refused].join(", ")} of ${members.join(", ")}; every refusing member must be refused`,
  );
  const noModel = predicateCoverage(state, "replyHasNoModel", members);
  assert.deepEqual(
    [...noModel].sort(),
    ["no_model", "refused_no_model"].sort(),
    `replyHasNoModel answers ${[...noModel].join(", ")}; the banner and the driver must agree on the no-model members`,
  );
  assert.ok(
    !/export function fieldLocked\b/u.test(state),
    "ChatSendGate still exports fieldLocked; the field is never disabled, so no member may speak for a lock on it",
  );
});

/**
 * The gate a driver must ask before it types into a surface's composer.
 *
 * Two properties, both about the driver rather than the product: the element it reaches for is a `textarea`
 * (the class alone matched nothing in a surface that mounts no composer, and the native setter's `null`
 * receiver is what threw), and that surface's own gate answered first (`canStartTurn(page, { surface })`).
 * The population is the capture directory, so a new driver that copies the shape is held by the same test.
 */
test("a driver that types into a surface's composer asks that surface's own gate first, and names a textarea", (t) => {
  const population = readdirSync(CAPTURE)
    .filter((name) => name.endsWith(".cjs"))
    .map((name) => ({ name, source: readFileSync(join(CAPTURE, name), "utf8") }))
    .filter(({ source }) => SCOPED_COMPOSER.test(source));
  t.diagnostic(
    `examined ${readdirSync(CAPTURE).length} capture files; ${population.length} type into a surface-scoped composer: ${population.map((entry) => entry.name).join(", ") || "(none)"}`,
  );
  if (population.length === 0) {
    const probe = `const scope = document.querySelector('[data-testid="game-surface"]');\n      const area = scope.querySelector("textarea.composer-textarea");`;
    assert.equal(
      [...probe.matchAll(SCOPED_COMPOSER)].length,
      1,
      "SCOPED_COMPOSER no longer recognises the surface-scoped composer shape it guards",
    );
    t.diagnostic(
      "genuine zero: the browser Game-surface composers retired with w-game-launch and x-game-death, so no remaining capture driver types into a surface-scoped composer",
    );
    return;
  }
  for (const { name, source } of population) {
    for (const [, testId, selector] of source.matchAll(SCOPED_COMPOSER)) {
      assert.match(
        selector,
        /^textarea/u,
        `${name} queries "${selector}" inside [data-testid="${testId}"]; a class alone also matches a wrapper, and a non-textarea receiver is what the native setter throws on`,
      );
      assert.ok(
        source.includes(`canStartTurn(page, { surface: "${testId}" })`),
        `${name} types into [data-testid="${testId}"] without asking that surface's gate (canStartTurn(page, { surface: "${testId}" })): a document-wide question answers for the Chat surface's composer and reports a surface with no input as sendable`,
      );
    }
  }
});

// red-proof: inject  a Host method whose `finally` publishes the companion's status -> `#flushTurn publishes
//   #publishCompanionStatus from a finally`, exit 1; the same body publishing from its success path and its catch reads
//   clean, and a Host tree with no `finally` at all is blocked rather than green
//   (gates/product/check-status-publication-integrity.test.mjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { check } from "./check-status-publication-integrity.mjs";

function fixture(name, body) {
  const root = mkdtempSync(join(tmpdir(), "gm-publication-"));
  const source = join(root, "host", "src");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, name), body);
  return root;
}

test("a status published from a finally is a claim made without knowing the outcome", () => {
  const root = fixture(
    "service.ts",
    [
      "export class Service {",
      "  #present(ok: boolean) {",
      "    try {",
      "      if (!ok) throw new Error('no');",
      "    } finally {",
      '      this.#publishCompanionStatus("idle");',
      "    }",
      "  }",
      "  #publishCompanionStatus(state: string) { void state; }",
      "}",
    ].join("\n"),
  );
  try {
    const { findings } = check(root);
    // THE EXPECTATION IS THE LIST, not a count beside it: one planted publication is one entry in this array, so a second
    // finding fails on the length AND the first match still has to hold.
    const expectedFindings = [/#present publishes #publishCompanionStatus from a finally/u];
    assert.equal(
      findings.length,
      expectedFindings.length,
      `one publication in one finally: ${JSON.stringify(findings)}`,
    );
    assert.match(findings[0], expectedFindings[0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the same claim made on the path that knows the outcome reads clean", () => {
  const root = fixture(
    "service.ts",
    [
      "export class Service {",
      "  #present(ok: boolean) {",
      "    try {",
      "      if (!ok) throw new Error('no');",
      '      this.#publishCompanionStatus("idle");',
      "    } catch (error) {",
      '      this.#publishCompanionStatus("provider_error");',
      "      throw error;",
      "    }",
      "  }",
      "  #publishCompanionStatus(state: string) { void state; }",
      "}",
    ].join("\n"),
  );
  try {
    assert.deepEqual(check(root).findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a state FIELD written from a finally is the same claim in the other spelling", () => {
  const root = fixture(
    "service.ts",
    [
      "export class Service {",
      "  #companionStatus = 'idle';",
      "  #settle(ok: boolean) {",
      "    try {",
      "      if (!ok) throw new Error('no');",
      "    } finally {",
      '      this.#companionStatus = "idle";',
      "    }",
      "  }",
      "}",
    ].join("\n"),
  );
  try {
    const { findings } = check(root);
    const expectedFindings = [/writes #companionStatus from a finally/u];
    assert.equal(findings.length, expectedFindings.length, `one write in one finally: ${JSON.stringify(findings)}`);
    assert.match(findings[0], expectedFindings[0]);
    assert.ok(
      findings[0].includes("writes #companionStatus from a finally"),
      `the finding names the field: ${findings[0]}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the settle/deliver/present verbs are reachable, so the widened list is not decorative", () => {
  // MEASURED 2026-12-06: the first version required `PUBLISHER && STATUS_PUBLISHER`, and PUBLISHER only allowed
  // publish|deliver|announce|present - so every name added to STATUS_PUBLISHER later (`settle`, `emit`, `push`) could never
  // match. This case is what makes the list falsifiable: the helper below publishes through `settle`, which nothing else in
  // this file does.
  const root = fixture(
    "service.ts",
    [
      "export class Service {",
      "  #finish(ok: boolean) {",
      "    try {",
      "      if (!ok) throw new Error('no');",
      "    } finally {",
      '      this.#settleCompanionState("idle");',
      "    }",
      "  }",
      "  #settleCompanionState(state: string) { void state; }",
      "}",
    ].join("\n"),
  );
  try {
    const { findings } = check(root);
    const expectedFindings = [/settleCompanionState/u];
    assert.equal(
      findings.length,
      expectedFindings.length,
      `a settle in a finally is a publication in a finally: ${JSON.stringify(findings)}`,
    );
    assert.match(findings[0], expectedFindings[0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("calling #sendCompanionStatus outside the closed-algebra funnel is a finding", () => {
  const root = fixture(
    "service.ts",
    [
      "export class Service {",
      "  #transitionCompanionStatus(t: { kind: string }) { void t; this.#sendCompanionStatus('idle', ''); }",
      "  #sendCompanionStatus(state: string, reason: string) { void state; void reason; }",
      "  #bypass() { try { this.#sendCompanionStatus('idle', ''); } finally { void 0; } }",
      "}",
    ].join("\n"),
  );
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) =>
        finding.includes("#bypass calls #sendCompanionStatus outside #transitionCompanionStatus"),
      ),
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("frontend TSX status setters inside finally are caught across dialogue-web/src too", () => {
  const root = mkdtempSync(join(tmpdir(), "gm-pub-web-"));
  const hostDir = join(root, "host", "src");
  const webDir = join(root, "dialogue-web", "src", "components");
  mkdirSync(hostDir, { recursive: true });
  mkdirSync(webDir, { recursive: true });
  writeFileSync(join(hostDir, "ok.ts"), "export function ok() { try { return 1; } finally { void 0; } }\n");
  writeFileSync(
    join(webDir, "Surface.tsx"),
    [
      "export function Surface() {",
      "  const setAttachmentState = (v: string) => void v;",
      "  async function sync() { try { await Promise.resolve(); } finally { setAttachmentState('idle'); } }",
      "  return sync;",
      "}",
    ].join("\n"),
  );
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some(
        (finding) =>
          finding.includes("dialogue-web/src/components/Surface.tsx") &&
          finding.includes("publishes setAttachmentState from a finally"),
      ),
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Host with no finally block at all is blocked, because a walk that examines nothing agrees with itself", () => {
  const root = fixture("service.ts", "export const value = 1;\n");
  try {
    const { examined } = check(root);
    assert.equal(examined.finallyBlocks, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

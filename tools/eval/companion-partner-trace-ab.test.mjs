import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildPartnerTracePrompt, loadTraceFixture, renderWindowDigest } from "./companion-partner-trace-ab.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE_PATH = fileURLToPath(new URL("../fixtures/companion-partner-trace-windows.json", import.meta.url));
const { fixture } = loadTraceFixture(FIXTURE_PATH);
const { createObservationCompressor, MAX_OBSERVATION_DIGEST_BYTES } = await import(
  new URL("../../host/src/observation-compressor.ts", import.meta.url).href
);

test("fixture has 3 real trace windows and 2 synthetic delta windows with bounded frames", () => {
  assert.equal(fixture.schema, "gamebuddy-partner-trace-windows/v1");
  const windows = fixture.windows;
  assert.equal(windows.length, 5);
  const ids = windows.map((window) => window.id);
  assert.equal(new Set(ids).size, 5);

  const real = windows.filter((window) => window.source === "real_trace");
  const synthetic = windows.filter((window) => window.source === "synthetic_delta");
  assert.equal(real.length, 3);
  assert.equal(synthetic.length, 2);
  assert.deepEqual(new Set(real.map((window) => window.sourceRunId)), new Set(["fbc616fa", "0fec15e5", "8ed2c112"]));
  assert.ok(synthetic.some((window) => window.id === "synthetic_partner_fishing_catch"));
  assert.ok(synthetic.some((window) => window.id === "synthetic_partner_outfit_exertion"));

  for (const window of windows) {
    assert.ok(["routine", "edge", "follow"].includes(window.salience), `invalid salience: ${window.id}`);
    assert.equal(typeof window.sceneHeader, "string");
    assert.ok(window.sceneHeader.includes("<world-state>"), `scene header missing world-state: ${window.id}`);
    assert.ok(
      window.snapshots.length >= 2 && window.snapshots.length <= 12,
      `snapshot count out of bounds: ${window.id}`,
    );
    if (window.source === "real_trace") {
      assert.ok(window.snapshots.length >= 8, `real window frame floor: ${window.id}`);
      assert.match(window.sourceRunId, /^[a-f0-9]{8}$/u);
    } else {
      assert.equal(window.sourceRunId, undefined);
    }
    for (const snapshot of window.snapshots) {
      assert.equal(typeof snapshot.atMs, "number");
      assert.equal(typeof snapshot.revision, "number");
      assert.equal(typeof snapshot.location, "string");
      assert.equal(typeof snapshot.locationId, "string");
      assert.equal(typeof snapshot.timeOfDay, "number");
      assert.equal(typeof snapshot.tile?.x, "number");
      assert.equal(typeof snapshot.tile?.y, "number");
      assert.ok(Array.isArray(snapshot.otherFarmers) && snapshot.otherFarmers.length === 1);
    }
  }
});

test("renderWindowDigest drives the real compressor across all 5 windows", async () => {
  const renderedByWindow = new Map();
  for (const window of fixture.windows) {
    const rendered = await renderWindowDigest(window, createObservationCompressor);
    renderedByWindow.set(window.id, rendered);
    assert.equal(rendered.pendingEdgeCount, rendered.pendingEdges.length, `edge count: ${window.id}`);
    assert.equal(rendered.utf8Bytes, Buffer.byteLength(rendered.digest, "utf8"), `utf8 accounting: ${window.id}`);
    assert.ok(rendered.utf8Bytes <= 1000, `utf8 budget exceeded: ${window.id}: ${rendered.utf8Bytes}`);
    assert.ok(
      rendered.utf8Bytes <= MAX_OBSERVATION_DIGEST_BYTES,
      `compressor budget exceeded: ${window.id}: ${rendered.utf8Bytes}`,
    );
    assert.ok(rendered.digest.length > 0, `empty digest: ${window.id}`);
  }

  const fishingWindow = fixture.windows.find((window) => window.id === "synthetic_partner_fishing_catch");
  const fishing = renderedByWindow.get(fishingWindow.id);
  const catchEdges = fishing.pendingEdges.filter((edge) => edge.kind === "fishing_catch");
  assert.equal(catchEdges.length, 1, `expected exactly one fishing_catch edge, got ${catchEdges.length}`);
  assert.ok(catchEdges[0].detail.includes("鲤鱼"), `catch edge missing fish name: ${catchEdges[0].detail}`);
  assert.ok(fishing.digest.includes("鲤鱼"), "digest missing caught fish name");
  assert.ok(
    catchEdges.every((edge) => !edge.detail.includes("->无") && !edge.detail.includes("鲤鱼->")),
    "returning to none must not emit another fishing_catch transition",
  );
  assert.equal(
    fishingWindow.snapshots.filter((s) => s.otherFarmers.some((row) => row.caughtDisplayName === "鲤鱼")).length,
    1,
  );
  assert.equal(fishingWindow.snapshots.at(-1).otherFarmers[0].caughtDisplayName, "none");

  const outfitWindow = fixture.windows.find((window) => window.id === "synthetic_partner_outfit_exertion");
  const outfit = renderedByWindow.get(outfitWindow.id);
  const outfitKinds = new Set(outfit.pendingEdges.map((edge) => edge.kind));
  assert.ok(outfitKinds.has("outfit"), "missing outfit edge");
  assert.ok(outfitKinds.has("exertion"), "missing exertion edge");
  assert.ok(
    outfit.pendingEdges.some((edge) => edge.kind === "outfit" && edge.detail.includes("草帽")),
    "outfit edge missing 草帽",
  );
  assert.ok(
    outfit.pendingEdges.some((edge) => edge.kind === "exertion" && /exhausted|透支/u.test(edge.detail)),
    "exertion edge missing exhausted transition",
  );
  assert.ok(outfit.digest.includes("草帽"));

  for (const window of fixture.windows.filter((w) => w.source === "real_trace")) {
    const rendered = renderedByWindow.get(window.id);
    assert.ok(rendered.digest.includes("葡萄@Farm"), `real trace missing actor/location: ${window.id}`);
    assert.ok(rendered.digest.includes("spans:"), `real trace missing spans: ${window.id}`);
    assert.ok(rendered.pendingEdges.every((edge) => typeof edge.detail === "string" && typeof edge.kind === "string"));
  }
  const relativeWindow = fixture.windows.find((window) => window.sourceRunId === "fbc616fa");
  assert.ok(renderedByWindow.get(relativeWindow.id).digest.includes("相对"));
  const routineWindow = fixture.windows.find((window) => window.sourceRunId === "0fec15e5");
  assert.ok(renderedByWindow.get(routineWindow.id).digest.includes("相对"));
  const crossWindow = fixture.windows.find((window) => window.sourceRunId === "8ed2c112");
  assert.ok(renderedByWindow.get(crossWindow.id).digest.includes("葡萄@Farm"));
});

test("buildPartnerTracePrompt combines sceneHeader and rendered digest", async () => {
  for (const window of fixture.windows) {
    const rendered = await renderWindowDigest(window, createObservationCompressor);
    const prompt = buildPartnerTracePrompt(window, rendered.digest);
    assert.ok(prompt.includes(window.sceneHeader), `prompt missing sceneHeader: ${window.id}`);
    assert.ok(prompt.includes("同伴动态"), `prompt missing 同伴动态: ${window.id}`);
    assert.ok(prompt.includes("dx=对方x-你x,+x东,+y南"), `prompt missing coordinate legend: ${window.id}`);
    assert.ok(prompt.includes(rendered.digest), `prompt missing digest: ${window.id}`);
  }
});

test("--dry-run CLI resolves fixture and git presets, verifies SHA256s, and prints alternating schedule", () => {
  const stdout = execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("./companion-partner-trace-ab.mjs", import.meta.url)),
      "--dry-run",
      "--preset-a",
      "git:84c31fb62~1:assets/tavern/presets/amber-game.json",
      "--preset-b",
      "assets/tavern/presets/amber-game.json",
      "--order",
      "alternate",
      "--samples",
      "2",
    ],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const plan = JSON.parse(stdout);
  assert.equal(plan.dryRun, true);
  assert.match(plan.fixtureSha256, /^[a-f0-9]{64}$/u);
  assert.match(plan.armASha256, /^[a-f0-9]{64}$/u);
  assert.match(plan.armBSha256, /^[a-f0-9]{64}$/u);
  assert.notEqual(plan.armASha256, plan.armBSha256);
  assert.equal(plan.samples, 2);
  assert.equal(plan.order, "alternate");
  assert.deepEqual(plan.schedule, [
    { sample: 1, arms: ["A", "B"] },
    { sample: 2, arms: ["B", "A"] },
  ]);
  assert.equal(plan.windows.length, 5);
  if (plan.compressorMode === "not_measured") {
    assert.ok(plan.windows.every((window) => window.digest === null && window.utf8Bytes === null));
    assert.match(plan.compressorNote, /host\/dist-test/u);
  } else {
    assert.equal(plan.compressorMode, "real");
    assert.ok(plan.windows.every((window) => window.digest.length > 0 && window.utf8Bytes <= 1000));
  }
});

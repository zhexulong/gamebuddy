// red-proof: inject an unclassified field -> `config_field_unclassified`; a probe named by the production composer -> `fixture_only_read_by_production`; a probe defaulting ON -> `fixture_only_default_open`; a runtime binding on the settings command -> `runtime_binding_on_player_surface`; an uninjected deployment field -> `deployment_only_not_injected`; a field the panel dropped -> `player_setting_missing_in_panel`; a `within_seconds` claim with no carrier -> `within_seconds_without_a_live_carrier`; a table row whose field is gone -> `config_field_stale`
// an unclassified field, a fixture probe leaking into a production bootstrap, a probe defaulting to ON, a runtime
// binding offered to a browser payload, a deployment field nobody injects, a settings field the panel dropped, and a
// live effect the frame does not carry. The copy is real source, so the mechanism under test is the gate's own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateConfigFieldClassification } from "./check-config-field-classification.mjs";
import { replaceAnchor } from "../../tools/lib/source-injection.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "product", "check-config-field-classification.mjs");

const FIXTURE_FILES = [
  "contracts/config-field-classifications.v1.json",
  "tools/config-field-classifications.generated.mjs",
  "integrations/stardew/ModConfig.cs",
  "integrations/stardew/ModEntry.cs",
  "host/src/extensions/stardew/stardew-player-settings.ts",
  "host/src/settings/player-preference-store.ts",
  "host/src/extensions/stardew/browser/settings.ts",
  "host/src/extensions/stardew/stardew-mod-action-policy-projection.ts",
  "host/src/extensions/stardew/player-launched-companion-target.ts",
  "tools/start-farmhand-launcher.ps1",
  "tools/provision-stardew-multiplayer-profiles.mjs",
  "tools/lib/stardew-paired-live-player-launch.mjs",
  "dialogue-web/src/components/GamePlayerSettings.tsx",
  "tools/start-farmhand-launcher.ps1",
];

function createCopiedTree(label) {
  const root = mkdtempSync(join(tmpdir(), `config-classification-${label}-`));
  for (const rel of FIXTURE_FILES) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    if (existsSync(join(REPO, rel))) cpSync(join(REPO, rel), dest);
  }
  return root;
}

/** One named source edit over a fresh copy, asserted to have matched, then the gate's findings. */
async function findingsAfter(label, mutate) {
  const root = createCopiedTree(label);
  try {
    mutate(root);
    const report = await evaluateConfigFieldClassification(root);
    return { report, detail: (report.findings ?? []).map((finding) => `${finding.code}:${finding.detail}`) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function editFile(root, relPath, find, replace, options = {}) {
  const path = join(root, relPath);
  writeFileSync(
    path,
    replaceAnchor({
      text: readFileSync(path, "utf8"),
      find,
      replace,
      label: `a red proof in ${relPath}`,
      ...options,
    }),
  );
  return path;
}

test("every configuration field is classified, and every class is honoured, on the repository tree", async () => {
  const report = await evaluateConfigFieldClassification(REPO);
  assert.equal(report.status, "passed", `unexpected findings: ${JSON.stringify(report.findings)}`);
  assert.ok(report.examined > 0);
  assert.equal(report.examined, report.classified, "every field is classified exactly once");
  assert.deepEqual(report.findings, []);
});

test("red proof: a new ModConfig property nobody classified fails by name", async () => {
  const { detail } = await findingsAfter("unclassified", (root) =>
    editFile(
      root,
      "integrations/stardew/ModConfig.cs",
      "    public string PresentationLocale { get; init; } = string.Empty;",
      "    public string PresentationLocale { get; init; } = string.Empty;\n    public string AnUnclassifiedProbe { get; init; } = string.Empty;",
    ),
  );
  assert.ok(
    detail.some((finding) => finding.startsWith("config_field_unclassified:modConfig:AnUnclassifiedProbe")),
    `expected an unclassified finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a table row for a field the source no longer declares fails by name", async () => {
  const { detail } = await findingsAfter("stale", (root) =>
    editFile(
      root,
      "integrations/stardew/ModConfig.cs",
      "    public List<string> ExperimentalActions",
      "    public List<string> RetiredActions",
    ),
  );
  assert.ok(
    detail.some((finding) => finding.startsWith("config_field_stale:modConfig:ExperimentalActions")),
    `expected a stale row finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a runtime binding offered to a browser payload fails by name", async () => {
  const { detail } = await findingsAfter("binding", (root) =>
    editFile(
      root,
      "host/src/extensions/stardew/browser/settings.ts",
      "  expectedRevision: NonNegativeGeneration,\n  deniedActionFamilies: Type.Array(SAFE_ID, { maxItems: 64 }),",
      "  expectedRevision: NonNegativeGeneration,\n  pipeName: Type.String(),\n  deniedActionFamilies: Type.Array(SAFE_ID, { maxItems: 64 }),",
    ),
  );
  assert.ok(
    detail.some((finding) => finding.startsWith("runtime_binding_on_player_surface:pipeName")),
    `expected a runtime-binding-on-surface finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a fixture probe that defaults to ON fails by name", async () => {
  const { detail } = await findingsAfter("probe-default", (root) =>
    editFile(
      root,
      "integrations/stardew/ModConfig.cs",
      "    public HostAutomationConfig? HostAutomation { get; init; }",
      "    public HostAutomationConfig? HostAutomation { get; init; } = new();",
    ),
  );
  assert.ok(
    detail.some((finding) => finding.startsWith("fixture_only_default_open:HostAutomation")),
    `expected an open-default finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a production bootstrap that names a fixture probe fails by name", async () => {
  const { detail } = await findingsAfter("probe-leak", (root) => {
    const stub = join(root, "host/src/extensions/stardew/player-launched-fixture-leak.ts");
    mkdirSync(dirname(stub), { recursive: true });
    writeFileSync(stub, "export const leaked = (config: { SleepModalProbe: unknown }) => config.SleepModalProbe;\n");
  });
  assert.ok(
    detail.some((finding) => finding.startsWith("fixture_only_read_by_production:SleepModalProbe")),
    `expected a fixture-leak finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a deployment field no bootstrap injects fails by name", async () => {
  // EVERY spelling of the name: the property is "the composer injects this field", so renaming one occurrence would leave
  // the gate reading a field it still injects.
  const { detail } = await findingsAfter("uninjected", (root) => {
    for (const file of [
      "host/src/extensions/stardew/player-launched-companion-target.ts",
      "tools/provision-stardew-multiplayer-profiles.mjs",
      "tools/lib/stardew-paired-live-player-launch.mjs",
    ])
      editFile(root, file, "FarmhandProvisioner", "ProvisionerBinding", { all: true });
  });
  assert.ok(
    detail.some((finding) => finding.startsWith("deployment_only_not_injected:FarmhandProvisioner")),
    `expected an uninjected finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a settings field the panel stopped rendering fails by name", async () => {
  // EVERY render site, for the same reason: the property is "the panel renders this field".
  const { detail } = await findingsAfter("panel-drop", (root) =>
    editFile(
      root,
      "dialogue-web/src/components/GamePlayerSettings.tsx",
      "advanceDayMinimumOnlineFarmers",
      "nightFloor",
      { all: true },
    ),
  );
  assert.ok(
    detail.some((finding) => finding.startsWith("player_setting_missing_in_panel:advanceDayMinimumOnlineFarmers")),
    `expected a missing-on-panel finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a claimed live effect the frame does not carry fails by name", async () => {
  const { detail } = await findingsAfter("live-claim", (root) =>
    editFile(
      root,
      "host/src/extensions/stardew/browser/settings.ts",
      '    deniedActions: Type.Literal("within_seconds"),',
      '    deniedActions: Type.Literal("within_seconds"),\n    windowMode: Type.Literal("within_seconds"),',
    ),
  );
  assert.ok(
    detail.some((finding) => finding.startsWith("within_seconds_without_a_live_carrier:windowMode")),
    `expected a live-carrier finding, got: ${detail.join(", ")}`,
  );
});

test("red proof: a class outside the generated vocabulary fails by name", async () => {
  const { detail } = await findingsAfter("bad-class", (root) =>
    editFile(
      root,
      "contracts/config-field-classifications.v1.json",
      '"class": "fixture_only"\n    },\n    {\n      "source": "modConfig",\n      "name": "ExperimentalActions"',
      '"class": "test_only"\n    },\n    {\n      "source": "modConfig",\n      "name": "ExperimentalActions"',
    ),
  );
  assert.ok(
    detail.some((finding) => finding.startsWith("config_field_class_unknown:")),
    `expected an unknown-class finding, got: ${detail.join(", ")}`,
  );
});

test("an empty tree blocks with exit 2 rather than passing over nothing", async () => {
  const emptyRoot = mkdtempSync(join(tmpdir(), "config-classification-empty-"));
  try {
    const report = await evaluateConfigFieldClassification(emptyRoot);
    assert.equal(report.status, "blocked");
    assert.equal(report.examined, 0);
  } finally {
    rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test("gate CLI exits 0 on the repository tree and 2 on a tree with no contract", async () => {
  const clean = spawnSync(process.execPath, [GATE_CLI], { encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /config fields examined [1-9]/u);

  const emptyRoot = mkdtempSync(join(tmpdir(), "config-classification-cli-empty-"));
  try {
    const blocked = spawnSync(process.execPath, [GATE_CLI, "--root", emptyRoot], { encoding: "utf8" });
    assert.equal(blocked.status, 2);
    assert.match(blocked.stdout, /config_field_classification_blocked:contract_missing/u);
  } finally {
    rmSync(emptyRoot, { recursive: true, force: true });
  }
});

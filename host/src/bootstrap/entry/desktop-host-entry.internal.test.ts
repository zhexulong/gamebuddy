import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assertStatementOrder, functionBody } from "../../test-support/function-body-order.test-support.js";
import { readSourceShape } from "../../test-support/source-shape.test-support.js";
import { canonicalTestRoot } from "../../test-support/canonical-test-root.test-support.js";

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const packageRoot = findPackageRoot(sourceDirectory);
const sourceRoot = resolve(packageRoot, "src");
const compiledEntry = resolve(sourceDirectory, "desktop-host-entry.internal.js");
const compiledBootstrapHelper = resolve(sourceDirectory, "..", "wire", "desktop-runtime-bootstrap.internal.js");
const fixedFrame = {
  schema: "gamebuddy-desktop-host-bootstrap/v1",
  protocolVersion: 1,
  bootstrapId: "a".repeat(64),
  generation: "g-fixed",
  inventoryDigest: "b".repeat(64),
  runtimeAdmissionSha256: "c".repeat(64),
  rootLayout: {
    schema: "gamebuddy-windows-root-layout/v1",
    programRoot: "C:\\Users\\Player\\AppData\\Local\\Programs\\GameBuddy",
    dataRoot: "C:\\Users\\Player\\AppData\\Local\\GameBuddy\\data",
    operationalRoot: "C:\\Users\\Player\\AppData\\Local\\GameBuddy\\operational",
    presentationRoot: "C:\\Users\\Player\\AppData\\Local\\GameBuddy\\presentation",
  },
};
const validFrame = JSON.stringify(fixedFrame);

test("Desktop host entry exposes no public exports", async () => {
  const entryModule = await import("./desktop-host-entry.internal.js");

  assert.deepEqual(Object.keys(entryModule), []);
});

test("ordinary import does not consume inherited stdin or start the bootstrap entry", async () => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `await import(${JSON.stringify(new URL("./desktop-host-entry.internal.js", import.meta.url).href)}); process.stdout.write("imported\\n");`,
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => {
    // Node 24 emits a stderr ExperimentalWarning when the compiled entry
    // imports node:sqlite. It is runtime noise, not bootstrap output; filter
    // it so the empty-stderr assertion stays honest about actual output.
    const text = chunk.toString("utf8");
    if (text.includes("ExperimentalWarning: SQLite is an experimental feature") || text.includes("--trace-warnings"))
      return;
    stderr.push(chunk);
  });
  child.stdin.write(validFrame);
  await new Promise((resolveImport, rejectImport) => {
    child.once("error", rejectImport);
    child.once("close", (code) =>
      code === 0 ? resolveImport(undefined) : rejectImport(new Error(`import_child_exit_${code}`)),
    );
  });
  assert.deepEqual(Buffer.concat(stdout), Buffer.from("imported\n"));
  assert.deepEqual(Buffer.concat(stderr), Buffer.alloc(0));
});

test("compiled entry rejects malformed bootstrap wire without acknowledgement", async () => {
  const frames = [
    Buffer.from(`${validFrame}\r\n`, "utf8"),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${validFrame}\n`, "utf8")]),
    Buffer.from(`${validFrame.slice(0, -1)},"unknown":true}\n`, "utf8"),
    Buffer.from(`${validFrame.replace('"schema"', '"schema","schema"')}\n`, "utf8"),
    Buffer.alloc(32_769, 0x61),
  ];

  for (const frame of frames) {
    const result = await runEntry(frame);
    assert.notEqual(result.code, 0);
    assertStdoutCarriesNoAcknowledgement(result.stdout);
  }
});

// A pre-ready child exit is classified by its callers (the Desktop launcher and
// the gate runners) from one bare code token on stderr. Before this assertion the
// entry swallowed the error entirely, so every startup failure surfaced as an
// unattributable `exited_before_ready` with empty stderr.
test("a rejected bootstrap frame reports one bounded failure code on stderr", async () => {
  const result = await runEntry(Buffer.from(`${validFrame.slice(0, -1)},"unknown":true}\n`, "utf8"));

  assert.notEqual(result.code, 0);
  assertStdoutCarriesNoAcknowledgement(result.stdout);
  const lines = result.stderr
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    // Node 24 prints an ExperimentalWarning from the entry's node:sqlite import;
    // it is runtime noise rather than a bootstrap diagnostic.
    .filter((line) => !line.includes("ExperimentalWarning") && !line.includes("--trace-warnings"));
  assert.equal(lines.length, 1, `expected exactly one diagnostic line, got ${JSON.stringify(lines)}`);
  // The prefix is the product code every caller already matches on; the reason
  // after it names the check that refused, so a pre-ready exit is no longer one
  // opaque token shared by every admission in the wire.
  assert.match(lines[0]!, /^desktop_runtime_bootstrap_unavailable:[a-z][a-z0-9_]{2,159}$/);
  assert.doesNotMatch(lines[0]!, /[\\/]|\.js:|\s/);
});

test("Host bootstrap reaches private composition construction for a valid root and rejects an invalid root", async (t) => {
  if (process.platform !== "win32")
    return t.skip("Windows-only bootstrap root, reparse, and current-user ownership admission");
  const fixtureRoot = await canonicalTestRoot("gamebuddy-desktop-bootstrap-");
  try {
    const generationRoot = join(fixtureRoot, "Programs", "GameBuddy", "generation");
    const rootLayout = {
      schema: "gamebuddy-windows-root-layout/v1",
      programRoot: join(fixtureRoot, "Programs", "GameBuddy"),
      dataRoot: join(fixtureRoot, "GameBuddy", "data"),
      operationalRoot: join(fixtureRoot, "GameBuddy", "operational"),
      presentationRoot: join(fixtureRoot, "GameBuddy", "presentation"),
    };
    await Promise.all(
      [generationRoot, rootLayout.dataRoot, rootLayout.operationalRoot, rootLayout.presentationRoot].map(
        async (path) => await mkdir(path, { recursive: true }),
      ),
    );
    ownAsCurrentUser([
      rootLayout.programRoot,
      rootLayout.dataRoot,
      rootLayout.operationalRoot,
      rootLayout.presentationRoot,
    ]);
    await mkdir(join(generationRoot, "bootstrap", "entry"), { recursive: true });
    await mkdir(join(generationRoot, "bootstrap", "wire"), { recursive: true });
    await mkdir(join(generationRoot, "composition"), { recursive: true });
    const entryModule = join(generationRoot, "bootstrap", "entry", "desktop-host-entry.internal.js");
    await writeFile(entryModule, await readFile(compiledEntry));
    await writeFile(
      join(generationRoot, "bootstrap", "wire", "desktop-runtime-bootstrap.internal.js"),
      await readFile(compiledBootstrapHelper),
    );
    // The wire binds the production composition statically; this fixture provides
    // only the narrow facade the wire imports and fails loudly if construction is
    // reached, so the valid-root case proves the wire reached composition construction
    // while the invalid-root case proves it stopped at root validation first.
    await writeFile(
      join(generationRoot, "composition", "desktop-host-composition.js"),
      'export async function prepareDesktopHostLaunch() { return Object.freeze({ stage: "companion-mod", outcome: "companion-mod-current" }); }\nexport async function createDesktopProductComposition() { throw new Error("fixture_composition_unexpectedly_constructed"); }\n',
    );
    await writeFile(
      join(generationRoot, "voice-bootstrap.js"),
      'export async function connectHealthyVoiceGateway() { throw new Error("fixture_voice_unused"); }\nexport async function connectHealthyVoiceGatewayWith() { throw new Error("fixture_voice_unused"); }\n',
    );
    await writeFile(
      join(generationRoot, "extension-loader.js"),
      "export async function loadInstalledExtensionBindingsFromRoots() { return { loaded: [], rejected: [] }; }\n",
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "windows-reparse-inspector"),
      join(generationRoot, "windows-reparse-inspector"),
      { recursive: true },
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "windows-native-helper-manifest.js"),
      join(generationRoot, "windows-native-helper-manifest.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "strict-json-reader.js"),
      join(generationRoot, "strict-json-reader.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "deployment-manifest.js"),
      join(generationRoot, "deployment-manifest.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "deployment-manifest-top-level-keys.generated.js"),
      join(generationRoot, "deployment-manifest-top-level-keys.generated.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "deployment-principal.generated.js"),
      join(generationRoot, "deployment-principal.generated.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "profile-backup-restore-refusal-reasons.generated.js"),
      join(generationRoot, "profile-backup-restore-refusal-reasons.generated.js"),
    );
    await cp(resolve(sourceDirectory, "..", "..", "runtime-identity.js"), join(generationRoot, "runtime-identity.js"));
    await cp(
      resolve(sourceDirectory, "..", "..", "profile-backup", "profile-backup-restore.js"),
      join(generationRoot, "profile-backup", "profile-backup-restore.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "profile-backup", "profile-backup-authorities.js"),
      join(generationRoot, "profile-backup", "profile-backup-authorities.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "profile-backup", "profile-backup-limits.js"),
      join(generationRoot, "profile-backup", "profile-backup-limits.js"),
    );
    await writeFile(
      join(generationRoot, "shared-premises-store.js"),
      'export const SHARED_PREMISES_STORE_FILE = "shared-premises-by-save.json";\n',
    );
    await mkdir(join(generationRoot, "settings"), { recursive: true });
    await writeFile(
      join(generationRoot, "settings", "player-preference-store.js"),
      'export function playerPreferencePath() { return ""; }\nexport class PlayerPreferenceStore {}\n',
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "desktop-presentation-handoff.internal.js"),
      join(generationRoot, "desktop-presentation-handoff.internal.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "desktop-bootstrap-renewal.internal.js"),
      join(generationRoot, "desktop-bootstrap-renewal.internal.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "desktop-ptt-control-pipe.internal.js"),
      join(generationRoot, "desktop-ptt-control-pipe.internal.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "desktop-consent-revocation-stream.internal.js"),
      join(generationRoot, "desktop-consent-revocation-stream.internal.js"),
    );
    await cp(resolve(sourceDirectory, "..", "..", "voice-ingress.js"), join(generationRoot, "voice-ingress.js"));
    await cp(resolve(sourceDirectory, "..", "..", "voice.js"), join(generationRoot, "voice.js"));
    await cp(resolve(sourceDirectory, "..", "..", "voice-polling.js"), join(generationRoot, "voice-polling.js"));
    await writeFile(
      join(generationRoot, "voice-playback-bridge.js"),
      `export const VOICE_PLAYBACK_BRIDGE_URL_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_URL";\n` +
        `export const VOICE_PLAYBACK_BRIDGE_TOKEN_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_TOKEN";\n` +
        `export const VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;\n` +
        `export function parseVoicePlaybackBridgeUrl(raw) { const u = new URL(raw); return Object.freeze({ host: "127.0.0.1", port: Number(u.port) }); }\n` +
        `export function createVoicePlaybackCapabilityRegistry() { return Object.freeze({ async close() {} }); }\n` +
        `export async function startVoicePlaybackBridgeIngest() { return Object.freeze({ url: "tcp://127.0.0.1:1", async close() {} }); }\n`,
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "windows-native-helper-client.js"),
      join(generationRoot, "windows-native-helper-client.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "bootstrap", "wire", "desktop-host-exit-record.internal.js"),
      join(generationRoot, "bootstrap", "wire", "desktop-host-exit-record.internal.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "bootstrap", "wire", "desktop-diagnostic-log.internal.js"),
      join(generationRoot, "bootstrap", "wire", "desktop-diagnostic-log.internal.js"),
    );
    await cp(
      resolve(sourceDirectory, "..", "..", "composition", "desktop-host-reclamation.js"),
      join(generationRoot, "composition", "desktop-host-reclamation.js"),
    );
    // The wire resolves the native reparse inspector pair from the artifact root - the
    // generation directory that contains both `bootstrap` and `native` - exactly as the
    // published generation lays them out. This fixture previously placed the pair under
    // the entry's own directory, which mirrored the defect rather than the artifact, so
    // no assertion here could ever have observed it.
    await cp(
      resolve(packageRoot, "dist-test", "native", "windows-native-helper", "win-x64"),
      join(generationRoot, "native", "windows-native-helper", "win-x64"),
      { recursive: true },
    );

    const manifestPath = join(fixtureRoot, "deployment-manifest.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify({
        schemaVersion: 2,
        topology: "independent_chat_and_game_surfaces",
        runtimeRoot: fixtureRoot,
        principal: { continuityId: "continuity-entry", companionId: "companion-entry", playerId: "player-entry" },
        bootstrapOperationId: "bootstrap-entry",
        authorityGeneration: 1,
      })}\n`,
    );

    const frameValue = {
      ...fixedFrame,
      bootstrapId: `${"a".repeat(56)}${process.pid.toString(16).padStart(8, "0")}`,
      rootLayout,
    };
    const frame = Buffer.from(`${JSON.stringify(frameValue)}\n`);
    const environment = {
      GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST: manifestPath,
    };
    const reachedComposition = await runEntry(frame, entryModule, fixtureRoot, environment);
    assert.notEqual(reachedComposition.code, 0);
    const announced = reachedComposition.stdout.toString("utf8");
    assert.match(announced, /"schema":"gamebuddy-desktop-host-bootstrap-status\/v1"/);
    assert.match(announced, /"stage":"provisioning"/);
    assert.doesNotMatch(announced, /"schema":"gamebuddy-desktop-host-bootstrap\/v1"/);
    assert.match(reachedComposition.stderr.toString("utf8"), /fixture_composition_unexpectedly_constructed/);

    const invalidRootFrame = Buffer.from(
      `${JSON.stringify({ ...frameValue, rootLayout: { ...rootLayout, dataRoot: join(fixtureRoot, "GameBuddy", "other") } })}\n`,
    );
    const rejected = await runEntry(invalidRootFrame, entryModule, fixtureRoot, environment);
    assert.notEqual(rejected.code, 0);
    assert.deepEqual(
      rejected.stdout
        .toString("utf8")
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { stage: string }).stage),
      ["bootstrap-frame", "root-layout"],
    );
    assert.doesNotMatch(rejected.stdout.toString("utf8"), /"schema":"gamebuddy-desktop-host-bootstrap\/v1"/);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test("Desktop bootstrap source consumes only frame facts before fresh root validation and acknowledgement", async () => {
  const wireShape = readSourceShape(resolve(sourceRoot, "bootstrap", "wire", "desktop-runtime-bootstrap.internal.ts"));
  const entryShape = readSourceShape(resolve(sourceRoot, "bootstrap", "entry", "desktop-host-entry.internal.ts"));
  const source = wireShape.raw;
  const sourceShape = wireShape.shape;
  const entrySource = entryShape.shape;

  for (const forbidden of ["process.argv", "node:child_process", "spawn(", "console.", "current.json"])
    assert.equal(source.includes(forbidden), false, `forbidden bootstrap ingress: ${forbidden}`);
  assert.match(source, /process\.env\.LOCALAPPDATA/);
  assert.match(entrySource, /import\.meta\.main/);
  assert.doesNotMatch(source, /import\.meta\.main/);
  assert.match(entrySource, /from "\.\.\/wire\/desktop-runtime-bootstrap\.internal\.js"/);
  assert.match(source, /createPublishedWindowsReparseInspector/);
  assert.match(source, /inspectWindowsPathIdentityChain/);
  assert.match(source, /inspectWindowsPathSecurity/);
  assert.match(source, /currentUserOwner/);
  assert.match(sourceShape, /strictlyContains\(layout\.programRoot, artifactRoot\)/);
  assert.match(sourceShape, /strictlyContains\(artifactRoot, mutableRoot\)/);
  assert.match(sourceShape, /new WeakSet<object>/);
  assert.match(sourceShape, /new WeakMap<object, DesktopRootLayout>/);
  assert.doesNotMatch(source, /host-runtime-admission/);
  assert.doesNotMatch(source, /runtimeClosure|enumerateRuntimeTree|sameRuntimeTree/);
  assert.doesNotMatch(
    source,
    /node:crypto|createHash|readdir\(|readVerifiedArtifactFile|artifactPath|safeArtifactAncestors/,
  );
  assert.doesNotMatch(source, /gamebuddy-desktop-guardian-session\/v1/);
  // The private composition factory is invoked once, positionally, through the two
  // authorities it consumes; the call is asserted by its arguments rather than by the
  // line breaks the formatter chose between them.
  assert.match(source, /createDesktopProductCompositionForBootstrap\(rootAuthority,\s*assemblyInput\)/);
  assert.doesNotMatch(source, /writeStatus\("guardian-session"\)/);
  assert.match(source, /consumeDesktopRootLayoutCapability\(rootAuthority\)/);

  // Root validation, the security inspection it performs and the mint all sit in
  // runAdmittedHostBootstrap's own straight-line body, so their source order is
  // their execution order. They are read from that body rather than from the file:
  // over the whole module `indexOf` also matches the helper declarations below and
  // any comment mentioning them, and a marker that moved into a helper answers -1,
  // which compares less than every other position and passes.
  //
  // The body is the one below `runDesktopHostBootstrap` because that outer function owns exactly one
  // thing this body must not: the controller channel's lifetime. The frame it parses is that
  // channel's first line, which is why the channel is opened before this body runs.
  const bootstrapBody = functionBody(source, "runAdmittedHostBootstrap");
  const validationBody = functionBody(source, "validateRootLayout");
  assert.match(validationBody, /inspectWindowsPathSecurity\(inspector, root\)/);
  assertStatementOrder(
    bootstrapBody,
    [
      "const rootLayout = await validateRootLayout(frame.rootLayout, artifactRoot)",
      "const rootAuthority = mintDesktopRootLayoutCapability(rootLayout)",
      "await writeAcknowledgement(frame)",
    ],
    "root validation must precede the mint and the acknowledgement",
  );
});

function findPackageRoot(directory: string): string {
  let candidate = directory;
  while (!existsSync(resolve(candidate, "package.json"))) {
    const parent = dirname(candidate);
    if (parent === candidate) throw new Error("desktop_bootstrap_test_package_root_not_found");
    candidate = parent;
  }
  return candidate;
}

/**
 * The compiled entry as its own process, which is the only honest way to read what a launcher sees.
 *
 * These children refuse at frame validation, root validation or Guardian-session admission - the composition is a fixture
 * that throws - so none of them reaches a durable write. None releases a path lock, so none binds the Windows
 * stale-lock reclaimer: measured by running the entry alone, `node dist-test/bootstrap/entry/desktop-host-entry.internal.js`
 * with a rejected frame, which exits 1 with one bounded code on stderr and no
 * `durable_path_lock_release_failed`, and by the entry and wire modules importing no `path-lock`.
 */
function startEntry(
  frame: Buffer,
  entry = compiledEntry,
  localAppData = "C:\\Users\\Player\\AppData\\Local",
  environment: Readonly<Record<string, string>> = {},
): Readonly<{
  child: ReturnType<typeof spawn>;
  stdoutEnded: Promise<Buffer>;
  result: Promise<Readonly<{ code: number | null; stdout: Buffer; stderr: Buffer }>>;
}> {
  const child = spawn(process.execPath, [entry], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LOCALAPPDATA: localAppData, ...environment },
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  const stdoutEnded = new Promise<Buffer>((resolveAcknowledgement, rejectAcknowledgement) => {
    const receive = (_chunk: Buffer) => {
      const bytes = Buffer.concat(stdout);
      const newline = bytes.indexOf(10);
      if (newline < 0) return;
      child.stdout.off("error", rejectAcknowledgement);
      child.stdout.off("end", end);
      resolveAcknowledgement(bytes.subarray(0, newline + 1));
    };
    const end = () => {
      child.stdout.off("error", rejectAcknowledgement);
      child.stdout.off("data", receive);
      resolveAcknowledgement(Buffer.alloc(0));
    };
    child.stdout.on("data", receive);
    child.stdout.once("error", rejectAcknowledgement);
    child.stdout.once("end", end);
  });
  child.stdin.end(frame);
  const result = new Promise<Readonly<{ code: number | null; stdout: Buffer; stderr: Buffer }>>(
    (resolveClose, rejectClose) => {
      child.once("error", rejectClose);
      child.once("close", (code) =>
        resolveClose(Object.freeze({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) })),
      );
    },
  );
  return Object.freeze({ child, stdoutEnded, result });
}

async function runEntry(
  frame: Buffer,
  entry = compiledEntry,
  localAppData = "C:\\Users\\Player\\AppData\\Local",
  environment: Readonly<Record<string, string>> = {},
): Promise<Readonly<{ code: number | null; stdout: Buffer; stderr: Buffer }>> {
  return await startEntry(frame, entry, localAppData, environment).result;
}

/**
 * A rejected frame still receives the informational status frame the wire writes
 * before it reads anything: `d6170ae8` gave the handshake a status channel on the
 * same stdout the acknowledgement uses, and the launcher tells the two apart by
 * `schema` (`IsAcknowledgement` in RuntimeSupervisor.cs keys off
 * `gamebuddy-desktop-host-bootstrap/v1`). The rejected frame must never produce the
 * acknowledgement itself, so every document that reaches stdout here must be the
 * status schema - not the empty stdout this assertion predated the status channel with.
 */
function ownAsCurrentUser(paths: readonly string[]): void {
  const owner = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  for (const path of paths) {
    const result = spawnSync("icacls.exe", [path, "/setowner", owner, "/Q"], { encoding: "utf8" });
    assert.equal(result.status, 0, `icacls setowner failed for fixture root: ${result.stderr || result.stdout}`);
  }
}

function assertStdoutCarriesNoAcknowledgement(stdout: Buffer): void {
  for (const line of stdout.toString("utf8").split(/\r?\n/)) {
    if (line.length === 0) continue;
    const document = JSON.parse(line) as { readonly schema?: unknown };
    assert.equal(
      document.schema,
      "gamebuddy-desktop-host-bootstrap-status/v1",
      `rejected bootstrap wrote a non-status frame: ${line}`,
    );
  }
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { diagnoseBridgeMessage, validateBridgeMessage, type Scope } from "./extensions/stardew/bridge/protocol.js";
import { parseStrictBridgeJson } from "./strict-bridge-json.js";

/**
 * The Host source root, found by walking UP from this file rather than assuming
 * the compiled file sits exactly one level under `host/`. A scoped compile that
 * emits to `host/.tmp/<name>/` puts this file two levels down, so a `new URL("..")`
 * root resolved to `host/.tmp/` and the test then looked for
 * `host/integrations/...csproj`, failing with `MSBUILD : error MSB1009`. The
 * marker is the Host root itself: a directory carrying `tsconfig.json` whose
 * sibling `integrations/` exists. When even the repository cannot be located the
 * walk stops at the filesystem root and fails with a bounded reason naming what
 * it looked for.
 */
function findHostRoot(startDirectory: string): string {
  for (let directory = startDirectory; ; ) {
    if (existsSync(join(directory, "tsconfig.json")) && existsSync(resolve(directory, "..", "integrations")))
      return directory;
    const parent = resolve(directory, "..");
    if (parent === directory)
      throw new Error(
        `host_root_not_found: looked for a directory holding "tsconfig.json" whose sibling "integrations/" exists, walking up from ${startDirectory}`,
      );
    directory = parent;
  }
}

const hostRoot = findHostRoot(dirname(fileURLToPath(import.meta.url)));
const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};
const projectPath = resolve(
  hostRoot,
  "../integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/GameBuddy.Stardew.Core.Tests.csproj",
);
const testFilter =
  "FullyQualifiedName=GameBuddy.Stardew.Core.Tests.BridgeReceiptWireParityTests.MachineInspectWorldNotReadyReceipt_SerializesForHostWireParity";

test("source-built Stardew execution receipt passes the Host strict validator", { timeout: 150_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-execution-receipt-wire-"));
  const outputPath = join(root, "execution-receipt.json");
  try {
    try {
      execFileSync("dotnet", ["test", projectPath, "--no-restore", "--filter", testFilter, "--verbosity", "minimal"], {
        cwd: resolve(hostRoot, ".."),
        env: { ...process.env, GAMEBUDDY_EXECUTION_RECEIPT_WIRE_OUTPUT: outputPath },
        stdio: "pipe",
      });
    } catch (error) {
      // The execFileSync failure's own `message` names the command it ran, which the stdout/stderr tail can lose
      // entirely when dotnet dies before writing either stream; reading it here is what makes the wrapped refusal say
      // WHICH invocation failed.
      const commandError = error as {
        message?: string;
        stdout?: Buffer | string;
        stderr?: Buffer | string;
        status?: number | null;
      };
      const redact = (value: Buffer | string | undefined) =>
        String(value ?? "")
          .replace(/[A-Za-z]:[\\/][^\\r\\n]*/g, "<path>")
          .slice(-4_096);
      throw new Error(
        `stardew_receipt_parity_dotnet_failed:${commandError.status ?? "unknown"}:message=${redact(commandError.message)}:stdout=${redact(commandError.stdout)}:stderr=${redact(commandError.stderr)}`,
        { cause: error },
      );
    }

    const raw = readFileSync(outputPath, "utf8");
    assert.ok(Buffer.byteLength(raw, "utf8") <= 16_384);
    const parsed = parseStrictBridgeJson(raw);
    assert.equal(diagnoseBridgeMessage(parsed, scope, Date.now()), null);
    assert.equal(validateBridgeMessage(parsed, scope, Date.now()), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

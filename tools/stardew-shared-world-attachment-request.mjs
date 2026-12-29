import { readFile } from "node:fs/promises";
import { loadHostTestModule } from "./lib/host-test-module.mjs";

/**
 * Shared-world attachment request used by the parameterized shared-world action
 * driver. It is intentionally identical in behavior to
 * `stardew-attachment-request.mjs` except for the module loader: the shared-world
 * lane has no immutable production generation available (the release lane that
 * mints one is separately blocked), so it resolves `stardew-attachment.js` from
 * the compiled test artifact exactly like the native-local smoke runners do.
 *
 * Loader choice is the only difference. The attachment flow, request shape,
 * signing, response polling and manifest verification are unchanged, so this
 * grants no capability and weakens no verification.
 */
const { StardewAttachmentFlow } = await loadHostTestModule("extensions/stardew/stardew-attachment.js");

function option(name) {
  const index = process.argv.indexOf(name);
  if (index < 0 || index + 1 >= process.argv.length) throw new Error(`missing_${name.slice(2)}`);
  return process.argv[index + 1];
}

const sessionDirectory = option("--session-directory");
const hostConfigPath = option("--host-config");
const expectedFarmhandId = process.argv.includes("--expected-farmhand-id")
  ? option("--expected-farmhand-id")
  : undefined;
const timeoutMs = Number(option("--timeout-ms"));
const hostConfig = JSON.parse((await readFile(hostConfigPath, "utf8")).replace(/^\uFEFF/, ""));
const hostProvisioning = hostConfig.HostFarmhandProvisioning;
if (!hostProvisioning?.SessionToken || !hostConfig.CompanionId) throw new Error("invalid_host_profile");

const deadline = Date.now() + timeoutMs;
let lastError = "attachment_not_started";
let requestId;
let manifest;
let flow;
while (Date.now() < deadline) {
  try {
    if (requestId === undefined) {
      const session = await readLiveSessionWithRetry();
      flow = new StardewAttachmentFlow({
        sessionDirectory,
        sessionToken: hostProvisioning.SessionToken,
        companionId: hostConfig.CompanionId,
        cabinId: findCabinId(session, expectedFarmhandId),
        expectedFarmhandId,
      });
      requestId = await flow.confirmAndRequest(session, { confirmed: true, expectedFarmhandId });
    }
    manifest = await flow.waitForManifest(requestId, Math.min(1_000, Math.max(1, deadline - Date.now())));
    break;
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    if (requestId !== undefined && /stardew_attachment_rejected_/.test(lastError)) throw error;
    if (
      !/stardew_session_(expired|host_not_ready)|ENOENT|invalid_stardew_session|cabin_missing|target_cabin_not_unique|stardew_attachment_timeout/.test(
        lastError,
      )
    )
      throw error;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
if (!manifest) throw new Error(lastError);
console.log(
  JSON.stringify(
    {
      state: "ready",
      requestId,
      companionId: manifest.companionId,
      farmhandId: manifest.farmhandId,
      cabinId: manifest.cabinId,
      saveId: manifest.saveId,
      worldId: manifest.worldId,
      sessionNoncePresent: Boolean(manifest.sessionNonce),
      manifestExpiresAtUnixMs: manifest.expiresAtUnixMs,
    },
    null,
    2,
  ),
);

async function readLiveSessionWithRetry() {
  while (Date.now() < deadline) {
    try {
      const raw = await readFile(`${sessionDirectory}/stardew-session.json`, "utf8");
      const candidate = JSON.parse(raw);
      const cabinId = findCabinId(candidate, expectedFarmhandId);
      const flow = new StardewAttachmentFlow({
        sessionDirectory,
        sessionToken: hostProvisioning.SessionToken,
        companionId: hostConfig.CompanionId,
        cabinId,
        expectedFarmhandId,
      });
      return await flow.readLiveSession();
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (
        !/stardew_session_(expired|host_not_ready)|ENOENT|invalid_stardew_session|cabin_missing|target_cabin_not_unique/.test(
          lastError,
        )
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(lastError);
}

function findCabinId(session, farmhandId) {
  const cabins = Array.isArray(session.cabins) ? session.cabins : [];
  // A FRESH SAVE HAS NO BINDING YET, and every paired entry point used to require an id that only one join can mint - so a clean, correct
  // world could never be used (measured 2026-11-27: the host built the Cabin, the LAN server was up, and no attachment request was ever
  // made because no cabin could match an id the save did not hold). With no expected id the run names the cabin the host built and
  // admission mints the farmhand; the manifest then carries the id this run reports.
  if (farmhandId === null || farmhandId === undefined || farmhandId === "") {
    const ownerless = cabins.filter((cabin) => !cabin.ownerFarmhandId);
    if (ownerless.length !== 1) throw new Error(ownerless.length === 0 ? "cabin_missing" : "target_cabin_not_unique");
    return ownerless[0].cabinId;
  }
  const matches = cabins.filter((cabin) => cabin.ownerFarmhandId === farmhandId);
  if (matches.length !== 1) throw new Error("target_cabin_not_unique");
  return matches[0].cabinId;
}

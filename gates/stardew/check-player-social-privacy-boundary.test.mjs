/**
 * The falsifiers for `check-player-social-privacy-boundary.mjs`.
 *
 * Every case points the gate at a COPY of the files it reads and changes one thing, so what is measured is the gate's own
 * reading of the real producers. The claims under test:
 *
 *   1. THE TREE PASSES, with the population derived from `PLAYER_STATE_POLICY`'s on-demand members and the producers found by
 *      their own names.
 *   2. A READ THAT WRITES IS NAMED: a `friendshipData[...] = new Friendship()` in the query's answer path changes the save it
 *      was asked to describe.
 *   3. THE WITNESS IS BOUNDED BY THE MAP: moving (or deleting) the same-map guard so that the witness call runs first is the
 *      cross-map peek, and it is named.
 *   4. A LEDGER VALUE ON A WITNESSED EVENT IS NAMED, so one moment cannot become a per-frame reading of somebody's points.
 *   5. THE WITNESS SCAN IS THE WHOLE MAP: a producer that reads the six-tile action radius is named.
 *   6. A MISSING DECLARATION IS BLOCKED (exit 2), never green.
 *
 * red-proof: inject  `friendshipData[npcName] = new Friendship()` into the answer's missing-record branch in a copied
 *   `PlayerSocialQuery.cs` -> `read_creates_a_friendship_record:integrations/stardew/PlayerSocialQuery.cs` (this suite)
 * red-proof: inject  the same-map guard moved below the witness call in a copied `farmhandtargetdiscovery.cs` ->
 *   `witness_scan_is_not_bounded_by_the_map` (this suite)
 * red-proof: inject  `int Points` added to `BridgeOtherFarmerNpcEvent` in a copied tree ->
 *   `witness_event_carries_a_ledger_value:points` (this suite)
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { auditPlayerSocialPrivacyBoundary } from "./check-player-social-privacy-boundary.mjs";
import { membersInSlot } from "../../host/src/player-state-policy.ts";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = fileURLToPath(new URL("./check-player-social-privacy-boundary.mjs", import.meta.url));

const READ_FILES = Object.freeze([
  "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs",
  "integrations/stardew/farmhandtargetdiscovery.cs",
  "integrations/stardew/PlayerSocialQuery.cs",
  "host/src/game-tools.ts",
  "host/src/game-connection.ts",
  "host/src/local-stardew-bridge.ts",
  "host/src/stardew-integration-launcher-body-program.internal.ts",
  "protocol/bridge-v1.schema.json",
]);

function fixtureTree(t) {
  const root = mkdtempSync(join(tmpdir(), "player-social-boundary-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const relative of READ_FILES) {
    mkdirSync(join(root, dirname(relative)), { recursive: true });
    writeFileSync(join(root, relative), readFileSync(join(REPOSITORY_ROOT, relative)));
  }
  return root;
}

function splice(root, relative, from, to) {
  const path = join(root, relative);
  const source = readFileSync(path, "utf8");
  // A MULTI-LINE TARGET IS WRITTEN WITH `\n` AND THE CHECKOUT MAY STORE `\r\n`, so a raw `includes` compares the same text
  // as different bytes and the case fails on its FIXTURE rather than on the property it protects - which is what happened
  // to the two multi-line cases here: they had been failing on their own splice for long enough to be read as "the gate
  // changed". Both sides are normalised to `\n` and the file's own line ending is restored on write.
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const normalized = source.split("\r\n").join("\n");
  const target = typeof from === "string" ? from.split("\r\n").join("\n") : from;
  const present = target instanceof RegExp ? target.test(normalized) : normalized.includes(target);
  assert.ok(present, `the fixture no longer contains the text this case edits in ${relative}: ${String(from)}`);
  const replaced = normalized.replace(target, typeof to === "string" ? to.split("\r\n").join("\n") : to);
  writeFileSync(path, eol === "\n" ? replaced : replaced.split("\n").join("\r\n"));
}

const codes = (reading) => reading.violations.map((violation) => violation.code);

test("the real tree keeps the ledger out of the snapshot and out of the write path", () => {
  const reading = auditPlayerSocialPrivacyBoundary({ root: REPOSITORY_ROOT });
  assert.equal(reading.status, "passed", `findings: ${codes(reading).join(", ")}`);
  assert.deepEqual(reading.violations, []);
  assert.deepEqual(
    reading.channels,
    membersInSlot("on_demand_only").map((member) => member.id),
    "the population is the policy's on-demand members",
  );
  assert.ok(reading.examined.channels > 0, "blocked: no on-demand channel was examined");
});

test("a read that writes a friendship record is named", (t) => {
  const root = fixtureTree(t);
  splice(
    root,
    "integrations/stardew/PlayerSocialQuery.cs",
    "            bool hasRecord = other.friendshipData.TryGetValue(npcName, out Friendship? record);",
    "            bool hasRecord = other.friendshipData.TryGetValue(npcName, out Friendship? record);\n" +
      "            if (!hasRecord) { other.friendshipData[npcName] = new Friendship(); hasRecord = true; }",
  );
  const reading = auditPlayerSocialPrivacyBoundary({ root });
  assert.ok(
    codes(reading).includes("read_creates_a_friendship_record:integrations/stardew/PlayerSocialQuery.cs"),
    codes(reading).join(", "),
  );
});

test("a witness call that runs before the same-map guard is the cross-map peek", (t) => {
  const root = fixtureTree(t);
  // Move the guard below the row construction: the row's own `continue` is gone, so a farmer on another map is witnessed.
  splice(
    root,
    "integrations/stardew/farmhandtargetdiscovery.cs",
    "            if (!ReferenceEquals(other.currentLocation, location)\n                || result.Count >= ExecutionManager.OtherFarmerLimit)",
    "            if (result.Count >= ExecutionManager.OtherFarmerLimit)",
  );
  const reading = auditPlayerSocialPrivacyBoundary({ root });
  assert.ok(codes(reading).includes("witness_scan_is_not_bounded_by_the_map"), codes(reading).join(", "));
});

test("a ledger value carried on a witnessed event is named", (t) => {
  const root = fixtureTree(t);
  splice(
    root,
    "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs",
    "public sealed record BridgeOtherFarmerNpcEvent(string NpcName, string Kind);",
    "public sealed record BridgeOtherFarmerNpcEvent(string NpcName, string Kind, int Points);",
  );
  const reading = auditPlayerSocialPrivacyBoundary({ root });
  assert.ok(codes(reading).includes("witness_event_carries_a_ledger_value:points"), codes(reading).join(", "));
});

test("a witness scan that reads the six-tile action radius is named", (t) => {
  const root = fixtureTree(t);
  splice(
    root,
    "integrations/stardew/farmhandtargetdiscovery.cs",
    "        foreach (StardewValley.NPC villager in location.characters.OfType<StardewValley.NPC>())\n        {\n            if (!villager.IsVillager || string.IsNullOrWhiteSpace(villager.Name)) continue;",
    "        foreach (StardewValley.NPC villager in location.characters.OfType<StardewValley.NPC>())\n        {\n            if (!villager.IsVillager || string.IsNullOrWhiteSpace(villager.Name)) continue;\n            if (!ExecutionManager.IsTileWithinChebyshevRadius(other, (int)villager.Tile.X, (int)villager.Tile.Y, ExecutionManager.TargetDiscoveryRadius)) continue;",
  );
  const reading = auditPlayerSocialPrivacyBoundary({ root });
  assert.ok(codes(reading).includes("witness_scan_uses_the_action_radius"), codes(reading).join(", "));
});

test("a facade that drops a read-only route is named, whatever the route is called", (t) => {
  const root = fixtureTree(t);
  // THE REAL DEFECT, injected: the launcher wrapper forwards four of the five request/answer routes and omits the fifth. It
  // type-checks (the seam is optional) and every call to that tool answers `read_only_refusal:<channel>` at runtime.
  splice(
    root,
    "host/src/stardew-integration-launcher-body-program.internal.ts",
    /\n\s*playerSocial: \(request: PlayerSocialQueryRequest\) => bridge\.playerSocial\(request\),/u,
    "",
  );
  const reading = auditPlayerSocialPrivacyBoundary({ root });
  assert.ok(codes(reading).includes("launcher_facade_drops_read_only_channel:playerSocial"), codes(reading).join(", "));
  assert.equal(
    spawnSync(process.execPath, [GATE, "--root", root], { encoding: "utf8" }).status,
    1,
    "the command exits 1 on a dropped route",
  );
});

test("a tree whose declarations cannot be read is blocked", (t) => {
  const root = fixtureTree(t);
  rmSync(join(root, "integrations/stardew/PlayerSocialQuery.cs"));
  const result = spawnSync(process.execPath, [GATE, "--root", root], { encoding: "utf8" });
  assert.equal(result.status, 2, "an unreadable declaration has no population to judge");
  const printed = `${result.stdout}${result.stderr}`;
  assert.match(printed, /player_social_boundary_no_population/u);
  assert.match(printed, /PlayerSocialQuery\.cs: unreadable/u);
});

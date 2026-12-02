import { publishGameBuddyAuthoredStableCatalog } from "@cortexkit/pi-magic-context/tavern";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildGameSurfaceAuthoredCatalog } from "./tavern/catalog-service.js";
import { DEFAULT_IDENTITY_PROFILE } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { type CompanionIdentity, createCompanionRuntime, resolveRuntimePaths } from "./runtime.js";
import { PlayerPreferenceStore, playerPreferencePath } from "./settings/player-preference-store.js";
import { createPresetBindingStore } from "./tavern/preset-binding.js";
import { GAME_SESSION_PRESET_FILE } from "./tavern/preset-game-session.js";
import {
  presetRequestMacros,
  presetRequestMarkers,
  publishPresetRequestSegments,
} from "./tavern/preset-request-segments.js";
import { createPresetStore } from "./tavern/preset-store.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";
import { validateWorldBook, worldBookMetadata, writeWorldBook } from "./worldbook.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const rootsToClean: string[] = [];
process.once("exit", () => {
  for (const root of rootsToClean) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Best-effort Windows cleanup after exit listeners release sqlite handles.
    }
  }
});

const SHIPPED_PRESET_PATH = fileURLToPath(
  new URL("../../assets/tavern/presets/amber-deepseek-v4.1.json", import.meta.url),
);

test("AIRP player gamePromptAddition propagates into Game runtime prompt and never leaks to Chat", async () => {
  const addition = "AIRP-PLAYER-RULE-42：看见矿石优先清路再挥镐。";
  const makeIdentity = (suffix: string): CompanionIdentity =>
    Object.freeze({
      continuityId: `airp-custom-${suffix}`,
      playerId: `player-${suffix}`,
      saveId: `save-${suffix}`,
      worldId: `world-${suffix}`,
      companionId: `companion-${suffix}`,
    });

  const gameRoot = await canonicalTestRoot("airp-addition-game-");
  const chatRoot = await canonicalTestRoot("airp-addition-chat-");
  rootsToClean.push(gameRoot, chatRoot);
  for (const root of [gameRoot, chatRoot]) {
    await new PlayerPreferenceStore(playerPreferencePath(root)).update(0, {
      action: "setGamePromptAddition",
      addition,
    });
  }

  const gameRuntime = await createCompanionRuntime(
    makeIdentity("game"),
    gameRoot,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "airp_game_addition",
    undefined,
    "game",
  );
  try {
    assert.ok(gameRuntime.session.systemPrompt.includes(addition), "Game prompt must carry player gamePromptAddition");
  } finally {
    gameRuntime.session.dispose();
  }

  const chatRuntime = await createCompanionRuntime(
    makeIdentity("chat"),
    chatRoot,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "airp_chat_addition",
    undefined,
    "chat",
  );
  try {
    assert.equal(
      chatRuntime.session.systemPrompt.includes(addition),
      false,
      "Chat prompt must never read gamePromptAddition",
    );
  } finally {
    chatRuntime.session.dispose();
  }
});

test("AIRP preset item toggle enables and disables main prompt entry on Game and Chat surfaces", async () => {
  const root = await canonicalTestRoot("airp-preset-toggle-");
  rootsToClean.push(root);
  const rawPreset = JSON.parse(await readFile(SHIPPED_PRESET_PATH, "utf8")) as {
    prompts?: Array<{
      identifier?: string;
      name?: string;
      role?: string;
      enabled?: boolean;
      content?: string;
      injection_position?: number;
    }>;
  };
  const toggleOn = structuredClone(rawPreset) as {
    prompts?: Array<{
      identifier?: string;
      name?: string;
      role?: string;
      enabled?: boolean;
      content?: string;
      injection_position?: number;
    }>;
    prompt_order?: Array<{
      character_id?: number;
      order?: Array<{ identifier?: string; enabled?: boolean }>;
    }>;
  };
  const mainEntry = toggleOn.prompts?.find((entry) => entry.identifier === "main");
  assert.ok(mainEntry, "shipped preset must carry main prompt entry");
  mainEntry.content = `${mainEntry.content ?? ""}\nPRESET-TOGGLE-SENTINEL-ON`;
  mainEntry.enabled = true;
  for (const orderGroup of toggleOn.prompt_order ?? []) {
    const item = orderGroup.order?.find((entry) => entry.identifier === "main");
    if (item) item.enabled = true;
  }

  const identityGameOn: CompanionIdentity = Object.freeze({
    continuityId: "airp-preset-on",
    playerId: "p-on",
    saveId: "s-on",
    worldId: "w-on",
    companionId: "c-on",
  });
  const pathsOn = resolveRuntimePaths(identityGameOn, root);
  await mkdir(pathsOn.runtimeCwd, { recursive: true });
  await writeFile(join(pathsOn.runtimeCwd, GAME_SESSION_PRESET_FILE), JSON.stringify(toggleOn), "utf8");
  const rtOn = await createCompanionRuntime(
    identityGameOn,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "preset_on_s1",
    undefined,
    "game",
  );
  try {
    assert.ok(rtOn.session.systemPrompt.includes("PRESET-TOGGLE-SENTINEL-ON"));
  } finally {
    rtOn.session.dispose();
  }

  const toggleOff = structuredClone(toggleOn);
  const offMain = toggleOff.prompts!.find((entry) => entry.identifier === "main");
  assert.ok(offMain);
  offMain.enabled = false;
  for (const orderGroup of toggleOff.prompt_order ?? []) {
    const item = orderGroup.order?.find((entry) => entry.identifier === "main");
    if (item) item.enabled = false;
  }
  const identityGameOff: CompanionIdentity = Object.freeze({
    continuityId: "airp-preset-off",
    playerId: "p-off",
    saveId: "s-off",
    worldId: "w-off",
    companionId: "c-off",
  });
  const pathsOff = resolveRuntimePaths(identityGameOff, root);
  await mkdir(pathsOff.runtimeCwd, { recursive: true });
  await writeFile(join(pathsOff.runtimeCwd, GAME_SESSION_PRESET_FILE), JSON.stringify(toggleOff), "utf8");
  const rtOff = await createCompanionRuntime(
    identityGameOff,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "preset_off_s1",
    undefined,
    "game",
  );
  try {
    assert.equal(rtOff.session.systemPrompt.includes("PRESET-TOGGLE-SENTINEL-ON"), false);
  } finally {
    rtOff.session.dispose();
  }

  // Also test Chat preset binding toggle + segment republication.
  const playerRoot = join(root, "tavern", "v1", "players", "p-chat");
  const presets = createPresetStore({ runtimeRoot: root, playerRoot });
  const imported = await presets.import({
    presetId: "chat-toggle-preset",
    document: {
      prompts: [
        {
          identifier: "main",
          name: "Main",
          role: "system",
          enabled: true,
          injection_position: 0,
          content: "Main chat",
        },
        { identifier: "worldInfoBefore", name: "World Info (before)", marker: true, role: "system", content: "" },
        { identifier: "chatHistory", name: "Chat History", marker: true },
        {
          identifier: "chat-toggle-entry",
          name: "Toggle Chat Entry",
          role: "system",
          enabled: true,
          injection_position: 1,
          injection_depth: 1,
          content: "CHAT-PRESET-ENTRY-ACTIVE",
        },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: "main", enabled: true },
            { identifier: "worldInfoBefore", enabled: true },
            { identifier: "chatHistory", enabled: true },
            { identifier: "chat-toggle-entry", enabled: true },
          ],
        },
      ],
    },
  });
  const bindings = createPresetBindingStore({ runtimeRoot: root, playerRoot }, presets);
  await bindings.bind(imported.presetId);
  const projectDir = pathsOn.runtimeCwd;
  const macros = async () => presetRequestMacros({ profile: DEFAULT_IDENTITY_PROFILE, locale: "zh-CN" });
  const markers = presetRequestMarkers({ profile: DEFAULT_IDENTITY_PROFILE, locale: "zh-CN" });
  const segOn = await publishPresetRequestSegments({ projectDir, presets, binding: bindings, macros, markers });
  assert.ok(JSON.stringify(segOn).includes("CHAT-PRESET-ENTRY-ACTIVE"));
  await presets.setEnabled(imported.presetId, "chat-toggle-entry", false);
  const segOff = await publishPresetRequestSegments({ projectDir, presets, binding: bindings, macros, markers });
  assert.equal(JSON.stringify(segOff).includes("CHAT-PRESET-ENTRY-ACTIVE"), false);
});

test("AIRP WorldBook entry enabled toggle controls runtime keyword injection", async () => {
  const rootOn = await canonicalTestRoot("airp-wb-on-");
  const rootOff = await canonicalTestRoot("airp-wb-off-");
  rootsToClean.push(rootOn, rootOff);

  const buildIdentity = (suffix: string): CompanionIdentity =>
    Object.freeze({
      continuityId: `airp-wb-${suffix}`,
      playerId: `pw-${suffix}`,
      saveId: `sw-${suffix}`,
      worldId: `ww-${suffix}`,
      companionId: `cw-${suffix}`,
    });

  const book = (enabled: boolean) =>
    validateWorldBook({
      schemaVersion: 1,
      worldBookId: "airp_wb_toggle_test",
      revision: 1,
      alwaysOnPremise: "星露谷牧场日常伙伴世界书设定。",
      scanDepth: 4,
      entries: [
        {
          entryId: "mithril_codeword",
          title: "秘银镐约定",
          keys: ["秘银镐"],
          content: "WORLDBOOK-TOGGLE-SECRET-77：秘银镐藏在东边石堆后头。",
          scope: "companion",
          provenance: "authored",
          tokenBudget: "small",
          enabled,
          constant: false,
        },
      ],
    });

  const runWithBook = async (enabled: boolean, suffix: string, root: string) => {
    const id = buildIdentity(suffix);
    const paths = resolveRuntimePaths(id, root);
    await mkdir(paths.runtimeCwd, { recursive: true });
    const validated = book(enabled);
    await writeWorldBook(join(paths.runtimeCwd, "worldbook.json"), validated);
    const binding = { metadata: worldBookMetadata(validated), book: validated };
    const rt = await createCompanionRuntime(
      id,
      root,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      `wb_${suffix}`,
      binding,
      "game",
    );
    const profileHash = createHash("sha256").update(JSON.stringify(DEFAULT_IDENTITY_PROFILE), "utf8").digest("hex");
    const scope = Object.freeze({
      continuityId: `airp-wb-${suffix}`,
      sessionId: rt.session.sessionId,
      surface: "game" as const,
      threadId: `thread_${suffix}`,
      profile: Object.freeze({
        profileId: DEFAULT_IDENTITY_PROFILE.profileId,
        revision: DEFAULT_IDENTITY_PROFILE.revision,
        canonicalHash: profileHash,
      }),
    });
    const catalog = buildGameSurfaceAuthoredCatalog(scope, binding, { char: DEFAULT_IDENTITY_PROFILE.identity.name });
    const capability = publishGameBuddyAuthoredStableCatalog(scope, catalog);
    try {
      const triggered = capability.materializeVolatileForTurn("turn_wb", "今天我们去拿秘银镐吧。", "");
      rt.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "今天我们去拿秘银镐吧。" }],
        timestamp: 1_700_070_000_000,
      });
      const out = await rt.session.extensionRunner.emitContext(rt.sessionManager.buildSessionContext().messages);
      return {
        volatileCount: catalog.volatileSources.length,
        triggeredCount: triggered.refs.length,
        contextJson: JSON.stringify(out),
      };
    } finally {
      await capability.clear();
      rt.session.dispose();
    }
  };

  const whenOn = await runWithBook(true, "on", rootOn);
  assert.equal(whenOn.volatileCount, 1, "enabled worldbook entry must appear in volatileSources");
  assert.equal(whenOn.triggeredCount, 1, "enabled worldbook entry must trigger on keyword");
  assert.ok(
    whenOn.contextJson.includes("WORLDBOOK-TOGGLE-SECRET-77"),
    "enabled worldbook entry must inject on keyword",
  );

  const whenOff = await runWithBook(false, "off", rootOff);
  assert.equal(whenOff.volatileCount, 0, "disabled worldbook entry must not enter volatileSources");
  assert.equal(whenOff.triggeredCount, 0, "disabled worldbook entry must not trigger on keyword");
  assert.equal(
    whenOff.contextJson.includes("WORLDBOOK-TOGGLE-SECRET-77"),
    false,
    "disabled worldbook entry must not inject",
  );
});

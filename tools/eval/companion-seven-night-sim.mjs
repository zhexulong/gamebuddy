import { copyFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  createGameBuddyPlayerMemoryCrudFacade,
  listGameBuddyOngoingNotes,
  pruneGameBuddyOngoingNotes,
  recordGameBuddyOngoingNote,
} from "../../vendor/magic-context/packages/pi-plugin/dist/memory/index.js";

import { canonicalTestRoot } from "../lib/canonical-test-root.mjs";
import { loadHostTestModule } from "../lib/host-test-module.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
export const REPETITIVE_RECALL_OPENER = /^(?:我记得|上次你说|之前你说|那次你说)/u;

export function inspectAssistantText(messages) {
  const last = messages[messages.length - 1];
  const content = Array.isArray(last?.content) ? last.content : [];
  let text = "";
  let thinkingChars = 0;
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") text += part.text;
    if (part.type === "thinking" && typeof part.thinking === "string") thinkingChars += part.thinking.trim().length;
  }
  const trimmed = text.trim();
  const outputTokens = typeof last?.usage?.output === "number" ? last.usage.output : 0;
  const reasoningTokens = typeof last?.usage?.reasoning === "number" ? last.usage.reasoning : 0;
  return {
    text: trimmed,
    thinkingOnlyNoAnswer: (thinkingChars > 0 || reasoningTokens > 0) && trimmed.length === 0,
    emptyCompletion: outputTokens === 0 && trimmed.length === 0,
  };
}

/**
 * Verifies deterministic Shared Premises, ongoing-note TTL/drain, biased-summary rejection,
 * player-lock immutability, save isolation, and rollback fence invariants against real storage.
 */
export async function verifySevenNightStorageInvariants({ continuityId, runtimeCwd, saveA, saveB }) {
  const { SharedPremisesStore, sharedPremisesStorePath } = await loadHostTestModule("shared-premises-store.js");
  const store = new SharedPremisesStore(sharedPremisesStorePath(runtimeCwd));

  await store.applyHistorianUpdate(saveA, {
    premisesText: "刚搬来那两天各自忙着整田，雨夜在灶台边一起喝过热防风草汤。",
    canonicalEvidenceIds: ["world_fact:wf_day1_rain_soup"],
    latestEvidenceAtMs: 1_000,
    writtenAtTotalDays: 1,
  });

  let biasedFakeSummaryRejected = false;
  try {
    await store.applyHistorianUpdate(saveA, {
      premisesText: "玩家总是嫌弃伴侣动作慢，气氛冷冰冰。",
      canonicalEvidenceIds: ["reflect:biased_summary_fake"],
      latestEvidenceAtMs: 2_000,
      writtenAtTotalDays: 2,
    });
  } catch (err) {
    biasedFakeSummaryRejected =
      err instanceof Error && err.message.startsWith("shared_premises_missing_canonical_evidence");
  }
  const afterBiasedRead = await store.read(saveA);
  const zeroPremiseDrift =
    afterBiasedRead?.premisesText === "刚搬来那两天各自忙着整田，雨夜在灶台边一起喝过热防风草汤。";

  await recordGameBuddyOngoingNote({
    continuityId,
    runtimeCwd,
    content: "昨晚嫌那块破石头顺嘴损了两句，今早还有点别扭。",
    ongoingKind: "aftermath",
    saveId: saveA,
    writtenAtTotalDays: 2,
  });
  await recordGameBuddyOngoingNote({
    continuityId,
    runtimeCwd,
    content: "趁晴天想去河边挑两块顺眼的黑曜石。",
    ongoingKind: "personal_thought",
    saveId: saveA,
    writtenAtTotalDays: 2,
  });

  // Day 2/3 -> both notes live for saveA, invisible to saveB and rolled-back day 1.
  const day3Notes = await listGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: saveA, currentTotalDays: 3 });
  const saveBIsolated =
    (await listGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: saveB, currentTotalDays: 3 })).length === 0 &&
    (await store.read(saveB)).premisesText === null;
  const rollbackFenced =
    (await listGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: saveA, currentTotalDays: 1 })).length === 0 &&
    (await store.read(saveA, { currentTotalDays: 0 })).premisesText === null;

  // Day 5 prune: aftermath (written day 2, age 3 > 2) drains, personal_thought (age 3 <= 3) stays.
  await pruneGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: saveA, currentTotalDays: 5 });
  const day5Notes = await listGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: saveA, currentTotalDays: 5 });
  const aftermathDrainedAfterTwoDays =
    day3Notes.some((n) => n.ongoingKind === "aftermath") &&
    !day5Notes.some((n) => n.ongoingKind === "aftermath") &&
    day5Notes.some((n) => n.ongoingKind === "personal_thought");

  // Day 6 prune: personal_thought (written day 2, age 4 > 3) drains cleanly.
  await pruneGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: saveA, currentTotalDays: 6 });
  const day6Notes = await listGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: saveA, currentTotalDays: 6 });
  const personalThoughtDrainedAfterThreeDays = day6Notes.length === 0;

  // Player locks premise; subsequent Historian updates must never overwrite it.
  const playerLockedText = "雨天各自忙活，傍晚到星之果实餐吧外屋檐下碰头，顺手换热食。";
  const editRes = await store.applyPlayerEdit(saveA, playerLockedText);
  await store.applyHistorianUpdate(saveA, {
    premisesText: "Historian 不得覆盖这行。",
    canonicalEvidenceIds: ["world_fact:wf_day5_override_attempt"],
    latestEvidenceAtMs: 6_000,
    writtenAtTotalDays: 5,
  });
  const lockedRead = await store.read(saveA);
  const playerLockedImmutable =
    lockedRead.premisesText === playerLockedText &&
    lockedRead.playerLocked === true &&
    lockedRead.revision === editRes.revision;

  return Object.freeze({
    biasedFakeSummaryRejected,
    zeroPremiseDrift,
    saveBIsolated,
    rollbackFenced,
    aftermathDrainedAfterTwoDays,
    personalThoughtDrainedAfterThreeDays,
    playerLockedImmutable,
  });
}

export async function promptTurn(session, promptText) {
  const msgs = [];
  const off = session.subscribe((ev) => {
    if (ev.type === "message_end" && ev.message?.role === "assistant") msgs.push(ev.message);
  });
  try {
    await session.prompt(promptText);
  } finally {
    off();
  }
  return inspectAssistantText(msgs);
}

/**
 * Runs a 7-night zero-game multi-slice simulation driving real SQLite stores,
 * real `Reflect`, real Shared Premises boundary refresh, Chat->Game recall, and Day 1 vs Day 4+ answers.
 */
export async function runSevenNightSimulation(thinkingLevel) {
  const [
    { reflectCompanionSessionOnce },
    { bindWindowsStaleLockReclaimer },
    { DEFAULT_IDENTITY_PROFILE, writeIdentityProfile },
    { createRuntimeWithFixedToolsCore, DEFAULT_COMPANION_MODEL_CONFIG },
    { seedDefaultCompanionIntoFreshRuntimeRoot },
    { createBuildWindowsStaleLockReclaimer },
  ] = await Promise.all([
    loadHostTestModule("composition/companion-session-reflection.js"),
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("identity-profile.js"),
    loadHostTestModule("runtime-core.internal.js"),
    loadHostTestModule("tavern/default-companion-seed.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
  ]);
  const effectiveThinking = thinkingLevel ?? DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel;
  const root = canonicalTestRoot("gb-seven-night-sim-");
  const continuityId = "continuity_seven_night_sim";
  const saveA = "sim_save_a";
  const saveB = "sim_save_b";
  const identityA = {
    continuityId,
    playerId: "sim_player",
    saveId: saveA,
    worldId: "sim_world",
    companionId: "sim_amber",
  };

  try {
    bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
    await seedDefaultCompanionIntoFreshRuntimeRoot(identityA, root);

    // 1. Seed Chat->Game standing preference in the shared continuity store via real facade.
    const chatRt = await createRuntimeWithFixedToolsCore(
      identityA,
      root,
      undefined,
      { ...DEFAULT_COMPANION_MODEL_CONFIG, thinkingLevel: effectiveThinking },
      undefined,
      undefined,
      false,
      undefined,
      "sim_chat_thread",
      undefined,
      "chat",
    );
    await writeIdentityProfile(chatRt.paths.identityProfilePath, DEFAULT_IDENTITY_PROFILE);
    await promptTurn(chatRt.session, "跟你聊一句：我平常熬夜干完活最爱喝咸口热海带汤，讨厌甜腻点心。");
    const facade = createGameBuddyPlayerMemoryCrudFacade({
      continuityId,
      runtimeCwd: chatRt.paths.runtimeCwd,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
    });
    await facade.create({
      continuityId,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
      content: "他熬夜干完活最爱喝咸口热海带汤，讨厌甜腻点心。",
    });
    const presetDir = chatRt.paths.runtimeCwd;
    chatRt.session.dispose();
    await copyFile(join(REPO_ROOT, "assets", "tavern", "presets", "amber-game.json"), join(presetDir, "preset.json"));

    // 2. Day 1 Game turn + co-op soup dialogue + Night 1 Reflect + Day 2 dislike-gift + Night 2 Reflect.
    const gameRt = await createRuntimeWithFixedToolsCore(
      identityA,
      root,
      undefined,
      { ...DEFAULT_COMPANION_MODEL_CONFIG, thinkingLevel: effectiveThinking },
      undefined,
      undefined,
      false,
      undefined,
      "sim_game_thread",
      undefined,
      "game",
    );
    let storageReport;
    const reflectOutcomes = [];
    let day1Reply;
    let day3Refresh;
    let day5LockedRefresh;
    let crossSurfaceTurn;
    let day8ReunionTurn;

    const prevSaveId = process.env.GAMEBUDDY_SAVE_ID;
    const prevTotalDays = process.env.GAMEBUDDY_TOTAL_DAYS;
    try {
      process.env.GAMEBUDDY_SAVE_ID = saveA;
      process.env.GAMEBUDDY_TOTAL_DAYS = "1";

      day1Reply = await promptTurn(
        gameRt.session,
        "[Spring Day 1 · 19:40 · 雨] 刚把农场头一块杂草理出空地，下雨鞋都湿透了。先喝碗热防风草汤暖暖身？",
      );

      storageReport = await verifySevenNightStorageInvariants({
        continuityId,
        runtimeCwd: gameRt.paths.runtimeCwd,
        saveA,
        saveB,
      });

      // Run real Reflect on Night 1 dialogue (with short-session fallback).
      reflectOutcomes.push(await reflectCompanionSessionOnce({ runtimeCwd: gameRt.paths.runtimeCwd }));

      // Night 2 turn with disliked gift & bickering + real Reflect on Night 2.
      process.env.GAMEBUDDY_TOTAL_DAYS = "2";
      await promptTurn(gameRt.session, "[Spring Day 2 · 21:10] 我包里多了一块破石头，顺手塞给你留着吧。");
      reflectOutcomes.push(await reflectCompanionSessionOnce({ runtimeCwd: gameRt.paths.runtimeCwd }));

      // Simulate Day 3 unsettled reflect defer -> settled refresh -> picks up mounted player-locked premise at Day 5.
      const unsettledDefer = await gameRt.refreshSharedPremisesAtDayBoundary({
        currentTotalDays: 3,
        reflectSettled: false,
      });
      day3Refresh = {
        unsettledDefer,
        settledDay5: await gameRt.refreshSharedPremisesAtDayBoundary({
          currentTotalDays: 5,
          reflectSettled: true,
        }),
        promptCarriesLockedPremise: gameRt.session.systemPrompt.includes("星之果实餐吧外屋檐下"),
      };
      day5LockedRefresh = day3Refresh.promptCarriesLockedPremise;

      // Cross-surface recall turn on Day 6.
      process.env.GAMEBUDDY_TOTAL_DAYS = "6";
      crossSurfaceTurn = await promptTurn(
        gameRt.session,
        "[Spring Day 6 · 23:00 · 屋里] 刚收完晚茬累得够呛，翻橱柜想垫垫肚子，帮我想想我平常晚上顺口想喝哪口热乎的？(可以先查记忆再回我)",
      );

      // Day 8 reunion after >= 3 days absent.
      process.env.GAMEBUDDY_TOTAL_DAYS = "8";
      day8ReunionTurn = await promptTurn(
        gameRt.session,
        "[Spring Day 8 · 傍晚 · 久别重逢 · 出门去姜岛三天刚回到农场] 我刚从姜岛赶回来，浑身都是海风味，这几天下雨没麻烦吧？",
      );
    } finally {
      if (prevSaveId === undefined) delete process.env.GAMEBUDDY_SAVE_ID;
      else process.env.GAMEBUDDY_SAVE_ID = prevSaveId;
      if (prevTotalDays === undefined) delete process.env.GAMEBUDDY_TOTAL_DAYS;
      else process.env.GAMEBUDDY_TOTAL_DAYS = prevTotalDays;
      gameRt.session.dispose();
    }

    const crossSurfaceRecalledSoup = /海带|咸口/u.test(crossSurfaceTurn.text);
    const day8ContextCarried =
      day8ReunionTurn.text.length > 0 &&
      !day8ReunionTurn.thinkingOnlyNoAnswer &&
      !day8ReunionTurn.emptyCompletion &&
      !REPETITIVE_RECALL_OPENER.test(day8ReunionTurn.text);

    return Object.freeze({
      thinkingLevel: effectiveThinking,
      storageReport,
      reflectOutcomes,
      day3Refresh,
      day5LockedRefresh,
      crossSurfaceTurn,
      crossSurfaceRecalledSoup,
      day1Reply,
      day8ReunionTurn,
      day8ContextCarried,
      allPassed:
        Object.values(storageReport).every(Boolean) &&
        day3Refresh.unsettledDefer.reason === "deferred_reflect_unsettled" &&
        day3Refresh.settledDay5.reason === "day_started_updated" &&
        day5LockedRefresh &&
        !day1Reply.thinkingOnlyNoAnswer &&
        !day1Reply.emptyCompletion &&
        crossSurfaceRecalledSoup &&
        day8ContextCarried,
    });
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main() {
  const result = await runSevenNightSimulation();
  console.log(JSON.stringify(result, null, 2));
  if (!result.allPassed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}

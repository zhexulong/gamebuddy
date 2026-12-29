import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindWindowsStaleLockReclaimer } from "../path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "../windows-stale-lock-reclaimer/index.js";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import {
  PlayerPreferenceRevisionConflict,
  type PlayerPreference,
  PlayerPreferenceStore,
  playerPreferencePath,
  readStoredCompanionLocale,
  resolveCompanionLocale,
  resolveGamePromptAddition,
  resolvePacedDelivery,
  SAMPLING_TEMPERATURE_MAX,
  SAMPLING_TEMPERATURE_OUT_OF_RANGE,
  VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
  VOICE_MIC_DISCLOSURE_VERSION,
} from "./player-preference-store.js";
import { MAX_GAME_PROMPT_ADDITION_CHARS } from "../tavern/browser-contract/index.js";

// The record's durable path lock releases through the Windows stale-lock
// reclaimer; bind the same capability the production runtime binds.
bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

async function canonicalTemporaryRoot(): Promise<string> {
  const root = process.platform === "win32" ? process.env.LOCALAPPDATA : tmpdir();
  if (typeof root !== "string" || root.length === 0) throw new Error("test_local_app_data_unavailable");
  return realpath(root);
}

async function withStore(run: (path: string, store: PlayerPreferenceStore) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-player-preference-"));
  try {
    const path = join(root, "settings", "player-preference.json");
    await run(path, new PlayerPreferenceStore(path));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("player preference defaults to unconfigured and projects one record with exact public keys", async () => {
  await withStore(async (_path, store) => {
    assert.deepEqual(await store.read(), {
      revision: 0,
      locale: null,
      disclosureVersion: null,
      consent: "undecided",
      decidedAtMs: null,
      outputDevice: null,
      inputDevice: null,
      micDisclosureVersion: null,
      micConsent: "undecided",
      micDecidedAtMs: null,
      persona: null,
      paced: false,
      gamePromptAddition: "",
      appearance: "system" as const,
      autoCurateMemories: false,
      brandIconVariant: "core" as const,
      uiLocale: null,
      localEmbeddingEnabled: true,
      memoryCollectionConsent: "accepted",
      memoryCollectionDecidedAtMs: null,
      // Never touched is the preset's call, not a temperature this store invented.
      samplingTemperature: null,
      pttHotkey: null,
      transcriptDeliveryMode: "auto_submit",
      vadMode: "silero",
      vadSensitivity: 0.5,
      vadHangoverMs: 320,
      bargeInEnabled: true,
      bargeInSensitivity: 0.5,
      asrLocale: null,
      outputVolume: 1,
      speechSpeed: 1,
      speechPitch: 1,
      stripActionBeats: true,
      gameSurfaceTtsEnabled: true,
    } satisfies PlayerPreference);

    const updated = await store.update(0, { action: "setLocale", locale: "zh-CN" });
    assert.equal(updated.revision, 1);
    assert.equal(updated.locale, "zh-CN");
    assert.deepEqual(Object.keys(updated).sort(), [
      "appearance",
      "asrLocale",
      "autoCurateMemories",
      "bargeInEnabled",
      "bargeInSensitivity",
      "brandIconVariant",
      "consent",
      "decidedAtMs",
      "disclosureVersion",
      "gamePromptAddition",
      "gameSurfaceTtsEnabled",
      "inputDevice",
      "localEmbeddingEnabled",
      "locale",
      "memoryCollectionConsent",
      "memoryCollectionDecidedAtMs",
      "micConsent",
      "micDecidedAtMs",
      "micDisclosureVersion",
      "outputDevice",
      "outputVolume",
      "paced",
      "persona",
      "pttHotkey",
      "revision",
      "samplingTemperature",
      "speechPitch",
      "speechSpeed",
      "stripActionBeats",
      "transcriptDeliveryMode",
      "uiLocale",
      "vadHangoverMs",
      "vadMode",
      "vadSensitivity",
    ]);
    assert.deepEqual(await store.read(), updated);
  });
});

test("a write from either field group advances the SAME revision and preserves the other group", async () => {
  await withStore(async (path, store) => {
    // Language first: the record's one revision moves, and the voice field group
    // it did not touch is carried forward unchanged.
    const afterLanguage = await store.update(0, { action: "setLocale", locale: "en-US" });
    assert.equal(afterLanguage.revision, 1);
    assert.equal(afterLanguage.consent, "undecided");
    assert.equal(afterLanguage.outputDevice, null);

    // Voice next, from the revision the language write produced: the same
    // counter keeps moving instead of a second, independent one.
    const afterConsent = await store.update(afterLanguage.revision, {
      action: "accept",
      disclosureVersion: VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
    });
    assert.equal(afterConsent.revision, 2);
    assert.equal(afterConsent.consent, "accepted");
    assert.equal(afterConsent.locale, "en-US");

    // And the language group is still reachable from the revision the voice
    // write produced.
    const afterDevice = await store.update(afterConsent.revision, {
      action: "setOutputDevice",
      outputDevice: "waveout:3",
    });
    assert.equal(afterDevice.revision, 3);
    assert.equal(afterDevice.locale, "en-US");
    assert.equal(afterDevice.consent, "accepted");
    assert.equal(afterDevice.outputDevice, "waveout:3");
    // Choosing an output endpoint is not a consent decision.
    assert.equal(afterDevice.decidedAtMs, afterConsent.decidedAtMs);

    const reopened = await new PlayerPreferenceStore(path).read();
    assert.deepEqual(reopened, afterDevice);
  });
});

test("a stale expectedRevision is rejected across both surfaces without mutation", async () => {
  await withStore(async (_path, store) => {
    const language = await store.update(0, { action: "setLocale", locale: "en-US" });
    // The voice surface still holds the revision it read before the language
    // write: the record refuses it rather than silently overwriting the choice.
    await assert.rejects(store.update(0, { action: "revoke" }), PlayerPreferenceRevisionConflict);
    assert.equal((await store.read()).revision, language.revision);

    const voice = await store.update(language.revision, { action: "revoke" });
    // Symmetrically, the language surface's now-stale revision is refused after
    // the voice write.
    await assert.rejects(
      store.update(language.revision, { action: "setLocale", locale: "zh-CN" }),
      PlayerPreferenceRevisionConflict,
    );
    assert.equal((await store.read()).revision, voice.revision);
    assert.equal(voice.locale, "en-US");
    assert.equal(voice.consent, "revoked");
  });
});

test("revoke preserves the accepted disclosure revision and Host owns the decision time", async () => {
  await withStore(async (path, store) => {
    const accepted = await store.update(0, {
      action: "accept",
      disclosureVersion: VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
    });
    const revoked = await store.update(accepted.revision, { action: "revoke" });
    assert.equal(revoked.consent, "revoked");
    assert.equal(revoked.disclosureVersion, VOICE_CLOUD_TTS_DISCLOSURE_VERSION);
    assert.equal(typeof revoked.decidedAtMs, "number");
    assert.ok(revoked.decidedAtMs! >= accepted.decidedAtMs!);

    // An initial revoke has no disclosure revision to preserve.
    const fresh = new PlayerPreferenceStore(join(path, "..", "fresh.json"));
    const initial = await fresh.update(0, { action: "revoke" });
    assert.equal(initial.disclosureVersion, null);
    assert.equal(initial.consent, "revoked");
    assert.equal(typeof initial.decidedAtMs, "number");
  });
});

test("output device selection round-trips and rejects malformed endpoints", async () => {
  await withStore(async (path, store) => {
    assert.equal((await store.read()).outputDevice, null);

    const pinned = await store.update(0, { action: "setOutputDevice", outputDevice: "waveout:3" });
    assert.equal(pinned.outputDevice, "waveout:3");
    assert.equal(pinned.consent, "undecided");

    const reopened = await new PlayerPreferenceStore(path).read();
    assert.equal(reopened.outputDevice, "waveout:3");

    // Clearing back to the Windows default is an explicit selection too.
    const cleared = await store.update(reopened.revision, { action: "setOutputDevice", outputDevice: null });
    assert.equal(cleared.outputDevice, null);

    // Only the frozen `waveout:N` endpoint shape is ever stored; anything else
    // fails closed so a device name/path can never reach the gateway.
    for (const outputDevice of ["Speakers", "C:\\devices\\speakers", "waveout:"]) {
      await assert.rejects(
        store.update(cleared.revision, { action: "setOutputDevice", outputDevice } as never),
        /invalid_player_preference_update/u,
      );
    }
  });
});

test("input device selection accepts wavein, wasapi and null and rejects malformed endpoints", async () => {
  await withStore(async (path, store) => {
    assert.equal((await store.read()).inputDevice, null);

    const wavein = await store.update(0, { action: "setInputDevice", inputDevice: "wavein:0" });
    assert.equal(wavein.inputDevice, "wavein:0");
    assert.equal(wavein.consent, "undecided");
    assert.equal(wavein.micConsent, "undecided");
    assert.equal(wavein.micDecidedAtMs, null);

    const wasapiId = "wasapi:{0.0.0.00000000}.{microphone-device_1}";
    const wasapi = await store.update(wavein.revision, { action: "setInputDevice", inputDevice: wasapiId });
    assert.equal(wasapi.inputDevice, wasapiId);
    assert.equal((await new PlayerPreferenceStore(path).read()).inputDevice, wasapiId);

    const cleared = await store.update(wasapi.revision, { action: "setInputDevice", inputDevice: null });
    assert.equal(cleared.inputDevice, null);

    for (const inputDevice of [
      "default",
      "wavein:",
      "wavein:12345",
      "wavein:abcd",
      "wasapi:",
      `wasapi:${"a".repeat(129)}`,
      "wasapi:has space",
      "WASAPI:device",
      "",
      42,
    ]) {
      await assert.rejects(
        store.update(cleared.revision, { action: "setInputDevice", inputDevice } as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(inputDevice)} to be refused`,
      );
    }
    assert.equal((await store.read()).inputDevice, null, "a refused write leaves the record untouched");
  });
});

test("mic consent is independent from cloud TTS consent and updates under the shared revision CAS", async () => {
  await withStore(async (path, store) => {
    const cloudAccepted = await store.update(0, {
      action: "accept",
      disclosureVersion: VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
    });
    assert.equal(cloudAccepted.consent, "accepted");
    assert.equal(cloudAccepted.micConsent, "undecided", "cloud TTS acceptance never implies mic acceptance");
    assert.equal(cloudAccepted.micDisclosureVersion, null);
    assert.equal(cloudAccepted.micDecidedAtMs, null);

    await assert.rejects(
      store.update(0, { action: "acceptMicConsent", disclosureVersion: VOICE_MIC_DISCLOSURE_VERSION }),
      PlayerPreferenceRevisionConflict,
    );
    const micAccepted = await store.update(cloudAccepted.revision, {
      action: "acceptMicConsent",
      disclosureVersion: VOICE_MIC_DISCLOSURE_VERSION,
    });
    assert.equal(micAccepted.micConsent, "accepted");
    assert.equal(micAccepted.micDisclosureVersion, VOICE_MIC_DISCLOSURE_VERSION);
    assert.equal(typeof micAccepted.micDecidedAtMs, "number");
    assert.equal(micAccepted.consent, "accepted", "mic acceptance does not rewrite cloud TTS consent");
    assert.equal((await new PlayerPreferenceStore(path).read()).micConsent, "accepted");

    const cloudRevoked = await store.update(micAccepted.revision, { action: "revoke" });
    assert.equal(cloudRevoked.consent, "revoked");
    assert.equal(cloudRevoked.micConsent, "accepted", "revoking cloud TTS preserves mic consent");

    const micRevoked = await store.update(cloudRevoked.revision, { action: "revokeMicConsent" });
    assert.equal(micRevoked.micConsent, "revoked");
    assert.equal(micRevoked.micDisclosureVersion, VOICE_MIC_DISCLOSURE_VERSION);
    assert.ok(micRevoked.micDecidedAtMs! >= micAccepted.micDecidedAtMs!);
    assert.equal(micRevoked.consent, "revoked", "mic revocation does not rewrite cloud TTS consent");

    const fresh = new PlayerPreferenceStore(join(path, "..", "fresh.json"));
    const freshAccepted = await fresh.update(0, {
      action: "acceptMicConsent",
      disclosureVersion: VOICE_MIC_DISCLOSURE_VERSION,
    });
    assert.equal(freshAccepted.micConsent, "accepted");
    assert.equal(freshAccepted.consent, "undecided", "mic acceptance never implies cloud TTS acceptance");

    const freshRevoked = await new PlayerPreferenceStore(join(path, "..", "revoked.json")).update(0, {
      action: "revokeMicConsent",
    });
    assert.equal(freshRevoked.micConsent, "revoked");
    assert.equal(freshRevoked.micDisclosureVersion, null);
    assert.equal(typeof freshRevoked.micDecidedAtMs, "number");

    for (const update of [
      { action: "acceptMicConsent" },
      { action: "acceptMicConsent", disclosureVersion: VOICE_CLOUD_TTS_DISCLOSURE_VERSION },
      { action: "acceptMicConsent", disclosureVersion: VOICE_MIC_DISCLOSURE_VERSION, extra: true },
      { action: "revokeMicConsent", extra: true },
    ]) {
      await assert.rejects(
        store.update(micRevoked.revision, update as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(update)} to be refused`,
      );
    }
    assert.equal((await store.read()).micConsent, "revoked");
  });
});

test("a legacy preference without the four new fields loads with documented defaults and preserves existing fields", async () => {
  await withStore(async (path, store) => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        revision: 4,
        locale: "en-US",
        disclosureVersion: VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
        consent: "accepted",
        decidedAtMs: 1_700_000_000_123,
        outputDevice: "waveout:3",
        persona: "soft_maid",
        paced: true,
        gamePromptAddition: "收完土豆再去矿洞。",
        appearance: "dark",
        brandIconVariant: "dots",
        uiLocale: "zh-CN",
        localEmbeddingEnabled: false,
        memoryCollectionConsent: "revoked",
        memoryCollectionDecidedAtMs: 1_700_000_000_456,
        autoCurateMemories: true,
        samplingTemperature: 0.25,
      }),
    );

    const loaded = await store.read();
    assert.equal(loaded.inputDevice, null);
    assert.equal(loaded.micDisclosureVersion, null);
    assert.equal(loaded.micConsent, "undecided");
    assert.equal(loaded.micDecidedAtMs, null);
    assert.equal(loaded.outputDevice, "waveout:3");
    assert.equal(loaded.consent, "accepted");
    assert.equal(loaded.persona, "soft_maid");
    assert.equal(loaded.brandIconVariant, "dots");
    assert.equal(loaded.paced, true);
    assert.equal(loaded.gamePromptAddition, "收完土豆再去矿洞。");
    assert.equal(loaded.appearance, "dark");
    assert.equal(loaded.uiLocale, "zh-CN");
    assert.equal(loaded.localEmbeddingEnabled, false);
    assert.equal(loaded.memoryCollectionConsent, "revoked");
    assert.equal(loaded.memoryCollectionDecidedAtMs, 1_700_000_000_456);
    assert.equal(loaded.autoCurateMemories, true);
    assert.equal(loaded.samplingTemperature, 0.25);

    const written = await store.update(loaded.revision, {
      action: "setInputDevice",
      inputDevice: "wavein:2",
    });
    assert.equal(written.revision, 5);
    assert.equal(written.inputDevice, "wavein:2");
    assert.equal(written.outputDevice, "waveout:3");
  });
});

test("malformed or inconsistent new preference fields are refused when present", async () => {
  await withStore(async (path, store) => {
    await store.update(0, { action: "setLocale", locale: "en-US" });
    const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    for (const overrides of [
      { inputDevice: "default" },
      { inputDevice: "wavein:12345" },
      { inputDevice: 7 },
      { micDisclosureVersion: "other-mic-v1" },
      { micConsent: "maybe" },
      { micConsent: "accepted", micDisclosureVersion: null, micDecidedAtMs: 1 },
      { micConsent: "accepted", micDisclosureVersion: VOICE_MIC_DISCLOSURE_VERSION, micDecidedAtMs: null },
      { micConsent: "undecided", micDecidedAtMs: 1 },
      { micConsent: "undecided", micDisclosureVersion: VOICE_MIC_DISCLOSURE_VERSION },
      { micConsent: "revoked", micDecidedAtMs: null },
    ]) {
      await writeFile(path, JSON.stringify({ ...stored, ...overrides }));
      await assert.rejects(store.read(), /invalid_player_preference_store/u, JSON.stringify(overrides));
    }
    await writeFile(path, JSON.stringify(stored));
    assert.equal((await store.read()).locale, "en-US");
  });
});

test("unapproved disclosure versions, unknown fields and malformed locales are rejected", async () => {
  await withStore(async (_path, store) => {
    await assert.rejects(
      store.update(0, { action: "accept", disclosureVersion: "other-version" } as never),
      /invalid_player_preference_update/u,
    );
    await assert.rejects(store.update(-1, { action: "revoke" } as never), /invalid_player_preference_update/u);
    // The shape is what is bounded here, not the language: `ja-JP` is the player's own
    // choice and saves (see the locale test below), while a string that is not a tag at
    // all is refused.
    await assert.rejects(
      store.update(0, { action: "setLocale", locale: "not a locale" } as never),
      /invalid_player_preference_update/u,
    );
    await assert.rejects(
      store.update(0, { action: "setLocale", locale: null } as never),
      /invalid_player_preference_update/u,
    );
    await assert.rejects(store.update(0, { action: "setLocale" } as never), /invalid_player_preference_update/u);
    await assert.rejects(store.update(0, {} as never), /invalid_player_preference_update/u);
    await assert.rejects(
      store.update(0, { action: "setOutputDeviceX", outputDevice: null } as never),
      /invalid_player_preference_update/u,
    );
  });
});

test("persona selection round-trips and rejects ids outside the bounded shape", async () => {
  await withStore(async (path, store) => {
    assert.equal((await store.read()).persona, null);

    const chosen = await store.update(0, { action: "setPersona", persona: "soft_maid" });
    assert.equal(chosen.persona, "soft_maid");
    // Picking a persona is not a consent decision: the voice field group moves
    // independently of consent/device and the record's one revision advances.
    assert.equal(chosen.consent, "undecided");
    assert.equal(chosen.outputDevice, null);
    assert.equal(chosen.revision, 1);

    const reopened = await new PlayerPreferenceStore(path).read();
    assert.equal(reopened.persona, "soft_maid");

    // Clearing back to no persona is an explicit selection too (the gateway
    // variable must be left UNSET, never an empty string).
    const cleared = await store.update(reopened.revision, { action: "setPersona", persona: null });
    assert.equal(cleared.persona, null);
    assert.equal(cleared.revision, 2);

    // Only the frozen lowercase-snake id shape is ever stored; a display name,
    // an uppercase id, or free text fails closed so nothing but a real persona
    // id can reach the gateway.
    for (const persona of ["SoftMaid", "", "soft maid", "soft-maid", "soft_maid!", "a".repeat(33)]) {
      await assert.rejects(
        store.update(cleared.revision, { action: "setPersona", persona } as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(persona)} to be refused`,
      );
    }
  });
});

test("persona writes use the SAME revision CAS and cannot clobber the other groups", async () => {
  await withStore(async (path, store) => {
    const language = await store.update(0, { action: "setLocale", locale: "en-US" });
    const device = await store.update(language.revision, { action: "setOutputDevice", outputDevice: "waveout:3" });

    // A stale revision from before the other groups wrote is refused.
    await assert.rejects(
      store.update(0, { action: "setPersona", persona: "gentle_maid" }),
      PlayerPreferenceRevisionConflict,
    );
    assert.equal((await store.read()).revision, device.revision);
    assert.equal((await store.read()).persona, null);

    const persona = await store.update(device.revision, { action: "setPersona", persona: "gentle_maid" });
    assert.equal(persona.revision, 3);
    assert.equal(persona.locale, "en-US");
    assert.equal(persona.outputDevice, "waveout:3");
    assert.equal(persona.persona, "gentle_maid");

    const reopened = await new PlayerPreferenceStore(path).read();
    assert.deepEqual(reopened, persona);
  });
});

test("unapproved personas, unknown keys and extra fields are refused", async () => {
  await withStore(async (_path, store) => {
    await assert.rejects(store.update(0, { action: "setPersona" } as never), /invalid_player_preference_update/u);
    await assert.rejects(
      store.update(0, { action: "setPersona", persona: 7 } as never),
      /invalid_player_preference_update/u,
    );
    await assert.rejects(
      store.update(0, { action: "setPersona", persona: null, extra: true } as never),
      /invalid_player_preference_update/u,
    );
    await assert.rejects(
      store.update(0, { action: "setPersonaX", persona: null } as never),
      /invalid_player_preference_update/u,
    );
  });
});

test("the persisted record requires the exact schema and rejects malformed files without overwriting them", async () => {
  await withStore(async (path, store) => {
    await mkdir(join(path, ".."), { recursive: true });
    const valid = {
      schemaVersion: 1,
      revision: 0,
      locale: null,
      disclosureVersion: null,
      consent: "undecided",
      decidedAtMs: null,
      outputDevice: null,
      persona: null,
      paced: false,
    };

    // An unknown key, a malformed locale, a missing persona and an unapproved
    // disclosure all fail: a record without the exact key set (e.g. written
    // before `persona` existed) is refused rather than half-read.
    await writeFile(path, JSON.stringify({ ...valid, extra: true }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
    await writeFile(path, JSON.stringify({ ...valid, locale: "not a locale" }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
    await writeFile(path, JSON.stringify({ ...valid, persona: undefined }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
    await writeFile(path, JSON.stringify({ ...valid, disclosureVersion: "not-approved" }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
    // A consent state and its evidence may never disagree.
    await writeFile(path, JSON.stringify({ ...valid, consent: "accepted" }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
    await writeFile(path, JSON.stringify({ ...valid, consent: "revoked", decidedAtMs: null }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
    await writeFile(path, JSON.stringify({ ...valid, decision: 1 }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);

    // A corrupt file is never overwritten with defaults, and an update refuses
    // rather than repairing it.
    await writeFile(path, '{"schemaVersion":1,"revision":0,"locale":"zh-CN" , garbage');
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
    assert.match(await readFile(path, "utf8"), /garbage/u);
    await assert.rejects(store.update(0, { action: "setLocale", locale: "en-US" }), /invalid_player_preference_store/u);
  });
});

test("the runtime-facing reader resolves the player's choice from the one root path", async () => {
  // The runtime never carries a preference of its own: it asks this reader, and
  // only a configured record overrides the default.
  const root = await canonicalTestRoot("player-preference-root-");
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  assert.equal(playerPreferencePath(root).endsWith(join("settings", "player-preference.json")), true);
  // Never configured: no stored value, and the effective locale is the default.
  assert.equal(await readStoredCompanionLocale(root), undefined);
  assert.equal(await resolveCompanionLocale(root), "zh-CN");

  const store = new PlayerPreferenceStore(playerPreferencePath(root));
  await store.update(0, { action: "setLocale", locale: "en-US" });
  assert.equal(await readStoredCompanionLocale(root), "en-US");
  assert.equal(await resolveCompanionLocale(root), "en-US");
  // A voice-only write on the same record does not disturb the language.
  const current = await store.read();
  await store.update(current.revision, { action: "setOutputDevice", outputDevice: "waveout:1" });
  assert.equal(await resolveCompanionLocale(root), "en-US");

  // A corrupt record is not a "no preference": the runtime must refuse rather
  // than speak a language the player did not choose. The tag itself is malformed here
  // (a valid tag outside the two the panel suggests is legal, so it must not be what
  // this refuses).
  await writeFile(playerPreferencePath(root), '{"schemaVersion":1,"revision":0,"locale":"not a locale"}');
  await assert.rejects(readStoredCompanionLocale(root), /invalid_player_preference_store/u);
  await rm(root, { recursive: true, force: true });
});

test("an admitted surface locale wins, and its absence falls back to the player's choice", async () => {
  // ONE ANSWER TO "WHICH LANGUAGE". `paired-verify-24` ran a Game session whose desktop presentation was never admitted:
  // the prompt asked `presentation?.profile.locale` directly and got nothing, so `{{user}}` rendered as `User` and the
  // Game input header arrived in English, while the same runtime's Magic Context config went through the fallback and
  // wrote `language: zh`. Both consumers now resolve through this one function, and this is the rule they share.
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "player-preference-admitted-"));
  await mkdir(root, { recursive: true });
  const store = new PlayerPreferenceStore(playerPreferencePath(root));

  // No preference and no presentation: the shipped default, not an empty prompt.
  assert.equal(await resolveCompanionLocale(root, undefined), "zh-CN");
  // The player's stored choice is the fallback when no surface named one.
  await store.update(0, { action: "setLocale", locale: "en-US" });
  assert.equal(await resolveCompanionLocale(root, undefined), "en-US");
  // An admitted presentation locale is the run's own fact and outranks the stored preference.
  assert.equal(await resolveCompanionLocale(root, "ja-JP"), "ja-JP");
  await rm(root, { recursive: true, force: true });
});

test("the companion language is the player's own bounded tag, not a closed pair", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "player-preference-locale-"));
  await mkdir(root, { recursive: true });
  const store = new PlayerPreferenceStore(playerPreferencePath(root));

  // A language the panel does not suggest is still the player's choice: it saves,
  // reads back, and resolves exactly.
  await store.update(0, { action: "setLocale", locale: "ja-JP" });
  assert.equal(await readStoredCompanionLocale(root), "ja-JP");
  const changed = await store.update(1, { action: "setLocale", locale: "pt-BR" });
  assert.equal(changed.locale, "pt-BR");
  assert.equal(await resolveCompanionLocale(root), "pt-BR");

  // Bounded, not closed: the guards reject shapes that are not language tags at all.
  for (const invalid of ["", "x", "!!!", "ja_JP", "ja-JP-x-private-extra-tag", "a".repeat(70)]) {
    await assert.rejects(
      store.update(2, { action: "setLocale", locale: invalid }),
      /invalid_player_preference_update/u,
      `expected ${JSON.stringify(invalid)} to be refused`,
    );
  }

  // A malformed record on disk is still refused, and still leaves the write path closed.
  await writeFile(
    playerPreferencePath(root),
    JSON.stringify({
      schemaVersion: 1,
      revision: 0,
      locale: "!!",
      disclosureVersion: null,
      consent: "undecided",
      decidedAtMs: null,
      outputDevice: null,
      persona: null,
      paced: false,
    }),
  );
  await assert.rejects(readStoredCompanionLocale(root), /invalid_player_preference_store/u);
  await rm(root, { recursive: true, force: true });
});

test("the paced-delivery choice round-trips under the SAME revision and defaults to off", async () => {
  await withStore(async (path, store) => {
    // Never chosen: the delivery path reads "not paced", without a second store.
    assert.equal((await store.read()).paced, false);

    const paced = await store.update(0, { action: "setPaced", paced: true });
    assert.equal(paced.paced, true);
    assert.equal(paced.revision, 1);
    // Choosing pacing is not a consent decision and touches no other group.
    assert.equal(paced.consent, "undecided");
    assert.equal(paced.locale, null);

    const reopened = await new PlayerPreferenceStore(path).read();
    assert.equal(reopened.paced, true);

    // Turning it off is the same revision-checked write.
    const cleared = await store.update(reopened.revision, { action: "setPaced", paced: false });
    assert.equal(cleared.paced, false);
    assert.equal(cleared.revision, 2);
  });
});

test("a paced write cannot clobber the other groups and refuses a non-boolean", async () => {
  await withStore(async (_path, store) => {
    const language = await store.update(0, { action: "setLocale", locale: "en-US" });
    // A stale revision from before the language write is refused, so pacing is
    // one more mutation of the one record rather than a second counter.
    await assert.rejects(store.update(0, { action: "setPaced", paced: true }), PlayerPreferenceRevisionConflict);

    const paced = await store.update(language.revision, { action: "setPaced", paced: true });
    assert.equal(paced.locale, "en-US");

    for (const update of [
      { action: "setPaced" },
      { action: "setPaced", paced: "true" },
      { action: "setPaced", paced: 1 },
      { action: "setPaced", paced: true, extra: true },
    ]) {
      await assert.rejects(
        store.update(paced.revision, update as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(update)} to be refused`,
      );
    }
  });
});

test("the delivery path reads the player's paced choice from the one root path", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "player-preference-paced-"));
  await mkdir(root, { recursive: true });
  try {
    // The runtime-side reader answers the chosen value, not a preference of its own.
    assert.equal(await resolvePacedDelivery(root), false);
    const store = new PlayerPreferenceStore(playerPreferencePath(root));
    await store.update(0, { action: "setPaced", paced: true });
    assert.equal(await resolvePacedDelivery(root), true);

    // A corrupt record is not "unpaced": the delivery path must refuse rather
    // than present replies in a shape the player did not choose.
    await writeFile(playerPreferencePath(root), '{"schemaVersion":1,"revision":0,"paced":"yes"}');
    await assert.rejects(resolvePacedDelivery(root), /invalid_player_preference_store/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * The Game prompt addition is player-authored free text that the system prompt carries on
 * every turn of every session that follows, so it is the one field in this record whose abuse
 * is measured in tokens rather than in UI: an unbounded string in the Host floor's own context
 * is a settings control with more room than the floor itself.
 *
 * The bound is asserted against the imported authority rather than a literal here, because the
 * field, the wire and this record must refuse the same string at the same length - and 2000 is
 * the contract's number, not this test's.
 */
test("the Game prompt addition round-trips as the player's own text under the shared revision", async () => {
  await withStore(async (path, store) => {
    // Never written is the empty addition, which is a different fact from "no record":
    // the field shows what they wrote, and they have written nothing.
    assert.equal((await store.read()).gamePromptAddition, "");

    const written = await store.update(0, {
      action: "setGamePromptAddition",
      addition: "收完土豆再去矿洞。下雨天不用浇水。",
    });
    assert.equal(written.gamePromptAddition, "收完土豆再去矿洞。下雨天不用浇水。");
    assert.equal(written.revision, 1);
    // Writing the addition touches no other field group.
    assert.equal(written.locale, null);
    assert.equal(written.consent, "undecided");
    assert.equal(written.paced, false);

    // Durable: a fresh store over the same path answers the same text.
    assert.equal(
      (await new PlayerPreferenceStore(path).read()).gamePromptAddition,
      "收完土豆再去矿洞。下雨天不用浇水。",
    );
    // And it is the one root-path reader the runtime calls.
    const root = join(path, "..", "..");
    assert.equal(await resolveGamePromptAddition(root), "收完土豆再去矿洞。下雨天不用浇水。");

    // Clearing is the same revision-checked write, not a delete of the record:
    // an empty addition from a player who cleared the field is a value they chose.
    const cleared = await store.update(written.revision, { action: "setGamePromptAddition", addition: "" });
    assert.equal(cleared.gamePromptAddition, "");
    assert.equal(cleared.revision, 2);
    assert.equal(await resolveGamePromptAddition(root), "");
  });
});

test("the Game prompt addition is bounded by the contract's ceiling and refuses one character more", async () => {
  await withStore(async (_path, store) => {
    const atBound = "x".repeat(MAX_GAME_PROMPT_ADDITION_CHARS);
    const saved = await store.update(0, { action: "setGamePromptAddition", addition: atBound });
    assert.equal(saved.gamePromptAddition.length, MAX_GAME_PROMPT_ADDITION_CHARS);

    // One past the bound is refused, not truncated: a store that silently shortened the
    // player's text would save a document the author never wrote and the field can never
    // show them, and they would have no way to know which part was dropped.
    await assert.rejects(
      store.update(saved.revision, {
        action: "setGamePromptAddition",
        addition: "x".repeat(MAX_GAME_PROMPT_ADDITION_CHARS + 1),
      }),
      /invalid_player_preference_update/u,
    );
    assert.equal((await store.read()).gamePromptAddition.length, MAX_GAME_PROMPT_ADDITION_CHARS);

    // An over-bound record on disk is a protocol fault, not a value to keep serving.
    await writeFile(
      playerPreferencePath(join(_path, "..", "..")),
      JSON.stringify({
        schemaVersion: 1,
        revision: 3,
        locale: null,
        disclosureVersion: null,
        consent: "undecided",
        decidedAtMs: null,
        outputDevice: null,
        persona: null,
        paced: false,
        gamePromptAddition: "x".repeat(MAX_GAME_PROMPT_ADDITION_CHARS + 1),
        appearance: "system" as const,
      }),
    );
    await assert.rejects(resolveGamePromptAddition(join(_path, "..", "..")), /invalid_player_preference_store/u);

    // The bound is the CONTRACT's, so one constant change moves the store with it: the
    // field, the counter, the wire and this record cannot disagree about the same string.
    for (const update of [
      { action: "setGamePromptAddition" },
      { action: "setGamePromptAddition", addition: null },
      { action: "setGamePromptAddition", addition: 12 },
      { action: "setGamePromptAddition", addition: "ok", extra: true },
    ]) {
      await assert.rejects(
        store.update(saved.revision, update as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(update)} to be refused`,
      );
    }
  });
});

test("an addition write cannot clobber the other groups and a stale revision is refused", async () => {
  await withStore(async (_path, store) => {
    const language = await store.update(0, { action: "setLocale", locale: "en-US" });
    await assert.rejects(
      store.update(0, { action: "setGamePromptAddition", addition: "hello" }),
      PlayerPreferenceRevisionConflict,
    );
    const addition = await store.update(language.revision, { action: "setGamePromptAddition", addition: "hello" });
    assert.equal(addition.locale, "en-US");
    assert.equal(addition.gamePromptAddition, "hello");
  });
});

/**
 * The appearance is the one field group whose value is a CLOSED set: three names and nothing else.
 *
 * A free string here would reach the browser, become `data-theme` on `<html>`, and select no token
 * root at all - the page would keep whatever appearance it already had while the settings control
 * claimed the choice had been saved. So the store refuses a fourth value rather than storing it.
 */
test("the appearance round-trips as one of the three choices and refuses a fourth", async () => {
  await withStore(async (path, store) => {
    // Never chosen is `system` - following the OS - and not a missing value.
    assert.equal((await store.read()).appearance, "system");

    const written = await store.update(0, { action: "setAppearance", appearance: "light" });
    assert.equal(written.appearance, "light");
    assert.equal(written.revision, 1);
    // Choosing an appearance touches no other field group.
    assert.equal(written.locale, null);
    assert.equal(written.consent, "undecided");
    assert.equal(written.gamePromptAddition, "");

    // Durable: a fresh store over the same path answers the same choice.
    assert.equal((await new PlayerPreferenceStore(path).read()).appearance, "light");

    // `system` is a choice the player can return to, stored like the other two.
    const back = await store.update(written.revision, { action: "setAppearance", appearance: "system" });
    assert.equal(back.appearance, "system");

    for (const update of [
      { action: "setAppearance" },
      { action: "setAppearance", appearance: null },
      { action: "setAppearance", appearance: "sepia" },
      { action: "setAppearance", appearance: "Light" },
      { action: "setAppearance", appearance: "light", extra: true },
    ]) {
      await assert.rejects(
        store.update(back.revision, update as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(update)} to be refused`,
      );
    }
    assert.equal((await store.read()).appearance, "system", "a refused write leaves the record untouched");
  });
});

test("an appearance write cannot clobber the other groups and a stale revision is refused", async () => {
  await withStore(async (_path, store) => {
    const language = await store.update(0, { action: "setLocale", locale: "en-US" });
    await assert.rejects(
      store.update(0, { action: "setAppearance", appearance: "dark" }),
      PlayerPreferenceRevisionConflict,
    );
    const appearance = await store.update(language.revision, { action: "setAppearance", appearance: "dark" });
    assert.equal(appearance.locale, "en-US");
    assert.equal(appearance.appearance, "dark");
  });
});

test("the local embedding preference round-trips, defaults on, and refuses malformed updates", async () => {
  await withStore(async (path, store) => {
    assert.equal((await store.read()).localEmbeddingEnabled, true);

    const disabled = await store.update(0, { action: "setLocalEmbedding", enabled: false });
    assert.equal(disabled.localEmbeddingEnabled, false);
    assert.equal(disabled.revision, 1);
    assert.equal(disabled.locale, null);
    assert.equal(disabled.appearance, "system");
    assert.equal((await new PlayerPreferenceStore(path).read()).localEmbeddingEnabled, false);

    const enabled = await store.update(disabled.revision, { action: "setLocalEmbedding", enabled: true });
    assert.equal(enabled.localEmbeddingEnabled, true);

    for (const update of [
      { action: "setLocalEmbedding" },
      { action: "setLocalEmbedding", enabled: null },
      { action: "setLocalEmbedding", enabled: "true" },
      { action: "setLocalEmbedding", enabled: 1 },
      { action: "setLocalEmbedding", enabled: false, extra: true },
    ]) {
      await assert.rejects(
        store.update(enabled.revision, update as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(update)} to be refused`,
      );
    }
    assert.equal((await store.read()).localEmbeddingEnabled, true, "a refused write leaves the record untouched");

    await assert.rejects(
      store.update(0, { action: "setLocalEmbedding", enabled: false }),
      PlayerPreferenceRevisionConflict,
    );
  });
});

test("an existing preference file without localEmbeddingEnabled defaults it on, and a non-boolean value is refused", async () => {
  await withStore(async (path, store) => {
    await store.update(0, { action: "setLocale", locale: "en-US" });
    const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    delete stored.localEmbeddingEnabled;
    await writeFile(path, JSON.stringify(stored));
    assert.equal((await store.read()).localEmbeddingEnabled, true);
    await writeFile(path, JSON.stringify({ ...stored, localEmbeddingEnabled: "yes" }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
  });
});

/**
 * The interface language is one of the two catalogues, and nothing else.
 *
 * The record is where the choice becomes durable, so this is where the closed set has to hold: the
 * wire refuses a third language first, but a store that accepted one would be a durable fact no
 * catalogue can paint. `null` is the player who never chose, which is a different thing from a choice
 * the store could not read.
 */
test("the interface language round-trips as one of the two catalogues and refuses a third", async () => {
  await withStore(async (path, store) => {
    // Never chosen is null: the page then follows the browser's own language, exactly as before.
    assert.equal((await store.read()).uiLocale, null);

    const written = await store.update(0, { action: "setUiLocale", uiLocale: "en" });
    assert.equal(written.uiLocale, "en");
    assert.equal(written.revision, 1);
    // Choosing a language touches no other field group - least of all the companion's own language.
    assert.equal(written.locale, null);
    assert.equal(written.appearance, "system");

    // Durable: a fresh store over the same path answers the same choice.
    assert.equal((await new PlayerPreferenceStore(path).read()).uiLocale, "en");

    const chinese = await store.update(written.revision, { action: "setUiLocale", uiLocale: "zh-CN" });
    assert.equal(chinese.uiLocale, "zh-CN");

    for (const update of [
      { action: "setUiLocale" },
      { action: "setUiLocale", uiLocale: null },
      { action: "setUiLocale", uiLocale: "ja-JP" },
      { action: "setUiLocale", uiLocale: "zh" },
      { action: "setUiLocale", uiLocale: "EN" },
      { action: "setUiLocale", uiLocale: "en", extra: true },
    ]) {
      await assert.rejects(
        store.update(chinese.revision, update as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(update)} to be refused`,
      );
    }
    assert.equal((await store.read()).uiLocale, "zh-CN", "a refused write leaves the record untouched");
  });
});

/**
 * The sampler temperature: `null` is "follow the preset", a value inside the stated range is the player's own, and
 * anything else is refused BY NAME rather than clamped.
 *
 * The clamp is what this test exists to rule out: a store that quietly pulled `3` back to `2` would leave the field
 * showing a number the player never typed, and the request carrying it as though she had.
 */
test("the sampler temperature round-trips, defaults to the preset, and refuses an out-of-range value by name", async () => {
  await withStore(async (path, store) => {
    const untouched = await store.read();
    assert.equal(untouched.samplingTemperature, null, "never chosen means the bound preset decides");

    const pinned = await store.update(0, { action: "setSamplingTemperature", temperature: 0.35 });
    assert.equal(pinned.samplingTemperature, 0.35);
    // One field group: pinning a temperature touches no other preference.
    assert.equal(pinned.locale, null);
    assert.equal(pinned.paced, false);
    assert.equal((await new PlayerPreferenceStore(path).read()).samplingTemperature, 0.35);

    // The two ends of the stated range are values, not sentinels: 0 is greedy, and both bounds are accepted.
    const zero = await store.update(pinned.revision, { action: "setSamplingTemperature", temperature: 0 });
    assert.equal(zero.samplingTemperature, 0);
    const hottest = await store.update(zero.revision, {
      action: "setSamplingTemperature",
      temperature: SAMPLING_TEMPERATURE_MAX,
    });
    assert.equal(hottest.samplingTemperature, SAMPLING_TEMPERATURE_MAX);

    // Back to the preset: null is a real choice, not the absence of one.
    const cleared = await store.update(hottest.revision, { action: "setSamplingTemperature", temperature: null });
    assert.equal(cleared.samplingTemperature, null);

    for (const temperature of [-0.1, 2.1, Number.NaN, Number.POSITIVE_INFINITY, "0.5", true]) {
      await assert.rejects(
        store.update(cleared.revision, { action: "setSamplingTemperature", temperature } as never),
        { message: SAMPLING_TEMPERATURE_OUT_OF_RANGE },
        `expected ${String(temperature)} to be refused by name rather than clamped`,
      );
    }
    assert.equal((await store.read()).samplingTemperature, null, "a refused write leaves the record untouched");
  });
});

test("memoryCollectionConsent defaults accepted, persists revoke/accept with timestamp, and rejects invalid values", async () => {
  await withStore(async (path, store) => {
    const initial = await store.read();
    assert.equal(initial.memoryCollectionConsent, "accepted");
    assert.equal(initial.memoryCollectionDecidedAtMs, null);

    const revoked = await store.update(initial.revision, { action: "setMemoryCollectionConsent", consent: "revoked" });
    assert.equal(revoked.memoryCollectionConsent, "revoked");
    assert.equal(typeof revoked.memoryCollectionDecidedAtMs, "number");
    assert.equal((await new PlayerPreferenceStore(path).read()).memoryCollectionConsent, "revoked");

    const accepted = await store.update(revoked.revision, {
      action: "setMemoryCollectionConsent",
      consent: "accepted",
    });
    assert.equal(accepted.memoryCollectionConsent, "accepted");
    assert.equal(typeof accepted.memoryCollectionDecidedAtMs, "number");

    await assert.rejects(
      store.update(accepted.revision, { action: "setMemoryCollectionConsent", consent: "maybe" } as never),
      /invalid_player_preference_update/,
    );
  });
});

/**
 * The brand icon variant is the same kind of closed choice as the appearance:
 * three names, and the record is where that closedness has to hold durably.
 */
test("the brand icon variant round-trips as one of the three choices and refuses a fourth", async () => {
  await withStore(async (path, store) => {
    assert.equal((await store.read()).brandIconVariant, "core");

    const written = await store.update(0, { action: "setBrandIconVariant", brandIconVariant: "dots" });
    assert.equal(written.brandIconVariant, "dots");
    assert.equal(written.revision, 1);
    assert.equal(written.locale, null);
    assert.equal(written.appearance, "system");
    assert.equal((await new PlayerPreferenceStore(path).read()).brandIconVariant, "dots");

    const bars = await store.update(written.revision, { action: "setBrandIconVariant", brandIconVariant: "bars" });
    assert.equal(bars.brandIconVariant, "bars");
    const back = await store.update(bars.revision, { action: "setBrandIconVariant", brandIconVariant: "core" });
    assert.equal(back.brandIconVariant, "core");

    for (const update of [
      { action: "setBrandIconVariant" },
      { action: "setBrandIconVariant", brandIconVariant: null },
      { action: "setBrandIconVariant", brandIconVariant: "ring" },
      { action: "setBrandIconVariant", brandIconVariant: "DOTS" },
      { action: "setBrandIconVariant", brandIconVariant: "core", extra: true },
    ]) {
      await assert.rejects(
        store.update(back.revision, update as never),
        /invalid_player_preference_update/u,
        `expected ${JSON.stringify(update)} to be refused`,
      );
    }
    assert.equal((await store.read()).brandIconVariant, "core", "a refused write leaves the record untouched");
  });
});

test("a brand icon write cannot clobber the other groups and a stale revision is refused", async () => {
  await withStore(async (_path, store) => {
    const language = await store.update(0, { action: "setLocale", locale: "en-US" });
    await assert.rejects(
      store.update(0, { action: "setBrandIconVariant", brandIconVariant: "bars" }),
      PlayerPreferenceRevisionConflict,
    );
    const icon = await store.update(language.revision, { action: "setBrandIconVariant", brandIconVariant: "bars" });
    assert.equal(icon.locale, "en-US");
    assert.equal(icon.brandIconVariant, "bars");
  });
});

test("an existing preference file without brandIconVariant defaults it to core and rejects an unknown variant", async () => {
  await withStore(async (path, store) => {
    await store.update(0, { action: "setLocale", locale: "en-US" });
    const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    delete stored.brandIconVariant;
    await writeFile(path, JSON.stringify(stored));
    assert.equal((await store.read()).brandIconVariant, "core");
    await writeFile(path, JSON.stringify({ ...stored, brandIconVariant: "ring" }));
    await assert.rejects(store.read(), /invalid_player_preference_store/u);
  });
});

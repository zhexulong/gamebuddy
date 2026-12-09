import assert from "node:assert/strict";
import test from "node:test";
import {
  applyDocumentLocale,
  messages,
  persistLocale,
  recordLabel,
  resolveLocale,
} from "../src/i18n.ts";
import { turnFailureText } from "../src/components/turn-failure-text.ts";

test("resolveLocale prioritizes stored valid preference", () => {
  const storageEn = { getItem: (key) => (key === "gamebuddy.tavern.ui-locale" ? "en" : null) };
  const storageZh = { getItem: (key) => (key === "gamebuddy.tavern.ui-locale" ? "zh-CN" : null) };
  const navZh = { languages: ["zh-CN", "en"], language: "zh-CN" };

  assert.equal(resolveLocale(storageEn, navZh), "en");
  assert.equal(resolveLocale(storageZh, { languages: ["en-US"], language: "en-US" }), "zh-CN");
});

test("resolveLocale ignores invalid stored preference and falls back to navigator", () => {
  const invalidStorage = { getItem: () => "fr-FR" };
  const navZh = { languages: ["zh-Hans", "en"], language: "zh-Hans" };
  const navEn = { languages: ["en-US", "en"], language: "en-US" };

  assert.equal(resolveLocale(invalidStorage, navZh), "zh-CN");
  assert.equal(resolveLocale(invalidStorage, navEn), "en");
});

test("resolveLocale maps zh, zh-Hans, zh-CN to zh-CN, and others to en", () => {
  assert.equal(resolveLocale(null, { languages: ["zh"], language: "zh" }), "zh-CN");
  assert.equal(resolveLocale(null, { languages: ["zh-Hans-CN"], language: "zh-Hans-CN" }), "zh-CN");
  assert.equal(resolveLocale(null, { languages: ["ja-JP", "en-US"], language: "ja-JP" }), "en");
  assert.equal(resolveLocale(null, { languages: [], language: "" }), "en");
  assert.equal(resolveLocale(null, null), "en");
});

test("applyDocumentLocale sets documentElement.lang without storing", () => {
  const fakeDoc = { documentElement: { lang: "" } };
  applyDocumentLocale("zh-CN", fakeDoc);
  assert.equal(fakeDoc.documentElement.lang, "zh-CN");

  applyDocumentLocale("en", fakeDoc);
  assert.equal(fakeDoc.documentElement.lang, "en");
});

test("persistLocale writes exact storage key", () => {
  const items = {};
  const fakeStorage = { setItem: (key, val) => { items[key] = val; } };
  persistLocale("zh-CN", fakeStorage);
  assert.equal(items["gamebuddy.tavern.ui-locale"], "zh-CN");

  persistLocale("en", fakeStorage);
  assert.equal(items["gamebuddy.tavern.ui-locale"], "en");
});

test("messages returns complete dictionary with identical keys for en and zh-CN", () => {
  const enMessages = messages("en");
  const zhMessages = messages("zh-CN");

  const enKeys = Object.keys(enMessages).sort();
  const zhKeys = Object.keys(zhMessages).sort();

  assert.deepEqual(enKeys, zhKeys);
  for (const key of enKeys) {
    assert.ok(typeof enMessages[key] === "string" && enMessages[key].length > 0, `en.${key} is empty`);
    assert.ok(typeof zhMessages[key] === "string" && zhMessages[key].length > 0, `zh.${key} is empty`);
  }
});

/**
 * A record's name ends in whatever script it ends in, and a label resumes in its own.
 *
 * The settings label read `Operator gateway (developer only) · deepseek-v4.1-flash思考强度`:
 * the Chinese template resumes in Chinese and a Latin tail carries no separator of its own, so
 * the two scripts ran together as one word. The same label is also the English one, whose own
 * text already supplies a space, and it is used for a Chinese record (`聊天`) as well - so the
 * separator belongs to the substitution and all four shapes are pinned here.
 */
test("the thinking-level label separates a Latin tail and leaves a Chinese record untouched", () => {
  const latin = "Operator gateway (developer only) · deepseek-v4.1-flash";
  const zh = messages("zh-CN");
  const en = messages("en");

  assert.equal(recordLabel(zh.thinkingLevelOf, latin), `${latin} 思考强度`);
  assert.equal(recordLabel(en.thinkingLevelOf, latin), `${latin} thinking level`);
  // A Chinese record takes no space: `聊天` already ends where the Chinese label resumes.
  assert.equal(recordLabel(zh.thinkingLevelOf, "聊天"), "聊天思考强度");
  assert.equal(recordLabel(en.thinkingLevelOf, "聊天"), "聊天 thinking level");

  // Exactly one space at the join in every shape - never two, never none beside Latin text.
  for (const [template, record] of [
    [zh.thinkingLevelOf, latin],
    [en.thinkingLevelOf, latin],
    [zh.thinkingLevelOf, "聊天"],
    [en.thinkingLevelOf, "聊天"],
  ]) {
    assert.doesNotMatch(recordLabel(template, record), /\s{2,}/u, `${record} joins with a doubled space`);
  }
  assert.ok(recordLabel(zh.thinkingLevelOf, latin).endsWith(" 思考强度"));
});

test("the zero-message anchor keeps its companion placeholder in both locales", () => {
  // The component substitutes `{{name}}` itself, so a translation that dropped
  // the placeholder would render a line about nobody while looking translated.
  for (const locale of ["en", "zh-CN"]) {
    assert.ok(
      messages(locale).emptyChatOpening.includes("{{name}}"),
      `${locale}.emptyChatOpening lost its {{name}} placeholder`,
    );
  }
});

/**
 * The rewind's confirmation, in the owner's words.
 *
 * The premise changed with the owner's ruling of 2026-10-20 (a rewind KEEPS the message it names and
 * drops what follows, the way Pi and SillyTavern both do), and the force is kept exactly: the point the
 * conversation is cut back to, the fact that this row SURVIVES, and the removal after it are named in
 * the catalogue the players read it in; the English catalogue is held to the same force - the prompt
 * names the point, what it keeps and what it removes, and the two answers are the rewind and the way
 * out - rather than to a translation of the Chinese sentence.
 */
test("the rewind's confirmation says what it keeps and what it removes, in both catalogues", () => {
  const zh = messages("zh-CN");
  assert.equal(zh.rewindHere, "回退到此处");
  assert.equal(zh.rewindConfirmPrompt, "确认回退到此处（保留本条，删除其后全部消息）");
  assert.equal(zh.rewindConfirmYes, "回退到此处");
  assert.equal(zh.rewindConfirmNo, "取消");

  const en = messages("en");
  assert.equal(en.rewindHere, "Rewind to here");
  assert.equal(en.rewindConfirmPrompt, "Confirm rewind to here (keeps this message, deletes everything after it)");
  assert.equal(en.rewindConfirmYes, "Rewind to here");
  assert.equal(en.rewindConfirmNo, "Cancel");

  for (const locale of ["en", "zh-CN"]) {
    const labels = messages(locale);
    // The control's own name already states what the cut keeps and what it removes, and the count it
    // would make; the confirm may not be a second, vaguer sentence about the same press.
    assert.match(
      labels.rewindHereName,
      /keeps this message and removes everything after it|保留这条消息，删除其后的全部内容/u,
    );
    assert.match(labels.rewindHereName, /\{\{count\}\}/u);
    assert.notEqual(labels.rewindConfirmYes, labels.rewindConfirmNo);
  }
});

/**
 * One confirmation vocabulary: `[verb] / 取消`.
 *
 * The owner's ruling (2026-10-20) is that the affirmative names what the press DOES, and the way
 * out is always the same word - so a row's two answers never become a pair of state names the
 * player has to decode. The verb stays specific (`Delete`, `Move to trash`, `Rewind to here`) and
 * may not collapse into the negative's word either, which is why both halves are pinned.
 */
test("every destructive confirmation answers with [verb] / 取消 in both catalogues", () => {
  const pairs = [
    ["rewindConfirmYes", "rewindConfirmNo"],
    ["deleteConfirmYes", "deleteConfirmNo"],
    ["chatRetentionArchiveConfirmYes", "chatRetentionConfirmNo"],
    ["chatRetentionTrashConfirmYes", "chatRetentionConfirmNo"],
  ];
  for (const locale of ["en", "zh-CN"]) {
    const labels = messages(locale);
    const out = locale === "en" ? "Cancel" : "取消";
    for (const [yes, no] of pairs) {
      assert.equal(labels[no], out, `${locale}.${no} is not the one way out`);
      assert.notEqual(labels[yes], labels[no], `${locale}.${yes} collapsed into the negative's word`);
    }
  }
});

/**
 * The first hour's two lies about a connection (OOBE review 1.2 and 2.1).
 *
 * 1.2: the settings banner told a player with no connection that "the assistant keeps using the
 * built-in default connection" - *keep going, something already works*. Nothing works there: the
 * catalogue's default is the operator environment entry, whose credential is the ambient
 * `CPA_OAI_API_KEY` and whose endpoint is a loopback port nothing in a shipped install listens on
 * (`host/src/tavern/provider-catalog.ts`), so the sentence promised a first message that could only
 * fail. The premise changed twice since. First the banner stopped promising that default; then, once
 * the Chat began deriving its own answer in `chat-model-route.ts`, it stopped making any claim about
 * delivery at all. The reason is in that module and measured on capture `shots-final43`: a root with
 * no saved connection still answers, through the Chat model profile the build ships, so "no
 * connection" is not "no model". The section now says what it configures and where the rest of the
 * work happens, and the delivery verdict lives on the one surface that reads it.
 *
 * 2.1: a wrong, revoked or unserved credential reached the chat surface as
 * "回复运行时暂不可用，请稍后再试。" - the product blaming itself and inviting a retry that fails
 * identically. The English catalogue had already moved to the honest sentence; the Chinese one had
 * drifted back to the generic line. The force pinned here is what a player needs from a credential
 * refusal: name the credential and the model, point at Settings, and say a retry changes nothing.
 */
test("the connection section asks for what the form can do, in both catalogues", () => {
  const en = messages("en").connectionSetupNotice;
  const zh = messages("zh-CN").connectionSetupNotice;

  // The control the form actually has. Its only submit is "Save connection"; activating is a
  // separate Host operation that refuses a record whose probe has not passed.
  assert.match(en, /save the connection here/u);
  assert.match(zh, /在这里保存连接/u);
  assert.match(en, /test it there/u);
  assert.match(zh, /在那里测试/u);
  // No claim about delivery: not the one this section got wrong, and not its Chinese phrasing.
  for (const [locale, notice] of [["en", en], ["zh-CN", zh]]) {
    assert.doesNotMatch(notice, /cannot reach a model|no model|none to fall back on/u, `${locale} claims a reply has no model`);
    assert.doesNotMatch(notice, /无法送达|没有模型|没有它可回退/u, `${locale} claims a reply has no model`);
    assert.doesNotMatch(notice, /keeps? using|继续使用/u, `${locale} still promises the default will answer`);
    // And not a control that is not on the screen: `保存并启用`/"save and enable" exists only inside
    // a saved row, which renders after `connections.length > 0` and is disabled until the probe passes.
    assert.doesNotMatch(notice, /save and enable|保存并启用/u, `${locale} asks for a control this state lacks`);
  }
});

/**
 * The one cabin sentence a player reads, held to what the product actually does.
 *
 * Measured before this change: `stardewCabinsMissing` said only "This world has no cabin
 * she can live in yet. Have Robin build one on your farm" - so the player was told the
 * world lacks a cabin, and was given a build order, when neither is what happened. A cabin
 * is placed for them: `ModEntry.OnSaveLoaded` runs `EnsureCompanionCabin()` as its first
 * post-load act (`integrations/stardew/ModEntry.cs:665`), and
 * `CompanionCabinProvisioning.EnsureCompanionCabin` builds one through the engine's own
 * path with `building.magical.Value = true` and `building.daysOfConstructionLeft.Value = 0`
 * (`integrations/stardew/CompanionCabinProvisioning.cs:250-258`) - instant, and free.
 *
 * That read never reaches `missing` with a session but no farm: the Host throws
 * `stardew_cabin_handoff_unavailable` unless the Player Host is awaiting attestation
 * (`host/src/games/stardew/stardew-production-lifecycle-coordinator.internal.ts:1816-1817`), and the panel
 * renders THAT as `stardewCabinsAwaitingSession`. So this state is always "the automatic
 * placement ran and did not succeed" - which is why the sentence reports a failed
 * placement rather than an empty world.
 *
 * The failure this catches: an interface that states only the costly path, at a moment when
 * the free one has already been attempted. What it may never do is send the player looking
 * for a world-creation option of their own: production staging writes
 * `WorldCreation { Enable: true, CreateOnce: true }` itself and the Mod drives
 * `TitleMenu.createdNewCharacter` directly (`integrations/stardew/WorldCreationBootstrap.cs:267`),
 * bypassing the new-game form and its Advanced menu entirely - and
 * `WorldCreationBootstrap.EstablishCompanionCabinLayout()` already sets
 * `Game1.startingCabins = 1` in code. A sentence pointing at that menu would be a false
 * instruction to a player who never sees it.
 */
test("the no-cabin sentence states the free placement, its failure, and the fallback", () => {
  const readings = {
    en: messages("en").stardewCabinsMissing,
    "zh-CN": messages("zh-CN").stardewCabinsMissing,
  };

  // 1. The free path the player currently has no way to know about.
  assert.match(readings.en, /normally placed on your farm for you at no cost/u);
  assert.match(readings["zh-CN"], /通常会在你载入农场时免费放好/u);

  // 2. What this state is really reporting: that placement did not happen.
  assert.match(readings.en, /did not happen/u);
  assert.match(readings["zh-CN"], /没能完成/u);

  // 3. The fallback, named as one.
  assert.match(readings.en, /Robin .* as a fallback/u);
  assert.match(readings["zh-CN"], /罗宾.*退路/u);

  for (const [locale, sentence] of Object.entries(readings)) {
    // No price. Whether a cabin can be placed at all depends on a free cabin pad
    // (`CompanionCabinProvisioning.SelectFreeCabinPad`, `:169-182`), and a quoted cost would
    // promise a route the player may not have.
    assert.doesNotMatch(sentence, /100 wood|two days|wood/u, `${locale} quotes a build cost`);
    assert.doesNotMatch(sentence, /木材|两天/u, `${locale} quotes a build cost`);
    // No world-creation option: the player never creates this world, and the Mod sets the
    // starting-cabin fact in code. This is the false instruction the sentence may not carry.
    assert.doesNotMatch(
      sentence,
      /advanced options|starting cabin|co-op|coop farm|new game|create a save/iu,
      `${locale} sends the player to a world-creation option they never see`,
    );
    assert.doesNotMatch(
      sentence,
      /高级选项|起步木屋|初始小屋|合作农场|新建存档/u,
      `${locale} sends the player to a world-creation option they never see`,
    );
    // And it is a sentence a player reads, not a second copy of the read-failure text.
    assert.notEqual(sentence, messages(locale).stardewCabinsUnavailable, `${locale} merged two states`);
    assert.notEqual(sentence, messages(locale).stardewCabinsAwaitingSession, `${locale} merged two states`);
  }
});

test("the failed-turn refusal names the credential, the model and Settings, in both catalogues", () => {
  const readings = {
    en: turnFailureText("runtime_unavailable", messages("en")),
    "zh-CN": turnFailureText("runtime_unavailable", messages("zh-CN")),
  };
  // The three fixes the settings side offers for this exact failure (`TavernConnectionProbeFailure`:
  // `unauthorized`, `not_found`, `unreachable`), named rather than left to the word "runtime".
  assert.match(readings.en, /API key/u);
  assert.match(readings["zh-CN"], /API Key/u);
  assert.match(readings.en, /model/u);
  assert.match(readings["zh-CN"], /模型/u);
  // Where to fix it: the panel's own name, in each catalogue.
  assert.match(readings.en, /Settings \(Connection and model\)/u);
  assert.match(readings["zh-CN"], /连接与模型/u);
  // And that a retry is not the way out, which is what the old sentence got wrong. The premise is
  // unchanged; the phrasing is the owner's "do not scold": the sentence says what a resend will meet
  // rather than telling the player off for trying.
  assert.match(readings.en, /fail the same way|turned down the same way/u);
  assert.match(readings["zh-CN"], /同样方式失败|同样的方式被拒绝/u);
  assert.doesNotMatch(readings.en, /not available right now/iu);
  assert.doesNotMatch(readings["zh-CN"], /暂不可用|稍后再试/u);

  // The category is this one member and no other: the four declared codes still say four things.
  const labels = messages("en");
  const sentences = [
    "interrupted",
    "no_visible_presentation",
    "runtime_unavailable",
    "storage_unavailable",
  ].map((code) => turnFailureText(code, labels));
  assert.equal(new Set(sentences).size, 4, "the four declared codes render four different sentences");
});

/**
 * Who provides a credential is two facts, not one (owner decision D).
 *
 * `cpa-oai` is this product's own local gateway: an operator runs it on this
 * machine and its key is that operator's environment variable. An arbitrary
 * player cannot self-serve one, so the sentence beside that entry must say the
 * operator provides it rather than invite a key that no form here can accept.
 * Every third-party entry is the opposite fact - the player's own account with
 * that provider - and keeps bring-your-own-key wording.
 *
 * Both halves are pinned, and pinned as *different sentences*: a single merged
 * sentence that mentioned both would let the operator's entry read as a place to
 * paste a key, which is exactly the lie this removes.
 */
test("the credential sentence names the operator for our gateway and the player for a third party", () => {
  for (const locale of ["en", "zh-CN"]) {
    const labels = messages(locale);
    const operator = labels.connectionCredentialOperatorProvided;
    const player = labels.connectionCredentialBringYourOwn;
    assert.notEqual(operator, player, `${locale} must not merge the two facts into one sentence`);
    assert.ok(operator.trim().length > 0 && player.trim().length > 0, `${locale} must state both`);
  }

  const en = messages("en");
  // The operator's entry: this machine's environment, and no key to type.
  assert.match(en.connectionCredentialOperatorProvided, /provided by the operator/iu);
  assert.match(en.connectionCredentialOperatorProvided, /environment variables/iu);
  assert.match(en.connectionCredentialOperatorProvided, /no key to enter/iu);
  assert.doesNotMatch(en.connectionCredentialOperatorProvided, /bring your own key/iu);
  // The third-party entry: the player's own account, and the product supplies none.
  assert.match(en.connectionCredentialBringYourOwn, /bring your own key/iu);
  assert.match(en.connectionCredentialBringYourOwn, /your own account/iu);
  assert.doesNotMatch(en.connectionCredentialBringYourOwn, /provided by the operator/iu);

  const zh = messages("zh-CN");
  assert.match(zh.connectionCredentialOperatorProvided, /运营方/u);
  assert.match(zh.connectionCredentialOperatorProvided, /环境变量/u);
  assert.doesNotMatch(zh.connectionCredentialOperatorProvided, /自备密钥/u);
  assert.match(zh.connectionCredentialBringYourOwn, /自备密钥/u);
  assert.match(zh.connectionCredentialBringYourOwn, /自己的账号/u);
  assert.doesNotMatch(zh.connectionCredentialBringYourOwn, /运营方/u);

  // The provider picker's own suffix says the same thing in one phrase, so the two
  // places a player reads it cannot drift apart.
  assert.match(en.connectionEnvironmentManaged, /provided by the operator/iu);
  assert.match(zh.connectionEnvironmentManaged, /运营方/u);
});

/**
 * The continuity binding copy is a product statement, not decoration.
 *
 * WHY. The competitor study split its players on exactly one question — "does a new game remember
 * us, or did she lose her memory?" — and this panel answered it with a placeholder, which vanishes
 * the moment the field is filled. The sentence must therefore state BOTH outcomes in both locales:
 * a bound game continues the memories and habits, an unbound one starts from a blank page, and
 * starting blank is not forgetting. Dropping either half is the misreading this copy exists to stop.
 */
test("continuity binding copy states both outcomes and denies a memory loss", () => {
  for (const locale of ["en", "zh-CN"]) {
    const labels = messages(locale);
    const copy = `${labels.gameCreateContinuityBinding} ${labels.gameCreateContinuityBindingHint} ${labels.gameCreateContinuityBindingExplain}`;
    // A bound game continues what they already shared.
    assert.match(copy, locale === "en" ? /memories and habits/iu : /记忆和习惯/u, locale);
    // An unbound game starts blank…
    assert.match(copy, locale === "en" ? /blank page|nothing remembered/iu : /从零|空白/u, locale);
    // …and that is not her forgetting the player.
    assert.match(copy, locale === "en" ? /not one who forgot/iu : /不是她忘了你/u, locale);
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  problemCodeFor,
  TavernProblemError,
  TavernProtocolError,
  createManagementPipelineApi,
  validateMemoryMutationCommand,
  validateMemoryRead,
  validateAppearancePreference,
  validateSamplerPreference,
  validateModelProfileUpdateCommand,
  validateModelProfiles,
  validateSetWorldInfoBindingCommand,
  validateSnapshot,
  validateStCardImportHistory,
  validateCompanionAvatar,
  validateCompanionWorldBook,
  validateCompanionWorldBookUpdateCommand,
  validateWorldInfoState,
  validateVoiceDevices,
  validateVoicePreference,
  validateVoicePreferenceConsentCommand,
} from "../src/management-pipeline-api.ts";
import { problemTextWithCode } from "../src/composed-problem-view.ts";
import { TavernBrowserValidatorsV1 } from "../../host/src/tavern/browser-contract/index.ts";
import { messages } from "../src/i18n.ts";

const HANDLE = "A".repeat(43);
const BAD_HANDLE = "B".repeat(43);

function worldInfo(overrides = {}) {
  return {
    state: "selected",
    revision: HANDLE,
    items: [{ handle: HANDLE, title: "Pelican Town", summary: "A safe summary", selected: true, pending: false }],
    ...overrides,
  };
}

function snapshot(worldInfoValue = worldInfo()) {
  return {
    apiVersion: 1,
    build: { browserContract: "tavern_browser_api/v1", profileId: "gamebuddy.tavern-management.chat-list-title" },
    csrfToken: HANDLE,
    browserSession: { expiresAtMs: 0 },
    operations: [
      {
        operationId: "world-info.bind",
        labelKey: "tavern.operation.world-info.bind",
        availability: "available",
        routeId: "world-info.bind",
      },
    ],
    navigation: [{ itemId: "chat", labelKey: "tavern.nav.chat", availability: "available" }],
    selection: { chatHandle: HANDLE, generation: 1, stateRevision: HANDLE },
    chat: {
      companion: { name: "Mira", handle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA" },
      title: null,
      transcript: [],
      draft: { revision: 0, present: false },
      turn: null,
      worldInfo: worldInfoValue,
    },
    memory: { readAvailable: false, mutationAvailable: false, projectionRevision: null },
    eventStream: null,
  };
}

function response(body) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function memoryRead(overrides = {}) {
  return {
    apiVersion: 1,
    projectionRevision: HANDLE,
    // Chapters are the continuity's narrative history, on the same panel and under the same revision. This one
    // carries BOTH facts the contract separates: the fold sealed it, and the player has since corrected it. The
    // lifecycle says the chapter exists; the provenance says whose words stand in it.
    chapters: [
      {
        handle: HANDLE,
        title: "First days",
        span: "2026-10-01\u21922026-10-03",
        content: "We put up the shutters; you hated the colour.",
        status: "sealed",
        editedByPlayer: true,
      },
    ],
    memories: [
      {
        handle: `${"C".repeat(42)}A`,
        title: "Semantic memory",
        content: "The farmer likes blueberries.",
        category: "semantic",
        status: "active",
        // Whose memory it is. The read contract carries it and the panel splits on
        // it, so the fixture must too - a fixture that predates a field the
        // validator requires is what turned this suite red.
        origin: "companion",
        pinned: false,
      },
    ],
    notes: [],
    ...overrides,
  };
}

test("management mutation observer receives only successful content-free operation outcomes", async () => {
  const observations = [];
  const api = createManagementPipelineApi(async (path) => {
    if (path.includes("/chat/title")) return response({ apiVersion: 1, title: null, managementRevision: 2 });
    throw new Error("unexpected_route");
  }, (observation) => observations.push(observation));
  await api.renameChatTitle({ apiVersion: 1, chatHandle: HANDLE, expectedManagementRevision: 1, title: "Renamed" }, HANDLE);
  assert.deepEqual(observations, [{ operationId: "chat.rename", outcome: "passed", projectionRevision: "2" }]);
  // The mounted-only selection generation is gone from the command: an old sender that still carries
  // it is refused by the client before any fetch, so the strip cannot be silently undone on one side.
  await assert.rejects(
    api.renameChatTitle(
      { apiVersion: 1, selectionGeneration: 1, chatHandle: HANDLE, expectedManagementRevision: 1, title: "Renamed" },
      HANDLE,
    ),
    TavernProtocolError,
  );
});

test("management Memory validators and client reject malformed, noncanonical, and non-strict mutations before fetch", async () => {
  let calls = 0;
  const api = createManagementPipelineApi(async () => {
    calls += 1;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  const valid = {
    apiVersion: 1,
    operation: "create",
    expectedProjectionRevision: HANDLE,
    content: "A durable memory",
  };
  await assert.rejects(
    api.mutateMemory({ ...valid, expectedProjectionRevision: "opaque-but-not-canonical=" }, HANDLE),
    TavernProtocolError,
  );
  await assert.rejects(api.mutateMemory({ ...valid, handle: HANDLE }, HANDLE), TavernProtocolError);
  await assert.rejects(api.mutateMemory({ ...valid, content: "cafe\u0301" }, HANDLE), TavernProtocolError);
  await assert.rejects(api.mutateMemory(valid, "not-a-canonical-csrf-token="), TavernProtocolError);
  assert.equal(calls, 0);
});

test("management Memory mutations accept every operation the contract declares, including the two chapter ones", () => {
  const chapter = `${"C".repeat(42)}A`;
  // Every alternative `MemoryMutationCommandV1Schema` declares, as the panel sends them. The two
  // chapter operations were missing from the mirror while the panel rendered 修改 / 移除 for them,
  // so a player's correction and removal were refused client-side before any fetch - controls that
  // could never work. `contract-mirror-keys-gate` holds the union rule; this is the executed half.
  const commands = [
    { apiVersion: 1, operation: "create", expectedProjectionRevision: HANDLE, content: "A durable memory" },
    { apiVersion: 1, operation: "update", expectedProjectionRevision: HANDLE, handle: chapter, content: "Corrected." },
    { apiVersion: 1, operation: "archive", expectedProjectionRevision: HANDLE, handle: chapter },
    {
      apiVersion: 1,
      operation: "update_chapter",
      expectedProjectionRevision: HANDLE,
      handle: chapter,
      content: "We spent the first weeks putting the farm in order.",
    },
    { apiVersion: 1, operation: "delete_chapter", expectedProjectionRevision: HANDLE, handle: chapter },
    { apiVersion: 1, operation: "pin", expectedProjectionRevision: HANDLE, handle: chapter },
    { apiVersion: 1, operation: "unpin", expectedProjectionRevision: HANDLE, handle: chapter },
  ];
  for (const command of commands) assert.deepEqual(validateMemoryMutationCommand(command), command);
  // The closed shapes still hold for the new operations: a chapter command is not a row command.
  const chapterCommand = commands[3];
  assert.throws(() => validateMemoryMutationCommand({ ...chapterCommand, content: "" }), TavernProtocolError);
  assert.throws(() => validateMemoryMutationCommand({ ...chapterCommand, extra: true }), TavernProtocolError);
  assert.throws(
    () => validateMemoryMutationCommand({ apiVersion: 1, operation: "delete_chapter", expectedProjectionRevision: HANDLE, handle: chapter, content: "x" }),
    TavernProtocolError,
  );
  // A lock command carries a handle and nothing else: a lock that also carried a body would be a command neither side declares.
  assert.throws(
    () => validateMemoryMutationCommand({ apiVersion: 1, operation: "pin", expectedProjectionRevision: HANDLE, handle: chapter, content: "x" }),
    TavernProtocolError,
  );
  assert.throws(
    () => validateMemoryMutationCommand({ apiVersion: 1, operation: "unpin", expectedProjectionRevision: HANDLE, handle: chapter, content: "x" }),
    TavernProtocolError,
  );
});

test("management Memory validators and client use exact read and CSRF-bound mutation routes", async () => {
  const read = memoryRead();
  assert.deepEqual(validateMemoryRead(read), read);
  // The chapter's two facts are two fields: a correction is provenance, never a lifecycle, so `edited` is not a
  // status the mirror accepts - accepting it is what let a corrected chapter stop reporting that it exists.
  const [chapter] = read.chapters;
  assert.throws(() => validateMemoryRead({ ...read, chapters: [{ ...chapter, status: "edited" }] }), TavernProtocolError);
  // ... and the provenance is its own required field, not something a client infers from the status.
  assert.throws(
    () => validateMemoryRead({ ...read, chapters: [{ ...chapter, editedByPlayer: "player" }] }),
    TavernProtocolError,
  );
  const command = { apiVersion: 1, operation: "update", expectedProjectionRevision: HANDLE, handle: `${"C".repeat(42)}A`, content: "Updated memory." };
  assert.deepEqual(validateMemoryMutationCommand(command), command);
  assert.throws(() => validateMemoryMutationCommand({ ...command, extra: true }), TavernProtocolError);
  assert.throws(() => validateMemoryMutationCommand({ ...command, content: "" }), TavernProtocolError);
  assert.throws(() => validateMemoryMutationCommand({ ...command, content: "x".repeat(4097) }), TavernProtocolError);
  assert.throws(() => validateMemoryMutationCommand({ ...command, content: "e\u0301" }), TavernProtocolError);

  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(read);
  });
  assert.deepEqual(await api.readMemory(), read);
  assert.deepEqual(await api.mutateMemory(command, HANDLE), read);
  assert.deepEqual(calls[0], { path: "/api/tavern/v1/memory", init: { method: "GET", credentials: "same-origin" } });
  assert.equal(calls[1].path, "/api/tavern/v1/memory");
  assert.equal(calls[1].init.method, "PUT");
  assert.deepEqual(calls[1].init.headers, { "Content-Type": "application/json", "x-csrf-token": HANDLE });
  assert.equal(calls[1].init.body, JSON.stringify(command));
});

test("the fork client sends ONE exact CSRF- and key-bound POST, and refuses a key the Host would refuse", async () => {
  // A fork MINTS a durable Chat, so the key is what makes a retry land on the branch it already made
  // rather than a second one. It is a header, and it is the whole of the client's idempotency, so the
  // request this client writes is asserted member by member: route, method, both headers, and the body
  // the published command schema declares - no `expectedOrder` (a prefix of an append-only transcript
  // still means the same thing after a turn lands behind it), and no durable identity of any kind.
  const messageHandle = `${"C".repeat(42)}A`;
  const forkedHandle = `${"D".repeat(42)}A`;
  const key = `${"A".repeat(21)}Q`;
  const entry = {
    handle: forkedHandle,
    title: null,
    status: "active",
    managementRevision: 1,
    isSelected: false,
    updatedAtMs: 1_760_000_000_000,
    preview: "Evening to you.",
  };
  const result = { apiVersion: 1, chat: entry };
  // The reply is the created row exactly as `chat.list` projects one, read through the published schema:
  // a mirror looser than the contract is what let a second shape of the same row exist.
  assert.deepEqual(TavernBrowserValidatorsV1.ForkChatResultV1Schema.Check(result), true);

  const observations = [];
  const calls = [];
  const api = createManagementPipelineApi(
    async (path, init) => {
      calls.push({ path, init });
      return response(result);
    },
    (observation) => observations.push(observation),
  );
  const command = { apiVersion: 1, selectionGeneration: 1, messageHandle };
  assert.deepEqual(
    TavernBrowserValidatorsV1.ForkChatCommandV1Schema.Check(command),
    true,
    "the command this client sends is the command the contract declares",
  );
  assert.deepEqual(await api.forkChat(command, { csrfToken: HANDLE, idempotencyKey: key }), result);
  assert.deepEqual(calls[0], {
    path: "/api/tavern/v1/chats/fork",
    init: {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "x-csrf-token": HANDLE, "idempotency-key": key },
      body: JSON.stringify(command),
    },
  });
  assert.deepEqual(observations, [{ operationId: "chat.fork", outcome: "passed", projectionRevision: forkedHandle }]);

  // The client refuses before the wire what the Host would refuse after it: a key that is not 22
  // canonical base64url characters, a CSRF token that is not an opaque handle, a command with an extra
  // field, and a command with no row to cut at. Nothing is sent for any of them.
  const before = calls.length;
  for (const badKey of [`${"A".repeat(21)}B`, "A".repeat(21), `${"A".repeat(22)}=`]) {
    await assert.rejects(
      api.forkChat(command, { csrfToken: HANDLE, idempotencyKey: badKey }),
      TavernProtocolError,
      `${badKey} is not a canonical idempotency key`,
    );
  }
  await assert.rejects(api.forkChat(command, { csrfToken: "not-a-token", idempotencyKey: key }), TavernProtocolError);
  await assert.rejects(
    api.forkChat({ ...command, expectedOrder: 2 }, { csrfToken: HANDLE, idempotencyKey: key }),
    TavernProtocolError,
    "a fork names no position",
  );
  await assert.rejects(
    api.forkChat({ apiVersion: 1, selectionGeneration: 1 }, { csrfToken: HANDLE, idempotencyKey: key }),
    TavernProtocolError,
  );
  assert.equal(calls.length, before, "a refused fork is never sent");

  // A reply the contract does not declare is protocol corruption rather than a created Chat: the
  // `opening` member belongs to `chat.create`, and `chat` is required.
  for (const malformed of [{ apiVersion: 1, chat: entry, opening: null }, { apiVersion: 1 }, { apiVersion: 1, chat: { ...entry, handle: "short" } }]) {
    const refusing = createManagementPipelineApi(async () => response(malformed));
    await assert.rejects(refusing.forkChat(command, { csrfToken: HANDLE, idempotencyKey: key }), TavernProtocolError);
  }
});

test("the companion world book's save sends the command the contract publishes, entry switch included", async () => {
  // The read the panel draws and the write it makes are the SAME entry shape: `enabled` is required on
  // both (`CompanionWorldBookEntryV1Schema`, which the update command reuses), because a switch with no
  // value to draw is a control the player cannot read. The browser re-spelled the entry by hand on the
  // way out and dropped the switch, so
  //  - the Host's own command validator refused every save of her own book (`invalid_request`), and
  //  - the mirror refused the reply the Host would have sent, had it got that far.
  // A hand-written second spelling of a contract shape is the defect family `efbff381` named in
  // `managed-world-info-binding`; this is the same list, in the outbound direction.
  const entry = { title: "Greenhouse", keys: ["greenhouse"], constant: false, enabled: false, content: "Hers." };
  const book = { apiVersion: 1, present: true, revision: 3, entries: [entry] };
  assert.deepEqual(validateCompanionWorldBook(book), book);
  // The four-key entry the world book journeys used to stub is not a reply the browser can read.
  assert.throws(
    () => validateCompanionWorldBook({ ...book, entries: [{ ...entry, enabled: undefined }] }),
    TavernProtocolError,
  );

  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(book);
  });
  const command = { apiVersion: 1, expectedRevision: 3, entries: [entry] };
  assert.deepEqual(await api.updateCompanionWorldBook(HANDLE, command, HANDLE), book);
  assert.equal(calls[0].path, `/api/tavern/v1/companions/${HANDLE}/worldbook`);
  assert.equal(calls[0].init.method, "PUT");
  assert.deepEqual(calls[0].init.headers, { "Content-Type": "application/json", "x-csrf-token": HANDLE });
  // The wire body IS the command the client just validated, so no field the contract requires can be
  // dropped between the validator and the request: read back through the published validator, the
  // body a journey's stub or the Host itself receives is still a legal command.
  const sent = JSON.parse(calls[0].init.body);
  assert.deepEqual(sent, command);
  assert.deepEqual(validateCompanionWorldBookUpdateCommand(sent), command);
});

test("the world-info entry the panel authors is an entry the published contract accepts", () => {
  // The library entry's own on/off switch is `enabled`, the mirror carries it as an OPTIONAL key
  // (absent means enabled, exactly as the library stores it) and the panel sends it on every create
  // and every edit. The published schema did not declare it, so both directions of that route were
  // refused by `strictObject`: the create/update command as an unexpected key, and the detail reply
  // of any item that holds a switched-off entry. A field on one side of a boundary and not the
  // other is not a wording difference - it is a control the player can press that can never save.
  const enabledEntry = { scope: "setting", publicTitle: "The square", summary: "Benches and a fountain.", enabled: true };
  const disabledEntry = { scope: "companion", publicTitle: "Her greenhouse", summary: "The glass is hers.", enabled: false };
  const createCommand = {
    apiVersion: 1,
    selectionGeneration: 1,
    expectedRevision: HANDLE,
    item: { publicTitle: "Pelican Town", summary: "A valley town.", entries: [enabledEntry] },
  };
  assert.equal(TavernBrowserValidatorsV1.WorldInfoCreateCommandV1Schema.Check(createCommand), true);
  // The reply side is the half that fails silently: the library projects the stored entry whole, so
  // a switched-off entry must survive the reply schema or the read of that item fails closed.
  assert.equal(
    TavernBrowserValidatorsV1.WorldInfoItemV1Schema.Check({
      revision: 3,
      publicTitle: "Mira's notebook",
      summary: "Things she wrote down.",
      entries: [disabledEntry],
    }),
    true,
  );
  // …and the schema is still strict about what nobody declares.
  assert.equal(
    TavernBrowserValidatorsV1.WorldInfoCreateCommandV1Schema.Check({
      ...createCommand,
      item: { ...createCommand.item, entries: [{ ...enabledEntry, switchedOff: true }] },
    }),
    false,
  );
});

test("management avatar upload is one base64 PUT on the roster companion's own route, and its reply is the digest", async () => {
  // The reply's digest is the value the runtime asset face publishes as that URL's ETag,
  // so the mirror accepts exactly that shape - a sha256 hex - and refuses anything else.
  const avatar = { apiVersion: 1, handle: HANDLE, digest: "a".repeat(64) };
  assert.deepEqual(validateCompanionAvatar(avatar), avatar);
  assert.throws(() => validateCompanionAvatar({ ...avatar, digest: "A".repeat(64) }), TavernProtocolError);
  assert.throws(() => validateCompanionAvatar({ ...avatar, digest: "a".repeat(63) }), TavernProtocolError);
  assert.throws(() => validateCompanionAvatar({ ...avatar, extra: true }), TavernProtocolError);
  assert.throws(() => validateCompanionAvatar({ apiVersion: 1, handle: BAD_HANDLE, digest: avatar.digest }), TavernProtocolError);

  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(avatar);
  });
  assert.deepEqual(await api.uploadCompanionAvatar(HANDLE, "AAAA", HANDLE), avatar);
  assert.equal(calls[0].path, `/api/tavern/v1/companions/${HANDLE}/avatar`);
  assert.equal(calls[0].init.method, "PUT");
  assert.deepEqual(calls[0].init.headers, { "Content-Type": "application/json", "x-csrf-token": HANDLE });
  assert.equal(calls[0].init.body, JSON.stringify({ apiVersion: 1, avatarBase64: "AAAA" }));
  // A non-canonical handle or an empty payload is refused before any request is made.
  await assert.rejects(api.uploadCompanionAvatar(BAD_HANDLE, "AAAA", HANDLE), TavernProtocolError);
  await assert.rejects(api.uploadCompanionAvatar(HANDLE, "", HANDLE), TavernProtocolError);
  assert.equal(calls.length, 1);
});

test("management snapshot rejects Memory mutation capability without a successful read-backed projection", () => {
  assert.throws(
    () => validateSnapshot({ ...snapshot(), memory: { readAvailable: false, mutationAvailable: true, projectionRevision: null } }),
    TavernProtocolError,
  );
  assert.throws(
    () => validateSnapshot({ ...snapshot(), memory: { readAvailable: false, mutationAvailable: false, projectionRevision: HANDLE } }),
    TavernProtocolError,
  );
});

test("management World Info snapshot mirror accepts the published opaque state", () => {
  const validated = validateSnapshot(snapshot());
  assert.equal(validated.chat.worldInfo.revision, HANDLE);
  assert.equal(validated.chat.worldInfo.items[0].selected, true);
});

test("management snapshot carries the turn's length-ceiling fact additively and refuses a false one", () => {
  const turn = { handle: HANDLE, state: "completed", projectionRevision: 1, canCancel: false };
  const withTurn = (value) => ({ ...snapshot(), chat: { ...snapshot().chat, turn: value } });
  assert.doesNotThrow(() => validateSnapshot(withTurn({ ...turn })));
  assert.doesNotThrow(() => validateSnapshot(withTurn({ ...turn, truncated: true })));
  assert.doesNotThrow(() => validateSnapshot(withTurn({ ...turn, problemCode: "interrupted", truncated: true })));
  for (const truncated of [false, "true", 1]) {
    assert.throws(() => validateSnapshot(withTurn({ ...turn, truncated })), TavernProtocolError);
  }
});

test("management World Info validators reject incomplete, noncanonical, and non-strict values", () => {
  assert.throws(() => validateWorldInfoState({ state: "none", items: [] }), TavernProtocolError);
  assert.throws(() => validateWorldInfoState(worldInfo({ revision: BAD_HANDLE })), TavernProtocolError);
  assert.throws(() => validateWorldInfoState(worldInfo({ items: [{ ...worldInfo().items[0], selected: undefined }] })), TavernProtocolError);
  assert.throws(
    () => validateSetWorldInfoBindingCommand({ apiVersion: 1, selectionGeneration: 1, expectedRevision: HANDLE, sourceHandle: null, extra: true }),
    TavernProtocolError,
  );
});

test("management Voice preference validators and client use exact session and CSRF-bound routes", async () => {
  const preference = { revision: 0, disclosureVersion: null, consent: "undecided", decidedAtMs: null, outputDevice: null, persona: null };
  const accepted = { revision: 1, disclosureVersion: "mimo-cloud-tts-v1", consent: "accepted", decidedAtMs: 10, outputDevice: null, persona: null };
  assert.deepEqual(validateVoicePreference(preference), preference);
  // The persona is a required member of the frozen read shape, and only the
  // bounded lowercase-snake id shape (or null) is accepted.
  assert.deepEqual(validateVoicePreference({ ...preference, persona: "soft_maid" }), { ...preference, persona: "soft_maid" });
  assert.throws(() => validateVoicePreference({ ...preference, persona: "SoftMaid" }), TavernProtocolError);
  assert.throws(() => validateVoicePreference({ ...preference, persona: "a".repeat(33) }), TavernProtocolError);
  assert.throws(
    () => validateVoicePreference({ revision: 0, disclosureVersion: null, consent: "undecided", decidedAtMs: null, outputDevice: null }),
    TavernProtocolError,
  );
  assert.throws(() => validateVoicePreference({ ...preference, extra: true }), TavernProtocolError);
  const withMic = { ...preference, inputDevice: "wavein:1", micDisclosureVersion: "mic-open-v1", micConsent: "accepted", micDecidedAtMs: 5 };
  assert.deepEqual(validateVoicePreference(withMic), withMic);
  assert.throws(() => validateVoicePreference({ ...withMic, inputDevice: "microphone" }), TavernProtocolError);
  const command = { expectedRevision: 0, action: "accept", disclosureVersion: "mimo-cloud-tts-v1" };
  for (const next of [
    { expectedRevision: 1, action: "setInputDevice", inputDevice: null },
    { expectedRevision: 1, action: "setInputDevice", inputDevice: "wasapi:{0.0.0.00000000}.{abc}" },
    { expectedRevision: 1, action: "acceptMicConsent", disclosureVersion: "mic-open-v1" },
    { expectedRevision: 1, action: "revokeMicConsent" },
  ]) assert.deepEqual(validateVoicePreferenceConsentCommand(next), next);
  assert.throws(() => validateVoicePreferenceConsentCommand({ expectedRevision: 1, action: "setInputDevice", inputDevice: "microphone" }), TavernProtocolError);
  assert.throws(() => validateVoicePreferenceConsentCommand({ expectedRevision: 1, action: "acceptMicConsent", disclosureVersion: "mimo-cloud-tts-v1" }), TavernProtocolError);
  assert.throws(() => validateVoicePreferenceConsentCommand({ expectedRevision: 1, action: "revokeMicConsent", extra: true }), TavernProtocolError);
  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(path.endsWith("voice-preference") && init.method === "PUT" ? accepted : preference);
  });
  assert.deepEqual(await api.readVoicePreference(), preference);
  assert.deepEqual(await api.updateVoicePreference(command, HANDLE), accepted);
  assert.deepEqual(calls[0], { path: "/api/tavern/v1/settings/voice-preference", init: { method: "GET", credentials: "same-origin" } });
  assert.equal(calls[1].init.method, "PUT");
  assert.deepEqual(calls[1].init.headers, { "Content-Type": "application/json", "x-csrf-token": HANDLE });
  assert.equal(calls[1].init.body, JSON.stringify(command));
  await assert.rejects(api.updateVoicePreference({ ...command, extra: true }, HANDLE), TavernProtocolError);
});

test("management World Info client uses the exact read and CSRF-bound bind routes", async () => {
  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(worldInfo());
  });
  assert.deepEqual(await api.readWorldInfo(), worldInfo());
  assert.deepEqual(
    await api.setWorldInfoBinding({ apiVersion: 1, selectionGeneration: 1, expectedRevision: HANDLE, sourceHandle: null }, HANDLE),
    worldInfo(),
  );
  assert.deepEqual(calls[0], { path: "/api/tavern/v1/world-info", init: { method: "GET", credentials: "same-origin" } });
  assert.equal(calls[1].path, "/api/tavern/v1/world-info");
  assert.equal(calls[1].init.method, "PUT");
  assert.deepEqual(calls[1].init.headers, { "Content-Type": "application/json", "x-csrf-token": HANDLE });
  assert.equal(calls[1].init.body, JSON.stringify({ apiVersion: 1, selectionGeneration: 1, expectedRevision: HANDLE, sourceHandle: null }));
});

test("management Voice device enumeration and output-device selection use exact routes", async () => {
  // The panel can only offer real endpoints if this read is wired, and the
  // selection must travel as the existing setOutputDevice action with the
  // current preference revision (a stale revision is a durable conflict).
  const devices = {
    devices: [
      { id: "waveout:0", name: "Headphones" },
      { id: "waveout:1", name: "Speakers" },
    ],
    defaultSelectable: true,
  };
  assert.deepEqual(validateVoiceDevices(devices), devices);
  const withInputs = {
    ...devices,
    inputDevices: [
      { id: "wavein:1", name: "USB Mic" },
      { id: "wasapi:{0.0.0.00000000}.{abc}", name: "Classic Mic", isLoopback: false },
      { id: "wavein:2", name: "Stereo Mix", isLoopback: true },
    ],
  };
  assert.deepEqual(validateVoiceDevices(withInputs), withInputs);
  // A malformed endpoint id must fail closed rather than reach the gateway.
  assert.throws(() => validateVoiceDevices({ ...devices, devices: [{ id: "speakers", name: "X" }] }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, defaultSelectable: false }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, devices: Array.from({ length: 33 }, () => ({ id: "waveout:0", name: "x" })) }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: null }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: {} }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: [{ id: "microphone", name: "Mic" }] }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: [{ id: "wavein:12345", name: "Mic" }] }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: [{ id: "wavein:1", name: "" }] }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: [{ id: "wavein:1", name: "x".repeat(129) }] }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: [{ id: "wavein:1", name: "Mic", isLoopback: "yes" }] }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: [{ id: "wavein:1", name: "Mic", extra: true }] }), TavernProtocolError);
  assert.throws(() => validateVoiceDevices({ ...devices, inputDevices: Array.from({ length: 33 }, () => ({ id: "wavein:0", name: "x" })) }), TavernProtocolError);

  const selected = { revision: 4, disclosureVersion: "mimo-cloud-tts-v1", consent: "accepted", decidedAtMs: 10, outputDevice: "waveout:1", persona: null };
  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    if (path.endsWith("voice-devices")) return response(devices);
    return response(path.endsWith("voice-preference") && init.method === "PUT" ? selected : { ...selected, outputDevice: null });
  });
  assert.deepEqual(await api.readVoiceDevices(), devices);
  const command = { expectedRevision: 0, action: "setOutputDevice", outputDevice: "waveout:1" };
  assert.deepEqual(await api.updateVoicePreference(command, HANDLE), selected);
  assert.deepEqual(calls[0], { path: "/api/tavern/v1/settings/voice-devices", init: { method: "GET", credentials: "same-origin" } });
  assert.equal(calls[1].init.method, "PUT");
  assert.deepEqual(calls[1].init.headers, { "Content-Type": "application/json", "x-csrf-token": HANDLE });
  assert.equal(calls[1].init.body, JSON.stringify(command));

  // Releasing a pin is the null form of the same action, not a separate route.
  const release = { expectedRevision: 4, action: "setOutputDevice", outputDevice: null };
  assert.deepEqual(await api.updateVoicePreference(release, HANDLE), selected);
  assert.equal(calls[2].init.body, JSON.stringify(release));
  // A non-endpoint device id and an unknown action both fail closed.
  await assert.rejects(api.updateVoicePreference({ ...command, outputDevice: "speakers" }, HANDLE), TavernProtocolError);
  await assert.rejects(api.updateVoicePreference({ ...command, action: "setOutputDeviceX" }, HANDLE), TavernProtocolError);
});

test("management Voice persona selection rides the existing consent command", async () => {
  // A persona selection is the fourth variant of the SAME consent operation:
  // no new route, one CSRF-bound PUT, and only the bounded persona shape (or
  // null) is accepted.
  const selected = { revision: 5, disclosureVersion: "mimo-cloud-tts-v1", consent: "accepted", decidedAtMs: 10, outputDevice: null, persona: "soft_maid" };
  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(init.method === "PUT" ? selected : { ...selected, persona: null });
  });
  const command = { expectedRevision: 4, action: "setPersona", persona: "soft_maid" };
  assert.deepEqual(await api.updateVoicePreference(command, HANDLE), selected);
  assert.equal(calls[0].path, "/api/tavern/v1/settings/voice-preference");
  assert.equal(calls[0].init.method, "PUT");
  assert.deepEqual(calls[0].init.headers, { "Content-Type": "application/json", "x-csrf-token": HANDLE });
  assert.equal(calls[0].init.body, JSON.stringify(command));

  // Clearing back to no persona is the null form of the same action.
  const clear = { expectedRevision: 5, action: "setPersona", persona: null };
  assert.deepEqual(await api.updateVoicePreference(clear, HANDLE), selected);
  assert.equal(calls[1].init.body, JSON.stringify(clear));

  // The shape is bounded: an uppercase/gapped id and an extra key fail closed.
  await assert.rejects(api.updateVoicePreference({ ...command, persona: "SoftMaid" }, HANDLE), TavernProtocolError);
  await assert.rejects(api.updateVoicePreference({ ...command, persona: 7 }, HANDLE), TavernProtocolError);
  await assert.rejects(api.updateVoicePreference({ ...command, extra: true }, HANDLE), TavernProtocolError);
});

test("management import history validator and client use the exact session-read route", async () => {
  // The loss report is durable evidence the Host already wrote: the mirror
  // accepts exactly its shape and rejects anything a card body could smuggle
  // into it, and it reads through the one session-authenticated route.
  const history = {
    apiVersion: 1,
    entries: [
      {
        importId: HANDLE,
        occurredAtMs: 1_700_000_000_000,
        cardName: "Safe Rin",
        counts: { accepted_typed: 2, preserved_opaque: 0, dropped_unsupported: 1, rejected_invalid: 0 },
      },
    ],
  };
  assert.deepEqual(validateStCardImportHistory(history), history);
  assert.throws(() => validateStCardImportHistory({ ...history, extra: true }), TavernProtocolError);
  assert.throws(
    () => validateStCardImportHistory({ ...history, entries: [{ ...history.entries[0], body: "card body text" }] }),
    TavernProtocolError,
  );
  assert.throws(
    () => validateStCardImportHistory({
      ...history,
      entries: [{ ...history.entries[0], counts: { accepted_typed: 1, preserved_opaque: 0 } }],
    }),
    TavernProtocolError,
  );
  assert.throws(
    () => validateStCardImportHistory({ ...history, entries: [{ ...history.entries[0], importId: "not-a-handle" }] }),
    TavernProtocolError,
  );
  assert.throws(
    () => validateStCardImportHistory({
      ...history,
      entries: [{ ...history.entries[0], counts: { ...history.entries[0].counts, accepted_typed: -1 } }],
    }),
    TavernProtocolError,
  );

  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(history);
  });
  assert.deepEqual(await api.readStCardImportHistory(), history);
  assert.deepEqual(calls[0], {
    path: "/api/tavern/v1/import-history",
    init: { method: "GET", credentials: "same-origin" },
  });
});

test("a stage result that names a field-level loss validates; a member neither side declares does not", async () => {
  // The executed half of the mirror-key gate. The Host's ledger carries TWO naming members and they
  // mean different things: `omitted` is one dropped world-book entry (with that entry's title),
  // `macros` is the macros in ONE field the companion's context will omit whole (a closing direction
  // carrying `{{time}}`). A legal row the Host really sends must parse; a member neither side declares
  // is a protocol error rather than something a card body could smuggle through.
  const staged = {
    apiVersion: 1,
    importId: HANDLE,
    name: "Rin",
    candidateRevision: 1,
    fields: [{ field: "persona_core", eligibility: "profile_eligible_after_explicit_review", chars: 4 }],
    dispositions: [{ field: "post_history_instructions", classification: "accepted_typed", reason: "accepted" }],
    losses: [
      {
        field: "post_history_instructions",
        reason: "unrenderable_post_history_instructions",
        count: 1,
        macros: [{ token: "{{time}}", standard: true }],
      },
      {
        field: "character_book.entries",
        reason: "unrenderable_worldbook_entry",
        count: 1,
        omitted: [{ title: "Lore", macros: [{ token: "{{original}}", standard: true }] }],
      },
    ],
  };
  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(staged);
  });
  const command = { apiVersion: 1, cardSource: "json", card: "{}" };
  assert.deepEqual(await api.stageStCardImport(command, HANDLE), staged);
  assert.equal(calls[0].path, "/api/tavern/v1/imports");

  const stage = (losses) =>
    createManagementPipelineApi(async () => response({ ...staged, losses })).stageStCardImport(command, HANDLE);
  await assert.rejects(() => stage([{ ...staged.losses[0], extra: true }]), TavernProtocolError);
  await assert.rejects(
    () => stage([{ field: "post_history_instructions", reason: "x", count: 1, macros: [{ token: "{{time}}" }] }]),
    TavernProtocolError,
  );
  await assert.rejects(
    () => stage([{ ...staged.losses[0], macros: Array.from({ length: 9 }, () => ({ token: "{{time}}", standard: true })) }]),
    TavernProtocolError,
  );
});

test("the hand-written client mirror covers the Host contract's whole operation, label and problem vocabulary", async () => {
  // The browser client mirrors `tavern_browser_api/v1` by hand and stays
  // dependency-free, so nothing at compile time forces the two to agree. The
  // Host-derived vocabulary is compared against the mirror source directly:
  // comparing it through a runtime snapshot would test this fixture's shape, not
  // the vocabulary, and the failure this guards (a Host operation with no client
  // mirror) is a static gap, not a runtime state.
  const { readFile } = await import("node:fs/promises");
  const { TavernBrowserContractV1 } = await import("../../host/src/tavern/browser-contract/index.ts");
  const literalsIn = (union) => {
    const members = Array.isArray(union?.anyOf) ? union.anyOf : Array.isArray(union?.oneOf) ? union.oneOf : [];
    return members.map((member) => member?.const).filter((value) => typeof value === "string");
  };
  const operationSchema = TavernBrowserContractV1.schemas.TavernBrowserOperationV1Schema;
  const operationIds = literalsIn(operationSchema.properties.operationId);
  const labelKeys = literalsIn(operationSchema.properties.labelKey);
  const problemCodes = literalsIn(TavernBrowserContractV1.schemas.TavernProblemV1Schema.properties.code);
  assert.ok(operationIds.length >= 30, `the contract declares the mounted surface, saw ${operationIds.length}`);
  assert.ok(problemCodes.length >= 30, `the contract declares a closed problem vocabulary, saw ${problemCodes.length}`);

  const mirror = await readFile(new URL("../src/management-pipeline-api.ts", import.meta.url), "utf8");
  for (const [kind, vocabulary, source] of [
    ["operation", operationIds, mirror],
    ["label", labelKeys, mirror],
    ["problem code", problemCodes, mirror],
  ]) {
    for (const member of vocabulary) {
      assert.ok(
        source.includes(`"${member}"`),
        `the client mirror is missing the Host-declared ${kind} ${member}`,
      );
    }
  }
});

test("the client mirror's API shape and thinking level lists are the Host contract's", async () => {
  // Same reason as the vocabulary test above, for the two lists a player picks from. A
  // missing shape is not cosmetic: the player cannot configure that endpoint at all, which is
  // exactly how `azure-openai-responses` and `pi-messages` were absent on the Host side.
  const { readFile } = await import("node:fs/promises");
  const { TavernBrowserContractV1 } = await import("../../host/src/tavern/browser-contract/index.ts");
  const literalsIn = (union) => {
    const members = Array.isArray(union?.anyOf) ? union.anyOf : Array.isArray(union?.oneOf) ? union.oneOf : [];
    return members.map((member) => member?.const).filter((value) => typeof value === "string");
  };
  const shapes = literalsIn(TavernBrowserContractV1.schemas.TavernConnectionApiShapeV1Schema);
  // The connection's level union is DERIVED from `COMPANION_THINKING_LEVELS`, so the contract states its members
  // as a closed `enum` (`Type.Unsafe`) rather than as one `Type.Literal` arm per level: `Static` stays the union
  // without the contract spelling the seven out a second time. Each spelling is the same vocabulary.
  const levelSchema = TavernBrowserContractV1.schemas.TavernConnectionThinkingLevelV1Schema;
  const levels = levelSchema.enum ?? literalsIn(levelSchema);
  assert.deepEqual(shapes.length, 10, `the contract declares the runtime's own shape set, saw ${shapes.join(", ")}`);
  assert.deepEqual(levels, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

  const mirror = await readFile(new URL("../src/management-pipeline-api.ts", import.meta.url), "utf8");
  const listIn = (source, name) => {
    const start = source.indexOf(name);
    assert.notEqual(start, -1, `the mirror no longer declares ${name}`);
    const end = source.indexOf("] as const", start);
    assert.notEqual(end, -1, `${name} is no longer a const list`);
    return [...source.slice(start, end).matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  };
  assert.deepEqual(listIn(mirror, "const CONNECTION_API_SHAPES"), shapes, "the mirror's shape list drifted from the contract");
  const { CONNECTION_THINKING_LEVELS } = await import("../src/model-thinking-levels.generated.ts");
  assert.deepEqual(
    [...CONNECTION_THINKING_LEVELS],
    levels,
    "the generated thinking level list drifted from the contract",
  );
});

/**
 * One connection row, as the Host projects it. `modelIds` is the endpoint's own listing from the
 * last probe: the mirror must accept what the contract declares and hold the same bound, or a real
 * 40-model endpoint read becomes an opaque protocol error in the panel.
 */
function connectionRow(overrides = {}) {
  return {
    connectionId: HANDLE,
    label: "DeepSeek \u00b7 deepseek-v4.1-flash",
    providerId: "deepseek",
    providerLabel: "DeepSeek",
    configured: true,
    readiness: "configured",
    active: false,
    modelId: "deepseek-v4.1-flash",
    modelLabel: "DeepSeek V4.1 Flash",
    thinkingLevel: "high",
    allowedThinkingLevels: ["low", "high", "max"],
    modelIds: null,
    baseUrl: null,
    failure: null,
    lastCheckedAtMs: null,
    ...overrides,
  };
}

function connectionState(overrides = {}) {
  return { apiVersion: 1, revision: 1, active: null, connections: [connectionRow()], providers: [], ...overrides };
}

test("the client mirror accepts the endpoint's own listing under the Host contract's own bound", async () => {
  const { readFile } = await import("node:fs/promises");
  const { TAVERN_MODEL_LISTING_LIMIT, TavernBrowserContractV1 } = await import(
    "../../host/src/tavern/browser-contract/index.ts"
  );
  const { validateConnectionState } = await import("../src/management-pipeline-api.ts");
  const listing = (count) => Array.from({ length: count }, (_unused, index) => `model-${index}`);

  // The bound is read from one place: the contract's declared ceiling for the published array.
  const declared = TavernBrowserContractV1.schemas.TavernConnectionV1Schema.properties.modelIds.anyOf;
  assert.ok(Array.isArray(declared), "the contract's row no longer declares a bounded listing");
  assert.equal(declared[0].maxItems, TAVERN_MODEL_LISTING_LIMIT, "the contract's listing bound moved");
  const mirror = await readFile(new URL("../src/management-pipeline-api.ts", import.meta.url), "utf8");
  const literal = /const CONNECTION_MODEL_LISTING_LIMIT = (\d+);/u.exec(mirror);
  assert.notEqual(literal, null, "the mirror no longer declares CONNECTION_MODEL_LISTING_LIMIT");
  assert.equal(Number(literal[1]), TAVERN_MODEL_LISTING_LIMIT, "the mirror's listing bound drifted from the contract's");

  // No probe yet, the endpoint's whole listing, and the ceiling itself are all readable states.
  assert.doesNotThrow(() => validateConnectionState(connectionState()));
  assert.doesNotThrow(() =>
    validateConnectionState(connectionState({ connections: [connectionRow({ modelIds: ["qwen2.5-coder:7b"] })] }))
  );
  assert.doesNotThrow(() =>
    validateConnectionState(
      connectionState({ connections: [connectionRow({ modelIds: listing(TAVERN_MODEL_LISTING_LIMIT) })] })
    )
  );
  // One past the ceiling, an id the product would refuse as a model id, and a non-list are not.
  for (const modelIds of [listing(TAVERN_MODEL_LISTING_LIMIT + 1), ["with space"], [""], [7], "not-a-list"])
    assert.throws(
      () => validateConnectionState(connectionState({ connections: [connectionRow({ modelIds })] })),
      `expected ${JSON.stringify(modelIds)} to be refused`
    );
});

function modelProfiles(overrides = {}) {
  return {
    apiVersion: 1,
    chat: { revision: 0, thinkingLevel: "high" },
    game: { revision: 0, thinkingLevel: "high" },
    recommendedModels: [
      {
        providerId: "deepseek",
        providerLabel: "DeepSeek",
        modelId: "deepseek-v4.1-flash",
        modelLabel: "DeepSeek V4.1 Flash",
        allowedThinkingLevels: ["low", "high", "max"],
        defaultThinkingLevel: "high",
      },
    ],
    ...overrides,
  };
}

/**
 * A model profile names a thinking level and nothing else.
 *
 * The premise this replaces: a profile used to carry a `modelId` the player typed, validated as a
 * general bounded string, and this test round-tripped `qwen2.5-coder:7b` through it. With BYOK the
 * model belongs to the active connection - the one record that names a provider, a model and an
 * endpoint together - so a profile that also named one would be a second, unreadable spelling of
 * that choice. What this now pins is the shape's exactness in BOTH directions: the level round-trips,
 * and a `modelId` anywhere in the profile or the command is refused as an unknown property.
 */
test("management model-profile validators and client round-trip a player-typed thinking level through the exact session and CSRF-bound routes", async () => {
  const profiles = modelProfiles();
  assert.deepEqual(validateModelProfiles(profiles), profiles);

  const playerValue = modelProfiles({
    game: { revision: 1, thinkingLevel: "xhigh" },
  });
  assert.deepEqual(validateModelProfiles(playerValue), playerValue);

  const command = {
    apiVersion: 1,
    surface: "game",
    expectedRevision: 0,
    thinkingLevel: "xhigh",
  };
  assert.deepEqual(validateModelProfileUpdateCommand(command), command);
  for (const surface of ["chat", "game"]) {
    assert.deepEqual(validateModelProfileUpdateCommand({ ...command, surface }), { ...command, surface });
  }

  // Only the bounded shape is refused, and both schemas are strict.
  assert.throws(() => validateModelProfiles({ ...profiles, extra: true }), TavernProtocolError);
  assert.throws(
    () => validateModelProfiles({ ...profiles, game: { revision: 1, thinkingLevel: "3 high" } }),
    TavernProtocolError,
  );
  // A retired `modelId` is not tolerated on the wire, in either direction: the projection and the
  // command both have to say what they mean, and this field is not one of the facts they carry.
  assert.throws(
    () => validateModelProfiles({ ...profiles, game: { revision: 1, thinkingLevel: "high", modelId: "m" } }),
    TavernProtocolError,
  );
  assert.throws(() => validateModelProfileUpdateCommand({ ...command, modelId: "m" }), TavernProtocolError);
  assert.throws(
    () => validateModelProfiles({ ...profiles, recommendedModels: [{ providerId: "deepseek" }] }),
    TavernProtocolError,
  );
  assert.throws(() => validateModelProfileUpdateCommand({ ...command, surface: "both" }), TavernProtocolError);
  assert.throws(() => validateModelProfileUpdateCommand({ ...command, expectedRevision: -1 }), TavernProtocolError);
  assert.throws(() => validateModelProfileUpdateCommand({ ...command, thinkingLevel: "high level" }), TavernProtocolError);

  const calls = [];
  const api = createManagementPipelineApi(async (path, init) => {
    calls.push({ path, init });
    return response(init.method === "PUT" ? playerValue : profiles);
  });
  assert.deepEqual(await api.readModelProfiles(), profiles);
  assert.deepEqual(calls[0], {
    path: "/api/tavern/v1/settings/profiles",
    init: { method: "GET", credentials: "same-origin" },
  });

  // A malformed command and a non-canonical CSRF token are refused before any fetch.
  await assert.rejects(api.updateModelProfile({ ...command, thinkingLevel: "3 high" }, HANDLE), TavernProtocolError);
  await assert.rejects(api.updateModelProfile(command, "not-a-canonical-csrf-token="), TavernProtocolError);
  assert.equal(calls.length, 1);

  assert.deepEqual(await api.updateModelProfile(command, HANDLE), playerValue);
  assert.deepEqual(calls[1], {
    path: "/api/tavern/v1/settings/profiles",
    init: {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "x-csrf-token": HANDLE },
      body: JSON.stringify(command),
    },
  });
});

/**
 * The management surfaces must not be the last place that flattens a reason.
 *
 * `problem-code-gate.test.mjs` holds the two ends of the contract: the codes the
 * Host may produce are declared, and the client mirrors them. That gate stops at
 * the wire. The failure this one exists for is one layer further in: a surface
 * caught the validated RFC-9457 problem and reported a bare
 * `labels.failure` / `labels.*Failed`, so a `draft_conflict`, a
 * `connection_not_ready` and a genuine outage all read as the same sentence and
 * the player could not tell what to do next.
 *
 * Two halves, deliberately: the shared helper is asserted to render a bounded code as the
 * player's own sentence - and to keep the code out of it - while every management surface is
 * scanned for the catch shape that flattens one. The scan is proven against the shape it
 * forbids, so it cannot pass by finding nothing.
 */
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

const PROBLEM_SURFACES = [
  join(WEB, "components", "management-surface-panels.tsx"),
  join(WEB, "components", "management-panels.tsx"),
  join(WEB, "components", "CharactersPanel.tsx"),
];

/** Catches that decide a failure outcome without naming what they caught. */
export function flatteningCatchesIn(text, fileName) {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const visit = (node) => {
    if (ts.isCatchClause(node)) {
      const bound =
        node.variableDeclaration !== undefined && ts.isIdentifier(node.variableDeclaration.name)
          ? node.variableDeclaration.name.text
          : null;
      const body = node.block.getText();
      const decidesFailure = body.includes('kind: "failure"');
      const usesCause = bound !== null && new RegExp(`\\b${bound}\\b`, "u").test(body);
      if (decidesFailure && !usesCause) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        found.push(`${fileName.replace(/\\/gu, "/").split("/src/").pop()}:${line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

test("the Host's typed 413 payload_too_large surfaces as a problem, not as protocol corruption", async () => {
  // The management dispatcher answers an over-ceiling body with the typed 413
  // `payload_too_large` (`host/src/tavern-management-dialogue-web.private.test.ts:1410-1440`), and
  // that code is sent outside the Host's schema check, so the mirror is the only thing that
  // can read it: before the fix `PROBLEM_CODES` did not name it and the refusal arrived as
  // `TavernProtocolError`, which carries no code for `problemCodeFor` to name.
  const labels = messages("en");
  const problem = {
    type: "about:blank",
    title: "Payload too large",
    status: 413,
    code: "payload_too_large",
    requestId: HANDLE,
    retryable: false,
  };
  let calls = 0;
  const api = createManagementPipelineApi(async () => {
    calls += 1;
    return new Response(JSON.stringify(problem), { status: 413, headers: { "content-type": "application/json" } });
  });
  await assert.rejects(
    api.mutateMemory(
      { apiVersion: 1, operation: "create", expectedProjectionRevision: HANDLE, content: "A durable memory" },
      HANDLE,
    ),
    (error) => {
      assert.ok(error instanceof TavernProblemError, `expected the typed problem, got ${error?.name}`);
      // The developer half names the code; the player's half never does.
      assert.equal(problemCodeFor(error), "payload_too_large");
      assert.equal(
        problemTextWithCode("Operation failed.", error, labels),
        labels.problemRequestRejectedDetail,
        "a typed 413 is the catalogue's \"that cannot be taken as sent\" sentence",
      );
      assert.equal(problemTextWithCode("Operation failed.", error, labels).includes("payload_too_large"), false);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test("problem-code-surface.1: a bounded problem code is worded for the player and named for the developer", () => {
  const labels = messages("en");
  const bounded = new TavernProblemError({
    type: "urn:gamebuddy:tavern:draft_conflict",
    title: "draft conflict",
    status: 409,
    code: "draft_conflict",
    requestId: HANDLE,
    retryable: false,
  });
  const message = problemTextWithCode("Operation failed.", bounded, labels);
  // The sentence is the one the Chat view words this refusal with - not a second vocabulary of
  // the management surface's own.
  assert.equal(message, labels.problemRevisionConflictDetail, "a stale draft reads as the stale-draft sentence");
  assert.notEqual(message, "Operation failed.", "a bounded refusal must not collapse into the generic sentence");
  // The strong half: the code is not in the text the player reads.
  assert.equal(message.includes("draft_conflict"), false, `the raw code must not reach the player: ${message}`);
  // ... and it is not lost, it is in the developer half.
  assert.equal(problemCodeFor(bounded), "draft_conflict", "a log line or a data-* attribute still names the code");

  // An opaque protocol failure names no code, so the sentence is the caller's own and the
  // developer half reports nothing.
  assert.equal(problemTextWithCode("Operation failed.", new TavernProtocolError(), labels), "Operation failed.");
  assert.equal(problemCodeFor(new TavernProtocolError()), null);
  assert.equal(problemTextWithCode("Operation failed.", new Error("boom"), labels), "Operation failed.");
  assert.equal(problemCodeFor(new Error("boom")), null);
});

test("problem-code-surface.2: the flattening scan detects the shape it forbids", () => {
  const flattened = [
    "export function f(labels: unknown, report: (n: unknown) => void) {",
    "  try {",
    "    g();",
    "  } catch {",
    '    report({ kind: "failure", text: labels.failure });',
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(flatteningCatchesIn(flattened, "dialogue-web/src/components/sample.tsx"), [
    "components/sample.tsx:4",
  ]);

  const names = [
    "export function f(labels: unknown, report: (n: unknown) => void, problemText: (b: string, e: unknown) => string) {",
    "  try {",
    "    g();",
    "  } catch (error) {",
    '    report({ kind: "failure", text: problemText(labels.failure, error) });',
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(flatteningCatchesIn(names, "dialogue-web/src/components/sample.tsx"), []);
});

test("problem-code-surface.3: no management surface flattens a caught problem", (t) => {
  const findings = [];
  let catches = 0;
  for (const file of PROBLEM_SURFACES) {
    const text = readFileSync(file, "utf8");
    catches += (text.match(/\bcatch\b/gu) ?? []).length;
    findings.push(...flatteningCatchesIn(text, file));
  }
  t.diagnostic(
    `problem-code-surface.3: ${PROBLEM_SURFACES.length} surface(s), ${catches} catch token(s), ${findings.length} flattening catch(es)`,
  );
  assert.deepEqual(
    findings,
    [],
    "a surface that reports a failure must name the reason it caught",
  );
});

/**
 * A cold start needs a starting point, and it must be marked as one.
 *
 * Measured first run before this: the model field's only population was `modelIds` - what an
 * endpoint answered at its last probe - and the probe needs a saved connection whose own save
 * already requires a model id. So the field could not be filled by the thing that fills it, and a
 * player picked `DeepSeek`, saw zero options and typed `deepseek-chat` blind.
 *
 * `suggestedModelIds` closes that, and these cases hold the two properties that keep it honest:
 * a suggestion never appears as served, and an id appears in exactly one of the three lists.
 */
function provider(overrides = {}) {
  return {
    providerId: "deepseek",
    label: "DeepSeek",
    setupFields: ["apiKey", "modelId"],
    allowedPlayerModels: [],
    suggestedModelIds: ["deepseek-chat", "deepseek-reasoner"],
    escapeHatch: false,
    environmentManaged: false,
    ...overrides,
  };
}

function connectionRowWithListing(overrides = {}) {
  return connectionRow({ readiness: "ready", ...overrides });
}

test("the mirror reads a provider with suggestions, and with none at all", async () => {
  const { validateConnectionState } = await import("../src/management-pipeline-api.ts");
  const state = (entry) => ({ apiVersion: 1, revision: 1, active: null, connections: [], providers: [entry] });
  // Both shapes are legal: the field is additive, and a projection that omits it publishes no
  // suggestion. A mirror that demanded it would take the whole settings surface down against a Host
  // that has none, which is the drift the mirror's own optional-key rule exists for.
  assert.doesNotThrow(() => validateConnectionState(state(provider())));
  const withoutSuggestions = provider();
  delete withoutSuggestions.suggestedModelIds;
  assert.doesNotThrow(() => validateConnectionState(state(withoutSuggestions)));
  assert.doesNotThrow(() => validateConnectionState(state(provider({ suggestedModelIds: [] }))));
  // ...and what it does accept is a bounded list of ids this product would accept as a model id.
  for (const suggestedModelIds of [
    ["with space"],
    [""],
    [7],
    "not-a-list",
    Array.from({ length: 33 }, (_unused, index) => `model-${index}`),
  ])
    assert.throws(
      () => validateConnectionState(state(provider({ suggestedModelIds }))),
      `expected ${JSON.stringify(suggestedModelIds)} to be refused`,
    );
});

test("the model field offers the endpoint's answer, the Host's stated models, and a documented start", async () => {
  const { connectionModelOptions } = await import("../src/components/connection-model-options.ts");

  // Cold start: nothing probed, nothing stated, and the two documented ids are the whole list - with
  // `probed` false so the panel can say why the served count is zero.
  const cold = connectionModelOptions(provider(), []);
  assert.deepEqual(cold.served, []);
  assert.deepEqual(cold.catalog, []);
  assert.deepEqual(cold.suggested, ["deepseek-chat", "deepseek-reasoner"]);
  assert.equal(cold.probed, false);

  // A probe that read one of them moves it up: an id is offered once, as served, and is no longer a
  // suggestion - one id may not carry two contradictory labels.
  const probed = connectionModelOptions(provider(), [
    connectionRowWithListing({ modelIds: ["deepseek-chat", "deepseek-v3"], modelId: "deepseek-v3" }),
  ]);
  assert.deepEqual(probed.served, ["deepseek-chat", "deepseek-v3"]);
  assert.deepEqual(probed.suggested, ["deepseek-reasoner"]);
  assert.equal(probed.probed, true);

  // What the Host states about its own endpoint outranks a suggestion of the same id, and an entry
  // without suggestions still offers its stated models.
  const stated = connectionModelOptions(provider({ suggestedModelIds: ["deepseek-chat"] }), []);
  assert.deepEqual(stated.suggested, ["deepseek-chat"]);
  const both = provider({
    suggestedModelIds: ["deepseek-v4.1-flash"],
    allowedPlayerModels: [
      {
        modelId: "deepseek-v4.1-flash",
        modelLabel: "DeepSeek V4.1 Flash",
        allowedThinkingLevels: ["low", "high", "max"],
        defaultThinkingLevel: "high",
      },
    ],
  });
  assert.deepEqual(connectionModelOptions(both, []).catalog, ["deepseek-v4.1-flash"]);
  assert.deepEqual(connectionModelOptions(both, []).suggested, []);

  // Another provider's rows are not this field's population, and no provider chosen is no list.
  assert.deepEqual(
    connectionModelOptions(provider(), [connectionRow({ providerId: "openai", modelIds: ["gpt-4o"] })]).served,
    [],
  );
  const none = connectionModelOptions(undefined, [connectionRowWithListing({ modelIds: ["deepseek-chat"] })]);
  assert.deepEqual([none.served, none.catalog, none.suggested], [[], [], []]);
  assert.equal(none.probed, false);
});

/**
 * The appearance mirror against the contract that produces it.
 *
 * `src/management-pipeline-api.ts` is deliberately dependency-free, so it re-spells every frozen
 * union locally instead of importing it. That is a second spelling of one fact, and the only thing
 * that keeps the two agreeing is a test that pushes the SAME values through both sides and compares
 * the verdicts. The failure this prevents is the one a closed union invites: a fourth appearance the
 * Host refuses reaches the control, the player picks it, and the write is refused after the fact -
 * or, worse, the client accepts a value the Host rejects and `data-theme` selects no token root at
 * all, so the page keeps its old colours while the control claims the choice was saved.
 */
test("the appearance mirror accepts exactly the values the Host contract accepts", async () => {
  const { TavernBrowserValidatorsV1 } = await import("../../host/src/tavern/browser-contract/index.ts");
  const hostRead = TavernBrowserValidatorsV1.TavernAppearancePreferenceV1Schema;

  const candidates = ["system", "light", "dark", "sepia", "Light", "DARK", "", "dark ", null, undefined, 0, true];
  const agreed = [];
  for (const appearance of candidates) {
    const value = { revision: 7, appearance };
    let mirrorAccepts = true;
    try {
      validateAppearancePreference(value);
    } catch {
      mirrorAccepts = false;
    }
    assert.equal(
      mirrorAccepts,
      hostRead.Check(value),
      `the two sides disagree about ${JSON.stringify(appearance)}: a value one accepts and the other refuses is a ` +
        "control that offers a choice the Host will not store",
    );
    if (mirrorAccepts) agreed.push(appearance);
  }
  assert.deepEqual(agreed, ["system", "light", "dark"], `examined ${candidates.length} value(s)`);

  // Strictness is part of the agreement: an extra member and a negative revision are refused on both sides.
  const extras = [
    { revision: 7, appearance: "light", extra: true },
    { revision: -1, appearance: "light" },
    { appearance: "light" },
  ];
  for (const value of extras) {
    assert.equal(hostRead.Check(value), false, `${JSON.stringify(value)} is refused by the contract`);
    assert.throws(() => validateAppearancePreference(value), TavernProtocolError);
  }
});

/**
 * The write path's own half: a command the contract would refuse must never leave the browser.
 *
 * Asserted through the client rather than through its private guard, because the defect is "a fetch
 * was sent for a value the Host refuses", and only the client can be seen sending one.
 */
test("the appearance client refuses a fourth appearance before it sends a write", async () => {
  const sent = [];
  const api = createManagementPipelineApi(async (path, init) => {
    sent.push({ path, method: init?.method ?? "GET" });
    return { ok: true, status: 200, async json() { return { revision: 1, appearance: "light" }; } };
  });
  await assert.rejects(api.updateAppearancePreference({ expectedRevision: 0, appearance: "sepia" }, HANDLE), TavernProtocolError);
  assert.deepEqual(sent, [], "nothing reached the network");

  // A legal command is one PUT carrying the session's CSRF header, and its reply is the read-back.
  const written = await api.updateAppearancePreference({ expectedRevision: 0, appearance: "light" }, HANDLE);
  assert.deepEqual(written, { revision: 1, appearance: "light" });
  assert.deepEqual(sent, [
    { path: "/api/platform/v1/appearance", method: "PUT" },
  ]);
});

/**
 * The sampler temperature's two halves, on the browser side of the wire.
 *
 * The first half is the mirror agreeing with the contract: `management-pipeline-api.ts` re-spells the
 * record's shape locally (it is dependency-free), so a range one side accepts and the other refuses would
 * be a field that saves and then fails, or refuses and then saves. The second half is the one a player
 * actually cares about: the value she types leaves the browser as the command's `temperature`, and a value
 * outside the range never leaves it at all.
 */
test("the sampler mirror accepts exactly the temperatures the Host contract accepts", async () => {
  const { TavernBrowserValidatorsV1 } = await import("../../host/src/tavern/browser-contract/index.ts");
  const hostRead = TavernBrowserValidatorsV1.TavernSamplerPreferenceV1Schema;

  const candidates = [null, 0, 0.35, 1, 2, -0.1, 2.1, 3, Number.NaN, "0.5", true, undefined];
  const agreed = [];
  for (const temperature of candidates) {
    const value = { revision: 7, temperature };
    let mirrorAccepts = true;
    try {
      validateSamplerPreference(value);
    } catch {
      mirrorAccepts = false;
    }
    assert.equal(
      mirrorAccepts,
      hostRead.Check(value),
      `the two sides disagree about ${String(temperature)}: a value one accepts and the other refuses is a control ` +
        "that offers something the Host will not store",
    );
    if (mirrorAccepts) agreed.push(temperature);
  }
  assert.deepEqual(agreed, [null, 0, 0.35, 1, 2], `examined ${candidates.length} value(s)`);

  // Strictness is part of the agreement: an extra member and a negative revision are refused on both sides.
  for (const value of [
    { revision: 7, temperature: 0.5, extra: true },
    { revision: -1, temperature: 0.5 },
    { temperature: 0.5 },
  ]) {
    assert.equal(hostRead.Check(value), false, `${JSON.stringify(value)} is refused by the contract`);
    assert.throws(() => validateSamplerPreference(value), TavernProtocolError);
  }
});

test("the sampler client sends the temperature it was given, and never sends one the Host would refuse", async () => {
  const sent = [];
  const api = createManagementPipelineApi(async (path, init) => {
    sent.push({ path, method: init?.method ?? "GET", body: init?.body });
    return { ok: true, status: 200, async json() { return { revision: 1, temperature: 0.35 }; } };
  });

  // Out of range: refused here, so nothing reaches the network.
  await assert.rejects(api.updateSamplerPreference({ expectedRevision: 0, temperature: 2.5 }, HANDLE), TavernProtocolError);
  assert.deepEqual(sent, [], "nothing reached the network");

  // A legal command is one PUT whose body carries the value, and its reply is the Host's read-back.
  const written = await api.updateSamplerPreference({ expectedRevision: 0, temperature: 0.35 }, HANDLE);
  assert.deepEqual(written, { revision: 1, temperature: 0.35 });
  assert.deepEqual(sent, [{ path: "/api/tavern/v1/settings/sampler", method: "PUT", body: JSON.stringify({ expectedRevision: 0, temperature: 0.35 }) }]);

  // Clearing back to the preset travels as the same command with null, never as an omitted member.
  await api.updateSamplerPreference({ expectedRevision: 1, temperature: null }, HANDLE);
  assert.deepEqual(sent[1], { path: "/api/tavern/v1/settings/sampler", method: "PUT", body: JSON.stringify({ expectedRevision: 1, temperature: null }) });

  // The read is a plain GET on the same path.
  sent.length = 0;
  await api.readSamplerPreference();
  assert.deepEqual(sent, [{ path: "/api/tavern/v1/settings/sampler", method: "GET", body: undefined }]);
});

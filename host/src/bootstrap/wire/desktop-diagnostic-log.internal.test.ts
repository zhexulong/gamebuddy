import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildHostDiagnosticRecord,
  configureHostDiagnosticLog,
  hostDiagnosticLogPath,
  hostDiagnosticErrorFields,
  HOST_DIAGNOSTIC_MAX_DETAIL_CHARS,
  HOST_DIAGNOSTIC_MAX_FILE_BYTES,
  HOST_DIAGNOSTIC_LOG_SCHEMA,
  recordHostDiagnostic,
  redactHostDiagnosticDetail,
  writeHostDiagnosticRecord,
} from "./desktop-diagnostic-log.internal.js";

const fakeGroqKey = "gsk_4f9a2b1c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a";
const fakeOpenAiKey = "sk-live-secret-value-0123456789abcdef";
const fakeMimoKey = "mimo_abcdefghijklmnopqrstuvwxyz0123456789";
const fakeBearer = "Bearer abcdefghijklmnop1234567890";
const fakeJwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwbGF5ZXIifQ.signature0123456789";

test("a record keeps the bounded schema and redacts every secret, path and query from detail", () => {
  const detail =
    `Authorization: ${fakeBearer} provider=${fakeGroqKey} openai=${fakeOpenAiKey} voice=${fakeMimoKey} ` +
    `jwt=${fakeJwt} https://player:secret@example.com/api?token=query-secret ` +
    `C:\\Users\\player\\secret.txt /home/player/secret.txt ${"x".repeat(1_000)}`;

  const record = buildHostDiagnosticRecord(
    {
      level: "error",
      component: "management_http",
      event: "request_failed",
      code: "storage_unavailable",
      requestId: "AbCdEf0123456789_-",
      op: "/api/tavern/v1/settings/language",
      errorName: "TypeError",
      errorCode: "EACCES",
      httpStatus: 503,
      detail,
    },
    1_760_000_000_000,
  );

  assert.equal(record.schema, HOST_DIAGNOSTIC_LOG_SCHEMA);
  assert.equal(record.at, "2025-10-09T08:53:20.000Z");
  assert.equal(record.level, "error");
  assert.equal(record.component, "management_http");
  assert.equal(record.event, "request_failed");
  assert.equal(record.code, "storage_unavailable");
  assert.equal(record.requestId, "AbCdEf0123456789_-");
  assert.equal(record.op, "/api/tavern/v1/settings/language");
  assert.equal(record.errorName, "TypeError");
  assert.equal(record.errorCode, "EACCES");
  assert.equal(record.httpStatus, 503);
  assert.deepEqual(Object.keys(record), [
    "schema",
    "at",
    "level",
    "component",
    "event",
    "code",
    "requestId",
    "op",
    "errorName",
    "errorCode",
    "httpStatus",
    "detail",
  ]);

  const serialized = JSON.stringify(record);
  for (const forbidden of [
    fakeGroqKey,
    fakeOpenAiKey,
    fakeMimoKey,
    "abcdefghijklmnop1234567890",
    fakeJwt,
    "query-secret",
    "player:secret",
    "C:\\\\Users\\\\player",
    "/home/player/secret.txt",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `detail leaked ${forbidden}`);
  }
  assert.ok((record.detail ?? "").length <= HOST_DIAGNOSTIC_MAX_DETAIL_CHARS);
  assert.ok(!serialized.includes("\n"), "the record must serialize to one JSONL line");
});

test("unbounded tokens are replaced or omitted rather than copied", () => {
  const record = buildHostDiagnosticRecord(
    {
      level: "verbose" as "info",
      component: "E:\\secret\\component",
      event: "has spaces",
      code: "UPPERCASE",
      requestId: "bad/request: C:\\Users\\player",
      op: "/api/tavern/v1/settings/language?token=secret",
      errorName: "bearer secret value",
      errorCode: "not a code",
      httpStatus: 999,
      detail: "step=manifest_parse",
    },
    0,
  );

  assert.equal(record.level, "info");
  assert.equal(record.component, "unknown_component");
  assert.equal(record.event, "unknown_event");
  assert.equal(record.code, "unknown_code");
  assert.equal(record.requestId, undefined);
  assert.equal(record.op, undefined);
  assert.equal(record.errorName, undefined);
  assert.equal(record.errorCode, undefined);
  assert.equal(record.httpStatus, undefined);
  assert.equal(record.detail, "step=manifest_parse");
});

test("error fields preserve bounded names and codes without the error message", () => {
  const caused = Object.assign(new TypeError("upstream secret message /home/player/key"), { code: "EACCES" });
  assert.deepEqual(hostDiagnosticErrorFields(caused), { errorName: "TypeError", errorCode: "EACCES" });
  assert.equal(JSON.stringify(hostDiagnosticErrorFields(caused)).includes("upstream secret"), false);
  assert.deepEqual(hostDiagnosticErrorFields(Object.assign(new Error("x"), { code: "E:\\secret" })), {
    errorName: "Error",
  });
  assert.deepEqual(hostDiagnosticErrorFields("not an error"), {});
});

test("unconfigured recording is a safe no-op and configured recording appends one JSONL line", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-diagnostic-log-"));
  try {
    configureHostDiagnosticLog(null);
    assert.doesNotThrow(() =>
      recordHostDiagnostic({
        level: "warn",
        component: "management_http",
        event: "request_failed",
        code: "invalid_request",
      }),
    );

    configureHostDiagnosticLog(root);
    recordHostDiagnostic({
      level: "warn",
      component: "management_http",
      event: "request_failed",
      code: "invalid_request",
      requestId: "req-123",
      op: "/api/tavern/v1/settings/language",
      errorName: "Error",
      errorCode: "ENOENT",
      httpStatus: 400,
      detail: `failed with ${fakeGroqKey}`,
    });

    const path = hostDiagnosticLogPath(root);
    const content = await readFile(path, "utf8");
    const lines = content.trimEnd().split("\n");
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(parsed.schema, HOST_DIAGNOSTIC_LOG_SCHEMA);
    assert.equal(parsed.requestId, "req-123");
    assert.equal(parsed.httpStatus, 400);
    assert.equal(JSON.stringify(parsed).includes(fakeGroqKey), false);

    configureHostDiagnosticLog(null);
    recordHostDiagnostic({
      level: "error",
      component: "management_http",
      event: "request_failed",
      code: "storage_unavailable",
    });
    assert.equal((await readFile(path, "utf8")).trimEnd().split("\n").length, 1);
  } finally {
    configureHostDiagnosticLog(null);
    await rm(root, { recursive: true, force: true });
  }
});

test("the writer rotates at the size cap and keeps at most three bounded files", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-diagnostic-rotate-"));
  const maxBytes = 512;
  try {
    for (let index = 0; index < 40; index += 1) {
      const wrote = writeHostDiagnosticRecord(
        root,
        {
          level: "info",
          component: "diagnostic_test",
          event: "tick",
          code: "tick",
          detail: `event=${index} ${"a".repeat(80)}`,
        },
        { atMs: 1_760_000_000_000 + index, maxBytes, maxFiles: 3 },
      );
      assert.equal(wrote, true);
    }

    const directory = join(root, "logs");
    const names = (await readdir(directory)).sort();
    assert.deepEqual(names, ["host-diagnostics.jsonl", "host-diagnostics.jsonl.1", "host-diagnostics.jsonl.2"]);
    for (const name of names) {
      const info = await stat(join(directory, name));
      assert.ok(info.size <= maxBytes, `${name} is ${info.size} bytes, above ${maxBytes}`);
      const lines = (await readFile(join(directory, name), "utf8")).trimEnd().split("\n");
      assert.ok(lines.length > 0);
      for (const line of lines) {
        assert.doesNotThrow(() => JSON.parse(line));
      }
    }
    assert.ok(HOST_DIAGNOSTIC_MAX_FILE_BYTES >= 2 * 1024 * 1024);
  } finally {
    configureHostDiagnosticLog(null);
    await rm(root, { recursive: true, force: true });
  }
});

test("an invalid or unwritable destination never throws", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-diagnostic-invalid-"));
  try {
    const blockingFile = join(root, "not-a-directory");
    await writeFile(blockingFile, "file", "utf8");
    configureHostDiagnosticLog(blockingFile);
    assert.doesNotThrow(() =>
      recordHostDiagnostic({
        level: "error",
        component: "diagnostic_test",
        event: "write_failed",
        code: "storage_unavailable",
      }),
    );
    assert.equal(
      writeHostDiagnosticRecord(blockingFile, {
        level: "error",
        component: "diagnostic_test",
        event: "write_failed",
        code: "storage_unavailable",
      }),
      false,
    );
    assert.equal(redactHostDiagnosticDetail("x\r\ny").includes("\n"), false);
  } finally {
    configureHostDiagnosticLog(null);
    await rm(root, { recursive: true, force: true });
  }
});

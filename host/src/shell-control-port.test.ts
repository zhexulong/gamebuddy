import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createShellControlPort, type ShellFetch } from "./shell-control-port.js";

const RELEASE_URL = "https://github.com/zhexulong/gamebuddy/releases/tag/v1.2.0";

function releasePayload(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    tag_name: "v1.2.0",
    html_url: RELEASE_URL,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fetchOnce(
  payload: unknown,
  calls: Array<{ url: string; init: RequestInit | undefined }> = [],
  status = 200,
): ShellFetch {
  return async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(payload, status);
  };
}

test("check-update reports a newer release, up-to-date, and unknown local version with validated GitHub URLs", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const newer = createShellControlPort({
    currentVersion: "v1.0.0",
    fetchImpl: fetchOnce(releasePayload(), calls),
  });
  const newerResult = await newer.dispatch("check-update", {});
  assert.equal(newerResult.status, "completed");
  assert.equal(newerResult.message, `v1.2.0 可用：${RELEASE_URL}`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.github.com/repos/zhexulong/gamebuddy/releases/latest");
  assert.ok(calls[0]!.init?.signal instanceof AbortSignal);
  assert.equal(calls[0]!.init?.credentials, "omit");
  const headers = calls[0]!.init?.headers as Record<string, string>;
  assert.equal(headers["User-Agent"], "GameBuddy");
  assert.equal(headers.Accept, "application/vnd.github+json");
  assert.equal(
    Object.keys(headers).some((name) => /authorization|cookie/i.test(name)),
    false,
  );

  const upToDate = createShellControlPort({
    currentVersion: "1.2.0",
    fetchImpl: fetchOnce(releasePayload()),
  });
  assert.deepEqual(await upToDate.dispatch("check-update", {}), {
    status: "completed",
    message: "当前已是最新版本 (v1.2.0)",
  });

  const unknown = createShellControlPort({
    currentVersion: "not-a-version",
    fetchImpl: fetchOnce(releasePayload()),
  });
  assert.deepEqual(await unknown.dispatch("check-update", {}), {
    status: "completed",
    message: `最新发布：v1.2.0 ${RELEASE_URL}`,
  });
});

test("check-update rejects non-GitHub URLs, invalid tags, non-200 responses, network failures, and oversize bodies", async () => {
  const invalidUrls = [
    "https://evil.example/zhexulong/gamebuddy/releases/tag/v1.2.0",
    "http://github.com/zhexulong/gamebuddy/releases/tag/v1.2.0",
    "https://github.com/other/gamebuddy/releases/tag/v1.2.0",
    "https://github.com/zhexulong/gamebuddy/",
  ];
  for (const htmlUrl of invalidUrls) {
    const port = createShellControlPort({
      currentVersion: "1.0.0",
      fetchImpl: fetchOnce(releasePayload({ html_url: htmlUrl })),
    });
    await assert.rejects(port.dispatch("check-update", {}), /update_check_url_invalid/, htmlUrl);
  }
  for (const tagName of ["latest", "v1.2", "1.2.3.4", "", "v1.2.3\nextra"]) {
    const port = createShellControlPort({
      currentVersion: "1.0.0",
      fetchImpl: fetchOnce(releasePayload({ tag_name: tagName })),
    });
    await assert.rejects(port.dispatch("check-update", {}), /update_check_version_invalid/, tagName);
  }

  const notFound = createShellControlPort({
    currentVersion: "1.0.0",
    fetchImpl: fetchOnce(releasePayload(), [], 404),
  });
  await assert.rejects(notFound.dispatch("check-update", {}), /update_check_request_failed/);

  const offline = createShellControlPort({
    currentVersion: "1.0.0",
    fetchImpl: async () => {
      throw new Error("network_down");
    },
  });
  await assert.rejects(offline.dispatch("check-update", {}), /network_down/);

  const oversize = createShellControlPort({
    currentVersion: "1.0.0",
    fetchImpl: async () =>
      new Response(`{"tag_name":"v1.2.0","html_url":"${RELEASE_URL}","padding":"${"x".repeat(128 * 1024)}"}`, {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });
  await assert.rejects(oversize.dispatch("check-update", {}), /update_check_response_too_large/);
});

test("open-diagnostics accepts an ordinary directory and refuses missing, file, and symlink paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-shell-diagnostics-"));
  try {
    const calls: string[] = [];
    const port = createShellControlPort({
      diagnosticsDir: root,
      openDirectory: (directory) => {
        calls.push(directory);
      },
    });
    assert.deepEqual(await port.dispatch("open-diagnostics", {}), {
      status: "completed",
      message: "已打开诊断目录",
    });
    assert.deepEqual(calls, [root]);

    const missing = createShellControlPort({
      diagnosticsDir: join(root, "missing"),
      openDirectory: () => {
        throw new Error("must_not_open");
      },
    });
    await assert.rejects(missing.dispatch("open-diagnostics", {}), /diagnostics_directory_unavailable/);

    const filePath = join(root, "file.txt");
    await writeFile(filePath, "not a directory", "utf8");
    const filePort = createShellControlPort({
      diagnosticsDir: filePath,
      openDirectory: () => {
        throw new Error("must_not_open");
      },
    });
    await assert.rejects(filePort.dispatch("open-diagnostics", {}), /diagnostics_directory_unavailable/);

    const linkPath = join(root, "linked-diagnostics");
    try {
      await symlink(root, linkPath, process.platform === "win32" ? "junction" : "dir");
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip("symbolic links are not permitted in this environment");
        return;
      }
      throw error;
    }
    const linkPort = createShellControlPort({
      diagnosticsDir: linkPath,
      openDirectory: () => {
        throw new Error("must_not_open");
      },
    });
    await assert.rejects(linkPort.dispatch("open-diagnostics", {}), /diagnostics_directory_unavailable/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("quit invokes the injected callback and the port reports its owner", async () => {
  let quitCalls = 0;
  const port = createShellControlPort({
    onQuit: () => {
      quitCalls += 1;
    },
  });
  assert.equal(port.owner, "spawned");
  assert.deepEqual(await port.dispatch("quit", { idempotencyKey: "idem-quit" }), { status: "accepted" });
  assert.equal(quitCalls, 1);
  assert.equal(createShellControlPort({ owner: "attached" }).owner, "attached");
});

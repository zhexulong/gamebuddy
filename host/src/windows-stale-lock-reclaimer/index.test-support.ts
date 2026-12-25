import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { createReclaimerCapability, type SpawnHelper, type WindowsStaleLockReclaimerCapability } from "./internal.js";
import type { WindowsStaleLockReclaimerRequest } from "./index.js";

/** Test-compilation-only capability factory; production entry neither imports nor exposes it. */
export function createTestWindowsStaleLockReclaimer(spawnHelper: SpawnHelper): WindowsStaleLockReclaimerCapability {
  return createReclaimerCapability({ executable: "test-only-helper", reclaimOnNonWindows: true, spawnHelper });
}

/**
 * Deterministic persistent helper child for suites whose subject is the Host lock
 * policy rather than the native binary. It mirrors the helper's newline-framed
 * session: one response line per request line, staying open between requests until
 * killed (or stdin EOF), and it answers the request bytes with the same frozen JSON
 * response shape. `kill` closes asynchronously so the session's terminating phase
 * is exercised through its real close event rather than a synchronous re-entry.
 */
export function createPersistentWindowsStaleLockHelperChild(
  respond: (request: WindowsStaleLockReclaimerRequest) => Promise<string> | string,
  options: Readonly<{ lifecycle?: string[] }> = {},
): ChildProcess {
  const lifecycle = options.lifecycle ?? [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => {
      lifecycle.push("killed");
      queueMicrotask(() => {
        lifecycle.push("closed");
        child.emit("close", null, "SIGKILL");
      });
      return true;
    },
  });
  let buffer = "";
  let tail: Promise<void> = Promise.resolve();
  const answer = (line: string): void => {
    tail = tail.then(async () => {
      let result = "indeterminate";
      try {
        result = await respond(JSON.parse(line) as WindowsStaleLockReclaimerRequest);
      } catch {
        result = "indeterminate";
      }
      if (child.stdout.writableEnded) return;
      child.stdout.write(`${JSON.stringify({ schemaVersion: 1, result })}\n`);
    });
  };
  const drain = (text: string, final: boolean): void => {
    buffer += text;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.length > 0) answer(line);
      newline = buffer.indexOf("\n");
    }
    if (final && buffer.trim().length > 0) {
      answer(buffer.trim());
      buffer = "";
    }
  };
  child.stdin.setEncoding("utf8");
  child.stdin.on("data", (chunk: string) => drain(chunk, false));
  child.stdin.on("end", () => drain("", true));
  return child as unknown as ChildProcess;
}

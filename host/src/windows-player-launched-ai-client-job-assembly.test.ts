import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import {
  findValidCachedJobAssembly,
  resolveWindowsPlayerLaunchedJobCompiler,
} from "./windows-player-launched-ai-client-job-assembly.js";

const sha256 = (contents: Buffer): string => createHash("sha256").update(contents).digest("hex");

test("findValidCachedJobAssembly accepts only a cached DLL matching its content digest", async () => {
  const root = await canonicalTestRoot("gamebuddy-helper-cache-");
  try {
    const sourceDigest = "a".repeat(64);
    const bytes = Buffer.from("compiled-helper");
    const valid = join(root, `${sourceDigest}.${sha256(bytes)}.dll`);
    await writeFile(valid, bytes);
    await writeFile(join(root, `${sourceDigest}.${sha256(Buffer.from("other"))}.dll`), Buffer.from("corrupted"));
    await writeFile(join(root, `${sourceDigest}.${"b".repeat(64)}.dll`), Buffer.alloc(0));
    assert.equal(findValidCachedJobAssembly(root, sourceDigest), valid);
    await writeFile(valid, Buffer.from("tampered"));
    assert.equal(findValidCachedJobAssembly(root, sourceDigest), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveWindowsPlayerLaunchedJobCompiler names a missing system root and compiler separately", async () => {
  assert.throws(() => resolveWindowsPlayerLaunchedJobCompiler({}), /windows_dotnet_framework_unavailable/u);
  const root = await canonicalTestRoot("gamebuddy-helper-compiler-");
  try {
    const environment = { SystemRoot: root };
    assert.throws(
      () => resolveWindowsPlayerLaunchedJobCompiler(environment),
      /windows_dotnet_framework_compiler_unavailable/u,
    );
    const compiler = join(root, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    await mkdir(dirname(compiler), { recursive: true });
    await writeFile(compiler, "");
    assert.equal(resolveWindowsPlayerLaunchedJobCompiler(environment), compiler);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  admitStardewInstallation,
  recheckAdmittedStardewInstallation,
  STARDEW_REPARSE_POINT_REFUSED,
  type AdmittedStardewInstallation,
} from "./games/stardew/stardew-installation-admission.js";
import { consumeAdmittedStardewInstallation } from "./games/stardew/stardew-installation-admission.core.js";
import { readSourceShape } from "./test-support/source-shape.test-support.js";
import { createTestWindowsReparseInspector } from "./windows-reparse-inspector/index.test-support.js";
import type { WindowsPathObjectIdentity } from "./windows-reparse-inspector/index.js";

const candidate = "C:\\Games\\Stardew Valley";
const executable = `${candidate}\\StardewModdingAPI.exe`;
const volumeIdentity = "0123456789abcdef";

function identity(
  objectKind: "directory" | "regular_file",
  fileId: string,
  overrides: Partial<WindowsPathObjectIdentity> = {},
): WindowsPathObjectIdentity {
  return Object.freeze({ objectKind, isReparsePoint: false, volumeIdentity, fileId, ...overrides });
}

function validChain(): readonly WindowsPathObjectIdentity[] {
  return Object.freeze([
    identity("directory", "00000000000000000000000000000001"),
    identity("directory", "00000000000000000000000000000002"),
    identity("directory", "00000000000000000000000000000003"),
    identity("regular_file", "00000000000000000000000000000004"),
  ]);
}

test("equal successive clean chains mint only a frozen, empty, nominal capability", async () => {
  const observed: unknown[] = [];
  const inspector = chainInspector([validChain(), validChain()], observed);

  const admitted = await admitStardewInstallation(inspector, candidate);

  assert.equal(Object.isFrozen(admitted), true);
  assert.deepEqual(Reflect.ownKeys(admitted), []);
  assert.equal(Object.getPrototypeOf(admitted), Object.prototype);
  assert.deepEqual(observed, [chainRequest(executable), chainRequest(executable)]);
  assert.notEqual(admitted, Object.freeze({}) as AdmittedStardewInstallation);
});

test("admission performs exactly two consecutive inspections with no search or fallback", async () => {
  const observed: unknown[] = [];
  const inspector = chainInspector([validChain(), validChain(), validChain()], observed);

  await admitStardewInstallation(inspector, candidate);

  assert.equal(observed.length, 2);
  assert.deepEqual(observed, [chainRequest(executable), chainRequest(executable)]);
});

test("strict candidates reject before invoking the inspector and expose one redacted error", async () => {
  const badCandidates = [
    "",
    "relative\\Stardew Valley",
    ".\\Stardew Valley",
    "C:\\Games\\..\\Stardew Valley",
    "C:\\Games\\.\\Stardew Valley",
    "C:\\Games\\",
    "C:\\Games\\Stardew Valley\\",
    "C:/Games/Stardew Valley",
    "\\\\server\\share\\Stardew Valley",
    "\\\\?\\C:\\Games\\Stardew Valley",
    "\\\\.\\C:\\Games\\Stardew Valley",
    "C:\\Games\\StardewModdingAPI.exe",
    "C:\\Games\\bad|name",
    "C:\\Games\\CON",
    "C:\\Games\\NUL.txt",
  ];
  for (const value of badCandidates) {
    let invoked = false;
    const inspector = chainInspector([validChain(), validChain()], [], () => {
      invoked = true;
    });
    await rejectsRedacted(() => admitStardewInstallation(inspector, value));
    assert.equal(invoked, false, value);
  }
});

test("the production platform guard cannot be weakened by the test inspector", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  assert.equal(
    typeof descriptor?.value,
    "string",
    "the platform guard is read from a data property this case can redefine; anything else cannot be weakened deliberately",
  );
  if (descriptor === undefined) return;
  try {
    Object.defineProperty(process, "platform", { ...descriptor, value: "linux" });
    const inspector = chainInspector([validChain(), validChain()], []);
    await rejectsRedacted(() => admitStardewInstallation(inspector, candidate));
  } finally {
    Object.defineProperty(process, "platform", descriptor);
  }
});

test("malformed chains, wrong kinds, and reparse objects all fail closed", async () => {
  const malformedLength = validChain().slice(0, 3);
  const wrongAncestor = replace(validChain(), 1, identity("regular_file", "00000000000000000000000000000002"));
  const wrongLeaf = replace(validChain(), 3, identity("directory", "00000000000000000000000000000004"));
  const malformedIdentity = replace(
    validChain(),
    1,
    Object.freeze({
      objectKind: "directory",
      isReparsePoint: false,
      volumeIdentity,
      fileId: "not-an-id",
    }) as WindowsPathObjectIdentity,
  );
  const mixedVolume = replace(
    validChain(),
    1,
    identity("directory", "00000000000000000000000000000002", {
      volumeIdentity: "fedcba9876543210",
    }),
  );

  for (const chain of [malformedLength, wrongAncestor, wrongLeaf, malformedIdentity, mixedVolume]) {
    await rejectsRedacted(() => admitStardewInstallation(chainInspector([chain, chain], []), candidate));
  }
});

/**
 * A reparse point in the chain is refused by its own name, and nothing else is.
 *
 * The refusals were one message: a shortcut, a junction or an MO2 virtual folder was
 * reported exactly as a malformed chain or a forged capability, so the player read the
 * generic "this folder cannot be used" with no hint that the cause was the path itself.
 * The two are now distinct, and the boundary is asserted from both sides: a reparse
 * point (ancestor or the mod-loader leaf) mints the reparse refusal, while every other
 * inadmissible chain keeps the unnamed one.
 */
test("a reparse point in the chain is its own refusal, and other inadmissible chains keep the unnamed one", async () => {
  const reparseAncestor = replace(
    validChain(),
    1,
    identity("directory", "00000000000000000000000000000002", { isReparsePoint: true }),
  );
  const reparseLeaf = replace(
    validChain(),
    3,
    identity("regular_file", "00000000000000000000000000000004", { isReparsePoint: true }),
  );

  for (const chain of [reparseAncestor, reparseLeaf]) {
    await assert.rejects(
      () => admitStardewInstallation(chainInspector([chain, chain], []), candidate),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, STARDEW_REPARSE_POINT_REFUSED);
        assert.equal(error.message.includes("Stardew"), false);
        assert.equal(error.message.includes(volumeIdentity), false);
        return true;
      },
    );
  }
  // The neighbouring refusals did not acquire the new name: a chain of the wrong length, a
  // wrong object kind and a malformed identity stay the unnamed admission failure.
  for (const chain of [
    validChain().slice(0, 3),
    replace(validChain(), 1, identity("regular_file", "00000000000000000000000000000002")),
    replace(validChain(), 3, identity("directory", "00000000000000000000000000000004")),
  ]) {
    await rejectsRedacted(() => admitStardewInstallation(chainInspector([chain, chain], []), candidate));
  }
});

test("replacement between the first and second chain fails for every identity field", async () => {
  const base = validChain();
  const replacements = [
    replace(base, 2, identity("directory", "ffffffffffffffffffffffffffffffff")),
    replace(base, 2, identity("directory", "00000000000000000000000000000003", { volumeIdentity: "fedcba9876543210" })),
    replace(base, 3, identity("directory", "00000000000000000000000000000004")),
  ];

  for (const second of replacements) {
    await rejectsRedacted(() => admitStardewInstallation(chainInspector([base, second], []), candidate));
  }
  // A reparse point that appears only in the second read is a reparse refusal, not an unnamed
  // one: the path really does resolve through a link, which is the fact the player can act on.
  await assert.rejects(
    () =>
      admitStardewInstallation(
        chainInspector(
          [base, replace(base, 2, identity("directory", "00000000000000000000000000000003", { isReparsePoint: true }))],
          [],
        ),
        candidate,
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, STARDEW_REPARSE_POINT_REFUSED);
      return true;
    },
  );
});

test("nonidentical volume and object kind across otherwise valid successive chains fail", async () => {
  const base = validChain();
  const volumeReplacement = replace(
    base,
    3,
    identity("regular_file", "00000000000000000000000000000004", {
      volumeIdentity: "fedcba9876543210",
    }),
  );
  const kindReplacement = replace(base, 3, identity("directory", "00000000000000000000000000000004"));

  await rejectsRedacted(() => admitStardewInstallation(chainInspector([base, volumeReplacement], []), candidate));
  await rejectsRedacted(() => admitStardewInstallation(chainInspector([base, kindReplacement], []), candidate));
});

test("helper failure, forged inspector, and absent inspector all map to one redacted failure", async () => {
  const failedHelper = createTestWindowsReparseInspector(() => {
    throw new Error(`missing ${executable}`);
  });
  await rejectsRedacted(() => admitStardewInstallation(failedHelper, candidate));
  await rejectsRedacted(() => admitStardewInstallation(Object.freeze({}), candidate));
  await rejectsRedacted(() => admitStardewInstallation(undefined as never, candidate));
});

test("controlled-use seam fresh-rereads the same private chain without leaking it", async () => {
  const observed: unknown[] = [];
  const inspector = chainInspector([validChain(), validChain(), validChain()], observed);
  const admitted = await admitStardewInstallation(inspector, candidate);
  await recheckAdmittedStardewInstallation(admitted);
  assert.deepEqual(observed, [chainRequest(executable), chainRequest(executable), chainRequest(executable)]);
});

test("controlled-use seam rejects forged capability and changed identity", async () => {
  await rejectsRedacted(() => recheckAdmittedStardewInstallation(Object.freeze({}) as AdmittedStardewInstallation));
  const base = validChain();
  const changed = replace(base, 2, identity("directory", "ffffffffffffffffffffffffffffffff"));
  const admitted = await admitStardewInstallation(chainInspector([base, base, changed], []), candidate);
  await rejectsRedacted(() => recheckAdmittedStardewInstallation(admitted));
});

test("controlled-use seam fresh-rereads and passes only root/executable to its callback", async () => {
  const observed: unknown[] = [];
  const inspector = chainInspector([validChain(), validChain(), validChain()], observed);
  const admitted = await admitStardewInstallation(inspector, candidate);
  let callbackSeen: unknown;

  const result = await consumeAdmittedStardewInstallation(admitted, (root, executable) => {
    callbackSeen = { root, executable };
    return "callback-result";
  });

  assert.equal(result, "callback-result");
  assert.deepEqual(callbackSeen, { root: candidate, executable });
  assert.deepEqual(observed, [chainRequest(executable), chainRequest(executable), chainRequest(executable)]);
});

test("controlled-use seam rejects forged/absent installation before callback and stays redacted", async () => {
  let called = false;
  await rejectsRedacted(() =>
    consumeAdmittedStardewInstallation(Object.freeze({}) as AdmittedStardewInstallation, () => {
      called = true;
      return undefined;
    }),
  );
  await rejectsRedacted(() =>
    consumeAdmittedStardewInstallation(undefined as never, () => {
      called = true;
      return undefined;
    }),
  );
  assert.equal(called, false);
});

test("controlled-use seam rejects changed identity before callback with zero callback runs", async () => {
  const base = validChain();
  const changed = replace(base, 2, identity("directory", "ffffffffffffffffffffffffffffffff"));
  const admitted = await admitStardewInstallation(chainInspector([base, base, changed], []), candidate);
  let called = false;
  await rejectsRedacted(() =>
    consumeAdmittedStardewInstallation(admitted, () => {
      called = true;
      return undefined;
    }),
  );
  assert.equal(called, false);
});

test("production source exposes no owner launch helper or raw launch input callback", async () => {
  const source = await readFile(new URL("./games/stardew/stardew-installation-admission.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /test-support|export function (?:read|get).*Admitted/);
  assert.doesNotMatch(source, /StardewOwnedPlayerHostBootstrap|LaunchPlayerHostInput|consumePlayerHostLaunch/);
  assert.doesNotMatch(source, /launchFreshAdmittedStardewPlayerHost|executable:\s*state|cwd:\s*state/);
  assert.doesNotMatch(source, /export function launchOwnedPlayerHost/);
  assert.doesNotMatch(source, /consumeAdmittedStardewInstallation/);
  assert.match(source, /stardew-installation-admission\.core\.js/);
  const { shape: coreSource } = readSourceShape(
    new URL("./games/stardew/stardew-installation-admission.core.js", import.meta.url),
  );
  assert.match(coreSource, /export (?:async )?function consumeAdmittedStardewInstallation/);
  assert.match(coreSource, /later launch authority must inspect the path identity chain again/);
});

test("neutral admission core is imported only by the public facade, the private composer core, and the admission test", async () => {
  const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  // The admission test is one of the three allowed importers; naming itself from the running module keeps that fact
  // true across a rename without loosening what the assertion forbids.
  const thisTestLeaf = basename(fileURLToPath(import.meta.url)).replace(/\.js$/u, ".ts");
  const leaves = (await readdir(sourceRoot, { recursive: true }))
    .map((leaf) => leaf.replaceAll("\\", "/"))
    .filter((leaf) => leaf.endsWith(".ts"));
  const coreImporters: string[] = [];
  const controlledUseInFiles: string[] = [];
  for (const leaf of leaves) {
    const source = await readFile(join(sourceRoot, leaf), "utf8");
    if (/from\s+["'][^"']*stardew-installation-admission\.core\.js["']/.test(source)) {
      coreImporters.push(leaf);
    }
    if (source.includes("consumeAdmittedStardewInstallation")) {
      controlledUseInFiles.push(leaf);
    }
  }
  assert.deepEqual(
    coreImporters.sort(),
    [
      "games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
      "games/stardew/stardew-installation-admission.ts",
      thisTestLeaf,
    ].sort(),
  );
  // The callback/raw-root/executable controlled use is declared only in the
  // neutral core and imported only by the private composer core and the
  // dedicated admission test adapter; no general production caller reaches it.
  assert.deepEqual(
    controlledUseInFiles.sort(),
    [
      "games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.ts",
      "games/stardew/stardew-installation-admission.core.ts",
      thisTestLeaf,
    ].sort(),
  );
});

function chainInspector(
  chains: readonly (readonly WindowsPathObjectIdentity[])[],
  observed: unknown[],
  onInvoke: () => void = () => undefined,
) {
  let index = 0;
  return createTestWindowsReparseInspector(() => {
    onInvoke();
    const chain = chains[index++];
    if (chain === undefined) throw new Error("unexpected_inspection");
    return strictChild(chainResponse(chain), observed);
  });
}

function replace(
  chain: readonly WindowsPathObjectIdentity[],
  index: number,
  value: WindowsPathObjectIdentity,
): readonly WindowsPathObjectIdentity[] {
  const copy = [...chain];
  copy[index] = value;
  return Object.freeze(copy);
}

function chainRequest(path: string): object {
  return { schemaVersion: 2, operation: "inspect_path_chain_v2", path };
}

function chainResponse(components: readonly WindowsPathObjectIdentity[]): string {
  return `${JSON.stringify({ schemaVersion: 2, operation: "inspect_path_chain_v2", status: "ok", components })}\n`;
}

function strictChild(response: string, observed: unknown[]): ChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  });
  child.stdin.on("data", (input: Buffer) => {
    observed.push(JSON.parse(input.toString("utf8")));
    child.stdout.end(response);
    child.stderr.end();
    queueMicrotask(() => child.emit("close", 0, null));
  });
  return child as unknown as ChildProcess;
}

async function rejectsRedacted(operation: () => Promise<unknown>): Promise<void> {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "stardew_installation_admission_failed");
    assert.equal(error.message.includes("Stardew"), false);
    assert.equal(error.message.includes(volumeIdentity), false);
    return true;
  });
}

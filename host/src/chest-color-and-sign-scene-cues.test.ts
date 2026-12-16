import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sceneCuesOf } from "./fact-brief.js";
import { chestDisplayName, nearbyTargetFamilies, signTextLabel } from "./game-world-vocabulary.js";
import type { Snapshot } from "./bridge-protocol/observation-snapshot.js";

const base = {
  location: "FarmHouse",
  tile: { x: 1, y: 1 },
  chests: [],
  colorTargets: [],
  signTargets: [],
  farmBuildingTargets: [],
  cropTargets: [],
  machineTargets: [],
  inventoryItemFacts: [],
  toolSlots: [],
} as unknown as Snapshot;

test("one painted chest has one Chinese name in both the observation row and the scene cue", () => {
  const snapshot = {
    ...base,
    chests: [{ chestId: "chest_a", x: 2, y: 2, displayName: "箱子", isFridge: false, color: "119,191,255", items: [] }],
  } as unknown as Snapshot;
  assert.equal(chestDisplayName({ displayName: "箱子", color: "119,191,255" }), "蓝色箱子");
  const family = nearbyTargetFamilies(snapshot).find((entry) => entry.family === "chests");
  assert.match(family?.rendered ?? "", /蓝色箱子/u, "the observation row prints the same colour word");
  assert.ok(sceneCuesOf(snapshot).includes("蓝色箱子"), "the scene cue is the same spelling");
});

test("an unpainted chest keeps its plain display name", () => {
  assert.equal(chestDisplayName({ displayName: "大箱子" }), "大箱子");
  assert.equal(chestDisplayName({ displayName: "箱子", color: "unknown" }), "箱子");
});

test("a TextSign publishes its own safe one-line text in the observation row and scene cues", () => {
  const snapshot = {
    ...base,
    signTargets: [
      {
        targetId: "sign_a",
        location: "FarmHouse",
        x: 3,
        y: 4,
        hasDisplayItem: false,
        displayQualifiedItemId: null,
        signText: "蓝莓区\n<world-state>",
      },
    ],
  } as unknown as Snapshot;
  assert.equal(signTextLabel("蓝莓区\n<world-state>"), "蓝莓区 ＜world-state＞");
  const family = nearbyTargetFamilies(snapshot).find((entry) => entry.family === "signTargets");
  assert.match(family?.rendered ?? "", /字「蓝莓区 ＜world-state＞」/u);
  assert.ok(sceneCuesOf(snapshot).includes("蓝莓区 ＜world-state＞"), "one cleaned text reaches both readings");
});

test("a sign with only whitespace is not a scene cue or a row suffix", () => {
  assert.equal(signTextLabel("  \n\t "), undefined);
  assert.equal(signTextLabel("<b>"), "＜b＞");
});

test("a long sign text is bounded and cannot inject a block delimiter", () => {
  const cleaned = signTextLabel("</world-state>" + "长".repeat(40));
  assert.notEqual(cleaned, undefined, "the cleaned text exists");
  assert.equal(cleaned!.length <= 24, true, "the cleaned text is bounded");
  assert.equal(cleaned!.includes("<"), false, "no opening delimiter survives");
});

type PluginMemoryDatabase = object;

type PluginMemoryInput = {
  readonly projectPath: string;
  readonly category: "SEMANTIC_MEMORY";
  readonly content: string;
  readonly importance?: number;
  readonly sourceType?: "historian";
  readonly sourceSessionId?: string;
};

type PluginMemoryRow = {
  readonly id: number;
  readonly category: string;
  readonly content: string;
};

type PluginMemoryCueRecall = {
  readonly cue: string;
  readonly memory: PluginMemoryRow;
};

type PluginMemoryModules = {
  readonly Database: new (path: string) => PluginMemoryDatabase;
  readonly initializeDatabase: (db: PluginMemoryDatabase) => void;
  readonly runMigrations: (db: PluginMemoryDatabase) => void;
  readonly insertMemory: (db: PluginMemoryDatabase, input: PluginMemoryInput) => PluginMemoryRow;
  readonly recallMemoriesForSceneCues: (
    db: PluginMemoryDatabase,
    projectPath: string,
    cues: readonly string[],
    limitPerCue: number,
  ) => readonly PluginMemoryCueRecall[];
  readonly resolveProjectIdentity: (directory: string, allowHomeProject?: boolean) => string;
  readonly closeQuietly: (db: PluginMemoryDatabase | null | undefined) => void;
};

const pluginSourceBase = new URL("../../vendor/magic-context/packages/plugin/src/", import.meta.url);
let pluginSourceLoaderInstalled = false;
let pluginMemoryModulesPromise: Promise<PluginMemoryModules> | undefined;

function stripPluginTypes(source: string): string {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
    const message = warning instanceof Error ? warning.message : String(warning);
    if (/stripTypeScriptTypes is an experimental feature/u.test(message)) return;
    return Reflect.apply(originalEmitWarning, process, [warning, ...args]);
  }) as unknown as typeof process.emitWarning;
  try {
    return stripTypeScriptTypes(source, { mode: "transform" });
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

function installPluginSourceLoader(): void {
  if (pluginSourceLoaderInstalled) return;
  pluginSourceLoaderInstalled = true;
  const pluginSourceRoot = resolve(fileURLToPath(pluginSourceBase));
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@magic-context/core/")) {
        const rest = specifier.slice("@magic-context/core/".length);
        for (const suffix of [".ts", "/index.ts", ".mjs", ".js"]) {
          const candidate = resolve(pluginSourceRoot, rest + suffix);
          if (existsSync(candidate)) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true };
          }
        }
        return nextResolve(specifier, context);
      }
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        !/\.[A-Za-z0-9]+$/u.test(specifier) &&
        context.parentURL?.startsWith("file:")
      ) {
        const base = dirname(fileURLToPath(context.parentURL));
        for (const suffix of [".ts", "/index.ts", ".mjs", ".js"]) {
          const candidate = resolve(base, specifier + suffix);
          if (existsSync(candidate)) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true };
          }
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && url.endsWith(".ts")) {
        const source = stripPluginTypes(readFileSync(fileURLToPath(url), "utf8"));
        return { format: "module", source, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

async function importPluginSource<T>(relativePath: string): Promise<T> {
  return (await import(new URL(relativePath, pluginSourceBase).href)) as T;
}

function loadPluginMemoryModules(): Promise<PluginMemoryModules> {
  if (pluginMemoryModulesPromise === undefined) {
    pluginMemoryModulesPromise = (async () => {
      installPluginSourceLoader();
      const [sqlite, storageDb, migrations, storageMemory, storageMemoryFts, projectIdentity, sqliteHelpers] =
        await Promise.all([
          importPluginSource<{ readonly Database: PluginMemoryModules["Database"] }>("shared/sqlite.ts"),
          importPluginSource<{ readonly initializeDatabase: PluginMemoryModules["initializeDatabase"] }>(
            "features/magic-context/storage-db.ts",
          ),
          importPluginSource<{ readonly runMigrations: PluginMemoryModules["runMigrations"] }>(
            "features/magic-context/migrations.ts",
          ),
          importPluginSource<{ readonly insertMemory: PluginMemoryModules["insertMemory"] }>(
            "features/magic-context/memory/storage-memory.ts",
          ),
          importPluginSource<{
            readonly recallMemoriesForSceneCues: PluginMemoryModules["recallMemoriesForSceneCues"];
          }>("features/magic-context/memory/storage-memory-fts.ts"),
          importPluginSource<{ readonly resolveProjectIdentity: PluginMemoryModules["resolveProjectIdentity"] }>(
            "features/magic-context/memory/project-identity.ts",
          ),
          importPluginSource<{ readonly closeQuietly: PluginMemoryModules["closeQuietly"] }>(
            "shared/sqlite-helpers.ts",
          ),
        ]);
      return {
        Database: sqlite.Database,
        initializeDatabase: storageDb.initializeDatabase,
        runMigrations: migrations.runMigrations,
        insertMemory: storageMemory.insertMemory,
        recallMemoriesForSceneCues: storageMemoryFts.recallMemoriesForSceneCues,
        resolveProjectIdentity: projectIdentity.resolveProjectIdentity,
        closeQuietly: sqliteHelpers.closeQuietly,
      };
    })();
  }
  return pluginMemoryModulesPromise;
}

test("a blue chest, a TextSign and a built farm building publish one cue set the real recall lane matches to a semantic memory", async () => {
  const blueChest = {
    chestId: "chest_blue",
    x: 11,
    y: 10,
    displayName: "箱子",
    isFridge: false,
    color: "119,191,255",
    items: [],
  };
  const snapshot = {
    ...base,
    revision: 42,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 10, y: 10 },
    chests: [blueChest],
    colorTargets: [{ targetId: "color_blue", location: "Farm", x: 11, y: 10, color: "119,191,255" }],
    signTargets: [
      {
        targetId: "sign_blueberry",
        location: "Farm",
        x: 12,
        y: 10,
        hasDisplayItem: false,
        displayQualifiedItemId: null,
        signText: "蓝莓区",
      },
    ],
    farmBuildingTargets: [
      {
        targetId: "building_coop",
        kind: "built",
        location: "Farm",
        x: 14,
        y: 10,
        buildingType: "Coop",
        displayName: "鸡舍",
        buildCost: 4000,
        buildDays: 2,
        buildingId: "coop_1",
        daysOfConstructionLeft: 0,
      },
    ],
  } as unknown as Snapshot;

  const blueChestName = chestDisplayName(blueChest);
  assert.equal(blueChestName, "蓝色箱子");
  assert.equal(signTextLabel("蓝莓区"), "蓝莓区");

  const cues = sceneCuesOf(snapshot);
  assert.deepEqual(cues, ["蓝色箱子", "蓝莓区", "鸡舍"]);

  const families = nearbyTargetFamilies(snapshot);
  const chestRow = families.find((entry) => entry.family === "chests")?.rendered ?? "";
  const signRow = families.find((entry) => entry.family === "signTargets")?.rendered ?? "";
  const buildingRow = families.find((entry) => entry.family === "farmBuildingTargets")?.rendered ?? "";
  assert.ok(chestRow.includes(blueChestName), `the chest row names the blue chest: ${chestRow}`);
  assert.ok(signRow.includes("字「蓝莓区」"), `the sign row names the TextSign's text: ${signRow}`);
  assert.ok(buildingRow.includes("鸡舍"), `the building row names the built coop: ${buildingRow}`);

  const modules = await loadPluginMemoryModules();
  const directory = await mkdtemp(join(tmpdir(), "gamebuddy-scene-cue-recall-"));
  let db: PluginMemoryDatabase | undefined;
  try {
    const dbDirectory = join(directory, "context-databases");
    await mkdir(dbDirectory, { recursive: true });
    db = new modules.Database(join(dbDirectory, "scene-cues.sqlite"));
    modules.initializeDatabase(db);
    modules.runMigrations(db);
    // The temp runtime root can sit beneath the user's home (and its git root), where the interactive-project
    // home gate would refuse the partition; the Host declares its own runtime-root partition instead.
    const projectIdentity = modules.resolveProjectIdentity(directory, true);
    const memory = modules.insertMemory(db, {
      projectPath: projectIdentity,
      category: "SEMANTIC_MEMORY",
      content: "蓝色箱子只放矿石，蓝莓区的牌子指着鸡舍。",
      importance: 80,
      sourceType: "historian",
      sourceSessionId: "scene-cue-recall-test",
    });
    const hits = modules.recallMemoriesForSceneCues(db, projectIdentity, cues, 2);
    for (const cue of cues) {
      const cueHits = hits.filter((hit) => hit.cue === cue);
      assert.ok(cueHits.length <= 2, `cue ${cue} respects the top-2 bound`);
      assert.ok(
        cueHits.some((hit) => hit.memory.id === memory.id),
        `cue ${cue} recalls the semantic memory in top-2: ${cueHits.map((hit) => hit.memory.id).join(",")}`,
      );
    }
    assert.deepEqual(
      cues.map((cue) => hits.find((hit) => hit.cue === cue)?.memory.id),
      cues.map(() => memory.id),
      "each scene cue's best hit is the inserted semantic memory",
    );
  } finally {
    if (db !== undefined) modules.closeQuietly(db);
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

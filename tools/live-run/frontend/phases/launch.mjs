// Phase launch: drive the product's OWN entry (the pinned worktree's tools/desktop-composition-launch.mjs
// ::launchDesktopCompositionGateChild — the tracked authority; never rewritten) against a fresh gate-owned
// run root, open the product page in a private CDP Edge, wait for the app to mount, then hold until the
// stop flag appears. The run root is NEVER deleted; it is kept for the report. Only after the flag does
// this phase tear down processes and write the post-run isolation measurement.
//
// Invocation:  node phases/launch.mjs <path-to-run.json> [<cdp-port>]
// The launcher this drives takes no CDP port, so this phase claims the run's port with a named lock
// (lib/cdp-port-lock.mjs) for the run's whole life: a second run waits by name instead of letting its
// Edge answer on the first run's endpoint. Every exit path tears down only the pids this run started.
// The deployment manifest's `runtimeRoot` is set to the launcher's OWN declared data root
// (desktopCompositionMutableRootPaths(root).data) — never overridden to the temp root, which is what
// made the declared layout look unused in older one-off runs.
import { access, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { appendFileSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runPaths, loadRunConfig } from "../lib/config.mjs";
import { COMPANION_LOCALE } from "../../../../packages/stardew-tooling/src/companion-locale.mjs";
import { acquireCdpPortLock, cdpPortLockDir } from "../lib/cdp-port-lock.mjs";
import { seedRunConnection } from "../lib/seed-connection.mjs";
import { seedRunLocale } from "../lib/seed-locale.mjs";
import { seedRunPreset } from "../lib/preset-seed.mjs";
import { processRow } from "../lib/process-table.mjs";
import {
  MACHINE_NOT_QUIET,
  MACHINE_NOT_QUIET_UNREADABLE,
  describeQuietRefusal,
  machineQuietReading,
} from "../lib/machine-quiet.mjs";
import { startWireCapture } from "../lib/wire-capture.mjs";

const run = loadRunConfig({ runConfigFile: process.argv[2] });
if (run === null) throw new Error(`run_config_unreadable:${process.argv[2]}`);
// The RUN CONFIG is the authority for the port: `--cdp-port` (or `GB_SHOTS_CDP_PORT`) is resolved once by
// `run.mjs` and saved there, and every reader of the port - the capture phase, `cleanup`, and the run's own
// leftovers assertion - reads the same saved value. Taking argv here first would let a hand-set port
// diverge from the one the run recorded, measured 2026-11-15: `--cdp-port 9345` claimed 9341, so the
// post-run assertion asked about a port the run never used.
const cdpPort = Number(run.cdpPort ?? process.argv[3] ?? process.env.GB_SHOTS_CDP_PORT ?? 9341);
const paths = runPaths(run);

const LOG = paths.launchLog;
const say = (...parts) => {
  const line = parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ");
  appendFileSync(LOG, `${line}\n`);
};

const redactUrl = (url) => String(url).replace(/boot=[^&]*/u, "boot=<redacted>");

async function readCdpTargets(port) {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  } catch {
    return null;
  }
}

// Every process this phase spawns is tracked here and torn down as a tree, by pid only - never by
// image name or command-line pattern. `taskkill /T` takes the process's own children with it (the
// Host's helper processes, Edge's renderer/GPU children), which a bare `kill()` leaves running. The
// bracket is registered once so no exit path - normal, failed or thrown - can skip it; a pid already
// reported exited is never killed again, so a recycled pid can never be hit.
const startedChildren = new Set();
function trackChild(child) {
  startedChildren.add(child);
  return child;
}
function killPidTree(pid) {
  const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  if (result.error !== undefined) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}
function killStartedChildren() {
  for (const child of startedChildren) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    killPidTree(child.pid);
  }
  startedChildren.clear();
}
process.once("exit", killStartedChildren);

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function walkFiles(root) {
  const out = [];
  const visit = async (dir) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  await visit(root);
  return out;
}

async function newestUnder(root) {
  let newest = null;
  for (const file of await walkFiles(root)) {
    let info;
    try {
      info = await stat(file);
    } catch {
      continue;
    }
    if (newest === null || info.mtimeMs > newest.mtimeMs) newest = { mtimeMs: info.mtimeMs, path: file };
  }
  return newest;
}

async function fingerprint(prod) {
  const tavern = join(prod, "data", "tavern");
  const files = await walkFiles(prod);
  const newest = await newestUnder(tavern);
  return {
    gameBuddyExists: await exists(prod),
    fileCount: files.length,
    tavernExists: await exists(tavern),
    newestTavernMtimeMs: newest === null ? null : newest.mtimeMs,
    newestTavernPath: newest === null ? null : newest.path,
  };
}

async function cdpEvaluate(wsUrl, expression) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  let nextId = 1;
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", (event) =>
      reject(new Error(`cdp socket error: ${String(event?.message ?? event)}`)),
    );
  });
  socket.addEventListener("message", (event) => {
    let value;
    try {
      value = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const settle = pending.get(value.id);
    if (settle === undefined) return;
    pending.delete(value.id);
    settle(value);
  });
  await opened;
  const id = nextId++;
  const answer = await new Promise((resolve, reject) => {
    pending.set(id, resolve);
    setTimeout(() => reject(new Error("cdp evaluate timeout")), 15000);
    socket.send(
      JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true, awaitPromise: true },
      }),
    );
  });
  socket.close();
  if (answer.error !== undefined) throw new Error(`cdp error: ${JSON.stringify(answer.error)}`);
  return answer.result?.result?.value;
}

async function main() {
  await writeFile(LOG, "", "utf8");
  await rm(paths.stopFlag, { force: true });
  await rm(paths.launchStateFile, { force: true });

  say(`=== SHOTS LAUNCH (tag ${run.tag}, pinned ${run.commit}, no overlay; run root KEPT) ===`);
  say("worktree:", paths.worktree);
  say("artifact:", paths.artifact);
  say("run root (KEPT, never removed):", paths.runRoot);
  say("cdp port:", cdpPort);
  say("cdp lock:", cdpPortLockDir(cdpPort));

  /*
   * THE MACHINE ITSELF, BEFORE ANYTHING OF THIS RUN IS LAUNCHED.
   *
   * A game already running on this machine makes every launch measurement a reading of two games at once:
   * SMAPI writes ONE log file for every game on the machine, the product's save folder and game install are
   * machine-wide, and `ROUND33` measured the result - three `StardewModdingAPI` processes in the launch
   * chain's "a game process exists" rung, another lane's save name quoted as this run's loaded world, and a
   * red (`cabin_handoff_no_cabin:state_unavailable`) that reads like a product defect (`.tmp/lane-round33c.md`
   * §6). So this is a refusal by name, before the port is claimed and before a Host exists, and it names the
   * pid, the image and the OS start time of every game process on this machine (`lib/machine-quiet.mjs`).
   *
   * `--allow-unquiet-machine` is the operator's override, and it prints the contamination it accepts: a gate
   * that can be switched off silently is a comment.
   */
  const quiet = machineQuietReading({ stageRoot: paths.stageRoot });
  for (const line of quiet.lines) say(line);
  const allowUnquiet = run.allowUnquietMachine === true;
  if (quiet.state !== "quiet") {
    if (allowUnquiet === false) {
      // The code travels beside the sentence: a reader that branches on the state file (`launch.json`)
      // needs the refusal's own name, not a prefix of its prose.
      const code = quiet.state === "unreadable" ? MACHINE_NOT_QUIET_UNREADABLE : MACHINE_NOT_QUIET;
      const detail = describeQuietRefusal(quiet);
      say(`LAUNCH REFUSED: ${detail}`);
      await writeFile(
        paths.launchStateFile,
        JSON.stringify(
          { kind: "launch_failed", code, tag: run.tag, commit: run.commit, cdpPort, detail, machineQuiet: quiet },
          null,
          1,
        ),
        "utf8",
      );
      say("DONE-LAUNCH-FAILED");
      process.exit(2);
    }
    const accepted =
      quiet.state === "unreadable"
        ? "the process table could not answer, so how many games are running is unknown"
        : `${String(quiet.own.length + quiet.foreign.length)} Stardew process(es) named above`;
    say(
      `LAUNCH ACCEPTED (--allow-unquiet-machine): this run launches on a machine that is not quiet, accepting ${accepted}; a game log it reads may carry another game's lines (\`capture/smapi-log-attribution.cjs\` counts them)`,
    );
  }

  // A run that skipped `pin`/`build` has no worktree to launch from, and a dynamic import of a path that does
  // not exist fails inside the spawn - which reads like a broken product rather than a skipped phase. `capture`
  // already refuses in this shape (`launch_state_missing:… — run the launch phase first`); this is the same
  // refusal one step earlier, and it happens before the port is claimed, because there is nothing to launch.
  // Measured twice tonight: both runs that started at `launch` reported
  // `LAUNCH SCRIPT FAILED: Error [ERR_MODULE_NOT_FOUND] …\worktree\tools\desktop-composition-launch.m…`.
  const launcherPath = join(paths.worktree, "tools", "desktop-composition-launch.mjs");
  const missingPrerequisite = !existsSync(paths.worktree)
    ? `worktree_missing:${paths.worktree}`
    : existsSync(launcherPath)
      ? null
      : `launcher_missing:${launcherPath}`;
  if (missingPrerequisite !== null) {
    say(`LAUNCH REFUSED: ${missingPrerequisite} — run the pin and build phases first`);
    await writeFile(
      paths.launchStateFile,
      JSON.stringify(
        { kind: "launch_failed", tag: run.tag, commit: run.commit, cdpPort, detail: missingPrerequisite },
        null,
        1,
      ),
      "utf8",
    );
    say("DONE-LAUNCH-FAILED");
    process.exit(2);
  }

  // The port is the run's one claim: a held port is refused by name - the pid and the run directory
  // read from the holder's own command line - unless this run was told to wait (`--wait-for-cdp`), and
  // then the wait prints the holder and the whole budget. Only reached after this phase owns the port
  // does anything get launched.
  const cdpWaitMs = Math.max(0, Number(run.cdpWaitMs ?? 0));
  say("cdp wait budget:", `${Math.round(cdpWaitMs / 1000)}s`);
  try {
    await acquireCdpPortLock({ port: cdpPort, say, waitMs: cdpWaitMs });
  } catch (error) {
    const detail = String(error?.message ?? error);
    say("CDP PORT LOCK REFUSED:", detail);
    await writeFile(
      paths.launchStateFile,
      JSON.stringify({ kind: "launch_failed", tag: run.tag, commit: run.commit, cdpPort, detail }, null, 1),
      "utf8",
    );
    say("DONE-LAUNCH-FAILED");
    process.exit(2);
  }

  const launcher = await import(pathToFileURL(launcherPath).href);
  const { launchDesktopCompositionGateChild, desktopCompositionMutableRootPaths, assertDesktopCompositionRunRoots } =
    launcher;
  for (const name of [
    "launchDesktopCompositionGateChild",
    "desktopCompositionMutableRootPaths",
    "assertDesktopCompositionRunRoots",
    "readDesktopCompositionRuntimeRoot",
  ]) {
    if (typeof launcher[name] !== "function") throw new Error(`launcher_export_missing:${name}`);
  }

  const prod = join(run.homeLocalAppData ?? "C:\\Users\\long\\AppData\\Local", "GameBuddy");
  const prodBefore = await fingerprint(prod);
  say("production LOCALAPPDATA parent:", prod);
  say("production fingerprint BEFORE:", JSON.stringify(prodBefore));

  await rm(paths.runRoot, { recursive: true, force: true });
  // The entry's stderr file is created empty BEFORE the child exists, so a driver that finds no file reads
  // "this phase never got as far as the launch" and a driver that finds an empty one reads "the entry said
  // nothing" - two different absences that must not look alike.
  await writeFile(paths.entryStderrFile, "", "utf8");
  for (const name of ["data", "operational", "presentation"])
    await mkdir(join(paths.runRoot, "GameBuddy", name), { recursive: true });
  const declaredDataRoot = desktopCompositionMutableRootPaths(paths.runRoot).data;
  await mkdir(declaredDataRoot, { recursive: true });
  const principal = {
    playerId: `${run.tag}_player`,
    companionId: `${run.tag}_companion`,
    continuityId: `${run.tag}_continuity`,
  };
  await writeFile(
    paths.deploymentManifest,
    JSON.stringify({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot: declaredDataRoot,
      principal,
      bootstrapOperationId: `${run.tag}_bootstrap_${Date.now()}`,
      authorityGeneration: 1,
    }),
    "utf8",
  );
  say("manifest runtimeRoot (the launcher's own declared data root):", declaredDataRoot);

  // The run's provider wire, produced here because nothing else in the run can produce it: the page
  // never posts a provider request (the Host does), and the operator's gateway keeps no request log.
  // `startWireCapture` reads the endpoint the product resolves, listens in front of it and points this
  // launched child at the listener, so each turn's body is recorded with the turn id the Host stamps on
  // it. A run that cannot record keeps dialling its own gateway and says so by name.
  await rm(paths.wireRequestsFile, { force: true });
  const wireCapture = await startWireCapture({
    artifactRoot: paths.artifact,
    capturePath: paths.wireRequestsFile,
  });
  const wireCaptureFact =
    wireCapture.kind === "recording"
      ? {
          kind: "recording",
          baseUrl: wireCapture.baseUrl,
          upstreamBaseUrl: wireCapture.upstreamBaseUrl,
          capturePath: wireCapture.capturePath,
        }
      : { kind: "unavailable", reason: wireCapture.reason };
  say(
    wireCapture.kind === "recording"
      ? `wire capture: recording ${wireCapture.upstreamBaseUrl} as ${wireCapture.baseUrl} -> ${wireCapture.capturePath}`
      : `wire capture: unavailable:${wireCapture.reason} - nothing is recorded and INJECTION reports the absence`,
  );

  // The root the child is about to mount has no model of its own: this product ships no endpoint, so a
  // fresh root projects `no_model`, the composer refuses the send, and the three drivers that need a real
  // turn take their named skip. The harness owns both the root and the endpoint's credential, so it puts
  // the connection there through the product's own writer BEFORE the Host reads it - the same create, probe
  // and activate a player performs in Settings. Reported either way: a seeded run says what it sends
  // through, and a run with no credential (or an endpoint that did not answer) says so and behaves as before.
  let connection;
  try {
    connection = await seedRunConnection({
      artifactRoot: paths.artifact,
      runtimeRoot: declaredDataRoot,
      principal,
      credential: process.env.CPA_OAI_API_KEY,
    });
  } catch (error) {
    connection = { kind: "skipped", reason: `seed_failed:${String(error).slice(0, 200)}` };
  }
  say(
    connection.kind === "seeded"
      ? `connection seeded: ${connection.providerId} · ${connection.modelId} @ ${connection.thinkingLevel}`
      : `connection NOT seeded (${connection.reason}) — turn-dependent drivers will take their named skip`,
  );

  // The preset in force, imported and bound into the same root before the Host reads it. The product has no
  // route for either write (see lib/preset-seed.mjs), so the harness calls the store's own `import` and the
  // binding's own `bind` from the generation this launch installs. It has to happen BEFORE the child starts:
  // the sampler half is spliced into `models.json` when the Chat runtime is constructed, so a preset bound
  // after boot would reach the prompts (`refreshPresetRequestSegments` runs per turn) and never the sampler.
  let preset;
  try {
    preset = await seedRunPreset({
      artifactRoot: paths.artifact,
      runtimeRoot: declaredDataRoot,
      principal,
    });
  } catch (error) {
    preset = { kind: "skipped", reason: `seed_failed:${String(error).slice(0, 200)}` };
  }
  say(
    preset.kind === "seeded"
      ? `preset bound: ${preset.presetId} revision=${preset.revision} at ${preset.playerRoot} (markers ${JSON.stringify(preset.markers)}, ${preset.sampling.key}=${preset.sampling.value})`
      : `preset NOT bound (${preset.reason}) — the INJECTION preset claim reports unobserved:no_preset_imported`,
  );

  // The language this run is testing, put into the root through the product's own preference record
  // before the Host reads it: the Host projects that choice into the Mod's `PresentationLocale`, and
  // the Mod holds its native world entry until the live game locale is that language. Without it a
  // fresh root tells the Mod nothing and the game comes up in the player's own Stardew language.
  const locale = await seedRunLocale({
    artifactRoot: paths.artifact,
    runtimeRoot: declaredDataRoot,
    locale: COMPANION_LOCALE,
  });
  say(
    locale.kind === "seeded"
      ? `companion locale seeded: ${String(locale.locale)} (revision ${String(locale.revision)})`
      : `companion locale NOT seeded (${locale.reason}) - the game keeps the player's own Stardew language and the driver's locale verdict names any mismatch`,
  );

  const measureNow = async () =>
    launcher.measureDesktopCompositionRunRoots({
      root: paths.runRoot,
      runtimeRoot: declaredDataRoot,
    });

  say("run root BEFORE launch:", JSON.stringify(await measureNow()));

  let stderr = "";
  let child;
  let launch;
  try {
    launch = await launchDesktopCompositionGateChild({
      outputRoot: paths.artifact,
      root: paths.runRoot,
      surface: "composed-reference-game",
      manifestPath: paths.deploymentManifest,
      readyTimeoutMs: 240_000,
      spawnImpl: (command, args, options) => {
        child = trackChild(spawn(command, args, options));
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
          // The Host's own account of the turns it opened with nobody awaiting them is written HERE, on the
          // entry's stderr (`GAME_TURN_ACCOUNT`, `host/src/companion-loop.ts:385`), and this phase used to keep
          // the bytes in memory and print only their count. A capture driver runs in its own process and can
          // only read a file, so the bytes are kept where the reading is: the driver that owns the
          // `daily-agent-awake` step parses this file (`capture/turn-account.cjs`).
          appendFileSync(paths.entryStderrFile, chunk);
        });
        return child;
      },
    });
  } catch (error) {
    say("LAUNCH FAILED:", String(error).slice(0, 800));
    say("child stderr (first 1500):", stderr.slice(0, 1500));
    // The exit hook kills the product child this run started, and its own children with it.
    say("teardown: killing the pids this run started");
    await writeFile(
      paths.launchStateFile,
      JSON.stringify({ kind: "launch_failed", detail: String(error).slice(0, 800), prodBefore }, null, 1),
      "utf8",
    );
    say("DONE-LAUNCH-FAILED");
    process.exit(2);
  }

  say("bootstrap ack schema:", launch.ack.schema, "status=", launch.ack.status);
  // The guardian session's own account of what it can serve, read before anything is launched: this is
  // the fact a capture driver needs to say whether a launch refusal was a missing prerequisite or the
  // product's own, so it is written into the launch state instead of being left in the log.
  const roleBroker = launch.roleBrokerFacts();
  say("guardian role broker:", JSON.stringify(roleBroker));
  // The broker's account is the only record of what the Guardian session did, and the launch this phase
  // holds open is where a capture driver's refusal is decided. Sampled once at mount, every post-launch
  // fact - which commands the broker answered, which refusals it minted, and how the Guardian ended -
  // was unreadable without mounting the stage by hand and reading the broker's stderr, which
  // `run.mjs` sends to `"ignore"` (measured 2026-11-20, `.tmp/lane-livenow5.md`: a launch was refused
  // with no statement anywhere about the Guardian session it had just opened).
  let lastRoleBroker = JSON.stringify(roleBroker);
  const sayRoleBrokerChange = (when) => {
    const rendered = JSON.stringify(launch.roleBrokerFacts());
    if (rendered === lastRoleBroker) return;
    lastRoleBroker = rendered;
    say(`guardian role broker ${when}:`, rendered);
  };
  say("child pid:", launch.child.pid, "alive=", launch.child.exitCode === null);
  say("ENTRY STDERR BYTES (=0 required):", Buffer.byteLength(stderr, "utf8"));
  say(
    "entry stderr kept at:",
    paths.entryStderrFile,
    `(${String(Buffer.byteLength(stderr, "utf8"))} byte(s) so far, appended as the entry writes)`,
  );
  if (stderr.length > 0) say("entry stderr (first 800):", stderr.slice(0, 800));
  say("entry alive after ack:", launch.child.exitCode === null);

  const launchUrl = await launch.waitForReady().catch((error) => {
    say("READY FAILED:", String(error).slice(0, 600));
    say("child stderr:", stderr.slice(0, 1500));
    return null;
  });
  if (launchUrl === null) {
    say("teardown: killing the pids this run started");
    say("DONE-LAUNCH-FAILED");
    process.exit(2);
  }
  const port = new URL(launchUrl).port;
  say("READY at", launchUrl.replace(/boot=[^&]*/u, "boot=<redacted>"), "port=", port);
  say("entry alive at ready:", launch.child.exitCode === null);

  let measurement = null;
  try {
    measurement = await launch.measureRunRoots();
    say("measureRunRoots().root:", measurement.root);
    say("measureRunRoots().runtimeRoot (resolved):", measurement.runtimeRoot);
    say("measureRunRoots().programRoot (excluded from resolved count):", measurement.programRoot);
    say("measureRunRoots().declared:", JSON.stringify(measurement.declared));
    say("measureRunRoots().declaredFileCount:", measurement.declaredFileCount);
    say("measureRunRoots().resolved:", JSON.stringify(measurement.resolved));
    try {
      assertDesktopCompositionRunRoots(measurement);
      say("assertDesktopCompositionRunRoots(AFTER LAUNCH): PASSED");
    } catch (error) {
      say("assertDesktopCompositionRunRoots(AFTER LAUNCH): FAILED ->", String(error).slice(0, 500));
    }
  } catch (error) {
    say("measureRunRoots FAILED:", String(error).slice(0, 500));
  }

  await writeFile(paths.portFile, port, "ascii");

  const browser = trackChild(
    spawn(
      run.edgeExe,
      [
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${paths.browserProfile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=msEdgeFirstRun,CalculateNativeWinOcclusion",
        "--window-size=1460,940",
        launchUrl,
      ],
      { detached: false, stdio: "ignore", windowsHide: false },
    ),
  );
  say("browser pid:", browser.pid, "exe:", run.edgeExe, "cdpPort:", cdpPort);

  let version = null;
  for (let i = 0; i < 60; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
      break;
    } catch {
      /* not up yet */
    }
  }
  say("cdp version browser:", version === null ? "NONE" : String(version.Browser));

  let target = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      target = list.find((item) => item.type === "page" && String(item.url).includes(`127.0.0.1:${port}`)) ?? null;
    } catch {
      target = null;
    }
    if (target !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  let mounted = false;
  let title = null;
  if (target !== null) {
    title = target.title;
    for (let i = 0; i < 40; i += 1) {
      try {
        mounted = await cdpEvaluate(
          target.webSocketDebuggerUrl,
          "(() => (document.getElementById('root')?.innerHTML.length ?? 0) > 500 && document.querySelector('.app-bar') !== null)()",
        );
      } catch {
        mounted = false;
      }
      if (mounted === true) break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  // When the page is not there, name what the endpoint DID serve: a collision with another run reads
  // as a collision (different product port, a browser this run did not start), not as a browser race.
  if (target === null) {
    say("page target: NONE");
    const targets = await readCdpTargets(cdpPort);
    say("  this run's product port:", port, "- no page at that port answered on cdp port", cdpPort);
    if (targets === null) {
      say("  the cdp endpoint on", cdpPort, "did not answer /json/list");
    } else {
      say("  the cdp endpoint on", cdpPort, "serves", targets.length, "target(s):");
      for (const item of targets) say("    target type=", String(item?.type), "url=", redactUrl(item?.url));
      const foreignPages = targets.filter(
        (item) => item?.type === "page" && !String(item?.url).includes(`127.0.0.1:${port}`),
      );
      if (foreignPages.length > 0)
        say(
          "  COLLISION: those page(s) belong to another run - a browser this run did not start owns cdp port",
          cdpPort,
          "while this run launched product port",
          port,
        );
    }
  } else {
    say("page target:", redactUrl(target.url));
  }
  say("page title:", String(title));
  say("page mounted:", Boolean(mounted));
  say("entry alive after mount:", launch.child.exitCode === null);
  say("ENTRY STDERR BYTES after mount:", Buffer.byteLength(stderr, "utf8"));

  /*
   * A pid is not an identity. This run's ledger consumed `childPid` alone and reported the Host as left
   * behind on a run that had cleaned up: the Host had exited and Windows handed its number to a process
   * that started eight minutes after the launch (`D:/gb-modcheck/frontend--r12`, pid 38520 recorded at
   * 19:57 and re-read as a cmd.exe started 20:04:35). The launch state is where that pid is authored, so
   * the process's own start time is written beside it and only the pair claims the Host.
   */
  const childPid = Number.isSafeInteger(launch.child.pid) ? launch.child.pid : null;
  const childStartTime = childPid === null ? null : (processRow(childPid)?.startTime ?? null);

  // Holding the port with no mounted page is a failed launch: the run cannot proceed from here, and
  // holding the stop-flag wait would leave this run's processes alive under the claimed port.
  if (target === null || mounted !== true) {
    const detail = target === null ? "cdp_page_target_missing" : "cdp_page_not_mounted";
    say("LAUNCH NOT MOUNTED:", detail, "(product port", port, "cdp port", cdpPort, ")");
    say("teardown: killing the pids this run started");
    await writeFile(
      paths.launchStateFile,
      JSON.stringify(
        {
          kind: "launch_failed",
          tag: run.tag,
          commit: run.commit,
          port,
          cdpPort,
          childPid,
          childStartTime,
          browserPid: browser.pid ?? null,
          runRoot: paths.runRoot,
          detail,
        },
        null,
        1,
      ),
      "utf8",
    );
    say("DONE-LAUNCH-FAILED");
    process.exit(2);
  }

  const prodAfterLaunch = await fingerprint(prod);
  say("production fingerprint AFTER LAUNCH:", JSON.stringify(prodAfterLaunch));

  await writeFile(
    paths.launchStateFile,
    JSON.stringify(
      {
        kind: "mounted",
        tag: run.tag,
        commit: run.commit,
        port,
        cdpPort,
        childPid,
        childStartTime,
        browserPid: browser.pid ?? null,
        runRoot: paths.runRoot,
        /*
         * The stage root the run was started with, as the launch phase itself resolved it. A capture driver
         * needs it to answer "is this Stardew process this run's own?" (`lib/run-game.mjs` claims a game by
         * the `--mods-path` naming this root) and to refuse a machine that holds another lane's game
         * (`lib/machine-quiet.mjs`); deriving it in the driver by counting directories from the state path is
         * exactly the arithmetic this kit has already paid for once.
         */
        stageRoot: paths.stageRoot,
        /*
         * What the pre-launch quiet gate read (`lib/machine-quiet.mjs`): `quiet`, `contaminated` (with the
         * pids named) or `unreadable`. `contaminated`/`unreadable` only appear here when the operator passed
         * `--allow-unquiet-machine`, because every other path exits above.
         */
        machineQuiet: quiet,
        allowUnquietMachine: allowUnquiet,
        manifestPath: paths.deploymentManifest,
        declaredDataRoot,
        artifactRoot: paths.artifact,
        worktree: paths.worktree,
        stderrBytes: Buffer.byteLength(stderr, "utf8"),
        // Where those bytes are kept, so a capture driver reads the entry's own account instead of the browser:
        // the reading `daily-agent-awake` is measured by lives in this file (`capture/turn-account.cjs`).
        entryStderrFile: paths.entryStderrFile,
        mounted: Boolean(mounted),
        connection,
        preset,
        locale,
        principal,
        wireCapture: wireCaptureFact,
        roleBroker: launch.roleBrokerFacts(),
        title,
        launchUrlRedacted: launchUrl.replace(/boot=[^&]*/u, "boot=<redacted>"),
        measureRunRootsAfterLaunch: measurement,
        prodBefore,
        prodAfterLaunch,
      },
      null,
      1,
    ),
    "utf8",
  );

  say("--- waiting for the stop flag at", paths.stopFlag, "---");
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    sayRoleBrokerChange("after mount");
    if (await exists(paths.stopFlag)) {
      say("stop flag seen");
      break;
    }
  }
  // Read before the teardown closes either side of the session: after `dispose()` every fact below is
  // this phase's own doing, and the state a reader needs is the one the launch left behind.
  sayRoleBrokerChange("at teardown");

  say("=== teardown (processes only; the run root is KEPT) ===");
  try {
    launch.dispose();
  } catch {
    /* already gone */
  }
  // Kills the product child, the browser and their own children - only the pids this run started.
  killStartedChildren();
  if (wireCapture.kind === "recording") await wireCapture.close();
  await new Promise((resolve) => setTimeout(resolve, 5000));
  say("child exited code=", launch.child.exitCode, "alive after kill=", launch.child.exitCode === null);
  const prodAfter = await fingerprint(prod);
  say("production fingerprint AFTER:", JSON.stringify(prodAfter));

  const postMeasurement = await measureNow();
  say("post-run declared:", JSON.stringify(postMeasurement.declared));
  say("post-run declaredFileCount:", postMeasurement.declaredFileCount);
  say("post-run resolved:", JSON.stringify(postMeasurement.resolved));
  try {
    assertDesktopCompositionRunRoots(postMeasurement);
    say("assertDesktopCompositionRunRoots(AFTER RUN): PASSED");
  } catch (error) {
    say("assertDesktopCompositionRunRoots(AFTER RUN): FAILED ->", String(error).slice(0, 500));
  }

  const jsonl = (await walkFiles(paths.runRoot)).filter((file) => file.endsWith(".jsonl"));
  say("session jsonl files at teardown:", JSON.stringify(jsonl));
  say("run root total files at teardown:", (await walkFiles(paths.runRoot)).length);
  say("RUN ROOT KEPT AT:", paths.runRoot, "exists:", await exists(paths.runRoot));
  await writeFile(
    paths.rootLayoutFile,
    JSON.stringify({ prodAfter, postRun: postMeasurement, runRootKeptAt: paths.runRoot, jsonl }, null, 1),
    "utf8",
  );
  say("DONE-LAUNCH");
  process.exit(0);
}

await main().catch(async (error) => {
  appendFileSync(LOG, `LAUNCH SCRIPT FAILED: ${String(error).slice(0, 800)}\nDONE-LAUNCH-FAILED\n`);
  try {
    await writeFile(
      paths.launchStateFile,
      JSON.stringify(
        { kind: "launch_failed", tag: run.tag, commit: run.commit, cdpPort, detail: String(error).slice(0, 800) },
        null,
        1,
      ),
      "utf8",
    );
  } catch {
    /* the state dir is gone; the log tail still carries the failure */
  }
  process.exit(2);
});

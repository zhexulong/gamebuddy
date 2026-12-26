import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseSdkLock, sdkVersionSatisfiesLock } from "./dotnet-sdk-lock.mjs";

function minimalDotnetEnvironment(repositoryRoot, temporaryDirectoryName) {
  const temporaryRoot = resolve(repositoryRoot, ".tmp", temporaryDirectoryName);
  const environment = {
    SystemRoot: "C:\Windows",
    WINDIR: "C:\Windows",
    ComSpec: "C:\Windows\System32\cmd.exe",
    OS: "Windows_NT",
    PROCESSOR_ARCHITECTURE: "AMD64",
    ProgramFiles: "C:\Program Files",
    ProgramW6432: "C:\Program Files",
    PROGRAMDATA: "C:\ProgramData",
    TEMP: temporaryRoot,
    TMP: temporaryRoot,
    USERPROFILE: resolve(temporaryRoot, "user-profile"),
    APPDATA: resolve(temporaryRoot, "appdata"),
    LOCALAPPDATA: resolve(temporaryRoot, "localappdata"),
    DOTNET_CLI_HOME: resolve(temporaryRoot, "dotnet-home"),
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "0",
    NUGET_PACKAGES: process.env.NUGET_PACKAGES ?? resolve(process.env.USERPROFILE ?? repositoryRoot, ".nuget", "packages"),
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
    DOTNET_NOLOGO: "1",
  };
  return environment;
}

export async function runBoundedDotnet(command, args, options) {
  const { repositoryRoot, temporaryDirectoryName, errorPrefix, timeoutMs, outputLimitBytes } = options;
  return await new Promise((resolveRun, rejectRun) => {
    let child; let outputBytes = 0; let timedOut = false; const output = [];
    const finish = (error, result) => error ? rejectRun(error) : resolveRun(result);
    try {
      child = spawn(command, args, { cwd: repositoryRoot, env: minimalDotnetEnvironment(repositoryRoot, temporaryDirectoryName), shell: false, windowsHide: true, detached: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) { finish(new Error(`${errorPrefix}_dotnet_spawn_failed`, { cause: error })); return; }
    const collect = (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes <= outputLimitBytes) output.push(chunk);
      else child.kill();
    };
    child.stdout.on("data", collect); child.stderr.on("data", collect);
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.once("error", (error) => { clearTimeout(timer); finish(new Error(`${errorPrefix}_dotnet_spawn_failed`, { cause: error })); });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) return finish(new Error(`${errorPrefix}_dotnet_timeout`));
      if (outputBytes > outputLimitBytes) return finish(new Error(`${errorPrefix}_dotnet_output_overflow`));
      if (code !== 0 || signal) return finish(new Error(`${errorPrefix}_dotnet_failed`));
      finish(undefined, Buffer.concat(output).toString("utf8"));
    });
  });
}

export async function assertLockedSdk(dotnet, options) {
  const { repositoryRoot, errorPrefix } = options;
  let expected;
  try {
    expected = parseSdkLock(await readFile(resolve(repositoryRoot, "global.json"), "utf8"));
  } catch {
    throw new Error(`${errorPrefix}_dotnet_sdk_lock_invalid`);
  }
  const actual = (await runBoundedDotnet(dotnet, ["--version"], options)).trim();
  if (!sdkVersionSatisfiesLock({ actual, lock: expected })) throw new Error(`${errorPrefix}_dotnet_sdk_drift`);
}

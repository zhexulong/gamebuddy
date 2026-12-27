import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const hostRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repositoryRoot = resolve(hostRoot, "..");
const helperCratePath = resolve(hostRoot, "native-rs", "gamebuddy-win-helper");
const localHelperPath = resolve(
  helperCratePath,
  "target",
  "x86_64-pc-windows-msvc",
  "release",
  "gamebuddy-win-helper.exe",
);

export function resolveTestWindowsNativeHelperPath(): string {
  const override = process.env.GAMEBUDDY_WIN_HELPER_PATH;
  if (override !== undefined && override.length > 0) return override;
  if (existsSync(localHelperPath)) return localHelperPath;
  const siblingHelperPath = resolve(
    repositoryRoot,
    "..",
    "platform-wave2a-helper-full",
    "host",
    "native-rs",
    "gamebuddy-win-helper",
    "target",
    "x86_64-pc-windows-msvc",
    "release",
    "gamebuddy-win-helper.exe",
  );
  if (existsSync(siblingHelperPath)) return siblingHelperPath;
  const build = spawnSync("cargo", ["build", "--release", "--target", "x86_64-pc-windows-msvc"], {
    cwd: helperCratePath,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  });
  if (build.status !== 0 || !existsSync(localHelperPath)) {
    throw new Error(`unable to build helper: ${build.stderr ?? build.error?.message ?? "unknown failure"}`);
  }
  return localHelperPath;
}

export function enableTestWindowsNativeHelperOverride(): string {
  const helperPath = resolveTestWindowsNativeHelperPath();
  process.env.GAMEBUDDY_WIN_HELPER_PATH = helperPath;
  process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = "1";
  return helperPath;
}

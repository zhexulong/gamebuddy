# gamebuddy-win-helper

Pure-native static-CRT Rust Win32 helper CLI spike with zero external crates.
Toolchain is pinned by `rust-toolchain.toml` to `1.99.0` with target
`x86_64-pc-windows-msvc`. `.cargo/config.toml` sets `target-feature=+crt-static`;
release profile uses `opt-level = "z"`, `lto = true`, `codegen-units = 1`,
`panic = "abort"`, and `strip = true`.

## Build

```sh
cargo build --release --target x86_64-pc-windows-msvc
```

Release artifact: `target/x86_64-pc-windows-msvc/release/gamebuddy-win-helper.exe`

- Exact size: **247,296 bytes** (241.5 KiB, **0.23583984375 MiB**; `< 500 KiB` and `< 2 MiB`).
- License: `MIT OR Apache-2.0`.

## Dependencies

`dumpbin.exe /dependents target\x86_64-pc-windows-msvc\release\gamebuddy-win-helper.exe`:

```text
Image has the following dependencies:

  KERNEL32.dll
  ADVAPI32.dll
  ole32.dll
  SHELL32.dll
  USER32.dll
  IPHLPAPI.DLL
  api-ms-win-core-synch-l1-2-0.dll
  ntdll.dll
```

No external VC++ runtime DLLs (`VCRUNTIME140.dll`, `MSVCP140.dll`, or
`api-ms-win-crt-*`) are present.

## CLI contract

Every invocation except `run-in-job` child relay writes exactly one JSON line to
stdout. Success exits `0`. Failure exits nonzero and prints:

```json
{ "ok": false, "error": "<code>", "detail": "..." }
```

No subcommand uses a shell (`cmd.exe` or PowerShell). `run-in-job` spawns only the
explicitly named child executable; the other subcommands spawn no child process.

### `version`

```json
{ "ok": true, "schema": "gamebuddy-win-helper/v1", "version": "0.2.0", "target": "x86_64-pc-windows-msvc", "crtStatic": true, "commands": ["version", "inspect-reparse", "verify-pid", "find-port-owner", "lock-probe", "ensure-owner", "run-in-job", "pick-folder"] }
```

### `inspect-reparse --path <path>`

Uses `GetFileAttributesW`, `CreateFileW` with
`FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT` (never follows
symlinks), and `DeviceIoControl(FSCTL_GET_REPARSE_POINT)`.

Success:

```json
{ "ok": true, "path": "<path>", "classification": "not_reparse", "reparseTag": null }
{ "ok": true, "path": "<path>", "classification": "junction", "reparseTag": "0xA0000003" }
```

`classification` is one of `not_reparse`, `symlink` (`0xA000000C`), `junction`
(`0xA0000003`), `af_unix` (`0x80000023`), or `other_reparse`; reparse points
include exact uppercase hex `reparseTag`. Missing paths fail with
`path_not_found`.

### `verify-pid --pid <u32> [--expected-creation-filetime <u64>] [--expected-image <path>]`

Uses `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`, `GetProcessTimes`,
`QueryFullProcessImageNameW`, and same-user token comparison via
`OpenProcessToken` / `GetTokenInformation(TokenUser)` / `EqualSid`.

Success:

```json
{ "ok": true, "pid": 1234, "sameUser": true, "creationFileTime": 133000000000000000, "imagePath": "C:\\path\\to\\image.exe" }
```

Fail-closed errors: `pid_not_found`, `access_denied`, `creation_time_mismatch`,
`image_mismatch`, `sid_mismatch` (plus structured process/token errors).

### `find-port-owner --port <u16>`

Uses `GetExtendedTcpTable` (`AF_INET`, `TCP_TABLE_OWNER_PID_LISTENER`) matching
listener rows for `127.0.0.1:<port>` with network byte order handled explicitly.

Success (absent owner is an explicit `null`):

```json
{ "ok": true, "port": 54321, "pid": 1234, "bindAddr": "127.0.0.1" }
{ "ok": true, "port": 54321, "pid": null, "bindAddr": "127.0.0.1" }
```

### `lock-probe --path <path>`

Attempts exclusive `CreateFileW` (`GENERIC_READ | GENERIC_WRITE`, share mode
`0`, `OPEN_ALWAYS`) and closes the handle immediately.

```json
{ "ok": true, "acquired": true }
{ "ok": true, "acquired": false, "reason": "sharing_violation" }
```

`sharing_violation` covers Win32 `ERROR_SHARING_VIOLATION` (32) and
`ERROR_LOCK_VIOLATION` (33).

### `ensure-owner --path <dir> [--repair]`

Checks that `<dir>` exists (`path_not_found`), is not a reparse point
(`reparse_point`), and is a directory (`not_directory`). Reads the directory
owner SID with `GetNamedSecurityInfoW(OWNER_SECURITY_INFORMATION)` and compares
it to the current process token user SID with `EqualSid`.

Success (owned by current user):

```json
{ "ok": true, "path": "<dir>", "status": "already_owned" }
```

Without `--repair`, a different owner fails closed:

```json
{ "ok": false, "error": "owner_mismatch", "detail": "..." }
```

With `--repair`, `SetNamedSecurityInfoW` is attempted once and the owner is
re-read to confirm the update:

```json
{ "ok": true, "path": "<dir>", "status": "repaired" }
```

An unprivileged repair fails closed with `access_denied`
(`ERROR_ACCESS_DENIED` or `ERROR_PRIVILEGE_NOT_HELD`). Reparse points are always
rejected before any security API is called, so `--repair` never follows them.

### `run-in-job --child <exe> [-- <args...>]`

Creates a Win32 Job Object (`CreateJobObjectW`) with
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` through
`SetInformationJobObject(JobObjectExtendedLimitInformation)`. Spawns `<exe>`
with `CreateProcessW` and `CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
CREATE_NO_WINDOW` using explicit Windows command-line quoting (no shell
interpolation), assigns it to the Job (`AssignProcessToJobObject`), resumes it
(`ResumeThread`), inherits stdin/stdout/stderr, waits for exit, and exits with
the child's exact exit code. Closing the Job handle on drop terminates the child
and its descendants when the helper exits or is killed.

On child success or child failure, stdout/stderr are pure child relay and no
JSON wrapper is emitted. Only spawn or job-setup failures write one JSON line to
stderr and exit nonzero:

```json
{ "ok": false, "error": "process_start_failed", "detail": "..." }
```

Fail-closed codes include `job_create_failed`, `job_limit_failed`,
`stdio_handle_missing`, `stdio_inherit_failed`, `process_start_failed`,
`job_assign_failed`, `resume_failed`, `process_wait_failed`, and
`process_exit_code_failed`.

### `pick-folder [--title <text>] [--initial <dir>] [--owner-hwnd <u64>] [--dry-run-init]`

Runs a pure Win32 COM STA (`CoInitializeEx` with
`COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE`) `IFileOpenDialog` created
with `CoCreateInstance`, sets `FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM |
FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST | FOS_NODEREFERENCELINKS`, applies optional
`SetTitle` and `SetFolder` (via `SHCreateItemFromParsingName`), and shows the
dialog owned by `--owner-hwnd` (defaulting to `GetForegroundWindow`). All COM
interfaces are released and `CoUninitialize` runs on every exit path.

Selected:

```json
{ "ok": true, "selectedPath": "C:\\path\\to\\folder" }
```

Cancelled (`HRESULT_FROM_WIN32(ERROR_CANCELLED)` = `0x800704C7`):

```json
{ "ok": true, "selectedPath": null, "cancelled": true }
```

`--dry-run-init` verifies STA init/uninit plus `IFileOpenDialog` creation,
`GetOptions`/`SetOptions`, and vtable release without opening a modal window:

```json
{ "ok": true, "dryRunInit": true, "comInitialized": true, "dialogCreated": true, "released": true }
```

## Tests

`cargo test --target x86_64-pc-windows-msvc` passes:
**22 passed; 0 failed; 0 ignored** across 2 binaries.

- 5 unit tests: reparse tag classification, JSON escaping, strict flag parsing,
  network byte-order decoding, and Windows child command-line quoting.
- 17 black-box CLI integration tests driving the compiled binary:
  - `version` contract (schema, `0.2.0`, commands list) and invalid
    command/argument errors.
  - `inspect-reparse` regular file, regular directory, missing path, real
    Windows directory junction created with `FSCTL_SET_REPARSE_POINT` (cleaned
    up), and a real `AF_UNIX` socket file (supported and passed on this host).
  - `verify-pid` current-process match, matching creation time/image, wrong
    creation time (`creation_time_mismatch`), wrong image (`image_mismatch`),
    and nonexistent PID (`pid_not_found`).
  - `find-port-owner` real `127.0.0.1` listener exact PID match and unbound port
    `pid: null`.
  - `lock-probe` free file `acquired: true`, exclusively held file
    `acquired: false` / `sharing_violation`, and release back to `acquired: true`.
  - `ensure-owner` on an owned temp dir (`already_owned`), on a file
    (`not_directory`), on a missing path (`path_not_found`), and on a real
    directory junction (`reparse_point`, including with `--repair`).
  - `run-in-job` real child returning exact exit code `0` with stdout relay,
    exact exit code `7`, spawn failure reported as single-line JSON on stderr
    only, and a long-lived child (`ping.exe`) observed dying when the
    `run-in-job` helper process is killed.
  - `pick-folder --dry-run-init` verifying COM STA + `IFileOpenDialog`
    creation/vtable release without displaying UI.

## Latency benchmark

Recorded on the prior `0.1.0` binary; retained as a baseline. N=30 invocations
per subcommand after 2 warm-up runs; wall-clock includes process spawn;
nearest-rank percentiles (ms):

| Subcommand | Inputs | p50 (ms) | p95 (ms) |
| --- | --- | ---: | ---: |
| `version` | none | 8.8351 | 10.0526 |
| `inspect-reparse` | `--path Cargo.toml` | 7.8446 | 9.2572 |
| `find-port-owner` | live `127.0.0.1` listener port | 9.6338 | 12.0959 |

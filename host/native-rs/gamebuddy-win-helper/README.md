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

- Exact size: **231,424 bytes** (226 KiB, **0.220703125 MiB**; `< 2 MiB`).
- License: `MIT OR Apache-2.0`.

## Dependencies

`dumpbin.exe /dependents target\x86_64-pc-windows-msvc\release\gamebuddy-win-helper.exe`:

```text
Image has the following dependencies:

  KERNEL32.dll
  ADVAPI32.dll
  IPHLPAPI.DLL
  api-ms-win-core-synch-l1-2-0.dll
  ntdll.dll
```

No external VC++ runtime DLLs (`VCRUNTIME140.dll`, `MSVCP140.dll`, or
`api-ms-win-crt-*`) are present.

## CLI contract

Every invocation writes exactly one JSON line to stdout. Success exits `0`.
Failure exits nonzero and prints:

```json
{ "ok": false, "error": "<code>", "detail": "..." }
```

No subcommand spawns PowerShell, cmd, or any child process.

### `version`

```json
{ "ok": true, "schema": "gamebuddy-win-helper/v1", "version": "0.1.0", "target": "x86_64-pc-windows-msvc", "crtStatic": true }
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

## Tests

`cargo test` and `cargo test --target x86_64-pc-windows-msvc` pass:
**12 passed; 0 failed; 0 ignored** across 2 binaries.

- 4 unit tests: reparse tag classification, JSON escaping, strict flag parsing,
  network byte-order decoding.
- 8 black-box CLI integration tests driving the compiled binary:
  - `version` contract and invalid command/argument errors.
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

## Latency benchmark

N=30 invocations per subcommand after 2 warm-up runs; wall-clock includes
process spawn; nearest-rank percentiles (ms):

| Subcommand | Inputs | p50 (ms) | p95 (ms) |
| --- | --- | ---: | ---: |
| `version` | none | 8.8351 | 10.0526 |
| `inspect-reparse` | `--path Cargo.toml` | 7.8446 | 9.2572 |
| `find-port-owner` | live `127.0.0.1` listener port | 9.6338 | 12.0959 |

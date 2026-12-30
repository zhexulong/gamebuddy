# gamebuddy-win-helper

Pure-native static-CRT Rust Win32 helper CLI with zero external crates.
Toolchain is pinned by `rust-toolchain.toml` to `1.99.0` with target
`x86_64-pc-windows-msvc`. `.cargo/config.toml` sets `target-feature=+crt-static`;
release profile uses `opt-level = "z"`, `lto = true`, `codegen-units = 1`,
`panic = "abort"`, and `strip = true`.

## Build

```sh
cargo build --release --target x86_64-pc-windows-msvc
```

Release artifact: `target/x86_64-pc-windows-msvc/release/gamebuddy-win-helper.exe`

- Exact size: **489,472 bytes** (478 KiB, **0.466796875 MiB**; `< 1 MiB`).
- License: `MIT OR Apache-2.0`.

## Dependencies

`dumpbin.exe /dependents target\x86_64-pc-windows-msvc\release\gamebuddy-win-helper.exe`:

```text
Image has the following dependencies:

  WINMM.dll
  ole32.dll
  KERNEL32.dll
  ADVAPI32.dll
  SHELL32.dll
  USER32.dll
  IPHLPAPI.DLL
  ntdll.dll
  WS2_32.dll
  bcryptprimitives.dll
  api-ms-win-core-synch-l1-2-0.dll
```

No external VC++ runtime DLLs (`VCRUNTIME140.dll`, `MSVCP140.dll`, or
`api-ms-win-crt-*`) are present.

## CLI contract

Every invocation except `run-in-job` child relay, `job-runner` protocol modes,
the streaming `mutex-broker` / `control-pipe` protocols, `voice-capture`, and
the streaming `voice-playback --mode stream` protocol writes exactly one JSON
line to stdout.
Success exits `0`. Failure exits nonzero and prints:

```json
{ "ok": false, "error": "<code>", "detail": "..." }
```

No subcommand uses a shell (`cmd.exe` or PowerShell). `run-in-job` and
`job-runner` spawn only the explicitly named child executable; the other
subcommands spawn no child process.

### `version`

```json
{ "ok": true, "schema": "gamebuddy-win-helper/v1", "version": "0.4.0", "target": "x86_64-pc-windows-msvc", "crtStatic": true, "commands": ["version", "inspect-reparse", "verify-pid", "find-port-owner", "lock-probe", "ensure-owner", "run-in-job", "pick-folder", "mutex-broker", "control-pipe", "reclaim-stale-lock", "af-unix-fixture", "job-runner", "reparse-inspector", "voice-capture", "voice-playback"] }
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

### `job-runner`

Reads one JSON launch spec line from stdin (max 16 KiB), validates
`executable`, `args`, `cwd`, `environment`, and optional `stdio`, builds an
explicit Unicode environment block, quotes the command line with Windows CRT
rules, and creates a `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object. With
`stdio: true` the child inherits stdin/stdout/stderr, the helper waits for exit
and exits with the child's exact exit code (failures write
`stdio_helper_failed:<code>` to stderr and exit 1). Otherwise the child starts
suspended with `CREATE_NO_WINDOW`, the helper prints
`{"ok":true,"pid":<pid>,"creationDate":"<YYYY-MM-DDTHH:MM:SS.fffffffZ>"}` to stdout, blocks until stdin newline or EOF, then closes the Job handle and exits 0.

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

### `mutex-broker`

Speaks the same NDJSON mutex-broker protocol on stdin/stdout that the retired PowerShell helper used.
Each input line is one JSON object with `id` (36-character lowercase hex/hyphen
id), `op`, `name` (`Local\GameBuddy.Host.<suffix>`), and `timeoutMs`; `cancel`
and `safety_seal` add `targetId`. Line length is bounded at 4096 UTF-16 code units.
Errors use the sidecar codes verbatim: `protocol_line_too_long`,
`invalid_protocol_json`, `invalid_protocol_shape`, `invalid_protocol_id`,
`invalid_mutex_name`, `invalid_timeout`, `invalid_cancel_request`,
`invalid_release_request`, `invalid_safety_seal_request`, and
`invalid_protocol_operation`.

Commands:

- `acquire` (`timeoutMs` 0..30000): creates/opens the real Win32 named mutex with
  `CreateMutexW`, waits on a dedicated `GameBuddyNamedMutexOwner` thread using
  `WaitForSingleObject(50ms)` polling until acquired, timeout, or cancelled, and
  replies `acquired` (or `abandoned` on `WAIT_ABANDONED`, or `timeout` with
  `ok: true`). The owning thread holds the handle until `release` or `safety_seal`.
- `release` (`timeoutMs: 0`): signals the owning thread, releases via
  `ReleaseMutex`, closes the handle, and replies `released` or `not_held`.
- `cancel` (`timeoutMs: 0`, `targetId`): cancels a waiting acquire or reports the
  terminal state (`held`, `cancelled`, `timeout`, `failed`), replying
  `{"id","ok":true,"code":"cancelled","targetId","name","terminal"}`.
- `safety_seal` (`timeoutMs: 0`, `targetId`): only when no requests are pending and
  exactly one abandoned lease is held; moves it to the retained sealed map,
  lets the owner thread exit, and replies `safety_sealed`/`failed` with
  `terminal: "sealed"`. Sealed native handles are deliberately retained until
  process exit, matching the PowerShell sidecar.
- On stdin EOF all remaining `held` mutex handles are released and closed, then
  the process exits `0`; terminal records are capped at 128 entries.

Streaming output uses CRLF line endings and PowerShell-compatible JSON string
escaping so lines are byte-compatible with `Console.Out.WriteLine` aside from
raw encoding (this helper is UTF-8).

### `control-pipe --pipe-name <name> [--frame-timeout-ms <ms>]`

Creates `\\.\pipe\<name>` (default frame timeout 10000ms, valid range
100..60000ms) with `PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED |
FILE_FLAG_FIRST_PIPE_INSTANCE`, max one instance, 16384-byte buffers,
`PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS`,
and a protected current-user-only DACL built through
`ConvertSidToStringSidW` + `ConvertStringSecurityDescriptorToSecurityDescriptorW`
using the exact `PipeSecurity` SDDL rights mask (`D:P(A;;0x1f019f;;;<SID>)`).

For each accepted connection it generates a 32-character lowercase hex
`connectionId` via `CoCreateGuid`, reads bounded UTF-8 LF/CRLF frames byte by
byte with one monotonic per-frame deadline (16384-byte payload limit, CR must
be followed by LF, empty line forwarded, partial frame/UTF-8 invalid
fail-closed), and before forwarding the first frame revalidates the client SID
via `ImpersonateNamedPipeClient` + `OpenThreadToken` + `EqualSid` + `RevertToSelf`.

Emits to stdout:

```json
{"connectionId":"<id>","line":"<client frame>"}
```

and reads one reply envelope line from stdin:

```json
{"connectionId":"<id>","reply":{...}}
```

validating the matching `connectionId` and non-null `reply`, then writes the
compact reply JSON back to the client with CRLF termination. Client disconnect
returns to the single-instance accept loop with a fresh connection id. On stdin
EOF the active pipe is closed and the process exits `0` cleanly (including while
idle, waiting for connection, waiting for a frame, or waiting for a reply).
Runtime frame/SID/envelope failures fail closed with a JSON error line on stderr
and exit `1` using the sidecar codes: `control_client_frame_timeout`,
`control_client_frame_invalid`, `client_sid_revalidation_failed`,
`control_broker_frame_invalid`.

Protocol notes for the TypeScript switch-over:

- On stdin EOF `control-pipe` exits `0` without a reply-line panic; the PowerShell
  script throws `control_broker_exit` and exits nonzero. Both close the active
  pipe handle.
- Startup/argument failures use the helper's single-line JSON error contract on
  stdout (`invalid_arguments` / `invalid_current_user_control_pipe`); PowerShell
  throws error records to stderr. Runtime fail-closed failures are JSON on stderr.
- The helper speaks UTF-8 on stdin/stdout/pipe frames regardless of console code
  page; PowerShell 5.1 uses its console encoding for redirected stdio. Payload
  semantics are unchanged for UTF-8 clients.
- Replies from stdin are reparsed and compact-reserialized preserving property
  order and raw number spelling, with PowerShell-compatible escaping of
  `<`, `>`, `&`, and `'`; PowerShell `ConvertFrom-Json | ConvertTo-Json` would
  additionally normalize some number/array shapes.

### `reclaim-stale-lock`

Speaks the exact NDJSON protocol of the unified helper's `reclaim-stale-lock` operation on
stdin/stdout. One invocation serves newline-delimited requests (64 KiB frame cap,
strict UTF-8, JSON depth 32, 64 KiB owner cap) until EOF; a final unterminated
line is completed by EOF, and any malformed frame emits
`{"schemaVersion":1,"result":"indeterminate"}` and exits without serving
later frames. Operations are `reclaim_stale_lock` (`stale_malformed` or
`stale_valid_dead` policy) and `release_owned_lock` (exact owning UUID token).
The drive root and every ancestor are opened once relative to the retained
parent handle with `NtCreateFile` no-follow/reparse-safe semantics and no delete
sharing, and the leaf handle is retained for classification, the 100 ms
observation window, byte re-reads, native PID liveness rechecks, and deletion.
Frozen result categories are `indeterminate`, `missing`, `kept_not_regular`,
`kept_policy_mismatch`, `kept_malformed_fresh`, `kept_identity_changed`,
`reclaimed`, `kept_token_mismatch`, and `released`.

### `af-unix-fixture <absolute-socket-path>`

Initializes Winsock, creates an `AF_UNIX` `SOCK_STREAM` socket and binds it to
the fully qualified UTF-8 path, writes `ready\n` and flushes stdout, waits for
stdin EOF, then closes the socket cleanly and exits `0`. Invalid arguments or a
bind failure exit `2` with no output.

### `voice-capture --mode <list|probe|capture|stop|resident> [--device <id>] [--pcm-path <path>] [--ready-path <path>] [--receipt-path <path>] [--event-name <name>] [--max-duration-ms <100..60000>]`

Pure-Rust WinMM (`winmm.dll`) + Core Audio MMDevice (`ole32.dll`) microphone
bridge replacing the PowerShell `Add-Type` path. Devices are `default`,
`wavein:<0..9999>`, or `wasapi:<id>`; loopback/render capture endpoints are
rejected with `input_device_loopback_rejected` using the SDK-correct
`IMMEndpoint` IID `1BE09788-6894-4089-8586-9A2A6C265AC5`. Capture requests
16 kHz mono PCM16 via `waveInOpen`/`waveInPrepareHeader`/`waveInAddBuffer` and
waits on `WHDR_DONE`, a manual-reset named stop event, or the duration
contract (250 ms for `probe`). Failed invocations write one compact JSON line
to stderr (`{"state":"failed","reason":...,"deviceIndex":...,"endpointId":...,"format":...,"dataFlow":...,"formFactor":...}`)
and exit `1`; `resident` startup failure exits `3`.

- `list` prints a JSON array of `{id,name,isLoopback,endpointDataFlow,endpointFormFactor,endpointId}` (including `[]` when no devices).
- `probe`/`capture` print the `passed` receipt JSON; `capture` also writes PCM to `--pcm-path` and the receipt to `--receipt-path` after the ready marker is written to `--ready-path`.
- `stop` opens the named event with `EVENT_MODIFY_STATE`, sets it, and prints `{"state":"stopped"}`; missing events fail closed.
- `resident --device <id>` speaks the stdin line protocol `capture|reqId|b64(pcm)|b64(ready)|b64(receipt)|maxMs`, `stop|reqId`, `cancel|reqId`, `shutdown`, and EOF, emitting NDJSON `resident_ready`, `passed`, `cancelled`, `failed`, and `resident_closed` events on stdout; clean `shutdown`/EOF exits `0`.

### `voice-playback --mode <list|probe|play|stream> [--device <default|waveout:0..9999>] [--pcm-path <path>]`

Pure-Rust WinMM (`winmm.dll`) PCM16 playback bridge replacing the retired
`windows-waveout.ps1` PowerShell `Add-Type` script. Output format is 16 kHz
mono signed 16-bit LE (`WAVEFORMATEX` PCM); `--device` defaults to `default`
(`WAVE_MAPPER`); `--pcm-path` is required for `play` and must be an existing
regular file.

- `list` prints a JSON array of `{id,name}` records (`waveout:<index>`).
- `probe` submits a 320-byte silent PCM16 buffer; `play` submits the PCM file
  (nonempty, even byte length, `<= 1,920,000` bytes) and prints
  `{"state":"passed","mode":"probe|play","device":"<device>"}` after the
  driver marks the buffer `WHDR_DONE`.
- `stream` opens the device once with `CALLBACK_EVENT`, prints
  `{"state":"stream_ready","mode":"stream"}`, consumes stdin
  `[4-byte LE length][PCM16 bytes]` frames through a bounded jitter queue
  (100-slot device ring, 6000-frame queue), treats a zero-length frame as an
  immediate stop/cancel (`waveOutReset`, then unprepare active headers), drains
  queued frames on EOF, prints the playout stats line
  `{"frames":...,"audioMs":...,"wallMs":...,"maxGapMs":...,"gapsOverStepMs":...}`
  and `{"state":"stopped","mode":"stream","device":"<device>"}`, then exits
  `0`.
- Every `WAVEHDR`/PCM buffer is heap-pinned; buffers are freed only after a
  successful `waveOutUnprepareHeader` following `waveOutReset` and before/with
  `waveOutClose` cleanup. Unprepare failures leak the pinned buffer rather than
  freeing memory the driver may still own.
- Failures write one compact JSON line to stderr
  `{"state":"failed","reason":"<code>"}`; non-stream failures exit `1`, stream
  runtime failures exit `3`. Codes include `windows_audio_required`,
  `invalid_windows_output_device`, `pcm_file_required`, `invalid_pcm16_audio`,
  `waveout_open_<n>`, `waveout_prepare_<n>`, `waveout_write_<n>`,
  `waveout_playback_timeout`, `waveout_stream_open_<n>`,
  `waveout_stream_prepare_<n>`, `waveout_stream_write_<n>`,
  `waveout_stream_playback_timeout`, and `waveout_get_caps_<n>`.
- Compile-time layout asserts pin `WAVEFORMATEX` (18 bytes, align 1),
  `WAVEHDR` (48 bytes, align 8), and `WAVEOUTCAPSW` (84 bytes, align 4).

## Tests

`cargo test --target x86_64-pc-windows-msvc` passes:
**112 passed; 0 failed; 0 ignored** across 2 binaries (72 unit + 40 CLI).

- 72 unit tests: reparse tag classification, JSON escaping, strict flag parsing,
  network byte-order decoding, Windows child command-line quoting, the
  reclaim request/segment/token/owner grammar plus stale-interval/depth bounds,
  and `job-runner` launch spec validation, environment rejection, FILETIME UTC
  formatting, background child kill-on-stdin-close, stdio exit-code relay,
  failure reporting, version command listing, `voice-playback` mode/device/JSON
  parsing and FFI layout asserts, and `voice-capture` device validation,
  loopback name hints, endpoint matching priority, form-factor mapping,
  diagnostic token sanitization, buffer sizing, base64/protocol line parsing,
  resident-safe reason handling, JSON escaping, and FFI layout asserts.
- 40 black-box CLI integration tests driving the compiled binary:
  - `version` contract (schema, `0.4.0`, 16-command list) and invalid
    command/argument errors, including fail-closed `voice-capture` argument,
    duration, stop-event, resident startup validation, and `voice-playback`
    argument, device, PCM-path, empty/odd-PCM, and list contracts.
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
  - `mutex-broker` acquire -> duplicate acquire timeout -> release -> reacquire,
    stdin EOF release verification, cancel waiting acquire + `held` terminal,
    and real `WAIT_ABANDONED` (`abandoned`) + `safety_seal` behavior.
  - `control-pipe` real named-pipe client connect, frame relay, exact reply
    delivery, same-connection repeat, reconnect with fresh connection id, and
    clean stdin-EOF exit both with an active client and while idle.
  - `af-unix-fixture` binds a real Windows `AF_UNIX` socket path, prints
    `ready\n`, is classified by `inspect-reparse` as `af_unix` (`0x80000023`),
    and exits `0` on stdin EOF; invalid arguments/bind failure exit `2`.
  - `reclaim-stale-lock` release token match/mismatch/case sensitivity,
    `stale_valid_dead` live-PID keep vs dead-PID reclaim with the 100 ms window,
    `stale_malformed` fresh keep vs aged malformed/zero-byte reclaim, grammar
    rejection of traversal/non-`.lock`/reserved names/malformed frames stopping
    after `indeterminate`, raw protocol bounds/EOF completion, missing and
    non-regular leaves, and real junction ancestors failing closed.
  - `voice-capture` `list` JSON array shape, `resident` ready/unknown-command/
    invalid-protocol/closed lifecycle with exact exit `0`, and clean EOF exit.
  - `voice-playback` fail-closed arguments/device/PCM contracts and `list`
    JSON array shape.

## Latency benchmark

Recorded on the prior `0.1.0` binary; retained as a baseline. N=30 invocations
per subcommand after 2 warm-up runs; wall-clock includes process spawn;
nearest-rank percentiles (ms):

| Subcommand | Inputs | p50 (ms) | p95 (ms) |
| --- | --- | ---: | ---: |
| `version` | none | 8.8351 | 10.0526 |
| `inspect-reparse` | `--path Cargo.toml` | 7.8446 | 9.2572 |
| `find-port-owner` | live `127.0.0.1` listener port | 9.6338 | 12.0959 |

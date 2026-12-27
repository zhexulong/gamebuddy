# GameBuddy Tauri 2 Desktop Shell (`desktop-tauri/`)

Route A **Zero-IPC** Tauri 2 shell for Wave 2a (`platform-lightweighting-and-tauri-plan.md` §3.1 / §3.2). The crate name is still `gamebuddy-tauri-spike`, but `main.rs` now runs a real tray icon with a dynamic registered-game launch entry (omitted when no game is bound), WebView2 navigation/new-window/download guards plus the throttled `WebResourceResponseReceived` 401 renewal guard, the native loopback bootstrap, the primary-instance lease/intent channel, startup layout/rollback/update/companion-switch/voice preflights, and the Windows installed-Host sidecar launch with a kill-on-close Job Object and `ShutdownBudget`-bounded graceful quit. All module-level `allow(dead_code)` attributes are removed; the **Module wiring status** table below is the authoritative inventory of the production cutover state.

## Files

- `Cargo.toml`, `Cargo.lock` — `gamebuddy-tauri-spike` crate, `MIT OR Apache-2.0`, `tauri = { version = "2", default-features = false, features = ["wry", "tray-icon"] }`, plus `serde`, `serde_json` and Windows-target `webview2-com` / `windows-core` / `windows-sys`
- `rust-toolchain.toml` — pinned `channel = "1.99.0"`, target `x86_64-pc-windows-msvc`
- `tauri.conf.json` — single `main` window (`GameBuddy`, 960×640, min 720×520), local `frontendDist: ui`, `bundle.active: false`, window icons `icons/32x32.png`, `icons/128x128.png`, `icons/icon.ico`
- `capabilities/default.json` — local-only capability for window `main`, `permissions: []`, **no `remote` object / no `remote.urls`** (Tauri 2 removed v1 `dangerousRemoteDomainIpcAccess`; omitting `remote.urls` is the Tauri 2 equivalent of disabling remote IPC, so loopback Host pages receive zero Tauri IPC)
- `build.rs` — `tauri_build::build()`
- `src/main.rs` — Tauri app entry: acquires the primary-instance lease before any Host work (secondary invocations deliver one bounded open intent and exit), creates the kill-on-close Job Object, parses `--launch-url` / optional `--registered-game-uri` / `--registered-game-label`, otherwise runs `sidecar_launch::plan_no_arg_startup`; starts the current-user-only primary intent pipe; builds the tray icon and menu (dynamic registered-game entry omitted when none is bound); installs WebView2 `NavigationStarting` / `NewWindowRequested` / `DownloadStarting` / `WebResourceResponseReceived` guards; injects the session cookie via WebView2 `CookieManager` and navigates to the sanitized URL, or shows the native error HTML view; on active-origin 401 responses runs a cooldown- and attempt-bounded ControlPipe renewal + `BootstrapClient::no_proxy().bootstrap()` + `CookieManager` update (no blind reload, no cookie/CSRF persistence) or fails closed into a named error page; intercepts window close into hide-to-tray with a one-time balloon; tray `Quit` closes the Host controller channel and waits inside `ShutdownBudget` before terminating
- `src/bootstrap.rs` — Route A launch URL parser, loopback HTTP bootstrap client, strict in-memory `Set-Cookie` handling, diagnostic preservation, native error HTML rendering, and unit tests
- `src/sidecar_launch.rs` — installed Host startup: root registration → mutable root provisioning/layout derivation → generation pointer and runtime admission/closure validation → embedded `runtime/node.exe` spawn in the Job Object with a bounded environment → bootstrap frame handshake over the named pipe → presentation handoff frame validation; unit tests drive a mock Node runtime and mock Host
- `src/job.rs` — Win32 kill-on-close Job Object, suspended process creation with explicit environment/stdio, and unit tests
- `src/sha256.rs` — SHA-256 / hex helper used by generation/manifest digest checks (FIPS 180-4 vector test)
- `src/webview_policy.rs` — navigation/new-window/download decisions and loopback-origin extraction used by the WebView2 guards
- `src/tray_policy.rs` — tray intent/state policy, tooltip truncation, dynamically registered game entry (strict Steam launch-URI whitelist, generic `启动游戏` default label, omitted when unbound)
- `src/handoff.rs` — presentation handoff named-pipe frame contract, validation/evaluation, pipe-client/server ownership checks, and bounded ControlPipe bootstrap-renewal request/response framing plus named-pipe client with timeout/identity checks
- `src/instance.rs` — host discovery record schema/validation and live-host duplicate detection; primary-instance lease/intent frame contracts plus Win32 named-mutex lease and current-user-only intent pipe server/client
- `src/layout.rs` — Windows root registration schema and mutable root layout (`data` / `operational` / `presentation`), provisioning/derivation and reparse-boundary validation
- `src/rollback.rs` — host generation pointer selection and crash-safe pointer swap/restore with swap journal
- `src/runtime_supervisor.rs` — bootstrap/status wire frame validation, frame classification, child stderr excerpt formatting, shutdown budget
- `src/update.rs` — release-record/installer update check, download/stage/signature/apply flow, plus filesystem/reparse/digest helpers re-exported from `release_manifest.rs`
- `src/release_manifest.rs` — release manifest schema, version parsing/comparison, HTTPS download URL validation, and JSON/digest helpers
- `src/companion_switch.rs` — companion switch request validation, parked-directory reconciliation, pre-Sidecar preflight/switch, and bounded verdict records
- `src/voice_supervisor.rs` — voice preference projection, gateway admission/launch plan/environment allowlist, startup supervision with owner-watch stdin EOF, and bounded voice launch verdict records (no C# persona catalogue mirror)
- `icons/icon.ico`, `icons/32x32.png`, `icons/128x128.png` — window/app icons required by `tauri-build`; `icons/tray-32x32.rgba` — raw RGBA tray icon embedded by `main.rs`; `icons/gamebuddy-mark.svg` — source mark asset
- `ui/index.html` — local placeholder page (shortcut/tray guidance) shown before the Host navigates the window
- `.gitignore` — ignores `/target` and build-generated `/gen/schemas`
- `gen/schemas/*.json` — generated by `tauri-build` during compilation (ignored)

## Current production architecture (wired through `main.rs`)

1. **Primary-instance lease and intent channel** — before planning or spawning anything, `main.rs` acquires the `Local\GameBuddy.Desktop.PrimaryAppInstance.v1.installed` named mutex through `instance::acquire_primary_instance_lease` (abandoned-lease recovery reports `primary_instance_recovered`). A secondary invocation never starts a Host: it sends exactly one bounded `PrimaryIntent::Open` frame over the session-scoped current-user-only pipe and exits, or shows a named `primary_instance_unavailable` error page when the intent cannot be delivered. A primary instance starts the intent pipe server and brings the main window forward on each validated intent.
2. **Startup planning and preflights** — `build_startup_plan` in `main.rs` parses optional `--launch-url`. With `--launch-url` it validates the strict loopback launch URL, calls `BootstrapClient::no_proxy().bootstrap()` directly and marks the Host owner as attached external. Without `--launch-url` (Windows) it calls `sidecar_launch::plan_no_arg_startup`, which reads the current-user root registration, provisions/derives the `LocalAppData\GameBuddy\{data,operational,presentation}` layout and runs `layout::validate_on_disk`, validates `current.json` (`gamebuddy-host-production-current/v2`) plus `host-runtime-admission.json` and the bundled runtime closure, verifies the rollback pointer/`keep=1` health and recovers a half-completed swap journal, performs the read-only release-record/update-release inspection (`release.json` + optional operational `release-manifest.json`, never downloading or executing), runs the companion-switch parked-directory/reconciliation preflight (safe no-op when no request exists, writes bounded refusal verdicts, refuses or switches through the crash-safe park/restore sequence), refuses a duplicate live Host with tray guidance, starts the optional Voice gateway only when its generation admission document is valid and consent is accepted (fail-soft with verdict record when absent/refused/failed; the Host receives only the port/token pair when supervised), spawns the embedded `runtime/node.exe` with `bootstrap/entry/desktop-host-entry.internal.js` in the kill-on-close Job Object (created suspended, assigned, then resumed), and exchanges the bootstrap frame on the named pipe under a deadline. The presentation handoff frame is evaluated through `handoff::evaluate_frame` (recording the accepted/frame-refused/client-refused/absent category), checked against the composed profile/loopback origin, and exchanged for a bootstrap session. Either path produces `StartupPlan::BootstrapReady { clean_url, cookie, renewal }` or `StartupPlan::ErrorHtml`.
3. **WebView2 guards** — before navigation, `main.rs` attaches `NavigationStarting`, `NewWindowRequested` and `DownloadStarting` handlers backed by `webview_policy`: only the active loopback origin (plus `about:blank` and the exact stored error data URL) may navigate, new windows are always denied, and downloads are limited to bounded local data-export media types from the active origin or blocked. `render_native_error_html` output is a CSP-locked, HTML-escaped data URL; the exact URL is stored only for that one error view.
4. **Cookie injection and navigation** — `main.rs` injects the parsed session cookie into WebView2 through `ICoreWebView2_13` → `ICoreWebView2Profile5::CookieManager()` → `CreateCookie` (`domain = "127.0.0.1"`, `path = "/"`) → `SetIsHttpOnly(true)` → `SetSameSite(Strict)` → `SetIsSecure(...)` → `AddOrUpdateCookie`. On any bootstrap or injection failure the window navigates to the error HTML instead of an empty-cookie page.
5. **Auth loop recovery (ControlPipe renewal + 401 guard)** — an attached `WebResourceResponseReceived` handler calls the pure `RenewalThrottle` policy: only `status == 401` responses whose loopback origin exactly equals the active origin are considered; triggers are guarded by a 10 s cooldown, a hard cap of three consecutive attempts (lockout until a successful renewal resets the counter) and an in-flight atomic so a stalled renewal cannot create a parallel storm. A triggered renewal reads the spawned Host discovery record (validated owner/pid/root), connects to its `handoffControlPipe` after strict local-pipe-path, exact server-PID/session and deadline checks, sends the exact ordered `gamebuddy-desktop-bootstrap-renewal/v1` request frame, validates the ordered response/refusal frame (loopback origin + composed profile), re-runs `BootstrapClient::no_proxy().bootstrap()` and injects the new cookie through the same WebView2 `CookieManager` without navigating, persisting cookies or touching `csrfToken`. Attached external Hosts, missing/invalid discovery, refusals, malformed frames, timeouts and identity mismatches all fail closed with a structured code and the named `会话续期失败，请重启 GameBuddy 或外部 Host。` error page; no blind reload is ever issued.
6. **Tray shell** — `main.rs` builds the `gamebuddy-tray` tray icon and Chinese menu (打开主界面 / optional registered-game launch / 隐藏到托盘 / 退出) on top of `tray_policy::TrayPolicy`. Left-click/double-click opens the window, the window `X` button is intercepted into hide-to-tray (with a one-time balloon) rather than quitting (Owner ruling #3023). The game-launch item is constructed only when a registered game is supplied through optional `--registered-game-uri`/`--registered-game-label` CLI flags or `GAMEBUDDY_TRAY_GAME_URI`/`GAMEBUDDY_TRAY_GAME_LABEL` environment variables; its label defaults to generic `启动游戏`, its `steam://rungameid/<digits>` URI is re-validated before `ShellExecuteW`, and no game-specific label is hardcoded in the core shell. `退出` closes the Host controller channel, waits inside `runtime_supervisor::ShutdownBudget` derived from the Host's acknowledged drain/step-hang deadlines, terminates only on timeout, closes the supervised Voice gateway and exits the app.

### Route A primitives

- **Strict loopback launch URL parser**: only `http://127.0.0.1:<non-default-port>` (port 1–65535 except 0 and 80), no userinfo, no query, path empty or `/`, no IPv6/localhost/other hosts. Parses `#profile=<safe-id>&boot=<token>`, validates the token against the Host shape `/^[A-Za-z0-9_-]{22,128}$/`, and strips `&boot=` so `http://127.0.0.1:<port>/#profile=composed-reference-game&boot=<token>` becomes `http://127.0.0.1:<port>/#profile=composed-reference-game`. Tokens are redacted from `Debug`.
- **Native loopback HTTP bootstrap client**: uses a direct `std::net::TcpStream` to `127.0.0.1:<port>` with a `BootstrapClient::no_proxy()` constructor and **never consults `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / PAC**. Sends `POST /api/composed-reference-game/v1/bootstrap` with exact `Host: 127.0.0.1:<port>`, exact `Origin: http://127.0.0.1:<port>`, exact `Content-Type: application/json`, `Connection: close`, and body `{"apiVersion":1,"bootstrapToken":"<token>"}`. Reads `Content-Length`, chunked, or EOF-delimited responses with bounded headers/body and rejects folded headers. Matches the Host `handleBootstrap` contract (`host/src/composed-reference-game-browser.ts`).
- **Diagnostic preservation**: non-200 statuses are never treated as success and never fall through to an empty-cookie navigation. `BootstrapRefusal` preserves HTTP status, `code`, top-level `cause`, nested `problem.cause`, and the `x-gamebuddy-bootstrap-cause` response header; `render_native_error_html` renders a CSP-locked, HTML-escaped native error page. A `200` without exactly one valid `Set-Cookie` is an error (`BootstrapError::CookiePolicy`), not a session.
- **In-memory strict `Set-Cookie` handling**: parses one cookie-pair plus attributes in memory only; requires `HttpOnly`, `SameSite=Strict`, `Path=/`; rejects `Domain`, unknown attributes, duplicates, control characters, and bad value shapes. Cookie values are redacted from `Debug`, never logged, never persisted, never serialized into JS/initialization scripts, and there is **zero `csrfToken` handling** in Rust.
- **Installed Host sidecar launch**: validates the generation pointer, runtime admission document, runtime closure file set/digests and embedded `runtime/node.exe` identity before spawning; uses the fixed required/optional environment allowlist; captures bounded stderr for the error page; exchanges the bootstrap frame and validates the presentation handoff frame before returning the loopback session.
- **Win32 kill-on-close Job Object**: `CreateJobObjectW` + `SetInformationJobObject(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)` + `AssignProcessToJobObject`, with `CloseHandle` on drop. `spawn_in_job_with_stdio` creates the child suspended, assigns it to the Job, then resumes it, so no grandchild escapes before assignment. Intended only for the Tauri-spawned Sidecar; external game/Steam Adapter processes are never placed in this Job. Unit tests prove a spawned child dies when the Job handle closes and that suspended spawn applies the declared environment and returns the exact exit code.

## Module wiring status

Audit performed by stripping every module-level `#![cfg_attr(not(test), allow(dead_code))]` attribute (now none remain) and running `cargo build --release --target x86_64-pc-windows-msvc` and `cargo test --target x86_64-pc-windows-msvc`. Baseline before this pass was **198 measured release warnings** with the 11 module attributes stripped (the original README recorded **200 across 12 modules** including `job.rs`); after this pass both release and test builds are **0 warnings** with all attributes removed. Test-only helpers/constants are gated with `#[cfg(test)]` where noted, rather than hidden behind `allow(dead_code)`.

| Module | Production wiring from `main.rs` | Warnings (attrs removed) | `#![cfg_attr(not(test), allow(dead_code))]` |
| :--- | :--- | ---: | :--- |
| `main.rs` | Root entry point: primary-instance lease/intent pipe, startup plan, dynamic tray, WebView2 guards + 401 renewal guard, cookie injection, close-to-tray, `ShutdownBudget` quit | 0 | not present (only `windows_subsystem`) |
| `sidecar_launch.rs` | **Wired directly** via `plan_no_arg_startup` / `SidecarProcess`: installed Host discovery, `layout::validate_on_disk`, rollback startup health/journal recovery, read-only update inspection, companion-switch preflight, Voice gateway admission/supervision, generation/runtime admission validation, suspended Job spawn, bootstrap handshake, handoff evaluation, `ShutdownBudget` deadlines | 0 | not present |
| `bootstrap.rs` | **Wired directly**: launch URL parse, no-proxy loopback bootstrap, strict `Set-Cookie` (name/attributes), error HTML; `with_timeouts` is a `#[cfg(test)]` helper | 0 | **removed** |
| `webview_policy.rs` | **Wired directly**: navigation/new-window/download decisions, loopback-origin extraction used by guards and renewal filter | 0 | **removed** |
| `sha256.rs` | **Wired transitively** via `sidecar_launch`/`voice_supervisor`/`rollback`/`update` digest validation | 0 | **removed** |
| `job.rs` | **Wired** via `JobObject::new_kill_on_close` and `assign_child` (`main.rs` Voice child) / `spawn_in_job_with_stdio` (`sidecar_launch.rs`); `assign_child` is production, while test-only `spawn_in_job_suspended`, `wait_exit`, `invalid_handle_for_test` are `#[cfg(test)]` | 0 | **removed** |
| `tray_policy.rs` | **Wired directly**: dynamic registered-game metadata, tray intents/policy, tooltip truncation, strict launch-URI whitelist, optional generic launch label; `quit_requested` accessor is `#[cfg(test)]` | 0 | **removed** |
| `handoff.rs` | **Wired directly**: `sidecar_launch` presentation frame evaluation (`evaluate_frame`, all four outcome categories), pipe path/client-child ownership checks; ControlPipe renewal framing + named-pipe client (`request_renewal_bootstrap_token`/`renew_bootstrap_session`) called by the `main.rs` 401 guard | 0 | **removed** |
| `instance.rs` | **Wired directly**: discovery record parse/validate in startup duplicate check and renewal context; primary-instance named-mutex lease and intent pipe server/client in `main.rs` startup | 0 | **removed** |
| `layout.rs` | **Wired directly/transitively**: registration parsing/schema check, mutable-root provisioning, layout derivation, path canonicalization, and `validate_on_disk` during startup; test-only registration value constructors are `#[cfg(test)]` | 0 | **removed** |
| `rollback.rs` | **Wired at startup** via `verify_startup_pointer_health`: swap-journal recovery through the restore path, current pointer health, and `keep=1` rollback-target validity; test-only `restore`/`FaultPoint` helpers are `#[cfg(test)]` | 0 | **removed** |
| `runtime_supervisor.rs` | **Wired**: bootstrap frame classification/validation, wire document validation, child stderr excerpt formatting, `ROOT_LAYOUT_SCHEMA` re-exported from `layout.rs`, and `ShutdownBudget` consumed by tray `Quit` | 0 | **removed** |
| `update.rs` | **Read-only path wired**: `inspect_startup_update` reads the installed `release.json` record and optional operational `release-manifest.json` through `check_local_manifest`/`parse_release_manifest` without downloading or executing; the installer download/stage/signature/apply flow (`apply_update`, staging, marker, redirect/signature helpers) remains `#[cfg(test)]` pending an explicit user-triggered update action (R6b: never auto-download/execute unsigned installers) | 0 | **removed** |
| `release_manifest.rs` | **Wired transitively** via `update::inspect_startup_update` / `check_local_manifest`: strict manifest parsing, version parse/compare, HTTPS/repository URL validation | 0 | **removed** |
| `companion_switch.rs` | **Wired directly** before Sidecar spawn via `preflight_before_sidecar_spawn` (reconcile/switch/refusal, parked-root collision/authority checks, atomic index/identity/projection updates, bounded verdict records); safe no-op when no request exists | 0 | **removed** |
| `voice_supervisor.rs` | **Wired directly** before Host spawn via `start_voice_gateway_on_startup`: generation admission validation, strict preference projection, loopback port/token minting, allowlisted child environment, owner-watch stdin EOF supervision, fail-soft verdict records when absent/refused/start-failed, Host port/token injection only when supervised; test-only accessors are `#[cfg(test)]` | 0 | **removed** |

Total: **0 dead-code/unused warnings** in both `cargo build --release --target x86_64-pc-windows-msvc` and `cargo test --target x86_64-pc-windows-msvc` with every module attribute removed. Production wiring is limited as described above: the update installer apply flow is deliberately test-gated until an explicit user-triggered action exists, and the Host-side ControlPipe renewal endpoint is not implemented in this branch's `host/` slice, so the Rust renewal client is covered by mock-pipe/conformance tests and fails closed against a real Host that does not expose that pipe.

## Measured environment

| Item | Value |
| :--- | :--- |
| `rustc` / `cargo` | `1.99.0 (b940084d7 2026-09-28)` / `1.99.0 (5f94df478 2026-08-27)` |
| Active toolchain inside `desktop-tauri/` | `1.99.0-x86_64-pc-windows-msvc` (overridden by `rust-toolchain.toml`) |
| MSVC toolchain | VS Build Tools 2022 `14.44.35207` (`link.exe` / `dumpbin.exe` 14.44.35230.0) |
| Windows SDK | `10.0.26100.0` |
| WebView2 Runtime (observed installed) | `159.0.4402.78` |
| Target | `x86_64-pc-windows-msvc` |
| Date of measurements | 2026-12-26 UTC |

## Resolved dependency versions (`Cargo.lock`)

| Crate | Version |
| :--- | :--- |
| `tauri` | `2.13.1` |
| `tauri-build` | `2.8.1` |
| `tauri-macros` | `2.8.1` |
| `tauri-runtime-wry` | `2.14.0` |
| `tauri-utils` | `2.11.1` |
| `wry` | `0.58.2` |
| `webview2-com` | `0.39.1` |
| `webview2-com-sys` | `0.39.1` |
| `windows` | `0.62.2` |
| `windows-core` | `0.62.2` |
| `windows-sys` (direct) | `0.61.2` |
| `windows-sys` (transitive) | `0.45.0`, `0.101.0` |
| `serde` | `1.0.230` |
| `serde_json` | `1.0.157` |
| `cookie` (transitive) | `0.18.4` |
| `static_vcruntime` (build helper) | `3.0.0` |
| `tray-icon` (enabled by Tauri feature `tray-icon`) | `0.27.0` |
| `muda` / `tao` (tray/window transitives) | `0.22.3` / `0.38.0` |

`Cargo.lock` resolves 368 packages. `tray-icon` **is** in the dependency tree: `Cargo.toml` enables `tauri` features `["wry", "tray-icon"]` and `main.rs` builds `TrayIconBuilder` with the embedded `icons/tray-32x32.rgba` icon and Chinese menu. Earlier revisions of this README claimed `tray-icon` was absent; that claim was stale.

## Build and test measurements

### Cold release build

Command after `cargo clean`:

```text
cargo build --release --target x86_64-pc-windows-msvc
```

Result (final code, warm target): **exit 0**, cargo reported `Finished release profile [optimized] target(s) in 12.46s`; **0 warnings**, 0 errors with every module-level `allow(dead_code)` attribute removed. The earlier cold `cargo clean` measurement was **59.57 s** (`59,566 ms`) for the pre-wiring tree (0 warnings under the then-retained module attributes).

### Release executable

- Path: `desktop-tauri/target/x86_64-pc-windows-msvc/release/gamebuddy-tauri-spike.exe`
- Size: **8,727,552 bytes** = **8.323 MiB** (8,523.0 KiB)
- SHA-256 (final build): `e2b3f2d6341a2e3d9cbd0fccdd8652d3ade300dd1e16ab86041dc77aed32cc49`
- The release output directory contains only `gamebuddy-tauri-spike.exe`, `gamebuddy-tauri-spike.d` and `gamebuddy_tauri_spike.pdb` (no `WebView2Loader.dll` copy is emitted).
- Binary SHA-256 is not identical across builds of identical source (`8e5dcd90...` was observed for an incremental build of the same source versus `190bdd81...` for the clean build), so binary hashes are not deterministic across builds; record the hash per build if a release manifest needs it.

### `dumpbin /dependents`

Command:

```text
dumpbin.exe -dependents E:\gb-lanes\platform-wave2a-auth\desktop-tauri\target\x86_64-pc-windows-msvc\release\gamebuddy-tauri-spike.exe
```

Exact output:

```text
Microsoft (R) COFF/PE Dumper Version 14.44.35230.0
Copyright (C) Microsoft Corporation.  All rights reserved.


Dump of file E:\gb-lanes\platform-wave2a-auth\desktop-tauri\target\x86_64-pc-windows-msvc\release\gamebuddy-tauri-spike.exe

File Type: EXECUTABLE IMAGE

  Image has the following dependencies:

    kernel32.dll
    ole32.dll
    shlwapi.dll
    comctl32.dll
    shell32.dll
    combase.dll
    bcryptprimitives.dll
    advapi32.dll
    ntdll.dll
    api-ms-win-core-synch-l1-2-0.dll
    user32.dll
    gdi32.dll
    dwmapi.dll
    imm32.dll
    msimg32.dll
    oleaut32.dll
    api-ms-win-core-winrt-error-l1-1-0.dll
    bcrypt.dll
    ADVAPI32.dll
    KERNEL32.dll
    WS2_32.dll
    api-ms-win-crt-math-l1-1-0.dll
    api-ms-win-crt-string-l1-1-0.dll
    api-ms-win-crt-convert-l1-1-0.dll
    api-ms-win-crt-runtime-l1-1-0.dll
    api-ms-win-crt-stdio-l1-1-0.dll
    api-ms-win-crt-locale-l1-1-0.dll
    api-ms-win-crt-heap-l1-1-0.dll

  Summary

        4000 .data
       5A000 .pdata
      1F9000 .rdata
        5000 .reloc
        E000 .rsrc
      5EF000 .text
```

**CRT dependency result:** **`VCRUNTIME140.dll` is NOT present** and `msvcp140*.dll` is not present. Only Windows OS Universal CRT forwarders (`api-ms-win-crt-*.dll`) remain, alongside Windows system DLLs.

Empirical CRT notes:

- A baseline release `rustc` hello-world binary built with the same toolchain depends on `VCRUNTIME140.dll` + `api-ms-win-crt-*.dll`.
- Tauri 2's `tauri-build` defaults `build.windows.staticVCRuntime` to true and calls `static_vcruntime::metabuild()` (v3.0.0), which links the C startup files and VC runtime statically (`libcmt.lib`, `libvcruntime.lib`) while leaving the UCRT dynamically linked to the OS (`ucrt.lib`). That removes the external `VCRUNTIME140.dll` requirement without needing `+crt-static`.
- The UCRT remains OS-provided and is present on supported Windows 10/11; clean-machine validation in a VM with no VC++ Redistributable is still required before signing off the zero-VC++-runtime gate.

### `cargo test`

Command: `cargo test --target x86_64-pc-windows-msvc` (inside `desktop-tauri/`).

Result (final run): **exit 0**, **0 warnings**, `test result: ok. 152 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 11.07s`.

Test counts by module (16 modules, 152 tests):

| Module | Tests | Module | Tests |
| :--- | ---: | :--- | ---: |
| `bootstrap.rs` | 16 | `release_manifest.rs` | 3 |
| `companion_switch.rs` | 12 | `rollback.rs` | 8 |
| `handoff.rs` | 11 | `runtime_supervisor.rs` | 10 |
| `instance.rs` | 9 | `sha256.rs` | 1 |
| `job.rs` | 7 | `sidecar_launch.rs` | 11 |
| `layout.rs` | 12 | `tray_policy.rs` | 15 |
| `main.rs` | 6 | `update.rs` | 13 |
| `voice_supervisor.rs` | 11 | `webview_policy.rs` | 7 |

The tests are local black-box probes where possible rather than mocks of the unit under test:

- **Bootstrap (`bootstrap.rs`)**: real loopback TCP mock server and real spawned children. `no_proxy_bootstrap_succeeds_with_proxy_environment_set` sets `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `http_proxy`, `https_proxy` to `http://127.0.0.1:9` while the mock `127.0.0.1:<port>` server answers `200`; proves the request still reaches the mock with exact `Host`, `Origin`, `Content-Type: application/json`, no `Cookie:`, no `csrf`, and no proxy consultation. Other tests cover 409 + `x-gamebuddy-bootstrap-cause` diagnostics, nested `problem.cause` with HTML escaping, chunked refusal responses, strict cookie attributes/CRLF rejection/redaction, and fail-closed missing cookie.
- **Sidecar launch (`sidecar_launch.rs`, `job.rs`)**: mock embedded Node runtime + mock Host over real pipes and a real kill-on-close Job Object; proves successful bootstrap handshake, duplicate-live-host refusal with tray guidance, timeout/invalid-frame/child-exit failures returning error HTML with redacted stderr, delivery of the declared environment allowlist, and child tree cleanup on Job drop.
- **Policy and layout (`webview_policy.rs`, `tray_policy.rs`, `layout.rs`, `rollback.rs`, `update.rs`, `release_manifest.rs`, `runtime_supervisor.rs`, `instance.rs`, `handoff.rs`, `sha256.rs`)**: pure policy/contract tests plus filesystem fixtures under temp roots (including reparse-boundary and crash-journal recovery cases) and FIPS SHA-256 vectors.
- **Renewal and 401 fallback (`main.rs`, `handoff.rs`)**: pure tests for the active-loopback-origin/status filter, cooldown/attempt lockout and reset, structured failures for attached external / missing discovery, exact renewal request/response framing and loopback/profile validation, plus real Windows named-pipe tests for refusal, timeout, and wrong-server-PID failure handling (no live GUI required).
- **Companion switch and Voice (`companion_switch.rs`, `voice_supervisor.rs`)**: schema/verdict/reconciliation tests, parked-directory preflight/switch coverage, admission/preference/launch-verdict tests and retained-file pruning tests, all local with synthetic temp roots and credentials-free fixtures.

## P0 findings and residual risks for the Day 1–5 Decision Memo

1. **Tauri 2 release build is unblocked on this machine and produces a small shell.** Final GUI release `.exe` compiled clean with **0 warnings** (warm build 12.5 s; earlier cold build 59.6 s) and is 8.323 MiB. No Tauri / WebView2 SDK / license / network block. Initial `cargo fetch` requires crates.io (or a vendored cache); the build itself does not require WebView2 SDK installation (`webview2-com-sys 0.39.1` supplied the loader; the `.exe` has no `WebView2Loader.dll` dependency and the release dir emits no loader copy).
2. **CRT strategy defaults cleanly:** Tauri's static-VCRuntime path removes `VCRUNTIME140.dll`; `api-ms-win-crt-*.dll` forwarders remain and depend on the OS UCRT (present on supported Windows 10/11). Clean-machine validation in a VM with no VC++ Redistributable is still required before signing off the zero-VC++-runtime gate; this repo only proves the PE dependency table.
3. **Real GUI/WebView2 path is compiled but not live-smoke-tested against a real installed Host here.** Unit tests exercise the loopback HTTP mock, URL parser, cookie parser, WebView2 policy predicates, Job Object, primary-instance lease/intent pipe framing, named-pipe renewal helper and the installed-Host spawn/handshake via a mock Node runtime and mock Host over real pipes. The WebView2 `CookieManager` injection, `WebResourceResponseReceived` 401 hook and data-URL error view compile and match the Tauri 2 API, but a real window launch with the production Host handshake / cookie injection / navigation guards / 409 error view / live 401 renewal against a real Host control-pipe server remains live verification work (the Host-side renewal pipe endpoint is not implemented in this branch's `host/` slice, so real renewal currently fails closed by design). In particular, confirm WebView2 accepts the `data:text/html;charset=utf-8,...` error page; fallback is a local bundled error route if needed.
4. **Wave 2a local wiring is complete, with explicit residual scope.** All modules now compile with **0 warnings** with every `allow(dead_code)` attribute removed. Production wiring covers layout validation, handoff evaluation/outcome category, primary-instance lease/intent, `ShutdownBudget` graceful quit, companion-switch preflight, fail-soft Voice admission/supervision, read-only update/release inspection and startup rollback health/journal recovery. Deliberately remaining test-gated/pending live gates: the update installer apply/download/signature flow (no explicit user-triggered UI action exists yet; never auto-download/execute unsigned installers under R6b), the Host-side ControlPipe renewal server endpoint (Rust client is wired and tested with mock pipes; real Host currently fails closed), and live GUI/VM validation of the 401 fallback, tray menu, Voice gateway child and companion-switch file transitions.
5. **Build hygiene:** both `cargo build --release --target x86_64-pc-windows-msvc` and `cargo test --target x86_64-pc-windows-msvc` emit **0 warnings** after removing all module-level `allow(dead_code)` attributes (baseline 198 measured / 200 recorded across 12 modules). Binary SHA-256 is not deterministic across builds; if release manifests require reproducible hashes, add deterministic linker flags (`/Brepro`) or record the hash per build.
6. **Job Object / external process boundary:** production sidecar spawn uses suspended creation → Job assignment → resume, but Steam Job coexistence (Day 4 P0) and 0-mis-kill external Adapter EOF handling are still not measured. Only the Tauri-spawned Sidecar is placed in the Job.

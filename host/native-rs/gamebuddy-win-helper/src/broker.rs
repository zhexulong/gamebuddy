use crate::json::{self, json_string_ps};
use crate::win;
use crate::{CliError, to_wide};
use std::collections::{HashMap, VecDeque};
use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

const WAIT_MS: u64 = 1000;
const CANCEL_WAIT_MS: u64 = 5000;
const MAX_TERMINAL_RECORDS: usize = 128;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn emit_stdout(line: &str) {
    let stdout = std::io::stdout();
    let mut output = stdout.lock();
    let _ = output.write_all(line.as_bytes());
    let _ = output.write_all(b"\r\n");
    let _ = output.flush();
}

fn reply_plain(id: &str, ok: bool, code: &str) -> String {
    format!(
        "{{\"id\":{},\"ok\":{},\"code\":{}}}",
        json_string_ps(id),
        if ok { "true" } else { "false" },
        json_string_ps(code)
    )
}

fn reply_bound(
    id: &str,
    ok: bool,
    code: &str,
    target_id: &str,
    name: &str,
    terminal: &str,
) -> String {
    let mut output = format!(
        "{{\"id\":{},\"ok\":{},\"code\":{}",
        json_string_ps(id),
        if ok { "true" } else { "false" },
        json_string_ps(code)
    );
    if !target_id.is_empty() {
        output.push_str(&format!(
            ",\"targetId\":{},\"name\":{},\"terminal\":{}",
            json_string_ps(target_id),
            json_string_ps(name),
            json_string_ps(terminal)
        ));
    }
    output.push('}');
    output
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f' | b'A'..=b'F' | b'-'))
}

const MUTEX_NAME_PREFIX: &str = "Local\\GameBuddy.Host.";

fn valid_mutex_name(name: &str) -> bool {
    if !name.starts_with(MUTEX_NAME_PREFIX) {
        return false;
    }
    let suffix = &name[MUTEX_NAME_PREFIX.len()..];
    let bytes = suffix.as_bytes();
    if bytes.is_empty() || bytes.len() > 120 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

struct PendingControl {
    name: String,
    cancelled: AtomicBool,
    completed_state: Mutex<bool>,
    completed_cv: Condvar,
}

impl PendingControl {
    fn new(name: &str) -> Self {
        Self {
            name: name.to_string(),
            cancelled: AtomicBool::new(false),
            completed_state: Mutex::new(false),
            completed_cv: Condvar::new(),
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn complete(&self) {
        let mut completed = lock(&self.completed_state);
        *completed = true;
        self.completed_cv.notify_all();
    }

    fn wait_completed(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut completed = lock(&self.completed_state);
        loop {
            if *completed {
                return true;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let (next, result) = self
                .completed_cv
                .wait_timeout(completed, remaining)
                .unwrap_or_else(|poison| poison.into_inner());
            completed = next;
            if result.timed_out() && !*completed {
                return false;
            }
        }
    }
}

#[derive(Default)]
struct HeldState {
    release: bool,
    seal: bool,
    owner_exited: bool,
}

struct HeldControl {
    target_id: String,
    handle: win::Handle,
    was_abandoned: bool,
    handle_closed: AtomicBool,
    sealed: AtomicBool,
    state: Mutex<HeldState>,
    cv: Condvar,
}

impl HeldControl {
    fn new(target_id: &str, handle: win::Handle, was_abandoned: bool) -> Self {
        Self {
            target_id: target_id.to_string(),
            handle,
            was_abandoned,
            handle_closed: AtomicBool::new(false),
            sealed: AtomicBool::new(false),
            state: Mutex::new(HeldState::default()),
            cv: Condvar::new(),
        }
    }

    fn is_sealed(&self) -> bool {
        self.sealed.load(Ordering::SeqCst)
    }

    fn mark_sealed(&self) {
        self.sealed.store(true, Ordering::SeqCst);
    }

    fn set_release(&self) {
        let mut state = lock(&self.state);
        state.release = true;
        self.cv.notify_all();
    }

    fn signal_seal(&self) {
        let mut state = lock(&self.state);
        state.seal = true;
        self.cv.notify_all();
    }

    fn wait_release_or_seal(&self) -> bool {
        let mut state = lock(&self.state);
        while !state.release && !state.seal {
            state = self
                .cv
                .wait(state)
                .unwrap_or_else(|poison| poison.into_inner());
        }
        self.is_sealed()
    }

    fn mark_owner_exited(&self) {
        let mut state = lock(&self.state);
        state.owner_exited = true;
        self.cv.notify_all();
    }

    fn wait_owner_exited(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut state = lock(&self.state);
        loop {
            if state.owner_exited {
                return true;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let (next, result) = self
                .cv
                .wait_timeout(state, remaining)
                .unwrap_or_else(|poison| poison.into_inner());
            state = next;
            if result.timed_out() && !state.owner_exited {
                return false;
            }
        }
    }

    fn close_handle_once(&self) {
        if !self.handle_closed.swap(true, Ordering::SeqCst) {
            // SAFETY: self.handle is a live mutex handle and handle_closed guards that it is closed only once.
            unsafe {
                win::close_handle(self.handle);
            }
        }
    }

    fn release_and_close(&self, notify: bool) {
        // SAFETY: self.handle is a live mutex handle owned by the calling owner thread.
        unsafe {
            win::release_mutex(self.handle);
        }
        self.close_handle_once();
        if notify {
            self.mark_owner_exited();
        }
    }
}

struct TerminalRecord {
    name: String,
    state: String,
}

#[derive(Default)]
struct BrokerState {
    held: HashMap<String, Arc<HeldControl>>,
    sealed_held: HashMap<String, Arc<HeldControl>>,
    pending: HashMap<String, Arc<PendingControl>>,
    sealing: bool,
    terminals: HashMap<String, TerminalRecord>,
    terminal_order: VecDeque<String>,
}

pub(crate) struct Store {
    state: Mutex<BrokerState>,
}

impl Store {
    pub(crate) fn new() -> Self {
        Self {
            state: Mutex::new(BrokerState::default()),
        }
    }

    fn terminal(&self, id: &str, name: &str, state: &str) {
        let mut store = lock(&self.state);
        store.terminals.insert(
            id.to_string(),
            TerminalRecord {
                name: name.to_string(),
                state: state.to_string(),
            },
        );
        store.terminal_order.push_back(id.to_string());
        while store.terminal_order.len() > MAX_TERMINAL_RECORDS {
            if let Some(expired) = store.terminal_order.pop_front() {
                store.terminals.remove(&expired);
            }
        }
        if let Some(pending) = store.pending.remove(id) {
            pending.complete();
        }
    }

    fn terminal_held(
        &self,
        id: &str,
        name: &str,
        held: &Arc<HeldControl>,
        pending: &Arc<PendingControl>,
    ) -> bool {
        let mut store = lock(&self.state);
        if pending.is_cancelled() {
            if let Some(current) = store.held.get(name)
                && Arc::ptr_eq(current, held)
            {
                store.held.remove(name);
            }
            return false;
        }
        store.pending.remove(id);
        pending.complete();
        true
    }

    fn rollback(&self, name: &str, held: &Arc<HeldControl>) {
        let mut store = lock(&self.state);
        if let Some(current) = store.held.get(name)
            && Arc::ptr_eq(current, held)
        {
            store.held.remove(name);
        }
        drop(store);
        held.release_and_close(true);
    }

    pub(crate) fn begin_acquire(self: &Arc<Self>, id: String, name: String, timeout_ms: u32) {
        let pending = Arc::new(PendingControl::new(&name));
        {
            let mut store = lock(&self.state);
            if store.sealing {
                drop(store);
                emit_stdout(&reply_plain(&id, false, "acquire_failed"));
                return;
            }
            store.pending.insert(id.clone(), pending.clone());
        }
        let store = Arc::clone(self);
        let thread_id = id.clone();
        let thread_name = name.clone();
        let spawned = std::thread::Builder::new()
            .name("GameBuddyNamedMutexOwner".to_string())
            .spawn(move || {
                acquire_on_thread(store, thread_id, thread_name, timeout_ms, pending);
            });
        if spawned.is_err() {
            {
                let mut state = lock(&self.state);
                state.pending.remove(&id);
            }
            self.terminal(&id, &name, "failed");
            emit_stdout(&reply_plain(&id, false, "acquire_failed"));
        }
    }

    pub(crate) fn cancel(&self, id: &str, name: &str) -> String {
        let pending;
        {
            let mut store = lock(&self.state);
            if let Some(candidate) = store.pending.get(id) {
                if candidate.name != name {
                    return "failed".to_string();
                }
                candidate.cancel();
                pending = candidate.clone();
            } else {
                if let Some(held) = store.held.get(name)
                    && held.target_id == id
                {
                    return "held".to_string();
                }
                let state = match store.terminals.get(id) {
                    Some(record) if record.name == name => record.state.clone(),
                    _ => return "failed".to_string(),
                };
                store.terminals.remove(id);
                return state;
            }
        }
        if !pending.wait_completed(Duration::from_millis(CANCEL_WAIT_MS)) {
            return "failed".to_string();
        }
        let mut store = lock(&self.state);
        if let Some(held) = store.held.get(name)
            && held.target_id == id
        {
            return "held".to_string();
        }
        let state = match store.terminals.get(id) {
            Some(record) if record.name == name => record.state.clone(),
            _ => return "failed".to_string(),
        };
        store.terminals.remove(id);
        state
    }

    pub(crate) fn release(&self, name: &str) -> bool {
        let held = {
            let mut store = lock(&self.state);
            store.held.remove(name)
        };
        let Some(held) = held else {
            return false;
        };
        held.set_release();
        if !held.wait_owner_exited(Duration::from_millis(WAIT_MS)) {
            self.rollback(name, &held);
            return false;
        }
        true
    }

    pub(crate) fn safety_seal(&self, target_id: &str, name: &str) -> String {
        let held = {
            let mut store = lock(&self.state);
            if store.sealing || !store.pending.is_empty() || store.held.len() != 1 {
                return "failed".to_string();
            }
            let Some(held) = store.held.get(name).cloned() else {
                return "failed".to_string();
            };
            if held.target_id != target_id || !held.was_abandoned || held.is_sealed() {
                return "failed".to_string();
            }
            store.sealing = true;
            held.mark_sealed();
            store.held.remove(name);
            store.sealed_held.insert(name.to_string(), held.clone());
            held
        };
        held.signal_seal();
        if !held.wait_owner_exited(Duration::from_millis(WAIT_MS)) {
            return "failed".to_string();
        }
        "safety_sealed".to_string()
    }

    pub(crate) fn dispose(&self) {
        let names: Vec<String> = {
            let store = lock(&self.state);
            store.held.keys().cloned().collect()
        };
        for name in names {
            self.release(&name);
        }
    }
}

fn acquire_on_thread(
    store: Arc<Store>,
    id: String,
    name: String,
    timeout_ms: u32,
    pending: Arc<PendingControl>,
) {
    let wide = to_wide(OsStr::new(&name));
    // SAFETY: wide is a NUL-terminated UTF-16 mutex name, a null security-attributes pointer is allowed, and initial owner false is valid.
    let raw = unsafe { win::create_mutex_w(std::ptr::null(), 0, wide.as_ptr()) };
    if raw == 0 || raw == win::INVALID_HANDLE_VALUE {
        emit_stdout(&reply_plain(&id, false, "acquire_failed"));
        store.terminal(&id, &name, "failed");
        return;
    }
    let mut handle = Some(raw);
    let started = Instant::now();
    let mut acquired = false;
    let mut abandoned = false;
    let mut wait_failed = false;
    while !pending.is_cancelled() {
        // SAFETY: raw is a live mutex handle and 50 is a valid wait timeout in milliseconds.
        let wait = unsafe { win::wait_for_single_object(raw, 50) };
        match wait {
            win::WAIT_OBJECT_0 => {
                acquired = true;
                break;
            }
            win::WAIT_ABANDONED => {
                acquired = true;
                abandoned = true;
                break;
            }
            win::WAIT_TIMEOUT => {
                if started.elapsed().as_millis() >= u128::from(timeout_ms) {
                    break;
                }
            }
            _ => {
                wait_failed = true;
                break;
            }
        }
    }
    if wait_failed {
        if let Some(value) = handle.take() {
            // SAFETY: value is a live mutex handle that has not yet been closed.
            unsafe {
                win::close_handle(value);
            }
        }
        emit_stdout(&reply_plain(&id, false, "acquire_failed"));
        store.terminal(&id, &name, "failed");
        return;
    }
    if pending.is_cancelled() {
        if let Some(value) = handle.take() {
            // SAFETY: value is a live mutex handle that has not yet been closed.
            unsafe {
                win::close_handle(value);
            }
        }
        emit_stdout(&reply_plain(&id, false, "cancelled"));
        store.terminal(&id, &name, "cancelled");
        return;
    }
    if !acquired {
        if let Some(value) = handle.take() {
            // SAFETY: value is a live mutex handle that has not yet been closed.
            unsafe {
                win::close_handle(value);
            }
        }
        emit_stdout(&reply_plain(&id, true, "timeout"));
        store.terminal(&id, &name, "timeout");
        return;
    }
    let held;
    {
        let mut state = lock(&store.state);
        if pending.is_cancelled()
            || state.held.contains_key(&name)
            || state.sealed_held.contains_key(&name)
        {
            drop(state);
            if let Some(value) = handle.take() {
                // SAFETY: value is a live mutex handle that this thread owns after the successful wait above.
                unsafe {
                    win::release_mutex(value);
                    win::close_handle(value);
                }
            }
            store.terminal(&id, &name, "cancelled");
            emit_stdout(&reply_plain(&id, false, "cancelled"));
            return;
        }
        let control = Arc::new(HeldControl::new(&id, raw, abandoned));
        state.held.insert(name.clone(), control.clone());
        held = control;
    }
    if !store.terminal_held(&id, &name, &held, &pending) {
        held.release_and_close(false);
        store.terminal(&id, &name, "cancelled");
        emit_stdout(&reply_plain(&id, false, "cancelled"));
        return;
    }
    emit_stdout(&reply_plain(
        &id,
        true,
        if abandoned { "abandoned" } else { "acquired" },
    ));
    if held.wait_release_or_seal() {
        held.mark_owner_exited();
        return;
    }
    held.release_and_close(true);
}

fn process_line(store: &Arc<Store>, bytes: Vec<u8>) {
    let line = String::from_utf8_lossy(&bytes);
    if line.encode_utf16().count() > 4096 {
        emit_stdout(&reply_plain("", false, "protocol_line_too_long"));
        return;
    }
    let Ok(value) = json::parse(&line) else {
        emit_stdout(&reply_plain("", false, "invalid_protocol_json"));
        return;
    };
    let Some(properties) = value.as_object() else {
        emit_stdout(&reply_plain("", false, "invalid_protocol_shape"));
        return;
    };
    let has = |key: &str| {
        properties
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case(key))
    };
    if !has("id") || !has("op") || !has("name") || !has("timeoutMs") {
        emit_stdout(&reply_plain("", false, "invalid_protocol_shape"));
        return;
    }
    let get = |key: &str| {
        properties
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| value)
    };
    let Some(id_value) = get("id").and_then(|value| value.as_string()) else {
        emit_stdout(&reply_plain("", false, "invalid_protocol_id"));
        return;
    };
    if !valid_id(id_value) {
        emit_stdout(&reply_plain("", false, "invalid_protocol_id"));
        return;
    }
    let id = id_value.to_string();
    let Some(name_value) = get("name").and_then(|value| value.as_string()) else {
        emit_stdout(&reply_plain(&id, false, "invalid_mutex_name"));
        return;
    };
    if !valid_mutex_name(name_value) {
        emit_stdout(&reply_plain(&id, false, "invalid_mutex_name"));
        return;
    }
    let name = name_value.to_string();
    let op = get("op").and_then(|value| value.as_string());
    let Some(timeout_value) = get("timeoutMs") else {
        emit_stdout(&reply_plain("", false, "invalid_protocol_shape"));
        return;
    };
    if op
        .map(|value| value.eq_ignore_ascii_case("acquire"))
        .unwrap_or(false)
    {
        if properties.len() != 4 {
            emit_stdout(&reply_plain(&id, false, "invalid_timeout"));
            return;
        }
        let Some(timeout) = timeout_value.json_int32() else {
            emit_stdout(&reply_plain(&id, false, "invalid_timeout"));
            return;
        };
        let Ok(timeout_ms) = u32::try_from(timeout) else {
            emit_stdout(&reply_plain(&id, false, "invalid_timeout"));
            return;
        };
        if timeout_ms > 30000 {
            emit_stdout(&reply_plain(&id, false, "invalid_timeout"));
            return;
        }
        store.begin_acquire(id, name, timeout_ms);
        return;
    }
    if op
        .map(|value| value.eq_ignore_ascii_case("cancel"))
        .unwrap_or(false)
    {
        if properties.len() != 5 || !timeout_value.is_zero_like() {
            emit_stdout(&reply_plain(&id, false, "invalid_cancel_request"));
            return;
        }
        let Some(target_id) = get("targetId").and_then(|value| value.as_string()) else {
            emit_stdout(&reply_plain(&id, false, "invalid_cancel_request"));
            return;
        };
        let target_id = target_id.to_string();
        let terminal = store.cancel(&target_id, &name);
        emit_stdout(&reply_bound(
            &id,
            true,
            "cancelled",
            &target_id,
            &name,
            &terminal,
        ));
        return;
    }
    if op
        .map(|value| value.eq_ignore_ascii_case("release"))
        .unwrap_or(false)
    {
        if properties.len() != 4 || !timeout_value.is_zero_like() {
            emit_stdout(&reply_plain(&id, false, "invalid_release_request"));
            return;
        }
        if store.release(&name) {
            emit_stdout(&reply_plain(&id, true, "released"));
        } else {
            emit_stdout(&reply_plain(&id, false, "not_held"));
        }
        return;
    }
    if op
        .map(|value| value.eq_ignore_ascii_case("safety_seal"))
        .unwrap_or(false)
    {
        if properties.len() != 5 || !timeout_value.is_zero_like() {
            emit_stdout(&reply_plain(&id, false, "invalid_safety_seal_request"));
            return;
        }
        let Some(target_id) = get("targetId").and_then(|value| value.as_string()) else {
            emit_stdout(&reply_plain(&id, false, "invalid_safety_seal_request"));
            return;
        };
        let target_id = target_id.to_string();
        let result = store.safety_seal(&target_id, &name);
        emit_stdout(&reply_bound(
            &id,
            result == "safety_sealed",
            &result,
            &target_id,
            &name,
            "sealed",
        ));
        return;
    }
    emit_stdout(&reply_plain(&id, false, "invalid_protocol_operation"));
}

pub(crate) fn run(args: &[OsString]) -> Result<(), CliError> {
    if let Some(first) = args.first() {
        return Err(CliError::new(
            "invalid_arguments",
            format!("unexpected argument: {}", first.to_string_lossy()),
        ));
    }
    if !std::env::var("OS")
        .map(|value| value.eq_ignore_ascii_case("Windows_NT"))
        .unwrap_or(false)
    {
        return Err(CliError::new(
            "windows_named_mutex_required",
            "windows named mutex broker requires Windows_NT",
        ));
    }
    let store = Arc::new(Store::new());
    let mut reader = json::LineReader::new(std::io::stdin());
    loop {
        match reader.read_line() {
            Ok(Some(bytes)) => process_line(&store, bytes),
            Ok(None) => break,
            Err(_) => {
                store.dispose();
                return Err(CliError::new(
                    "stdin_read_failed",
                    "failed to read mutex broker stdin",
                ));
            }
        }
    }
    store.dispose();
    Ok(())
}

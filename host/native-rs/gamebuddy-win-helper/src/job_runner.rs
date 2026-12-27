use std::ffi::{OsStr, OsString, c_void};
use std::io::Write;
use std::ptr;

use crate::json::{self, Value};
use crate::win;

const MAX_LAUNCH_SPEC_BYTES: usize = 16 * 1024;
const KILL_ON_JOB_CLOSE: u32 = win::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
const FILETIME_UNIX_EPOCH_DIFF: u64 = 116_444_736_000_000_000;

struct LaunchSpec {
    executable: String,
    args: Vec<String>,
    cwd: String,
    environment: Vec<(String, String)>,
    stdio: bool,
}

struct SuspendedProcess {
    process: crate::OwnedHandle,
    thread: Option<crate::OwnedHandle>,
    pid: u32,
}

impl SuspendedProcess {
    fn terminate_and_close(self) {
        // SAFETY: self.process is a live process handle owned by this value.
        unsafe {
            win::terminate_process(self.process.raw(), 1);
        }
        drop(self);
    }
}

pub(crate) fn run(args: &[OsString]) -> i32 {
    if !args.is_empty() {
        return fail_spec("invalid_arguments");
    }
    let line = match read_launch_line() {
        Ok(line) => line,
        Err(code) => return fail_spec(code),
    };
    let spec = match parse_spec(&line) {
        Ok(spec) => spec,
        Err(code) => return fail_spec(code),
    };
    if spec.stdio {
        run_stdio(&spec)
    } else {
        run_background(&spec)
    }
}

fn write_stdout_line(line: &str) {
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(line.as_bytes());
    let _ = stdout.write_all(b"\n");
    let _ = stdout.flush();
}

fn write_stderr_line(line: &str) {
    let mut stderr = std::io::stderr().lock();
    let _ = stderr.write_all(line.as_bytes());
    let _ = stderr.write_all(b"\n");
    let _ = stderr.flush();
}

fn fail_spec(code: &str) -> i32 {
    write_stdout_line(&format!(
        "{{\"ok\":false,\"code\":{}}}",
        json::json_string_ps(code)
    ));
    1
}

fn read_stdin_byte(handle: win::Handle) -> Result<Option<u8>, ()> {
    let mut byte: u8 = 0;
    let mut read: u32 = 0;
    // SAFETY: handle is a live stdin handle, byte is a valid one-byte buffer, and read is a valid output location.
    let ok = unsafe {
        win::read_file(
            handle,
            &mut byte as *mut u8 as *mut c_void,
            1,
            &mut read,
            ptr::null_mut(),
        )
    };
    if ok == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        if error == win::ERROR_BROKEN_PIPE || error == win::ERROR_NO_DATA {
            return Ok(None);
        }
        return Err(());
    }
    if read == 0 { Ok(None) } else { Ok(Some(byte)) }
}

fn read_launch_line() -> Result<String, &'static str> {
    // SAFETY: GetStdHandle takes a standard-handle constant and returns a handle without pointer arguments.
    let handle = unsafe { win::get_std_handle(win::STD_INPUT_HANDLE) };
    if handle == 0 || handle == win::INVALID_HANDLE_VALUE {
        return Err("launch_spec_missing");
    }
    let mut bytes: Vec<u8> = Vec::new();
    let mut overflow = false;
    loop {
        let byte = match read_stdin_byte(handle).map_err(|_| "launch_spec_invalid")? {
            Some(byte) => byte,
            None => {
                if bytes.is_empty() && !overflow {
                    return Err("launch_spec_missing");
                }
                break;
            }
        };
        if byte == b'\n' || byte == b'\r' {
            break;
        }
        if bytes.len() >= MAX_LAUNCH_SPEC_BYTES {
            overflow = true;
        } else if !overflow {
            bytes.push(byte);
        }
    }
    if overflow {
        return Err("launch_spec_invalid");
    }
    String::from_utf8(bytes).map_err(|_| "launch_spec_invalid")
}

fn spec_field<'a>(entries: &'a [(String, Value)], name: &str) -> Option<&'a Value> {
    entries
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value)
}

fn parse_spec(input: &str) -> Result<LaunchSpec, &'static str> {
    let value = json::parse(input).map_err(|_| "launch_spec_invalid")?;
    let entries = value.as_object().ok_or("launch_spec_invalid")?;

    let executable = match spec_field(entries, "executable") {
        Some(Value::String(text)) if !text.is_empty() => text.clone(),
        _ => return Err("launch_spec_invalid"),
    };
    let cwd = match spec_field(entries, "cwd") {
        Some(Value::String(text)) if !text.is_empty() => text.clone(),
        _ => return Err("launch_spec_invalid"),
    };
    let args = match spec_field(entries, "args") {
        None => Vec::new(),
        Some(Value::Array(items)) => {
            let mut result = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Value::String(text) => result.push(text.clone()),
                    _ => return Err("launch_spec_invalid"),
                }
            }
            result
        }
        Some(_) => return Err("launch_spec_invalid"),
    };
    let environment = match spec_field(entries, "environment") {
        Some(Value::Object(pairs)) => {
            let mut result = Vec::with_capacity(pairs.len());
            for (name, entry) in pairs {
                match entry {
                    Value::String(text) => result.push((name.clone(), text.clone())),
                    _ => return Err("launch_spec_invalid"),
                }
            }
            result
        }
        _ => return Err("launch_spec_invalid"),
    };
    let stdio = match spec_field(entries, "stdio") {
        None => false,
        Some(Value::Bool(flag)) => *flag,
        Some(_) => return Err("launch_spec_invalid"),
    };

    Ok(LaunchSpec {
        executable,
        args,
        cwd,
        environment,
        stdio,
    })
}

fn compare_ordinal_ignore_case(left: &str, right: &str) -> std::cmp::Ordering {
    left.to_uppercase()
        .cmp(&right.to_uppercase())
        .then_with(|| left.cmp(right))
}

fn build_environment_block(environment: &[(String, String)]) -> Result<Vec<u16>, &'static str> {
    let mut entries: Vec<String> = Vec::with_capacity(environment.len());
    for (name, value) in environment {
        if name.is_empty() || name.contains('=') || name.contains('\0') || value.contains('\0') {
            return Err("launch_env_invalid");
        }
        entries.push(format!("{}={}", name, value));
    }
    entries.sort_by(|left, right| compare_ordinal_ignore_case(left, right));
    let mut block: Vec<u16> = Vec::new();
    for entry in entries {
        block.extend(entry.encode_utf16());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

fn create_kill_on_close_job() -> Result<crate::OwnedHandle, &'static str> {
    // SAFETY: CreateJobObjectW accepts null security-attributes and name pointers.
    let raw = unsafe { win::create_job_object_w(ptr::null(), ptr::null()) };
    if raw == 0 {
        return Err("job_create_failed");
    }
    let job = crate::OwnedHandle::from_raw(raw).ok_or("job_create_failed")?;
    let mut limits = win::JobObjectExtendedLimitInformation::default();
    limits.basic_limit_information.limit_flags = KILL_ON_JOB_CLOSE;
    let Ok(limits_size) =
        u32::try_from(std::mem::size_of::<win::JobObjectExtendedLimitInformation>())
    else {
        return Err("job_limit_failed");
    };
    // SAFETY: job is a live job handle, limits is a valid JobObjectExtendedLimitInformation, and limits_size is its exact byte length.
    let set = unsafe {
        win::set_information_job_object(
            job.raw(),
            win::JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            &limits as *const win::JobObjectExtendedLimitInformation as *const c_void,
            limits_size,
        )
    };
    if set == 0 {
        return Err("job_limit_failed");
    }
    Ok(job)
}

fn inheritable_std_handle(std_id: u32) -> Result<(win::Handle, bool), &'static str> {
    // SAFETY: GetStdHandle takes a standard-handle constant and returns a handle without pointer arguments.
    let handle = unsafe { win::get_std_handle(std_id) };
    if handle == 0 || handle == win::INVALID_HANDLE_VALUE {
        return Ok((handle, false));
    }
    Ok((handle, true))
}

fn enable_inherit(handle: win::Handle) -> Result<(), &'static str> {
    // SAFETY: handle is a live standard handle, and the mask and flags both name the valid HANDLE_FLAG_INHERIT bit.
    let ok = unsafe {
        win::set_handle_information(handle, win::HANDLE_FLAG_INHERIT, win::HANDLE_FLAG_INHERIT)
    };
    if ok == 0 {
        return Err("stdio_inherit_failed");
    }
    Ok(())
}

fn start_suspended(
    executable: &str,
    command_line: &mut [u16],
    cwd: &str,
    env_block: &[u16],
    inherit_stdio: bool,
) -> Result<SuspendedProcess, &'static str> {
    let application_wide = crate::to_wide(OsStr::new(executable));
    let cwd_wide = crate::to_wide(OsStr::new(cwd));

    // SAFETY: StartupInfoW is a #[repr(C)] Win32 struct whose zeroed representation is a valid initialized value with null pointers.
    let mut startup: win::StartupInfoW = unsafe { std::mem::zeroed() };
    let Ok(startup_size) = u32::try_from(std::mem::size_of::<win::StartupInfoW>()) else {
        return Err("process_start_failed");
    };
    startup.cb = startup_size;
    let inherit_handles = if inherit_stdio {
        let (input, input_ok) = inheritable_std_handle(win::STD_INPUT_HANDLE)?;
        let (output, output_ok) = inheritable_std_handle(win::STD_OUTPUT_HANDLE)?;
        let (error, error_ok) = inheritable_std_handle(win::STD_ERROR_HANDLE)?;
        if !input_ok || !output_ok || !error_ok {
            return Err("stdio_handle_missing");
        }
        enable_inherit(input)?;
        enable_inherit(output)?;
        enable_inherit(error)?;
        startup.dw_flags = win::STARTF_USESTDHANDLES;
        startup.h_std_input = input;
        startup.h_std_output = output;
        startup.h_std_error = error;
        1
    } else {
        0
    };

    // SAFETY: ProcessInformation is a #[repr(C)] Win32 struct of scalar fields, so zeroed() is a valid initialized value.
    let mut info: win::ProcessInformation = unsafe { std::mem::zeroed() };
    // SAFETY: application_wide and cwd_wide are NUL-terminated UTF-16 strings, command_line is a mutable NUL-terminated buffer, env_block is a valid environment block, and startup/info are live mutable output structs.
    let created = unsafe {
        win::create_process_w(
            application_wide.as_ptr(),
            command_line.as_mut_ptr(),
            ptr::null(),
            ptr::null(),
            inherit_handles,
            win::CREATE_SUSPENDED | win::CREATE_UNICODE_ENVIRONMENT | win::CREATE_NO_WINDOW,
            env_block.as_ptr() as *const c_void,
            cwd_wide.as_ptr(),
            &mut startup,
            &mut info,
        )
    };
    if created == 0 {
        return Err("process_start_failed");
    }
    let process = match crate::OwnedHandle::from_raw(info.process) {
        Some(handle) => handle,
        None => {
            // SAFETY: CreateProcessW succeeded, so info.process and info.thread are live handles that have not been closed.
            unsafe {
                win::terminate_process(info.process, 1);
                win::close_handle(info.thread);
            }
            return Err("process_start_failed");
        }
    };
    let thread = match crate::OwnedHandle::from_raw(info.thread) {
        Some(handle) => handle,
        None => {
            // SAFETY: process owns a live process handle returned by CreateProcessW.
            unsafe {
                win::terminate_process(process.raw(), 1);
            }
            return Err("process_start_failed");
        }
    };
    Ok(SuspendedProcess {
        process,
        thread: Some(thread),
        pid: info.process_id,
    })
}

fn assign_and_resume(
    job: &crate::OwnedHandle,
    suspended: &mut SuspendedProcess,
) -> Result<(), &'static str> {
    // SAFETY: job and suspended.process are live handles owned by the caller.
    let assigned = unsafe { win::assign_process_to_job_object(job.raw(), suspended.process.raw()) };
    if assigned == 0 {
        return Err("job_assign_failed");
    }
    let thread = suspended.thread.take().ok_or("resume_failed")?;
    // SAFETY: thread owns a live thread handle returned by CreateProcessW.
    let resumed = unsafe { win::resume_thread(thread.raw()) };
    if resumed == u32::MAX {
        return Err("resume_failed");
    }
    drop(thread);
    Ok(())
}

fn wait_for_exit(process: &crate::OwnedHandle) -> Result<i32, &'static str> {
    // SAFETY: process owns a live process handle and INFINITE is a valid wait duration.
    let wait = unsafe { win::wait_for_single_object(process.raw(), win::INFINITE) };
    if wait != win::WAIT_OBJECT_0 {
        return Err("process_wait_failed");
    }
    let mut exit_code: u32 = 0;
    // SAFETY: process owns a live process handle and exit_code is a valid output location.
    if unsafe { win::get_exit_code_process(process.raw(), &mut exit_code) } == 0 {
        return Err("process_exit_code_failed");
    }
    Ok(exit_code as i32)
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = if shifted >= 0 {
        shifted
    } else {
        shifted - 146_096
    } / 146_097;
    let day_of_era = shifted - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day_value = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month_value = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    };
    let day = u32::try_from(day_value).unwrap_or(0);
    let month = u32::try_from(month_value).unwrap_or(0);
    (year + if month <= 2 { 1 } else { 0 }, month, day)
}

fn format_filetime_utc(filetime: u64) -> String {
    let since_epoch = filetime.saturating_sub(FILETIME_UNIX_EPOCH_DIFF);
    let ticks = since_epoch % 10_000_000;
    let total_seconds = since_epoch / 10_000_000;
    let days = (total_seconds / 86_400) as i64;
    let seconds_of_day = total_seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:07}Z",
        year, month, day, hour, minute, second, ticks
    )
}

fn creation_date_iso(process: &crate::OwnedHandle) -> Result<String, &'static str> {
    let mut creation = win::FileTime::default();
    let mut exit = win::FileTime::default();
    let mut kernel = win::FileTime::default();
    let mut user = win::FileTime::default();
    // SAFETY: process owns a live process handle and all four FileTime locals are valid output locations.
    let ok = unsafe {
        win::get_process_times(
            process.raw(),
            &mut creation,
            &mut exit,
            &mut kernel,
            &mut user,
        )
    };
    if ok == 0 {
        return Err("launch_failed");
    }
    let filetime = (u64::from(creation.high) << 32) | u64::from(creation.low);
    Ok(format_filetime_utc(filetime))
}

fn wait_for_stdin_line_or_eof() {
    // SAFETY: GetStdHandle takes a standard-handle constant and returns a handle without pointer arguments.
    let handle = unsafe { win::get_std_handle(win::STD_INPUT_HANDLE) };
    if handle == 0 || handle == win::INVALID_HANDLE_VALUE {
        return;
    }
    loop {
        match read_stdin_byte(handle) {
            Ok(Some(b'\n')) | Ok(Some(b'\r')) | Ok(None) | Err(()) => break,
            Ok(Some(_)) => {}
        }
    }
}

fn build_child_command_line(spec: &LaunchSpec) -> Vec<u16> {
    let child_args: Vec<OsString> = spec.args.iter().map(OsString::from).collect();
    crate::build_command_line(OsStr::new(&spec.executable), &child_args)
}

fn run_stdio(spec: &LaunchSpec) -> i32 {
    let mut suspended: Option<SuspendedProcess> = None;
    let mut job: Option<crate::OwnedHandle> = None;
    let outcome = (|| -> Result<i32, &'static str> {
        job = Some(create_kill_on_close_job()?);
        let env_block = build_environment_block(&spec.environment)?;
        let mut command_line = build_child_command_line(spec);
        let started = start_suspended(
            &spec.executable,
            &mut command_line,
            &spec.cwd,
            &env_block,
            true,
        )?;
        suspended = Some(started);
        let Some(job_handle) = job.as_ref() else {
            return Err("job_create_failed");
        };
        let Some(started) = suspended.as_mut() else {
            return Err("process_start_failed");
        };
        assign_and_resume(job_handle, started)?;
        let exit_code = wait_for_exit(&started.process)?;
        suspended = None;
        Ok(exit_code)
    })();
    match outcome {
        Ok(exit_code) => {
            drop(job.take());
            exit_code
        }
        Err(code) => {
            if let Some(started) = suspended.take() {
                started.terminate_and_close();
            }
            drop(job.take());
            write_stderr_line(&format!("stdio_helper_failed:{}", code));
            1
        }
    }
}

fn run_background(spec: &LaunchSpec) -> i32 {
    let mut suspended: Option<SuspendedProcess> = None;
    let mut job: Option<crate::OwnedHandle> = None;
    let outcome = (|| -> Result<(), &'static str> {
        job = Some(create_kill_on_close_job()?);
        let env_block = build_environment_block(&spec.environment)?;
        let mut command_line = build_child_command_line(spec);
        let started = start_suspended(
            &spec.executable,
            &mut command_line,
            &spec.cwd,
            &env_block,
            false,
        )?;
        suspended = Some(started);
        let Some(started) = suspended.as_ref() else {
            return Err("process_start_failed");
        };
        let creation_date = creation_date_iso(&started.process)?;
        let Some(job_handle) = job.as_ref() else {
            return Err("job_create_failed");
        };
        let Some(started) = suspended.as_mut() else {
            return Err("process_start_failed");
        };
        assign_and_resume(job_handle, started)?;
        let pid = started.pid;
        suspended = None;
        write_stdout_line(&format!(
            "{{\"ok\":true,\"pid\":{},\"creationDate\":{}}}",
            pid,
            json::json_string_ps(&creation_date)
        ));
        wait_for_stdin_line_or_eof();
        Ok(())
    })();
    match outcome {
        Ok(()) => {
            drop(job.take());
            0
        }
        Err(code) => {
            if let Some(started) = suspended.take() {
                started.terminate_and_close();
            }
            drop(job.take());
            write_stdout_line(&format!(
                "{{\"ok\":false,\"code\":{}}}",
                json::json_string_ps(code)
            ));
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read};
    use std::path::{Path, PathBuf};
    use std::process::{
        Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Output, Stdio,
    };
    use std::thread::sleep;
    use std::time::{Duration, Instant};

    fn helper_exe() -> PathBuf {
        if let Ok(value) = std::env::var("CARGO_BIN_EXE_gamebuddy-win-helper") {
            let path = PathBuf::from(value);
            if path.is_file() {
                return path;
            }
        }
        let current = std::env::current_exe().expect("current test executable");
        let profile = current
            .parent()
            .expect("deps directory")
            .parent()
            .expect("profile directory");
        let candidate = profile.join(format!(
            "gamebuddy-win-helper{}",
            std::env::consts::EXE_SUFFIX
        ));
        assert!(
            candidate.is_file(),
            "helper binary missing at {}",
            candidate.display()
        );
        candidate
    }

    fn system32_exe(name: &str) -> PathBuf {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| String::from("C:\\Windows"));
        let path = PathBuf::from(root).join("System32").join(name);
        assert!(
            path.is_file(),
            "required system executable missing: {}",
            path.display()
        );
        path
    }

    fn path_text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn spec_json(
        executable: &Path,
        args: &[&str],
        cwd: &Path,
        environment: &[(String, String)],
        stdio: bool,
    ) -> String {
        let args_json = args
            .iter()
            .map(|arg| json::json_string_ps(arg))
            .collect::<Vec<_>>()
            .join(",");
        let env_json = environment
            .iter()
            .map(|(name, value)| {
                format!(
                    "{}:{}",
                    json::json_string_ps(name),
                    json::json_string_ps(value)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let stdio_field = if stdio { ",\"stdio\":true" } else { "" };
        format!(
            "{{\"executable\":{},\"args\":[{}],\"cwd\":{},\"environment\":{{{}}}{}}}",
            json::json_string_ps(&path_text(executable)),
            args_json,
            json::json_string_ps(&path_text(cwd)),
            env_json,
            stdio_field
        )
    }

    fn base_environment() -> Vec<(String, String)> {
        let mut environment = Vec::new();
        for key in ["SystemRoot", "windir", "PATH", "PATHEXT"] {
            if let Ok(value) = std::env::var(key) {
                environment.push((key.to_string(), value));
            }
        }
        environment
    }

    fn run_job_runner_input(input: &str) -> Output {
        let mut child = Command::new(helper_exe())
            .arg("job-runner")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn job-runner helper");
        {
            let mut stdin = child.stdin.take().expect("helper stdin");
            stdin
                .write_all(input.as_bytes())
                .expect("write launch spec");
            stdin.flush().expect("flush launch spec");
        }
        child.wait_with_output().expect("wait job-runner helper")
    }

    fn parse_stdout_json(output: &Output) -> Value {
        let stdout = String::from_utf8(output.stdout.clone()).expect("stdout must be UTF-8");
        let trimmed = stdout.trim_end_matches(['\r', '\n']);
        assert!(
            !trimmed.is_empty(),
            "stdout must contain JSON; stderr={:?}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            !trimmed.contains('\n') && !trimmed.contains('\r'),
            "stdout must be exactly one JSON line: {:?}",
            stdout
        );
        json::parse(trimmed).expect("stdout must be valid JSON")
    }

    fn object_field<'a>(value: &'a Value, name: &str) -> &'a Value {
        value
            .as_object()
            .expect("JSON object")
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, field)| field)
            .unwrap_or_else(|| panic!("missing JSON field {}", name))
    }

    fn assert_failure_code(output: &Output, expected: &str) {
        assert_eq!(output.status.code(), Some(1));
        let response = parse_stdout_json(output);
        assert_eq!(
            object_field(&response, "ok"),
            &Value::Bool(false),
            "expected ok:false, got {}",
            expected
        );
        assert_eq!(object_field(&response, "code").as_string(), Some(expected));
    }

    fn assert_utc_iso(value: &str) {
        let bytes = value.as_bytes();
        assert_eq!(bytes.len(), 28, "unexpected creationDate: {:?}", value);
        for index in [
            0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18, 20, 21, 22, 23, 24, 25, 26,
        ] {
            assert!(
                bytes[index].is_ascii_digit(),
                "creationDate position {} not a digit: {:?}",
                index,
                value
            );
        }
        assert_eq!(bytes[4], b'-');
        assert_eq!(bytes[7], b'-');
        assert_eq!(bytes[10], b'T');
        assert_eq!(bytes[13], b':');
        assert_eq!(bytes[16], b':');
        assert_eq!(bytes[19], b'.');
        assert_eq!(bytes[27], b'Z');
        let year: u32 = value[0..4].parse().expect("year");
        let month: u32 = value[5..7].parse().expect("month");
        let day: u32 = value[8..10].parse().expect("day");
        assert!((2000..=2100).contains(&year), "year out of range: {}", year);
        assert!((1..=12).contains(&month), "month out of range: {}", month);
        assert!((1..=31).contains(&day), "day out of range: {}", day);
    }

    fn process_running(pid: u32) -> bool {
        // SAFETY: OpenProcess takes scalar access/pid values and returns a new handle without pointer arguments.
        let handle = unsafe {
            win::open_process(
                win::PROCESS_QUERY_LIMITED_INFORMATION | win::SYNCHRONIZE_ACCESS,
                0,
                pid,
            )
        };
        if handle == 0 || handle == win::INVALID_HANDLE_VALUE {
            return false;
        }
        // SAFETY: handle is a live process handle and zero is a valid non-blocking wait duration.
        let wait = unsafe { win::wait_for_single_object(handle, 0) };
        // SAFETY: handle is a live process handle opened by OpenProcess above.
        unsafe {
            win::close_handle(handle);
        }
        wait == win::WAIT_TIMEOUT
    }

    struct HelperProcess {
        child: Child,
        stdin: Option<ChildStdin>,
        stdout: BufReader<ChildStdout>,
        stderr: Option<ChildStderr>,
        exited: bool,
    }

    impl HelperProcess {
        fn spawn() -> Self {
            let mut child = Command::new(helper_exe())
                .arg("job-runner")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn job-runner helper");
            let stdin = child.stdin.take().expect("helper stdin");
            let stdout = BufReader::new(child.stdout.take().expect("helper stdout"));
            let stderr = Some(child.stderr.take().expect("helper stderr"));
            Self {
                child,
                stdin: Some(stdin),
                stdout,
                stderr,
                exited: false,
            }
        }

        fn send_line(&mut self, line: &str) {
            let stdin = self.stdin.as_mut().expect("helper stdin open");
            stdin.write_all(line.as_bytes()).expect("write launch spec");
            stdin.write_all(b"\n").expect("write newline");
            stdin.flush().expect("flush launch spec");
        }

        fn read_line(&mut self) -> String {
            let mut line = String::new();
            let read = self.stdout.read_line(&mut line).expect("read helper line");
            assert!(read > 0, "helper closed stdout before response");
            line.trim_end_matches(['\r', '\n']).to_string()
        }

        fn close_stdin(&mut self) {
            self.stdin.take();
        }

        fn wait_exit(&mut self, timeout: Duration) -> ExitStatus {
            let deadline = Instant::now() + timeout;
            loop {
                match self.child.try_wait().expect("try_wait helper") {
                    Some(status) => {
                        self.exited = true;
                        return status;
                    }
                    None => {
                        if Instant::now() >= deadline {
                            let _ = self.child.kill();
                            let _ = self.child.wait();
                            self.exited = true;
                            panic!("helper did not exit within {:?}", timeout);
                        }
                        sleep(Duration::from_millis(20));
                    }
                }
            }
        }

        fn stderr_text(&mut self) -> String {
            let mut text = String::new();
            if let Some(mut stderr) = self.stderr.take() {
                let _ = stderr.read_to_string(&mut text);
            }
            text
        }
    }

    impl Drop for HelperProcess {
        fn drop(&mut self) {
            self.stdin.take();
            if !self.exited {
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
        }
    }

    #[test]
    fn formats_filetime_as_utc_iso() {
        assert_eq!(
            format_filetime_utc(FILETIME_UNIX_EPOCH_DIFF),
            "1970-01-01T00:00:00.0000000Z"
        );
        assert_eq!(
            format_filetime_utc(134_112_260_961_230_000),
            "2025-12-26T12:34:56.1230000Z"
        );
        assert_eq!(
            format_filetime_utc(134_112_260_961_230_001),
            "2025-12-26T12:34:56.1230001Z"
        );
    }

    #[test]
    fn job_runner_missing_and_invalid_spec_reports_code() {
        assert_failure_code(&run_job_runner_input(""), "launch_spec_missing");

        let cwd = std::env::current_dir().expect("current dir");
        let invalid_specs = [
            String::from("not-json"),
            String::from("{}"),
            format!(
                "{{\"executable\":\"\",\"cwd\":{},\"environment\":{{}}}}",
                json::json_string_ps(&path_text(&cwd))
            ),
            String::from("{\"executable\":\"x.exe\",\"cwd\":\"\",\"environment\":{}}"),
            format!(
                "{{\"executable\":\"x.exe\",\"cwd\":{}}}",
                json::json_string_ps(&path_text(&cwd))
            ),
            format!(
                "{{\"executable\":\"x.exe\",\"args\":[1],\"cwd\":{},\"environment\":{{}}}}",
                json::json_string_ps(&path_text(&cwd))
            ),
            format!(
                "{{\"executable\":\"x.exe\",\"cwd\":{},\"environment\":{{\"A\":1}}}}",
                json::json_string_ps(&path_text(&cwd))
            ),
            format!(
                "{{\"executable\":\"x.exe\",\"cwd\":{},\"environment\":{{}},\"stdio\":\"yes\"}}",
                json::json_string_ps(&path_text(&cwd))
            ),
        ];
        for spec in invalid_specs {
            assert_failure_code(&run_job_runner_input(&spec), "launch_spec_invalid");
        }

        let oversized = format!(
            "{{\"executable\":\"x.exe\",\"cwd\":{},\"environment\":{{}},\"padding\":\"{}\"}}",
            json::json_string_ps(&path_text(&cwd)),
            "a".repeat(MAX_LAUNCH_SPEC_BYTES)
        );
        assert_failure_code(&run_job_runner_input(&oversized), "launch_spec_invalid");
    }

    #[test]
    fn job_runner_rejects_invalid_environment_keys_and_values() {
        let cmd = system32_exe("cmd.exe");
        let cwd = std::env::current_dir().expect("current dir");

        for (name, value) in [
            (String::new(), String::from("value")),
            (String::from("BAD=KEY"), String::from("value")),
            (String::from("BAD\0KEY"), String::from("value")),
            (String::from("GOOD"), String::from("bad\0value")),
        ] {
            let spec = spec_json(&cmd, &[], &cwd, &[(name, value)], false);
            assert_failure_code(
                &run_job_runner_input(&format!("{}\n", spec)),
                "launch_env_invalid",
            );
        }

        let spec = spec_json(
            &cmd,
            &[],
            &cwd,
            &[(String::new(), String::from("value"))],
            true,
        );
        let output = run_job_runner_input(&format!("{}\n", spec));
        assert_eq!(output.status.code(), Some(1));
        assert!(
            output.stdout.is_empty(),
            "stdio failure must not write stdout: {:?}",
            String::from_utf8_lossy(&output.stdout)
        );
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert_eq!(
            stderr.trim_end_matches(['\r', '\n']),
            "stdio_helper_failed:launch_env_invalid"
        );
    }

    #[test]
    fn job_runner_background_mode_reports_identity_and_kills_child_on_stdin_close() {
        let ping = system32_exe("ping.exe");
        let cwd = std::env::current_dir().expect("current dir");
        let spec = spec_json(&ping, &["-n", "60", "127.0.0.1"], &cwd, &[], false);

        let mut helper = HelperProcess::spawn();
        helper.send_line(&spec);
        let response_line = helper.read_line();
        let response = json::parse(&response_line).expect("valid launch response");
        assert_eq!(
            object_field(&response, "ok"),
            &Value::Bool(true),
            "background launch failed: {}",
            response_line
        );
        let pid = match object_field(&response, "pid") {
            Value::Number(raw) => raw.parse::<u32>().expect("numeric pid"),
            other => panic!("expected pid number, got {:?}", other),
        };
        assert!(pid > 0, "pid must be positive");
        let creation_date = object_field(&response, "creationDate")
            .as_string()
            .expect("creationDate string");
        assert_utc_iso(creation_date);
        assert!(
            process_running(pid),
            "child {} must be running before stdin closes",
            pid
        );

        helper.close_stdin();
        let status = helper.wait_exit(Duration::from_secs(10));
        assert_eq!(
            status.code(),
            Some(0),
            "background helper stderr={:?}",
            helper.stderr_text()
        );

        let deadline = Instant::now() + Duration::from_secs(5);
        while process_running(pid) {
            if Instant::now() >= deadline {
                panic!("child {} survived helper stdin close", pid);
            }
            sleep(Duration::from_millis(25));
        }
    }

    #[test]
    fn job_runner_background_mode_reports_spawn_failure() {
        let cwd = std::env::current_dir().expect("current dir");
        let missing = cwd.join("missing-job-runner-child.exe");
        let spec = spec_json(&missing, &[], &cwd, &[], false);
        let output = run_job_runner_input(&format!("{}\n", spec));
        assert_failure_code(&output, "process_start_failed");
    }

    #[test]
    fn job_runner_stdio_mode_relays_stdout_and_exit_code_zero() {
        let cmd = system32_exe("cmd.exe");
        let cwd = std::env::current_dir().expect("current dir");
        let spec = spec_json(
            &cmd,
            &["/d", "/c", "echo job-runner-stdio"],
            &cwd,
            &base_environment(),
            true,
        );
        let output = run_job_runner_input(&format!("{}\n", spec));
        assert_eq!(
            output.status.code(),
            Some(0),
            "stdio helper stderr={:?}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "job-runner-stdio"
        );
        assert!(
            output.stderr.is_empty(),
            "stderr must stay empty: {:?}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn job_runner_stdio_mode_propagates_nonzero_exit_code() {
        let cmd = system32_exe("cmd.exe");
        let cwd = std::env::current_dir().expect("current dir");
        let spec = spec_json(
            &cmd,
            &["/d", "/c", "exit 7"],
            &cwd,
            &base_environment(),
            true,
        );
        let output = run_job_runner_input(&format!("{}\n", spec));
        assert_eq!(
            output.status.code(),
            Some(7),
            "stdio helper stderr={:?}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.stdout.is_empty());
    }

    #[test]
    fn job_runner_stdio_mode_reports_helper_failure_on_stderr() {
        let cwd = std::env::current_dir().expect("current dir");
        let missing = cwd.join("missing-job-runner-stdio.exe");
        let spec = spec_json(&missing, &[], &cwd, &[], true);
        let output = run_job_runner_input(&format!("{}\n", spec));
        assert_eq!(output.status.code(), Some(1));
        assert!(
            output.stdout.is_empty(),
            "stdio failure must not write stdout: {:?}",
            String::from_utf8_lossy(&output.stdout)
        );
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert_eq!(
            stderr.trim_end_matches(['\r', '\n']),
            "stdio_helper_failed:process_start_failed"
        );
    }

    #[test]
    fn job_runner_version_lists_command() {
        let output = Command::new(helper_exe())
            .arg("version")
            .output()
            .expect("run version");
        assert!(output.status.success());
        let stdout = String::from_utf8(output.stdout).expect("version stdout UTF-8");
        let response = json::parse(stdout.trim()).expect("version JSON");
        let commands = object_field(&response, "commands");
        let list = match commands {
            Value::Array(items) => items,
            other => panic!("expected commands array, got {:?}", other),
        };
        assert!(
            list.iter()
                .any(|item| item.as_string() == Some("job-runner")),
            "version commands must list job-runner: {:?}",
            list
        );
    }
}

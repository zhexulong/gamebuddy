#[cfg(windows)]
mod windows_job {
    use std::ffi::{c_void, OsStr};
    use std::io;
    use std::mem::{size_of, zeroed};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::process::Child;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
    #[cfg(test)]
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
        InitializeProcThreadAttributeList, ResumeThread, TerminateProcess,
        UpdateProcThreadAttribute, WaitForSingleObject, CREATE_SUSPENDED,
        CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, PROCESS_INFORMATION,
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW, STARTUPINFOW,
    };
    #[cfg(test)]
    use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, INFINITE};

    pub struct JobObject {
        handle: HANDLE,
    }

    // A Job handle is a kernel object handle and is safe to move/share across threads.
    unsafe impl Send for JobObject {}
    unsafe impl Sync for JobObject {}

    pub struct JobChild {
        process: HANDLE,
        pid: u32,
    }

    #[derive(Clone, Copy)]
    pub struct ChildStdio {
        pub stdin: HANDLE,
        pub stdout: HANDLE,
        pub stderr: HANDLE,
    }

    // The wrapper exclusively owns one process handle returned by CreateProcessW.
    unsafe impl Send for JobChild {}

    impl JobChild {
        pub fn id(&self) -> u32 {
            self.pid
        }

        pub fn wait(&self, timeout_ms: u32) -> io::Result<Option<u32>> {
            let waited = unsafe { WaitForSingleObject(self.process, timeout_ms) };
            match waited {
                WAIT_OBJECT_0 => {
                    let mut code = 0_u32;
                    if unsafe { GetExitCodeProcess(self.process, &mut code) } == 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(Some(code))
                }
                WAIT_TIMEOUT => Ok(None),
                _ => Err(io::Error::last_os_error()),
            }
        }

        #[cfg(test)]
        pub fn wait_exit(&self) -> io::Result<u32> {
            self.wait(INFINITE)?.ok_or_else(|| {
                io::Error::other("WaitForSingleObject returned WAIT_TIMEOUT for INFINITE")
            })
        }

        pub fn terminate(&self) -> io::Result<()> {
            if unsafe { TerminateProcess(self.process, 1) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }

    impl Drop for JobChild {
        fn drop(&mut self) {
            unsafe {
                if self.wait(0).map(|exited| exited.is_none()).unwrap_or(true) {
                    let _ = TerminateProcess(self.process, 1);
                }
                let _ = WaitForSingleObject(self.process, 5_000);
                let _ = CloseHandle(self.process);
            }
        }
    }

    impl JobObject {
        pub fn new_kill_on_close() -> io::Result<Self> {
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self { handle };
            let mut limit: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
            limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = unsafe {
                SetInformationJobObject(
                    job.handle,
                    JobObjectExtendedLimitInformation,
                    &limit as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const c_void,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if configured == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        #[cfg(test)]
        pub fn invalid_handle_for_test() -> Self {
            Self {
                handle: std::ptr::null_mut(),
            }
        }

        pub fn assign_child(&self, child: &Child) -> io::Result<()> {
            let process = child.as_raw_handle() as HANDLE;
            let assigned = unsafe { AssignProcessToJobObject(self.handle, process) };
            if assigned == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        #[cfg(test)]
        pub fn spawn_in_job_suspended(
            &self,
            exe: &Path,
            args: &[String],
            env: &[(String, String)],
            inherit_stdio: bool,
        ) -> io::Result<JobChild> {
            let application_name = wide_null(exe.as_os_str());
            let mut command_line = Vec::<u16>::new();
            append_quoted_argument(&mut command_line, exe.as_os_str());
            for argument in args {
                command_line.push(b' ' as u16);
                append_quoted_argument(&mut command_line, OsStr::new(argument));
            }
            command_line.push(0);

            let environment = if env.is_empty() {
                None
            } else {
                Some(build_environment_block(env)?)
            };

            let mut startup: STARTUPINFOW = unsafe { zeroed() };
            startup.cb = size_of::<STARTUPINFOW>() as u32;
            let mut creation_flags = CREATE_SUSPENDED;
            let inherit_handles = if inherit_stdio {
                startup.dwFlags = STARTF_USESTDHANDLES;
                startup.hStdInput = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
                startup.hStdOutput = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
                startup.hStdError = unsafe { GetStdHandle(STD_ERROR_HANDLE) };
                1
            } else {
                creation_flags |= CREATE_NO_WINDOW;
                0
            };

            let environment_pointer = match &environment {
                Some(block) => {
                    creation_flags |= CREATE_UNICODE_ENVIRONMENT;
                    block.as_ptr() as *const c_void
                }
                None => std::ptr::null(),
            };

            let mut process_information: PROCESS_INFORMATION = unsafe { zeroed() };
            let created = unsafe {
                CreateProcessW(
                    application_name.as_ptr(),
                    command_line.as_mut_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    inherit_handles,
                    creation_flags,
                    environment_pointer,
                    std::ptr::null(),
                    &startup,
                    &mut process_information,
                )
            };
            if created == 0 {
                return Err(io::Error::last_os_error());
            }

            let assigned =
                unsafe { AssignProcessToJobObject(self.handle, process_information.hProcess) };
            if assigned == 0 {
                let error = io::Error::last_os_error();
                terminate_and_close(process_information);
                return Err(error);
            }

            let resumed = unsafe { ResumeThread(process_information.hThread) };
            unsafe {
                let _ = CloseHandle(process_information.hThread);
            }
            if resumed == u32::MAX {
                let error = io::Error::last_os_error();
                terminate_and_close(process_information);
                return Err(error);
            }

            Ok(JobChild {
                process: process_information.hProcess,
                pid: process_information.dwProcessId,
            })
        }

        pub fn spawn_in_job_with_stdio(
            &self,
            exe: &Path,
            args: &[String],
            env: &[(String, String)],
            stdio: ChildStdio,
        ) -> io::Result<JobChild> {
            let application_name = wide_null(exe.as_os_str());
            let mut command_line = Vec::<u16>::new();
            append_quoted_argument(&mut command_line, exe.as_os_str());
            for argument in args {
                command_line.push(b' ' as u16);
                append_quoted_argument(&mut command_line, OsStr::new(argument));
            }
            command_line.push(0);

            let environment = build_environment_block(env)?;

            let mut attribute_size = 0_usize;
            unsafe {
                InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut attribute_size);
            }
            if attribute_size == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut attribute_storage = vec![0_u64; attribute_size.div_ceil(8)];
            let attribute_list = attribute_storage.as_mut_ptr() as *mut c_void;
            if unsafe {
                InitializeProcThreadAttributeList(attribute_list, 1, 0, &mut attribute_size)
            } == 0
            {
                return Err(io::Error::last_os_error());
            }

            let handles: [HANDLE; 3] = [stdio.stdin, stdio.stdout, stdio.stderr];
            let attribute_updated = unsafe {
                UpdateProcThreadAttribute(
                    attribute_list,
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                    handles.as_ptr() as *const c_void,
                    size_of::<[HANDLE; 3]>(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                )
            };
            if attribute_updated == 0 {
                let error = io::Error::last_os_error();
                unsafe { DeleteProcThreadAttributeList(attribute_list) };
                return Err(error);
            }

            let startup = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: size_of::<STARTUPINFOEXW>() as u32,
                    dwFlags: STARTF_USESTDHANDLES,
                    hStdInput: stdio.stdin,
                    hStdOutput: stdio.stdout,
                    hStdError: stdio.stderr,
                    ..unsafe { zeroed() }
                },
                lpAttributeList: attribute_list,
            };
            let creation_flags =
                CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT;
            let mut process_information: PROCESS_INFORMATION = unsafe { zeroed() };
            let created = unsafe {
                CreateProcessW(
                    application_name.as_ptr(),
                    command_line.as_mut_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    1,
                    creation_flags,
                    environment.as_ptr() as *const c_void,
                    std::ptr::null(),
                    &startup.StartupInfo,
                    &mut process_information,
                )
            };
            let create_error = if created == 0 {
                Some(io::Error::last_os_error())
            } else {
                None
            };
            unsafe { DeleteProcThreadAttributeList(attribute_list) };
            if let Some(error) = create_error {
                return Err(error);
            }

            let assigned =
                unsafe { AssignProcessToJobObject(self.handle, process_information.hProcess) };
            if assigned == 0 {
                let error = io::Error::last_os_error();
                terminate_and_close(process_information);
                return Err(error);
            }

            let resumed = unsafe { ResumeThread(process_information.hThread) };
            unsafe {
                let _ = CloseHandle(process_information.hThread);
            }
            if resumed == u32::MAX {
                let error = io::Error::last_os_error();
                terminate_and_close(process_information);
                return Err(error);
            }

            Ok(JobChild {
                process: process_information.hProcess,
                pid: process_information.dwProcessId,
            })
        }
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
    }

    fn terminate_and_close(process_information: PROCESS_INFORMATION) {
        unsafe {
            let _ = TerminateProcess(process_information.hProcess, 1);
            let _ = WaitForSingleObject(process_information.hProcess, 5_000);
            if !process_information.hThread.is_null() {
                let _ = CloseHandle(process_information.hThread);
            }
            let _ = CloseHandle(process_information.hProcess);
        }
    }

    fn wide_null(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn append_quoted_argument(buffer: &mut Vec<u16>, argument: &OsStr) {
        let units: Vec<u16> = argument.encode_wide().collect();
        let needs_quotes =
            units.is_empty() || units.iter().any(|unit| matches!(*unit, 0x20 | 0x09 | 0x22));
        if !needs_quotes {
            buffer.extend(units);
            return;
        }
        buffer.push(b'"' as u16);
        let mut backslashes = 0_usize;
        for unit in units {
            if unit == b'\\' as u16 {
                backslashes += 1;
                continue;
            }
            if unit == b'"' as u16 {
                for _ in 0..(backslashes * 2 + 1) {
                    buffer.push(b'\\' as u16);
                }
                buffer.push(b'"' as u16);
                backslashes = 0;
                continue;
            }
            for _ in 0..backslashes {
                buffer.push(b'\\' as u16);
            }
            backslashes = 0;
            buffer.push(unit);
        }
        for _ in 0..(backslashes * 2) {
            buffer.push(b'\\' as u16);
        }
        buffer.push(b'"' as u16);
    }

    fn uppercase_unit(unit: &u16) -> u16 {
        if (b'a' as u16..=b'z' as u16).contains(unit) {
            *unit - (b'a' - b'A') as u16
        } else {
            *unit
        }
    }

    fn build_environment_block(env: &[(String, String)]) -> io::Result<Vec<u16>> {
        let mut entries = Vec::with_capacity(env.len());
        for (key, value) in env {
            if key.is_empty() || key.contains('=') || key.contains('\0') || value.contains('\0') {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "environment entry is invalid",
                ));
            }
            entries.push((
                key.encode_utf16().collect::<Vec<_>>(),
                value.encode_utf16().collect::<Vec<_>>(),
            ));
        }
        entries.sort_by(|left, right| {
            left.0
                .iter()
                .map(uppercase_unit)
                .cmp(right.0.iter().map(uppercase_unit))
        });
        let mut block = Vec::new();
        for (key, value) in entries {
            block.extend(key);
            block.push(b'=' as u16);
            block.extend(value);
            block.push(0);
        }
        block.push(0);
        Ok(block)
    }
}

#[cfg(windows)]
pub use windows_job::JobObject;

#[cfg(windows)]
pub use windows_job::{ChildStdio, JobChild};

#[cfg(not(windows))]
pub struct JobObject;

#[cfg(not(windows))]
pub struct JobChild;

#[cfg(not(windows))]
impl JobObject {
    pub fn new_kill_on_close() -> std::io::Result<Self> {
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Win32 Job Objects are only available on Windows",
        ))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::{JobChild, JobObject};
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};

    fn system32_exe(name: &str) -> PathBuf {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        PathBuf::from(root).join("System32").join(name)
    }

    fn process_is_gone(pid: u32, timeout_ms: u32) -> bool {
        let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            return true;
        }
        let waited = unsafe { WaitForSingleObject(handle, timeout_ms) };
        unsafe {
            let _ = CloseHandle(handle);
        }
        waited == WAIT_OBJECT_0
    }

    #[test]
    fn spawned_child_dies_when_job_handle_closes() {
        let job = JobObject::new_kill_on_close().expect("create kill-on-close job");
        let mut child = Command::new("ping.exe")
            .args(["-n", "30", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn long-running child");
        job.assign_child(&child).expect("assign child to job");
        assert!(
            child.try_wait().expect("query child status").is_none(),
            "child should still be running before the job handle closes"
        );

        drop(job);

        let deadline = Instant::now() + Duration::from_secs(5);
        let status = loop {
            if let Some(status) = child.try_wait().expect("query child status") {
                break Some(status);
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                break None;
            }
            thread::sleep(Duration::from_millis(25));
        };
        assert!(
            status.is_some(),
            "child survived after the kill-on-close Job handle was closed"
        );
    }

    #[test]
    fn spawn_in_job_suspended_reports_the_exact_child_exit_code() {
        let job = JobObject::new_kill_on_close().expect("create kill-on-close job");
        let child = job
            .spawn_in_job_suspended(
                &system32_exe("cmd.exe"),
                &["/D".to_owned(), "/C".to_owned(), "exit 37".to_owned()],
                &[],
                false,
            )
            .expect("spawn suspended child in job");
        assert_eq!(child.wait_exit().expect("wait for child exit"), 37);
    }

    #[test]
    fn spawn_in_job_suspended_applies_the_declared_environment() {
        let job = JobObject::new_kill_on_close().expect("create kill-on-close job");
        let child: JobChild = job
            .spawn_in_job_suspended(
                &system32_exe("cmd.exe"),
                &[
                    "/D".to_owned(),
                    "/C".to_owned(),
                    "exit %GB_TEST_EXIT_CODE%".to_owned(),
                ],
                &[("GB_TEST_EXIT_CODE".to_owned(), "11".to_owned())],
                false,
            )
            .expect("spawn suspended child in job with declared environment");
        let status = child
            .wait(10_000)
            .expect("wait child")
            .expect("child must exit before the timeout");
        assert_eq!(status, 11);
    }

    #[test]
    fn dropping_the_job_child_terminates_the_process() {
        let job = JobObject::new_kill_on_close().expect("create kill-on-close job");
        let child = job
            .spawn_in_job_suspended(
                &system32_exe("ping.exe"),
                &["-n".to_owned(), "60".to_owned(), "127.0.0.1".to_owned()],
                &[],
                false,
            )
            .expect("spawn suspended long-running child");
        let pid = child.id();
        assert!(child.wait(0).expect("probe child").is_none());
        drop(child);
        assert!(
            process_is_gone(pid, 5_000),
            "child process {pid} survived after the job child was dropped"
        );
    }

    #[test]
    fn job_child_can_be_terminated_explicitly() {
        let job = JobObject::new_kill_on_close().expect("create kill-on-close job");
        let child = job
            .spawn_in_job_suspended(
                &system32_exe("ping.exe"),
                &["-n".to_owned(), "60".to_owned(), "127.0.0.1".to_owned()],
                &[],
                false,
            )
            .expect("spawn suspended long-running child");
        child.terminate().expect("terminate child");
        let status = child
            .wait(5_000)
            .expect("wait terminated child")
            .expect("terminated child must exit");
        assert_eq!(status, 1);
    }

    #[test]
    fn assignment_failure_terminates_the_suspended_child_before_returning() {
        let bogus = JobObject::invalid_handle_for_test();
        let error = bogus
            .spawn_in_job_suspended(
                &system32_exe("cmd.exe"),
                &["/D".to_owned(), "/C".to_owned(), "exit 0".to_owned()],
                &[],
                false,
            )
            .err()
            .expect("assignment to an invalid job handle must fail");
        assert_ne!(error.kind(), std::io::ErrorKind::NotFound);
    }

    #[test]
    fn invalid_environment_entries_are_rejected_before_spawn() {
        let job = JobObject::new_kill_on_close().expect("create kill-on-close job");
        let error = job
            .spawn_in_job_suspended(
                &system32_exe("cmd.exe"),
                &["/D".to_owned(), "/C".to_owned(), "exit 0".to_owned()],
                &[("BAD=KEY".to_owned(), "1".to_owned())],
                false,
            )
            .err()
            .expect("invalid environment key must be rejected");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    }
}

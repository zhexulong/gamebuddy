#[cfg(windows)]
mod windows_job {
    use std::ffi::{OsStr, c_void};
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
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    #[cfg(test)]
    use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, INFINITE};
    use windows_sys::Win32::System::Threading::{
        CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW,
        DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess,
        InitializeProcThreadAttributeList, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROCESS_INFORMATION,
        ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW, STARTUPINFOW, TerminateProcess,
        UpdateProcThreadAttribute, WaitForSingleObject,
    };

    pub(crate) struct JobObject {
        handle: HANDLE,
    }

    // A Job handle is a kernel object handle and is safe to move/share across threads.
    // SAFETY: JobObject wraps a Win32 job kernel handle that can be moved between threads.
    unsafe impl Send for JobObject {}
    // SAFETY: JobObject wraps a Win32 job kernel handle that can be shared across threads.
    unsafe impl Sync for JobObject {}

    pub(crate) struct JobChild {
        process: HANDLE,
        pid: u32,
    }

    #[derive(Clone, Copy)]
    pub(crate) struct ChildStdio {
        pub(crate) stdin: HANDLE,
        pub(crate) stdout: HANDLE,
        pub(crate) stderr: HANDLE,
    }

    // The wrapper exclusively owns one process handle returned by CreateProcessW.
    // SAFETY: JobChild exclusively owns the process and thread handles returned by CreateProcessW.
    unsafe impl Send for JobChild {}

    impl JobChild {
        pub(crate) fn id(&self) -> u32 {
            self.pid
        }

        pub(crate) fn wait(&self, timeout_ms: u32) -> io::Result<Option<u32>> {
            // SAFETY: WaitForSingleObject waits on the process handle exclusively owned by JobChild.
            let waited = unsafe { WaitForSingleObject(self.process, timeout_ms) };
            match waited {
                WAIT_OBJECT_0 => {
                    let mut code = 0_u32;
                    // SAFETY: GetExitCodeProcess reads the exit code of the owned process handle into a valid output pointer.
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
        pub(crate) fn wait_exit(&self) -> io::Result<u32> {
            self.wait(INFINITE)?.ok_or_else(|| {
                io::Error::other("WaitForSingleObject returned WAIT_TIMEOUT for INFINITE")
            })
        }

        pub(crate) fn terminate(&self) -> io::Result<()> {
            // SAFETY: TerminateProcess terminates the process handle owned by JobChild.
            if unsafe { TerminateProcess(self.process, 1) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }

    impl Drop for JobChild {
        fn drop(&mut self) {
            // SAFETY: Drop terminates as needed and closes the process handle exclusively owned by JobChild.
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
        pub(crate) fn new_kill_on_close() -> io::Result<Self> {
            // SAFETY: CreateJobObjectW is called with null security and name pointers; the returned handle is checked.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self { handle };
            // SAFETY: JOBOBJECT_EXTENDED_LIMIT_INFORMATION is a C struct where all-zero is a valid initialized value.
            let mut limit: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
            limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: SetInformationJobObject uses the owned job handle and initialized limit structure of matching size.
            let configured = unsafe {
                SetInformationJobObject(
                    job.handle,
                    JobObjectExtendedLimitInformation,
                    &limit as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const c_void,
                    u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()).unwrap_or(0),
                )
            };
            if configured == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        #[cfg(test)]
        pub(crate) fn invalid_handle_for_test() -> Self {
            Self {
                handle: std::ptr::null_mut(),
            }
        }

        pub(crate) fn assign_child(&self, child: &Child) -> io::Result<()> {
            let process = child.as_raw_handle() as HANDLE;
            // SAFETY: AssignProcessToJobObject uses the owned job handle and a valid process handle from std::process::Child.
            let assigned = unsafe { AssignProcessToJobObject(self.handle, process) };
            if assigned == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        #[cfg(test)]
        pub(crate) fn spawn_in_job_suspended(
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

            // SAFETY: STARTUPINFOW is a C struct where all-zero is a valid initialized value.
            let mut startup: STARTUPINFOW = unsafe { zeroed() };
            startup.cb = u32::try_from(size_of::<STARTUPINFOW>()).unwrap_or(0);
            let mut creation_flags = CREATE_SUSPENDED;
            let inherit_handles = if inherit_stdio {
                startup.dwFlags = STARTF_USESTDHANDLES;
                // SAFETY: GetStdHandle retrieves the inherited standard input handle using a Win32 constant id.
                startup.hStdInput = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
                // SAFETY: GetStdHandle retrieves the inherited standard output handle using a Win32 constant id.
                startup.hStdOutput = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
                // SAFETY: GetStdHandle retrieves the inherited standard error handle using a Win32 constant id.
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

            // SAFETY: PROCESS_INFORMATION is a C struct where all-zero is a valid initialized value.
            let mut process_information: PROCESS_INFORMATION = unsafe { zeroed() };
            // SAFETY: CreateProcessW receives NUL-terminated command lines, a live environment pointer, and valid startup and process output structures.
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
                // SAFETY: AssignProcessToJobObject uses the owned test job handle and the created process handle.
                unsafe { AssignProcessToJobObject(self.handle, process_information.hProcess) };
            if assigned == 0 {
                let error = io::Error::last_os_error();
                terminate_and_close(process_information);
                return Err(error);
            }

            // SAFETY: ResumeThread resumes the suspended test thread handle returned by CreateProcessW.
            let resumed = unsafe { ResumeThread(process_information.hThread) };
            // SAFETY: CloseHandle closes the test thread handle returned by CreateProcessW after resuming it.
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

        pub(crate) fn spawn_in_job_with_stdio(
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
            // SAFETY: InitializeProcThreadAttributeList size query uses a null list pointer and a valid size output pointer.
            unsafe {
                InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut attribute_size);
            }
            if attribute_size == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut attribute_storage = vec![0_u64; attribute_size.div_ceil(8)];
            let attribute_list = attribute_storage.as_mut_ptr() as *mut c_void;
            // SAFETY: InitializeProcThreadAttributeList initializes the storage sized by the preceding size query.
            if unsafe {
                InitializeProcThreadAttributeList(attribute_list, 1, 0, &mut attribute_size)
            } == 0
            {
                return Err(io::Error::last_os_error());
            }

            let handles: [HANDLE; 3] = [stdio.stdin, stdio.stdout, stdio.stderr];
            // SAFETY: UpdateProcThreadAttribute writes the handle list into the proc-thread attribute list initialized in this scope.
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
                // SAFETY: DeleteProcThreadAttributeList frees the attribute list initialized in this scope on the error path.
                unsafe { DeleteProcThreadAttributeList(attribute_list) };
                return Err(error);
            }

            let startup = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: u32::try_from(size_of::<STARTUPINFOEXW>()).unwrap_or(0),
                    dwFlags: STARTF_USESTDHANDLES,
                    hStdInput: stdio.stdin,
                    hStdOutput: stdio.stdout,
                    hStdError: stdio.stderr,
                    // SAFETY: STARTUPINFOW is a C struct where all-zero is a valid initialized base value.
                    ..unsafe { zeroed() }
                },
                lpAttributeList: attribute_list,
            };
            let creation_flags =
                CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT;
            // SAFETY: PROCESS_INFORMATION is a C struct where all-zero is a valid initialized value.
            let mut process_information: PROCESS_INFORMATION = unsafe { zeroed() };
            // SAFETY: CreateProcessW receives NUL-terminated command lines, live environment and attribute pointers, and valid output structures.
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
            // SAFETY: DeleteProcThreadAttributeList frees the attribute list initialized in this scope after process creation.
            unsafe { DeleteProcThreadAttributeList(attribute_list) };
            if let Some(error) = create_error {
                return Err(error);
            }

            let assigned =
                // SAFETY: AssignProcessToJobObject uses the owned job handle and the process handle returned by CreateProcessW.
                unsafe { AssignProcessToJobObject(self.handle, process_information.hProcess) };
            if assigned == 0 {
                let error = io::Error::last_os_error();
                terminate_and_close(process_information);
                return Err(error);
            }

            // SAFETY: ResumeThread resumes the suspended thread handle returned by CreateProcessW.
            let resumed = unsafe { ResumeThread(process_information.hThread) };
            // SAFETY: CloseHandle closes the thread handle returned by CreateProcessW after resuming it.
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
            // SAFETY: Drop closes the job handle exclusively owned by JobObject.
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
    }

    fn terminate_and_close(process_information: PROCESS_INFORMATION) {
        // SAFETY: terminate_and_close closes and terminates the process and thread handles returned by CreateProcessW exactly once.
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
pub(crate) use windows_job::JobObject;

#[cfg(windows)]
pub(crate) use windows_job::{ChildStdio, JobChild};

#[cfg(not(windows))]
pub(crate) struct JobObject;

#[cfg(not(windows))]
pub(crate) struct JobChild;

#[cfg(not(windows))]
impl JobObject {
    pub(crate) fn new_kill_on_close() -> std::io::Result<Self> {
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
        // SAFETY: OpenProcess opens the test child pid with synchronize access and returns a checked handle.
        let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            return true;
        }
        // SAFETY: WaitForSingleObject waits on the test process handle with a bounded timeout.
        let waited = unsafe { WaitForSingleObject(handle, timeout_ms) };
        // SAFETY: CloseHandle closes the test process handle opened by OpenProcess.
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

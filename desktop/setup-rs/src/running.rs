use crate::layout::{
    SetupLayout, UPDATE_ACTIVE_MARKER_FILE_NAME, is_path_inside, is_reparse_metadata,
};
use crate::win;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessRow {
    pub pid: u32,
    pub name: String,
    pub image: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RunningReport {
    pub processes: Vec<String>,
    pub update_active: bool,
}

impl RunningReport {
    pub fn is_blocked(&self) -> bool {
        !self.processes.is_empty() || self.update_active
    }

    pub fn refusal_detail(&self) -> Option<String> {
        if !self.processes.is_empty() {
            let mut distinct: Vec<String> = Vec::new();
            for name in &self.processes {
                if !distinct
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(name))
                {
                    distinct.push(name.clone());
                }
            }
            return Some(format!(
                "Close GameBuddy ({}) and run Setup again. Nothing was changed.",
                distinct.join(", ")
            ));
        }
        if self.update_active {
            return Some(String::from(
                "Close GameBuddy (an update is in progress) and run Setup again. Nothing was changed.",
            ));
        }
        None
    }
}

pub struct RunningProductInstances;

impl RunningProductInstances {
    pub fn detect(layout: &SetupLayout) -> RunningReport {
        let rows = enumerate_processes();
        let processes = Self::blocking(&layout.program_root, std::process::id(), &rows);
        RunningReport {
            processes,
            update_active: update_marker_present(&layout.program_root),
        }
    }

    pub fn blocking(program_root: &Path, self_pid: u32, rows: &[ProcessRow]) -> Vec<String> {
        let mut installed_names: Option<Vec<String>> = None;
        let mut blocking: Vec<String> = Vec::new();
        for row in rows {
            if row.pid == self_pid {
                continue;
            }
            let name = normalize_process_name(&row.name);
            let holds = match row.image.as_deref() {
                Some(image) => is_path_inside(program_root, Path::new(image)),
                None => installed_names
                    .get_or_insert_with(|| installed_executable_names(program_root))
                    .iter()
                    .any(|installed| installed.eq_ignore_ascii_case(&name)),
            };
            if holds
                && !blocking
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(&name))
            {
                blocking.push(name);
            }
        }
        blocking
    }
}

pub fn update_marker_present(program_root: &Path) -> bool {
    fs::symlink_metadata(program_root.join(UPDATE_ACTIVE_MARKER_FILE_NAME)).is_ok()
}

pub fn normalize_process_name(name: &str) -> String {
    if name.len() > 4 && name[name.len() - 4..].eq_ignore_ascii_case(".exe") {
        name[..name.len() - 4].to_owned()
    } else {
        name.to_owned()
    }
}

pub fn installed_executable_names(program_root: &Path) -> Vec<String> {
    let mut names = Vec::new();
    let metadata = match fs::symlink_metadata(program_root) {
        Ok(metadata) if metadata.is_dir() && !is_reparse_metadata(&metadata) => metadata,
        _ => return names,
    };
    let _ = metadata;
    let mut stack = vec![program_root.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let metadata = match fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(_) => continue,
            };
            if is_reparse_metadata(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                stack.push(path);
            } else if metadata.is_file() {
                let is_exe = path
                    .extension()
                    .map(|extension| extension.eq_ignore_ascii_case("exe"))
                    .unwrap_or(false);
                if is_exe && let Some(stem) = path.file_stem() {
                    names.push(stem.to_string_lossy().into_owned());
                }
            }
        }
    }
    names
}

fn enumerate_processes() -> Vec<ProcessRow> {
    // SAFETY: CreateToolhelp32Snapshot takes a snapshot of all processes when given
    // TH32CS_SNAPPROCESS and process ID 0; an invalid handle is checked below.
    let snapshot = unsafe { win::create_toolhelp32_snapshot(win::TH32CS_SNAPPROCESS, 0) };
    if snapshot == win::INVALID_HANDLE_VALUE {
        return Vec::new();
    }
    let mut rows = Vec::new();
    // SAFETY: ProcessEntry32W is a C POD struct that is valid when zero-initialized.
    let mut entry: win::ProcessEntry32W = unsafe { std::mem::zeroed() };
    let Ok(dw_size) = u32::try_from(std::mem::size_of::<win::ProcessEntry32W>()) else {
        // SAFETY: `snapshot` is a valid snapshot handle that has not been closed yet.
        unsafe {
            win::close_handle(snapshot);
        }
        return Vec::new();
    };
    entry.dw_size = dw_size;
    // SAFETY: `snapshot` is a valid snapshot handle and `entry` is a writable ProcessEntry32W.
    let mut ok = unsafe { win::process32_first_w(snapshot, &mut entry) };
    while ok != 0 {
        let end = entry
            .sz_exe_file
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(entry.sz_exe_file.len());
        let name = String::from_utf16_lossy(&entry.sz_exe_file[..end]);
        let image = if entry.th32_process_id == std::process::id() {
            None
        } else {
            process_image(entry.th32_process_id)
        };
        rows.push(ProcessRow {
            pid: entry.th32_process_id,
            name,
            image,
        });
        // SAFETY: `snapshot` remains a valid snapshot handle and `entry` is writable.
        ok = unsafe { win::process32_next_w(snapshot, &mut entry) };
    }
    // SAFETY: `snapshot` is a valid handle opened by CreateToolhelp32Snapshot and is closed once.
    unsafe {
        win::close_handle(snapshot);
    }
    rows
}

fn process_image(process_id: u32) -> Option<String> {
    // SAFETY: OpenProcess takes a process ID and returns a null handle on failure, checked below.
    let handle =
        unsafe { win::open_process(win::PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id) };
    if handle == 0 {
        return None;
    }
    let mut buffer = vec![0u16; 32_768];
    let Ok(mut length) = u32::try_from(buffer.len()) else {
        // SAFETY: `handle` is a valid non-zero process handle closed exactly once here.
        unsafe {
            win::close_handle(handle);
        }
        return None;
    };
    // SAFETY: `handle` is a valid process handle opened with query access, `buffer` is writable
    // with capacity `length`, and `length` is a writable in/out parameter.
    let success = unsafe {
        win::query_full_process_image_name_w(handle, 0, buffer.as_mut_ptr(), &mut length)
    };
    // SAFETY: `handle` is a valid non-zero process handle owned here and is closed exactly once.
    unsafe {
        win::close_handle(handle);
    }
    if success == 0 || length == 0 {
        return None;
    }
    let end = usize::try_from(length).ok()?;
    Some(String::from_utf16_lossy(buffer.get(..end)?))
}

#[cfg(test)]
mod tests {
    use super::{
        ProcessRow, RunningProductInstances, installed_executable_names, normalize_process_name,
        update_marker_present,
    };
    use crate::layout::SetupLayout;
    use crate::win::test_support::{TempDir, create_junction};
    use std::fs;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn layout_for(root: &std::path::Path) -> SetupLayout {
        SetupLayout::resolve(Some(root)).expect("layout")
    }

    #[test]
    fn blocking_matches_image_inside_root_and_fallback_installed_names() {
        let temp = TempDir::new("running-blocking");
        let layout = layout_for(temp.path());
        fs::create_dir_all(layout.program_root.join("uninstall")).expect("program root");
        fs::write(layout.program_root.join("GameBuddy.Desktop.exe"), b"exe").expect("launcher");
        fs::write(
            layout.program_root.join("uninstall").join("helper.EXE"),
            b"exe",
        )
        .expect("helper");

        let inside = layout
            .program_root
            .join("uninstall")
            .join("GameBuddy.Setup.exe");
        let rows = vec![
            ProcessRow {
                pid: 10,
                name: String::from("GameBuddy.Desktop.exe"),
                image: Some(inside.to_string_lossy().into_owned()),
            },
            ProcessRow {
                pid: 11,
                name: String::from("gamebuddy.desktop.exe"),
                image: None,
            },
            ProcessRow {
                pid: 12,
                name: String::from("HELPER.exe"),
                image: None,
            },
            ProcessRow {
                pid: 13,
                name: String::from("node.exe"),
                image: Some(String::from(r"C:\Program Files\nodejs\node.exe")),
            },
            ProcessRow {
                pid: 14,
                name: String::from("unrelated.exe"),
                image: None,
            },
            ProcessRow {
                pid: 15,
                name: String::from("GameBuddy.Desktop.exe"),
                image: Some(String::from(r"D:\Elsewhere\GameBuddy.Desktop.exe")),
            },
        ];
        let blocking = RunningProductInstances::blocking(&layout.program_root, 99, &rows);
        assert_eq!(
            blocking,
            vec![String::from("GameBuddy.Desktop"), String::from("HELPER")]
        );
        let self_ignored = RunningProductInstances::blocking(&layout.program_root, 10, &rows[..1]);
        assert!(self_ignored.is_empty());
    }

    #[test]
    fn blocking_matches_case_insensitive_program_root_image() {
        let temp = TempDir::new("running-case");
        let layout = layout_for(temp.path());
        let image = format!(
            "{}\\file.exe",
            layout.program_root.to_string_lossy().to_uppercase()
        );
        let rows = vec![ProcessRow {
            pid: 5,
            name: String::from("File.exe"),
            image: Some(image),
        }];
        assert_eq!(
            RunningProductInstances::blocking(&layout.program_root, 1, &rows),
            vec![String::from("File")]
        );
        assert!(!crate::layout::is_path_inside(
            &layout.program_root,
            &temp.path().join("Other.exe")
        ));
    }

    #[test]
    fn installed_executable_names_walk_skips_reparse_and_non_exe() {
        let temp = TempDir::new("running-names");
        let root = temp.path().join("GameBuddy");
        fs::create_dir_all(root.join("nested")).expect("nested");
        fs::write(root.join("Launcher.exe"), b"x").expect("launcher");
        fs::write(root.join("nested").join("Helper.EXE"), b"x").expect("helper");
        fs::write(root.join("notes.txt"), b"x").expect("notes");
        let outside = temp.path().join("Outside");
        fs::create_dir_all(&outside).expect("outside");
        fs::write(outside.join("escaped.exe"), b"x").expect("outside exe");
        create_junction(&root.join("link"), &outside).expect("junction");
        let mut names = installed_executable_names(&root);
        names.sort();
        assert_eq!(
            names,
            vec![String::from("Helper"), String::from("Launcher")]
        );
        assert!(installed_executable_names(&temp.path().join("missing")).is_empty());
    }

    #[test]
    fn normalize_process_name_strips_exe_extension() {
        assert_eq!(
            normalize_process_name("GameBuddy.Desktop.exe"),
            "GameBuddy.Desktop"
        );
        assert_eq!(normalize_process_name("HELPER.EXE"), "HELPER");
        assert_eq!(normalize_process_name("tool.exe.bak"), "tool.exe.bak");
        assert_eq!(normalize_process_name(".exe"), ".exe");
    }

    #[test]
    fn detect_reports_update_active_marker_and_refusal_detail() {
        let temp = TempDir::new("running-marker");
        let layout = layout_for(temp.path());
        let clean = RunningProductInstances::detect(&layout);
        assert!(!clean.is_blocked());
        assert_eq!(clean.refusal_detail(), None);
        assert!(!update_marker_present(&layout.program_root));

        fs::create_dir_all(&layout.program_root).expect("program root");
        fs::write(layout.update_active_marker_path(), b"active").expect("marker");
        assert!(update_marker_present(&layout.program_root));
        let report = RunningProductInstances::detect(&layout);
        assert!(report.update_active);
        assert!(report.is_blocked());
        assert_eq!(
            report.refusal_detail().as_deref(),
            Some(
                "Close GameBuddy (an update is in progress) and run Setup again. Nothing was changed."
            )
        );

        let process_report = super::RunningReport {
            processes: vec![
                String::from("GameBuddy.Desktop"),
                String::from("gamebuddy.desktop"),
                String::from("GameBuddy.Host"),
            ],
            update_active: false,
        };
        assert_eq!(
            process_report.refusal_detail().as_deref(),
            Some(
                "Close GameBuddy (GameBuddy.Desktop, GameBuddy.Host) and run Setup again. Nothing was changed."
            )
        );
    }

    #[test]
    fn detect_finds_a_real_process_running_inside_program_root() {
        let system_root =
            std::env::var("SystemRoot").unwrap_or_else(|_| String::from(r"C:\Windows"));
        let ping = std::path::PathBuf::from(&system_root)
            .join("System32")
            .join("ping.exe");
        if !ping.is_file() {
            return;
        }
        let temp = TempDir::new("running-real");
        let layout = layout_for(temp.path());
        fs::create_dir_all(&layout.program_root).expect("program root");
        let copied = layout.program_root.join("ping.exe");
        fs::copy(&ping, &copied).expect("copy ping");
        let mut child = Command::new(&copied)
            .args(["-n", "30", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn copied ping");
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut found = false;
        while Instant::now() < deadline {
            let report = RunningProductInstances::detect(&layout);
            if report
                .processes
                .iter()
                .any(|name| name.eq_ignore_ascii_case("ping"))
            {
                found = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
        assert!(found, "real process inside program root was not detected");
    }
}

use crate::failure::{SetupError, SetupFailure, SetupResult};
use crate::layout::{
    LAUNCHER_ENTRY_RELATIVE_PATH, SetupLayout, is_directory_like, is_reparse_metadata,
    path_key_components,
};
use crate::payload;
use crate::registry::RegistrationStore;
use crate::request::SetupRequest;
use crate::retention::InstalledReleaseRecord;
use crate::running::RunningProductInstances;
use crate::shortcut;
use crate::util::unique_token;
use crate::win;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const CLEANUP_PLAN_ENV: &str = "GAMEBUDDY_SETUP_CLEANUP_PLAN";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemovalOutcome {
    None,
    Pending,
    Completed,
    Incomplete,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupPlan {
    pub parent_pid: u32,
    pub marker: PathBuf,
    pub roots: Vec<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScheduledRemoval {
    pub helper_path: PathBuf,
    pub plan_path: PathBuf,
    pub marker_path: PathBuf,
    pub roots: Vec<PathBuf>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SetupEnvironment<'a> {
    pub desktop_directory: Option<&'a Path>,
    pub start_menu_directory: Option<&'a Path>,
    pub current_exe: &'a Path,
}

pub fn removal_token(outcome: RemovalOutcome) -> Option<&'static str> {
    match outcome {
        RemovalOutcome::Pending => Some("pending"),
        RemovalOutcome::Completed => Some("removed"),
        RemovalOutcome::Incomplete => Some("incomplete"),
        RemovalOutcome::None => None,
    }
}

pub fn refuse_when_product_running(layout: &SetupLayout) -> SetupResult<()> {
    let report = RunningProductInstances::detect(layout);
    if !report.is_blocked() {
        return Ok(());
    }
    let detail = report
        .refusal_detail()
        .ok_or_else(|| SetupError::new(SetupFailure::Unhandled))?;
    Err(SetupError::with_detail(
        SetupFailure::ProductRunning,
        detail,
    ))
}

pub fn read_removal_marker(layout: &SetupLayout) -> RemovalOutcome {
    let marker = layout.removal_marker_path();
    let bytes = match fs::read(&marker) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return RemovalOutcome::None,
        Err(_) => return RemovalOutcome::Incomplete,
    };
    let text = String::from_utf8_lossy(&bytes);
    let first = text.lines().next().map(str::trim).unwrap_or("");
    match first {
        "removed" => RemovalOutcome::Completed,
        "pending" => RemovalOutcome::Pending,
        "incomplete" => RemovalOutcome::Incomplete,
        _ => RemovalOutcome::Incomplete,
    }
}

pub fn previous_removal_incomplete(layout: &SetupLayout) -> bool {
    let outcome = read_removal_marker(layout);
    if outcome == RemovalOutcome::None {
        return false;
    }
    outcome != RemovalOutcome::Completed || root_exists(&layout.program_root)
}

pub fn write_removal_marker(
    marker: &Path,
    outcome: RemovalOutcome,
    roots: &[PathBuf],
) -> SetupResult<()> {
    let token = removal_token(outcome)
        .ok_or_else(|| SetupError::new(SetupFailure::UninstallUnavailable))?;
    let mut content = String::from(token);
    for root in roots {
        content.push('\n');
        content.push_str(&root.to_string_lossy());
    }
    content.push('\n');
    fs::write(marker, content).map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))
}

pub fn clear_removal_marker(layout: &SetupLayout) {
    let marker = layout.removal_marker_path();
    if fs::symlink_metadata(&marker).is_ok() {
        let _ = fs::remove_file(marker);
    }
}

pub fn install<R, F>(
    layout: &SetupLayout,
    request: &SetupRequest,
    store: &R,
    environment: &SetupEnvironment<'_>,
    load_payload: F,
    emit: &mut dyn FnMut(&str),
) -> SetupResult<()>
where
    R: RegistrationStore,
    F: FnOnce() -> SetupResult<Vec<u8>>,
{
    refuse_when_product_running(layout)?;
    let payload = load_payload()?;
    if read_removal_marker(layout) != RemovalOutcome::None {
        emit(if previous_removal_incomplete(layout) {
            "previous_removal:incomplete"
        } else {
            "previous_removal:complete"
        });
    }
    let marker = layout.removal_marker_path();
    if fs::symlink_metadata(&marker).is_ok() {
        let _ = fs::remove_file(&marker);
    }

    payload::lay_payload_into_program_root(&payload, layout)?;
    install_uninstaller(layout, environment.current_exe)?;
    let display_version = match &request.display_version {
        Some(version) => version.clone(),
        None => InstalledReleaseRecord::version()?,
    };
    store
        .write(layout, &display_version)
        .map_err(|_| SetupError::new(SetupFailure::RegistrationUnavailable))?;
    let launcher = layout.program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH);
    if let Some(desktop) = environment.desktop_directory {
        shortcut::remove_legacy(desktop);
        if !shortcut::try_create(desktop, &launcher, &layout.program_root) {
            emit(shortcut::SHORTCUT_CREATION_FAILED_DIAGNOSTIC);
        }
    }
    if let Some(start_menu) = environment.start_menu_directory {
        shortcut::remove_legacy(start_menu);
        if !shortcut::try_create(start_menu, &launcher, &layout.program_root) {
            emit(shortcut::START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC);
        }
    }
    Ok(())
}

pub fn install_uninstaller(layout: &SetupLayout, current_exe: &Path) -> SetupResult<()> {
    let target = layout.uninstaller_path();
    if let (Some(source_key), Some(target_key)) = (
        path_key_components(current_exe),
        path_key_components(&target),
    ) && source_key == target_key
    {
        return Ok(());
    }
    if !current_exe.is_file() {
        return Err(SetupError::new(SetupFailure::UninstallUnavailable));
    }
    let Some(target_directory) = target.parent() else {
        return Err(SetupError::new(SetupFailure::UninstallUnavailable));
    };
    fs::create_dir_all(target_directory)
        .map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))?;
    let metadata = fs::symlink_metadata(target_directory)
        .map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))?;
    if !metadata.is_dir() || is_reparse_metadata(&metadata) {
        return Err(SetupError::new(SetupFailure::UninstallUnavailable));
    }
    fs::copy(current_exe, &target)
        .map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))?;
    Ok(())
}

pub fn uninstall<R: RegistrationStore>(
    layout: &SetupLayout,
    request: &SetupRequest,
    store: &R,
    environment: &SetupEnvironment<'_>,
    emit: &mut dyn FnMut(&str),
) -> SetupResult<()> {
    uninstall_with(
        layout,
        request,
        store,
        environment,
        emit,
        spawn_scheduled_removal,
    )
}

fn uninstall_with<R, S>(
    layout: &SetupLayout,
    request: &SetupRequest,
    store: &R,
    environment: &SetupEnvironment<'_>,
    emit: &mut dyn FnMut(&str),
    schedule: S,
) -> SetupResult<()>
where
    R: RegistrationStore,
    S: FnOnce(&ScheduledRemoval) -> SetupResult<()>,
{
    refuse_when_product_running(layout)?;
    if let Some(desktop) = environment.desktop_directory {
        shortcut::remove(desktop);
    }
    if let Some(start_menu) = environment.start_menu_directory {
        shortcut::remove(start_menu);
    }
    let running_from_program_root =
        crate::layout::is_running_from_image(&layout.program_root, environment.current_exe);
    emit(if running_from_program_root {
        "uninstall_strategy:scheduled"
    } else {
        "uninstall_strategy:synchronous"
    });
    layout.write_branch_diagnostics();
    if running_from_program_root {
        let roots: Vec<PathBuf> = disposable_root_arguments(layout, request)
            .into_iter()
            .filter(|root| root_exists(root))
            .collect();
        if !roots.is_empty() {
            let scheduled = prepare_scheduled_removal(
                layout,
                &roots,
                std::process::id(),
                environment.current_exe,
            )?;
            schedule(&scheduled)?;
        }
    } else {
        remove_program_root(layout, request)?;
        clear_removal_marker(layout);
    }
    store
        .remove()
        .map_err(|_| SetupError::new(SetupFailure::RegistrationUnavailable))?;
    Ok(())
}

pub fn disposable_root_arguments(layout: &SetupLayout, request: &SetupRequest) -> Vec<PathBuf> {
    let mut roots = vec![
        layout.program_root.clone(),
        layout.operational_root.clone(),
        layout.presentation_root.clone(),
    ];
    if request.purge_data {
        roots.push(layout.data_root.clone());
    }
    roots
}

fn root_exists(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|metadata| is_directory_like(&metadata))
        .unwrap_or(false)
}

fn remove_program_root(layout: &SetupLayout, request: &SetupRequest) -> SetupResult<()> {
    if !root_exists(&layout.program_root) {
        return Ok(());
    }
    delete_tree_if_present(&layout.program_root)
        .map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))?;
    for root in disposable_root_arguments(layout, request)
        .into_iter()
        .skip(1)
    {
        delete_tree_if_present(&root)
            .map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))?;
    }
    Ok(())
}

fn delete_tree_if_present(path: &Path) -> std::io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if !is_directory_like(&metadata) {
        return Ok(());
    }
    if is_reparse_metadata(&metadata) {
        fs::remove_dir(path)?;
    } else {
        delete_tree_no_follow(path)?;
    }
    prune_empty_parents(path.parent());
    Ok(())
}

fn delete_tree_no_follow(path: &Path) -> std::io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if is_reparse_metadata(&metadata) {
        if is_directory_like(&metadata) {
            return fs::remove_dir(path);
        }
        return fs::remove_file(path);
    }
    if metadata.is_dir() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            delete_tree_no_follow(&entry.path())?;
        }
        return fs::remove_dir(path);
    }
    fs::remove_file(path)
}

fn prune_empty_parents(directory: Option<&Path>) {
    let mut current = directory.map(Path::to_path_buf);
    while let Some(directory) = current {
        if !directory.is_dir() {
            return;
        }
        match fs::read_dir(&directory) {
            Ok(mut entries) => {
                if entries.next().is_some() {
                    return;
                }
            }
            Err(_) => return,
        }
        if fs::remove_dir(&directory).is_err() {
            return;
        }
        current = directory.parent().map(Path::to_path_buf);
    }
}

pub fn build_cleanup_plan(parent_pid: u32, marker: &Path, roots: &[PathBuf]) -> String {
    let mut content = format!("parent_pid={}\nmarker={}\n", parent_pid, marker.display());
    for root in roots {
        content.push_str(&format!("root={}\n", root.display()));
    }
    content
}

pub fn parse_cleanup_plan(text: &str) -> Option<CleanupPlan> {
    let mut parent_pid: Option<u32> = None;
    let mut marker: Option<PathBuf> = None;
    let mut roots: Vec<PathBuf> = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        if let Some(value) = line.strip_prefix("parent_pid=") {
            if parent_pid.is_some() || value.is_empty() {
                return None;
            }
            parent_pid = Some(value.parse::<u32>().ok()?);
        } else if let Some(value) = line.strip_prefix("marker=") {
            if marker.is_some() || value.is_empty() {
                return None;
            }
            marker = Some(PathBuf::from(value));
        } else {
            let value = line.strip_prefix("root=")?;
            if value.is_empty() {
                return None;
            }
            roots.push(PathBuf::from(value));
        }
    }
    if roots.is_empty() {
        return None;
    }
    Some(CleanupPlan {
        parent_pid: parent_pid?,
        marker: marker?,
        roots,
    })
}

pub fn prepare_scheduled_removal(
    layout: &SetupLayout,
    roots: &[PathBuf],
    wait_for_process_id: u32,
    current_exe: &Path,
) -> SetupResult<ScheduledRemoval> {
    let marker_path = layout.removal_marker_path();
    if let Some(parent) = marker_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))?;
    }
    write_removal_marker(&marker_path, RemovalOutcome::Pending, roots)?;
    let plan_path = layout
        .local_application_data
        .join("GameBuddy")
        .join(format!("uninstall-cleanup-{}.plan", unique_token()));
    let plan = build_cleanup_plan(wait_for_process_id, &marker_path, roots);
    if fs::write(&plan_path, plan).is_err() {
        let _ = write_removal_marker(&marker_path, RemovalOutcome::Incomplete, roots);
        return Err(SetupError::new(SetupFailure::UninstallUnavailable));
    }
    let helper_path =
        std::env::temp_dir().join(format!("GameBuddy.Setup.uninstall-{}.exe", unique_token()));
    if fs::copy(current_exe, &helper_path).is_err() {
        let _ = fs::remove_file(&plan_path);
        let _ = write_removal_marker(&marker_path, RemovalOutcome::Incomplete, roots);
        return Err(SetupError::new(SetupFailure::UninstallUnavailable));
    }
    Ok(ScheduledRemoval {
        helper_path,
        plan_path,
        marker_path,
        roots: roots.to_vec(),
    })
}

pub fn spawn_scheduled_removal(scheduled: &ScheduledRemoval) -> SetupResult<()> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let spawn = Command::new(&scheduled.helper_path)
        .env(CLEANUP_PLAN_ENV, &scheduled.plan_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    match spawn {
        Ok(_) => Ok(()),
        Err(_) => {
            let _ = write_removal_marker(
                &scheduled.marker_path,
                RemovalOutcome::Incomplete,
                &scheduled.roots,
            );
            Err(SetupError::new(SetupFailure::UninstallUnavailable))
        }
    }
}

pub fn run_cleanup_helper(plan_path: &Path) -> SetupResult<()> {
    let text = fs::read_to_string(plan_path)
        .map_err(|_| SetupError::new(SetupFailure::UninstallUnavailable))?;
    let plan = parse_cleanup_plan(&text)
        .ok_or_else(|| SetupError::new(SetupFailure::UninstallUnavailable))?;
    execute_cleanup_plan(&plan)?;
    let _ = fs::remove_file(plan_path);
    Ok(())
}

pub fn execute_cleanup_plan(plan: &CleanupPlan) -> SetupResult<()> {
    if plan.parent_pid > 0 {
        wait_for_process_exit(plan.parent_pid);
        std::thread::sleep(Duration::from_millis(150));
    }
    let mut failed = Vec::new();
    for root in &plan.roots {
        if !remove_root_with_retries(root) {
            failed.push(root.clone());
        }
    }
    if let Some(parent) = plan.marker.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let (outcome, reported) = if failed.is_empty() {
        (RemovalOutcome::Completed, plan.roots.as_slice())
    } else {
        (RemovalOutcome::Incomplete, failed.as_slice())
    };
    write_removal_marker(&plan.marker, outcome, reported)
}

fn wait_for_process_exit(process_id: u32) {
    // SAFETY: OpenProcess takes a process ID and returns a null handle on failure, which is checked.
    let handle = unsafe { win::open_process(win::SYNCHRONIZE, 0, process_id) };
    if handle != 0 {
        // SAFETY: `handle` is a valid non-zero process handle owned here; it is waited on and
        // closed exactly once before returning.
        unsafe {
            win::wait_for_single_object(handle, 30_000);
            win::close_handle(handle);
        }
    }
}

fn remove_root_with_retries(root: &Path) -> bool {
    if !root_exists(root) {
        return true;
    }
    for attempt in 0..5u32 {
        let _ = delete_tree_if_present(root);
        if !root_exists(root) {
            prune_empty_parents(root.parent());
            return true;
        }
        if attempt < 4 {
            std::thread::sleep(Duration::from_millis(100 * (1u64 << attempt)));
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{
        CleanupPlan, RemovalOutcome, SetupEnvironment, build_cleanup_plan, clear_removal_marker,
        disposable_root_arguments, execute_cleanup_plan, install, install_uninstaller,
        parse_cleanup_plan, prepare_scheduled_removal, previous_removal_incomplete,
        read_removal_marker, removal_token, uninstall, uninstall_with, write_removal_marker,
    };
    use crate::failure::SetupFailure;
    use crate::layout::{
        LAUNCHER_ENTRY_RELATIVE_PATH, POINTER_FILE_NAME, RELEASE_RECORD_FILE_NAME, SetupLayout,
    };
    use crate::payload::tests::payload_for_flow;
    use crate::registry::{InMemoryRegistrationStore, RegistrationError, RegistrationStore};
    use crate::request::{SetupOperation, SetupRequest};
    use crate::retention::InstalledReleaseRecord;
    use crate::shortcut::{
        LEGACY_SHORTCUT_FILE_NAME, SHORTCUT_CREATION_FAILED_DIAGNOSTIC, SHORTCUT_FILE_NAME,
        START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC,
    };
    use crate::win::test_support::{TempDir, create_junction};
    use std::cell::Cell;
    use std::fs;
    use std::path::{Path, PathBuf};

    fn layout_for(temp: &TempDir) -> SetupLayout {
        let local = temp.path().join("Local");
        fs::create_dir_all(&local).expect("local");
        SetupLayout::resolve(Some(&local)).expect("layout")
    }

    fn request(operation: SetupOperation, purge: bool) -> SetupRequest {
        SetupRequest {
            operation,
            local_application_data: None,
            display_version: None,
            purge_data: purge,
            payload: None,
        }
    }

    fn environment<'a>(
        desktop_directory: Option<&'a Path>,
        start_menu_directory: Option<&'a Path>,
        current_exe: &'a Path,
    ) -> SetupEnvironment<'a> {
        SetupEnvironment {
            desktop_directory,
            start_menu_directory,
            current_exe,
        }
    }

    fn make_small_install_layout(temp: &TempDir) -> SetupLayout {
        let layout = layout_for(temp);
        fs::create_dir_all(layout.operational_root.join("cache")).expect("operational");
        fs::write(layout.operational_root.join("cache").join("op.txt"), b"op").expect("op file");
        fs::create_dir_all(layout.presentation_root.join("web")).expect("presentation");
        fs::write(layout.presentation_root.join("web").join("ui.txt"), b"ui").expect("ui file");
        fs::create_dir_all(layout.data_root.join("memory")).expect("data");
        fs::write(
            layout.data_root.join("memory").join("durable.txt"),
            b"durable",
        )
        .expect("durable file");
        layout
    }

    #[test]
    fn install_flow_populates_program_root_uninstaller_registration_shortcut_and_release() {
        let temp = TempDir::new("flow-install");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        let desktop = temp.path().join("Desktop");
        let start_menu = temp.path().join("StartMenuPrograms");
        fs::create_dir_all(&desktop).expect("desktop");
        fs::create_dir_all(&start_menu).expect("start menu");
        let fake_exe = temp.path().join("gamebuddy-setup.exe");
        fs::write(&fake_exe, b"setup-image").expect("fake exe");
        let payload = payload_for_flow("g1", b"payload-content");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());

        install(
            &layout,
            &request(SetupOperation::Install, false),
            &store,
            &environment(Some(&desktop), Some(&start_menu), &fake_exe),
            || Ok(payload),
            &mut emit,
        )
        .expect("install");

        assert!(lines.is_empty());
        assert_eq!(
            fs::read(
                layout
                    .program_root
                    .join("generations")
                    .join("g1")
                    .join("app.bin")
            )
            .expect("generation file"),
            b"payload-content"
        );
        assert!(layout.program_root.join(POINTER_FILE_NAME).is_file());
        assert!(
            layout
                .program_root
                .join(LAUNCHER_ENTRY_RELATIVE_PATH)
                .is_file()
        );
        assert_eq!(
            fs::read(layout.uninstaller_path()).expect("uninstaller copy"),
            b"setup-image"
        );
        assert_eq!(
            InstalledReleaseRecord::read(&layout.program_root),
            Some(InstalledReleaseRecord::version().expect("version"))
        );
        assert_eq!(
            store
                .value(crate::layout::UNINSTALL_SUB_KEY, "DisplayVersion")
                .as_deref(),
            Some(InstalledReleaseRecord::version().expect("version").as_str())
        );
        assert_eq!(
            store
                .value(
                    crate::layout::MARKER_SUB_KEY,
                    crate::layout::MARKER_PROGRAM_ROOT_VALUE_NAME
                )
                .as_deref(),
            Some(layout.program_root.to_string_lossy().as_ref())
        );
        assert!(desktop.join(SHORTCUT_FILE_NAME).is_file());
        assert!(start_menu.join(SHORTCUT_FILE_NAME).is_file());
    }

    #[test]
    fn install_removes_legacy_dotnet_shortcut_on_desktop_and_start_menu_and_tolerates_absence() {
        let temp = TempDir::new("flow-install-legacy-shortcut");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        let desktop = temp.path().join("Desktop");
        let start_menu = temp.path().join("StartMenuPrograms");
        fs::create_dir_all(&desktop).expect("desktop");
        fs::create_dir_all(&start_menu).expect("start menu");
        fs::write(desktop.join(LEGACY_SHORTCUT_FILE_NAME), b"legacy").expect("legacy desktop link");
        fs::write(start_menu.join(LEGACY_SHORTCUT_FILE_NAME), b"legacy")
            .expect("legacy start menu link");
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup-image").expect("fake exe");
        let payload = payload_for_flow("g1", b"payload-content");
        let mut lines = Vec::new();
        {
            let mut emit = |line: &str| lines.push(line.to_owned());
            install(
                &layout,
                &request(SetupOperation::Install, false),
                &store,
                &environment(Some(&desktop), Some(&start_menu), &fake_exe),
                || Ok(payload),
                &mut emit,
            )
            .expect("install upgrade");
        }
        assert!(lines.is_empty());
        for directory in [&desktop, &start_menu] {
            assert!(directory.join(SHORTCUT_FILE_NAME).is_file());
            assert!(!directory.join(LEGACY_SHORTCUT_FILE_NAME).exists());
        }

        {
            let mut emit = |line: &str| lines.push(line.to_owned());
            install(
                &layout,
                &request(SetupOperation::Install, false),
                &store,
                &environment(Some(&desktop), Some(&start_menu), &fake_exe),
                || Ok(payload_for_flow("g2", b"payload-content-2")),
                &mut emit,
            )
            .expect("install with absent legacy shortcut");
        }
        assert!(lines.is_empty());
        for directory in [&desktop, &start_menu] {
            assert!(directory.join(SHORTCUT_FILE_NAME).is_file());
            assert!(!directory.join(LEGACY_SHORTCUT_FILE_NAME).exists());
        }
    }

    #[test]
    fn uninstall_removes_legacy_dotnet_shortcut_on_desktop_and_start_menu() {
        let temp = TempDir::new("flow-uninstall-legacy-shortcut");
        let layout = make_small_install_layout(&temp);
        fs::create_dir_all(layout.program_root.join("uninstall")).expect("program root");
        fs::write(layout.program_root.join("app.exe"), b"app").expect("app");
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("registration");
        let desktop = temp.path().join("Desktop");
        let start_menu = temp.path().join("StartMenuPrograms");
        fs::create_dir_all(&desktop).expect("desktop");
        fs::create_dir_all(&start_menu).expect("start menu");
        for directory in [&desktop, &start_menu] {
            fs::write(directory.join(SHORTCUT_FILE_NAME), b"current").expect("canonical shortcut");
            fs::write(directory.join(LEGACY_SHORTCUT_FILE_NAME), b"legacy")
                .expect("legacy shortcut");
        }
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());

        uninstall(
            &layout,
            &request(SetupOperation::Uninstall, false),
            &store,
            &environment(Some(&desktop), Some(&start_menu), &fake_exe),
            &mut emit,
        )
        .expect("uninstall");
        assert_eq!(lines, vec![String::from("uninstall_strategy:synchronous")]);
        for directory in [&desktop, &start_menu] {
            assert!(!directory.join(SHORTCUT_FILE_NAME).exists());
            assert!(!directory.join(LEGACY_SHORTCUT_FILE_NAME).exists());
        }
    }

    #[test]
    fn install_collects_shortcut_failure_diagnostics_for_desktop_and_start_menu() {
        let temp = TempDir::new("flow-install-shortcuts-missing");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        install(
            &layout,
            &request(SetupOperation::Install, false),
            &store,
            &environment(
                Some(&temp.path().join("MissingDesktop")),
                Some(&temp.path().join("MissingStartMenu")),
                &fake_exe,
            ),
            || Ok(payload_for_flow("g1", b"data")),
            &mut emit,
        )
        .expect("install succeeds with shortcut warnings");
        assert_eq!(
            lines,
            vec![
                String::from(SHORTCUT_CREATION_FAILED_DIAGNOSTIC),
                String::from(START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC),
            ]
        );
        assert!(!temp.path().join("MissingDesktop").exists());
        assert!(!temp.path().join("MissingStartMenu").exists());
    }

    #[test]
    fn install_flow_honors_display_version_and_missing_desktop_is_not_fatal() {
        let temp = TempDir::new("flow-install-desktop");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut req = request(SetupOperation::Install, false);
        req.display_version = Some(String::from("9.8.7-rc.1"));
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        install(
            &layout,
            &req,
            &store,
            &environment(Some(&temp.path().join("MissingDesktop")), None, &fake_exe),
            || Ok(payload_for_flow("g1", b"data")),
            &mut emit,
        )
        .expect("install without desktop");
        assert_eq!(
            lines,
            vec![String::from(SHORTCUT_CREATION_FAILED_DIAGNOSTIC)]
        );
        assert_eq!(
            store
                .value(crate::layout::UNINSTALL_SUB_KEY, "DisplayVersion")
                .as_deref(),
            Some("9.8.7-rc.1")
        );
        assert!(!temp.path().join("MissingDesktop").exists());
    }

    #[test]
    fn install_refuses_update_active_before_any_write_or_payload_load() {
        let temp = TempDir::new("flow-install-active");
        let layout = layout_for(&temp);
        fs::create_dir_all(&layout.program_root).expect("root");
        fs::write(layout.update_active_marker_path(), b"active").expect("active marker");
        fs::write(layout.program_root.join("existing.txt"), b"unchanged").expect("existing");
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let loader_called = Cell::new(false);
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        let error = install(
            &layout,
            &request(SetupOperation::Install, false),
            &store,
            &environment(None, None, &fake_exe),
            || {
                loader_called.set(true);
                Ok(payload_for_flow("g1", b"data"))
            },
            &mut emit,
        )
        .expect_err("must refuse");
        assert_eq!(error.failure(), SetupFailure::ProductRunning);
        assert_eq!(
            error.detail(),
            Some(
                "Close GameBuddy (an update is in progress) and run Setup again. Nothing was changed."
            )
        );
        assert!(!loader_called.get());
        assert!(!store.has_key(crate::layout::MARKER_SUB_KEY));
        assert_eq!(
            fs::read(layout.program_root.join("existing.txt")).expect("existing"),
            b"unchanged"
        );
        assert!(!layout.uninstaller_path().exists());
        assert!(!layout.program_root.join(RELEASE_RECORD_FILE_NAME).exists());
    }

    #[test]
    fn install_reports_previous_removal_and_clears_stale_marker() {
        let temp = TempDir::new("flow-install-marker");
        let layout = layout_for(&temp);
        fs::create_dir_all(layout.removal_marker_path().parent().expect("parent"))
            .expect("marker dir");
        fs::write(layout.removal_marker_path(), b"pending\nC:\\old\n").expect("marker");
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        install(
            &layout,
            &request(SetupOperation::Install, false),
            &store,
            &environment(None, None, &fake_exe),
            || Ok(payload_for_flow("g1", b"data")),
            &mut emit,
        )
        .expect("install");
        assert_eq!(lines, vec![String::from("previous_removal:incomplete")]);
        assert_eq!(read_removal_marker(&layout), RemovalOutcome::None);
    }

    #[test]
    fn install_missing_payload_fails_before_marker_or_registry_writes() {
        let temp = TempDir::new("flow-install-nopayload");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        let error = install(
            &layout,
            &request(SetupOperation::Install, false),
            &store,
            &environment(None, None, &fake_exe),
            || {
                Err(crate::failure::SetupError::new(
                    SetupFailure::PayloadUnavailable,
                ))
            },
            &mut emit,
        )
        .expect_err("missing payload");
        assert_eq!(error.failure(), SetupFailure::PayloadUnavailable);
        assert!(!layout.removal_marker_path().exists());
        assert!(!layout.program_root.exists());
        assert!(!store.has_key(crate::layout::MARKER_SUB_KEY));
    }

    #[test]
    fn install_registration_failure_maps_to_registration_unavailable() {
        struct FailingStore;
        impl RegistrationStore for FailingStore {
            fn write(
                &self,
                _layout: &SetupLayout,
                _display_version: &str,
            ) -> Result<(), RegistrationError> {
                Err(RegistrationError)
            }
            fn remove(&self) -> Result<(), RegistrationError> {
                Err(RegistrationError)
            }
        }
        let temp = TempDir::new("flow-install-regfail");
        let layout = layout_for(&temp);
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        let error = install(
            &layout,
            &request(SetupOperation::Install, false),
            &FailingStore,
            &environment(None, None, &fake_exe),
            || Ok(payload_for_flow("g1", b"data")),
            &mut emit,
        )
        .expect_err("registration fails");
        assert_eq!(error.failure(), SetupFailure::RegistrationUnavailable);
        assert!(layout.program_root.join(RELEASE_RECORD_FILE_NAME).is_file());
    }

    #[test]
    fn install_uninstaller_skips_self_copy_and_rejects_missing_source() {
        let temp = TempDir::new("flow-uninstaller");
        let layout = layout_for(&temp);
        let target = layout.uninstaller_path();
        fs::create_dir_all(target.parent().expect("parent")).expect("uninstall dir");
        fs::write(&target, b"self-image").expect("target exe");
        install_uninstaller(&layout, &target).expect("self copy skipped");
        assert_eq!(fs::read(&target).expect("target"), b"self-image");
        assert_eq!(
            install_uninstaller(&layout, &temp.path().join("missing.exe"))
                .unwrap_err()
                .failure(),
            SetupFailure::UninstallUnavailable
        );
    }

    #[test]
    fn synchronous_uninstall_preserves_data_and_removes_disposable_roots_and_registration() {
        let temp = TempDir::new("flow-uninstall-sync");
        let layout = make_small_install_layout(&temp);
        fs::create_dir_all(layout.program_root.join("generations").join("g1"))
            .expect("program root");
        fs::write(layout.program_root.join("app.exe"), b"app").expect("app");
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("registration");
        let desktop = temp.path().join("Desktop");
        let start_menu = temp.path().join("StartMenuPrograms");
        fs::create_dir_all(&desktop).expect("desktop");
        fs::create_dir_all(&start_menu).expect("start menu");
        fs::write(desktop.join(SHORTCUT_FILE_NAME), b"link").expect("shortcut");
        fs::write(start_menu.join(SHORTCUT_FILE_NAME), b"link").expect("start menu shortcut");
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        uninstall(
            &layout,
            &request(SetupOperation::Uninstall, false),
            &store,
            &environment(Some(&desktop), Some(&start_menu), &fake_exe),
            &mut emit,
        )
        .expect("uninstall");
        assert_eq!(lines, vec![String::from("uninstall_strategy:synchronous")]);
        assert!(!layout.program_root.exists());
        assert!(!layout.operational_root.exists());
        assert!(!layout.presentation_root.exists());
        assert!(
            layout
                .data_root
                .join("memory")
                .join("durable.txt")
                .is_file()
        );
        assert!(!desktop.join(SHORTCUT_FILE_NAME).exists());
        assert!(!start_menu.join(SHORTCUT_FILE_NAME).exists());
        assert!(!store.has_key(crate::layout::MARKER_SUB_KEY));
        assert!(!store.has_key(crate::layout::UNINSTALL_SUB_KEY));
        assert!(layout.branch_diagnostics_path().is_file());
    }

    #[test]
    fn synchronous_uninstall_with_purge_removes_data_and_marker() {
        let temp = TempDir::new("flow-uninstall-purge");
        let layout = make_small_install_layout(&temp);
        fs::create_dir_all(layout.program_root.join("uninstall")).expect("program root");
        fs::write(
            layout.program_root.join("uninstall").join("setup.exe"),
            b"app",
        )
        .expect("app");
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("registration");
        fs::write(layout.removal_marker_path(), b"removed\n").expect("marker");
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        uninstall(
            &layout,
            &request(SetupOperation::Uninstall, true),
            &store,
            &environment(None, None, &fake_exe),
            &mut emit,
        )
        .expect("uninstall purge");
        assert_eq!(lines, vec![String::from("uninstall_strategy:synchronous")]);
        assert!(!layout.program_root.exists());
        assert!(!layout.operational_root.exists());
        assert!(!layout.presentation_root.exists());
        assert!(!layout.data_root.exists());
        assert!(!layout.removal_marker_path().exists());
        assert!(layout.branch_diagnostics_path().is_file());
    }

    #[test]
    fn purge_removes_ebwebview_under_purged_root_but_regular_uninstall_preserves_it() {
        fn seed(temp: &TempDir, tag: &str) -> (SetupLayout, PathBuf) {
            let layout = make_small_install_layout(temp);
            fs::create_dir_all(layout.program_root.join("uninstall")).expect("program root");
            fs::write(layout.program_root.join("app.exe"), b"app").expect("app");
            let ebwebview = layout.data_root.join("EBWebView");
            fs::create_dir_all(ebwebview.join("Default").join("Cache"))
                .expect("ebwebview cache dir");
            fs::write(
                ebwebview.join("Default").join("Cache").join("data.bin"),
                b"cache",
            )
            .expect("ebwebview cache file");
            let fake_exe = temp.path().join(format!("setup-{tag}.exe"));
            fs::write(&fake_exe, b"setup").expect("fake exe");
            (layout, fake_exe)
        }

        let keep_temp = TempDir::new("flow-uninstall-ebwebview-keep");
        let (keep_layout, keep_exe) = seed(&keep_temp, "keep");
        let keep_store = InMemoryRegistrationStore::new();
        let mut keep_lines = Vec::new();
        let mut keep_emit = |line: &str| keep_lines.push(line.to_owned());
        uninstall(
            &keep_layout,
            &request(SetupOperation::Uninstall, false),
            &keep_store,
            &environment(None, None, &keep_exe),
            &mut keep_emit,
        )
        .expect("regular uninstall");
        assert!(!keep_layout.program_root.exists());
        assert!(keep_layout.data_root.join("EBWebView").is_dir());
        assert!(
            keep_layout
                .data_root
                .join("EBWebView")
                .join("Default")
                .join("Cache")
                .join("data.bin")
                .is_file()
        );

        let purge_temp = TempDir::new("flow-uninstall-ebwebview-purge");
        let (purge_layout, purge_exe) = seed(&purge_temp, "purge");
        let purge_store = InMemoryRegistrationStore::new();
        let mut purge_lines = Vec::new();
        let mut purge_emit = |line: &str| purge_lines.push(line.to_owned());
        uninstall(
            &purge_layout,
            &request(SetupOperation::Uninstall, true),
            &purge_store,
            &environment(None, None, &purge_exe),
            &mut purge_emit,
        )
        .expect("purge uninstall");
        assert!(!purge_layout.program_root.exists());
        assert!(!purge_layout.data_root.exists());
        assert!(!purge_layout.data_root.join("EBWebView").exists());
    }

    #[test]
    fn synchronous_uninstall_deletes_reparse_root_link_without_following_target() {
        let temp = TempDir::new("flow-uninstall-reparse");
        let layout = layout_for(&temp);
        let target = temp.path().join("OutsideTarget");
        fs::create_dir_all(&target).expect("target");
        fs::write(target.join("keep.txt"), b"keep").expect("keep");
        fs::create_dir_all(layout.program_root.parent().expect("parent")).expect("programs");
        create_junction(&layout.program_root, &target).expect("junction");
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        uninstall(
            &layout,
            &request(SetupOperation::Uninstall, false),
            &store,
            &environment(None, None, &fake_exe),
            &mut emit,
        )
        .expect("uninstall reparse");
        assert!(!layout.program_root.exists());
        assert_eq!(fs::read(target.join("keep.txt")).expect("keep"), b"keep");
    }

    #[test]
    fn synchronous_uninstall_with_missing_program_root_leaves_disposable_roots_like_csharp() {
        let temp = TempDir::new("flow-uninstall-missing-root");
        let layout = make_small_install_layout(&temp);
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        uninstall(
            &layout,
            &request(SetupOperation::Uninstall, true),
            &store,
            &environment(None, None, &fake_exe),
            &mut emit,
        )
        .expect("uninstall");
        assert!(layout.operational_root.is_dir());
        assert!(layout.presentation_root.is_dir());
        assert!(layout.data_root.is_dir());
    }

    #[test]
    fn uninstall_refuses_update_active_before_changes() {
        let temp = TempDir::new("flow-uninstall-active");
        let layout = make_small_install_layout(&temp);
        fs::create_dir_all(&layout.program_root).expect("root");
        fs::write(layout.update_active_marker_path(), b"active").expect("active");
        let store = InMemoryRegistrationStore::new();
        let fake_exe = temp.path().join("setup.exe");
        fs::write(&fake_exe, b"setup").expect("fake exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        let error = uninstall(
            &layout,
            &request(SetupOperation::Uninstall, true),
            &store,
            &environment(None, None, &fake_exe),
            &mut emit,
        )
        .expect_err("refuse");
        assert_eq!(error.failure(), SetupFailure::ProductRunning);
        assert!(layout.program_root.is_dir());
        assert!(layout.data_root.is_dir());
        assert!(lines.is_empty());
    }

    #[test]
    fn scheduled_uninstall_prepares_marker_plan_and_relocated_helper() {
        let temp = TempDir::new("flow-uninstall-scheduled");
        let layout = make_small_install_layout(&temp);
        fs::create_dir_all(layout.program_root.join("generations").join("g1")).expect("root");
        fs::write(layout.program_root.join("app.exe"), b"app").expect("app");
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("registration");
        let running_exe = layout
            .program_root
            .join("uninstall")
            .join("GameBuddy.Setup.exe");
        fs::create_dir_all(running_exe.parent().expect("uninstall dir")).expect("dirs");
        fs::write(&running_exe, b"helper-image").expect("running exe");
        let mut lines = Vec::new();
        let mut emit = |line: &str| lines.push(line.to_owned());
        let mut captured: Option<super::ScheduledRemoval> = None;
        uninstall_with(
            &layout,
            &request(SetupOperation::Uninstall, false),
            &store,
            &environment(None, None, &running_exe),
            &mut emit,
            |scheduled| {
                captured = Some(scheduled.clone());
                Ok(())
            },
        )
        .expect("scheduled uninstall");
        assert_eq!(lines, vec![String::from("uninstall_strategy:scheduled")]);
        let scheduled = captured.expect("scheduled capture");
        assert_eq!(read_removal_marker(&layout), RemovalOutcome::Pending);
        assert!(scheduled.marker_path.is_file());
        assert!(scheduled.plan_path.is_file());
        assert!(scheduled.helper_path.is_file());
        assert_eq!(
            fs::read(&scheduled.helper_path).expect("helper image"),
            b"helper-image"
        );
        let plan =
            parse_cleanup_plan(&fs::read_to_string(&scheduled.plan_path).expect("plan text"))
                .expect("plan parses");
        assert_eq!(plan.parent_pid, std::process::id());
        assert_eq!(plan.marker, scheduled.marker_path);
        assert_eq!(
            plan.roots,
            vec![
                layout.program_root.clone(),
                layout.operational_root.clone(),
                layout.presentation_root.clone(),
            ]
        );
        assert!(layout.program_root.is_dir());
        assert!(!store.has_key(crate::layout::MARKER_SUB_KEY));
        let _ = fs::remove_file(&scheduled.helper_path);
        let _ = fs::remove_file(&scheduled.plan_path);
    }

    #[test]
    fn cleanup_plan_build_parse_and_execute_removes_roots_and_writes_removed_marker() {
        let temp = TempDir::new("flow-cleanup-plan");
        let layout = make_small_install_layout(&temp);
        fs::create_dir_all(layout.program_root.join("generations").join("g1")).expect("root");
        fs::write(layout.program_root.join("app.exe"), b"app").expect("app");
        let roots = disposable_root_arguments(&layout, &request(SetupOperation::Uninstall, false));
        let marker = layout.removal_marker_path();
        fs::create_dir_all(marker.parent().expect("parent")).expect("marker dir");
        let plan_text = build_cleanup_plan(0, &marker, &roots);
        let plan = parse_cleanup_plan(&plan_text).expect("parse");
        assert_eq!(
            plan,
            CleanupPlan {
                parent_pid: 0,
                marker: marker.clone(),
                roots: roots.clone(),
            }
        );
        write_removal_marker(&marker, RemovalOutcome::Pending, &roots).expect("pending marker");
        execute_cleanup_plan(&plan).expect("execute cleanup");
        assert!(!layout.program_root.exists());
        assert!(!layout.operational_root.exists());
        assert!(!layout.presentation_root.exists());
        assert!(
            layout
                .data_root
                .join("memory")
                .join("durable.txt")
                .is_file()
        );
        assert_eq!(read_removal_marker(&layout), RemovalOutcome::Completed);
        let marker_text = fs::read_to_string(&marker).expect("marker text");
        assert!(marker_text.starts_with("removed\n"));
    }

    #[test]
    fn cleanup_plan_parse_rejects_malformed_plans() {
        for bad in [
            "",
            "parent_pid=0\nmarker=C:\\m\n",
            "marker=C:\\m\nroot=C:\\r\n",
            "parent_pid=x\nmarker=C:\\m\nroot=C:\\r\n",
            "parent_pid=0\nparent_pid=1\nmarker=C:\\m\nroot=C:\\r\n",
            "parent_pid=0\nmarker=C:\\m\nroot=\n",
            "parent_pid=0\nmarker=C:\\m\nunknown=1\nroot=C:\\r\n",
            "parent_pid=0\nmarker=\nroot=C:\\r\n",
        ] {
            assert_eq!(parse_cleanup_plan(bad), None, "plan {:?}", bad);
        }
        assert_eq!(removal_token(RemovalOutcome::None), None);
        assert_eq!(removal_token(RemovalOutcome::Pending), Some("pending"));
        assert_eq!(removal_token(RemovalOutcome::Completed), Some("removed"));
        assert_eq!(
            removal_token(RemovalOutcome::Incomplete),
            Some("incomplete")
        );
    }

    #[test]
    fn removal_marker_outcomes_and_incomplete_detection() {
        let temp = TempDir::new("flow-marker-outcomes");
        let layout = layout_for(&temp);
        assert_eq!(read_removal_marker(&layout), RemovalOutcome::None);
        assert!(!previous_removal_incomplete(&layout));

        let marker = layout.removal_marker_path();
        fs::create_dir_all(marker.parent().expect("parent")).expect("marker dir");
        for (text, expected) in [
            ("removed\npaths\n", RemovalOutcome::Completed),
            ("pending\npaths\n", RemovalOutcome::Pending),
            ("incomplete\npaths\n", RemovalOutcome::Incomplete),
            ("unknown\n", RemovalOutcome::Incomplete),
            ("", RemovalOutcome::Incomplete),
        ] {
            fs::write(&marker, text).expect("marker write");
            assert_eq!(read_removal_marker(&layout), expected, "text {:?}", text);
        }
        fs::write(&marker, "removed\n").expect("removed marker");
        assert!(!previous_removal_incomplete(&layout));
        fs::create_dir_all(&layout.program_root).expect("program root");
        assert!(previous_removal_incomplete(&layout));
        clear_removal_marker(&layout);
        assert_eq!(read_removal_marker(&layout), RemovalOutcome::None);
        write_removal_marker(&marker, RemovalOutcome::Pending, &[PathBuf::from(r"C:\a")])
            .expect("write pending");
        assert_eq!(read_removal_marker(&layout), RemovalOutcome::Pending);
        write_removal_marker(&marker, RemovalOutcome::None, &[]).expect_err("none token invalid");
    }

    #[test]
    fn prepare_scheduled_removal_failure_when_helper_source_missing_marks_incomplete() {
        let temp = TempDir::new("flow-prepare-fail");
        let layout = make_small_install_layout(&temp);
        let roots = vec![layout.program_root.clone()];
        let missing_exe = temp.path().join("missing-helper.exe");
        assert_eq!(
            prepare_scheduled_removal(&layout, &roots, 1234, &missing_exe)
                .unwrap_err()
                .failure(),
            SetupFailure::UninstallUnavailable
        );
        assert_eq!(read_removal_marker(&layout), RemovalOutcome::Incomplete);
    }

    #[test]
    fn is_path_inside_helper_smoke_on_temp_layout() {
        let temp = TempDir::new("flow-path");
        let layout = layout_for(&temp);
        assert!(crate::layout::is_path_inside(
            &layout.program_root,
            &layout.program_root.join("uninstall").join("x.exe")
        ));
        assert!(!crate::layout::is_path_inside(
            &layout.program_root,
            Path::new(r"C:\Windows\System32\ping.exe")
        ));
    }
}

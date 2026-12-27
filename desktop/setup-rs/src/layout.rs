use crate::failure::{SetupError, SetupFailure, SetupResult};
use crate::win;
use std::ffi::{OsString, c_void};
use std::fs;
use std::os::windows::ffi::OsStringExt;
use std::path::{Component, Path, PathBuf};
use std::ptr;

pub const MARKER_SUB_KEY: &str = r"Software\GameBuddy\Registration\v1";
pub const MARKER_SCHEMA_VALUE_NAME: &str = "schema";
pub const MARKER_PROGRAM_ROOT_VALUE_NAME: &str = "programRoot";
pub const REGISTRATION_SCHEMA_VERSION: &str = "gamebuddy-windows-root-registration/v1";
pub const UNINSTALL_SUB_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy";
pub const PRODUCT_DISPLAY_NAME: &str = "GameBuddy";
pub const PRODUCT_PUBLISHER: &str = "GameBuddy";
pub const UNINSTALLER_RELATIVE_PATH: &str = r"uninstall\GameBuddy.Setup.exe";
pub const POINTER_FILE_NAME: &str = "current.json";
pub const POINTER_SCHEMA: &str = "gamebuddy-host-production-current/v2";
pub const GENERATIONS_DIRECTORY_NAME: &str = "generations";
pub const LAUNCHER_ENTRY_RELATIVE_PATH: &str = "GameBuddy.Desktop.exe";
pub const ROLLBACK_POINTER_FILE_NAME: &str = "rollback.json";
pub const RELEASE_RECORD_FILE_NAME: &str = "release.json";
pub const RELEASE_RECORD_SCHEMA: &str = "gamebuddy-release-record/v1";
pub const UPDATE_ACTIVE_MARKER_FILE_NAME: &str = ".update-active";
pub const REMOVAL_MARKER_RELATIVE_PATH: &str = r"GameBuddy\uninstall-removal-complete.txt";
pub const BRANCH_DIAGNOSTICS_RELATIVE_PATH: &str = r"GameBuddy\uninstall-branch.txt";
pub const START_MENU_PROGRAMS_RELATIVE_PATH: &str = r"Microsoft\Windows\Start Menu\Programs";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupLayout {
    pub local_application_data: PathBuf,
    pub program_root: PathBuf,
    pub data_root: PathBuf,
    pub operational_root: PathBuf,
    pub presentation_root: PathBuf,
}

impl SetupLayout {
    pub fn resolve(local_application_data_override: Option<&Path>) -> SetupResult<Self> {
        let local = match local_application_data_override {
            Some(path) if !path.as_os_str().to_string_lossy().trim().is_empty() => {
                path.to_path_buf()
            }
            _ => current_user_local_application_data().ok_or_else(program_root_unavailable)?,
        };
        let normalized = normalize_absolute(&local).ok_or_else(program_root_unavailable)?;
        Ok(Self {
            program_root: normalized.join("Programs").join("GameBuddy"),
            data_root: normalized.join("GameBuddy").join("data"),
            operational_root: normalized.join("GameBuddy").join("operational"),
            presentation_root: normalized.join("GameBuddy").join("presentation"),
            local_application_data: normalized,
        })
    }

    pub fn uninstaller_path(&self) -> PathBuf {
        self.program_root.join(UNINSTALLER_RELATIVE_PATH)
    }

    pub fn removal_marker_path(&self) -> PathBuf {
        self.local_application_data
            .join(REMOVAL_MARKER_RELATIVE_PATH)
    }

    pub fn branch_diagnostics_path(&self) -> PathBuf {
        self.local_application_data
            .join(BRANCH_DIAGNOSTICS_RELATIVE_PATH)
    }

    pub fn update_active_marker_path(&self) -> PathBuf {
        self.program_root.join(UPDATE_ACTIVE_MARKER_FILE_NAME)
    }

    pub fn ensure_ordinary_ancestors(&self, target: &Path) -> SetupResult<()> {
        if target
            .components()
            .any(|component| matches!(component, Component::ParentDir))
        {
            return Err(program_root_unavailable());
        }
        let normalized_target = normalize_absolute(target).ok_or_else(program_root_unavailable)?;
        let relative = normalized_target
            .strip_prefix(&self.local_application_data)
            .map_err(|_| program_root_unavailable())?;
        for component in relative.components() {
            if !matches!(component, Component::Normal(_) | Component::CurDir) {
                return Err(program_root_unavailable());
            }
        }

        fs::create_dir_all(&self.local_application_data).map_err(|_| program_root_unavailable())?;
        let mut current = self.local_application_data.clone();
        for component in relative.components() {
            let Component::Normal(segment) = component else {
                continue;
            };
            current.push(segment);
            match fs::symlink_metadata(&current) {
                Ok(metadata) => {
                    if is_reparse_metadata(&metadata) || !metadata.is_dir() {
                        return Err(program_root_unavailable());
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(program_root_unavailable()),
            }
        }
        Ok(())
    }

    pub fn write_branch_diagnostics(&self) {
        let directory = self.local_application_data.join("GameBuddy");
        if fs::create_dir_all(&directory).is_err() {
            return;
        }
        let process_path = std::env::current_exe()
            .ok()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default();
        let base_directory = Path::new(&process_path)
            .parent()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default();
        let running_from = is_running_from(&self.program_root);
        let content = format!(
            "processPath={}\nbaseDirectory={}\nprogramRoot={}\nrunningFromProgramRoot={}\n",
            process_path,
            base_directory,
            self.program_root.display(),
            if running_from { "true" } else { "false" }
        );
        let _ = fs::write(self.branch_diagnostics_path(), content);
    }
}

pub fn program_root_unavailable() -> SetupError {
    SetupError::new(SetupFailure::ProgramRootUnavailable)
}

pub fn normalize_absolute(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let absolute = std::path::absolute(path).ok()?;
    Some(absolute.components().collect())
}

pub fn is_reparse_metadata(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & win::FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub fn is_reparse_path(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|metadata| is_reparse_metadata(&metadata))
        .unwrap_or(false)
}

pub fn is_directory_like(metadata: &fs::Metadata) -> bool {
    if metadata.is_dir() {
        return true;
    }
    if !is_reparse_metadata(metadata) {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & win::FILE_ATTRIBUTE_DIRECTORY != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn path_key_components(path: &Path) -> Option<Vec<String>> {
    let normalized = normalize_absolute(path)?;
    Some(
        normalized
            .components()
            .map(|component| component.as_os_str().to_string_lossy().to_lowercase())
            .collect(),
    )
}

pub fn is_path_inside(program_root: &Path, candidate: &Path) -> bool {
    let Some(root_components) = path_key_components(program_root) else {
        return false;
    };
    let Some(candidate_components) = path_key_components(candidate) else {
        return false;
    };
    candidate_components.len() >= root_components.len()
        && candidate_components[..root_components.len()] == root_components[..]
}

pub fn is_running_from(directory: &Path) -> bool {
    match std::env::current_exe() {
        Ok(image) => is_running_from_image(directory, &image),
        Err(_) => false,
    }
}

pub fn is_running_from_image(directory: &Path, image: &Path) -> bool {
    let Some(image_directory) = image.parent() else {
        return false;
    };
    is_path_inside(directory, image_directory)
}

pub fn known_folder_path(folder_id: &win::Guid) -> Option<PathBuf> {
    struct CoTaskMemGuard(*mut u16);
    impl Drop for CoTaskMemGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is an allocation returned by SHGetKnownFolderPath.
                unsafe {
                    win::co_task_mem_free(self.0 as *mut c_void);
                }
            }
        }
    }

    let mut raw: *mut u16 = ptr::null_mut();
    // SAFETY: `folder_id` is a valid static GUID and `raw` is a writable output pointer
    // initialized to null; a null token selects the current user.
    let result = unsafe { win::sh_get_known_folder_path(folder_id, 0, 0, &mut raw) };
    let _guard = CoTaskMemGuard(raw);
    if result < 0 || raw.is_null() {
        return None;
    }
    let mut length = 0usize;
    // SAFETY: `raw` points to a null-terminated UTF-16 allocation returned by SHGetKnownFolderPath.
    unsafe {
        while *raw.add(length) != 0 {
            length += 1;
        }
    }
    // SAFETY: `raw` points to the same allocation with `length` initialized UTF-16 units before
    // the terminating null, and the slice is consumed before `_guard` frees the allocation.
    let units = unsafe { std::slice::from_raw_parts(raw, length) };
    Some(PathBuf::from(OsString::from_wide(units)))
}

pub fn current_user_local_application_data() -> Option<PathBuf> {
    known_folder_path(&win::FOLDERID_LOCAL_APP_DATA)
}

pub fn current_user_desktop_directory() -> Option<PathBuf> {
    known_folder_path(&win::FOLDERID_DESKTOP)
}

pub fn start_menu_programs_directory(roaming_application_data: &Path) -> PathBuf {
    roaming_application_data.join(START_MENU_PROGRAMS_RELATIVE_PATH)
}

pub fn start_menu_shortcut_path(roaming_application_data: &Path) -> PathBuf {
    start_menu_programs_directory(roaming_application_data)
        .join(crate::shortcut::SHORTCUT_FILE_NAME)
}

pub fn current_user_start_menu_programs_directory() -> Option<PathBuf> {
    known_folder_path(&win::FOLDERID_ROAMING_APP_DATA)
        .map(|roaming| start_menu_programs_directory(&roaming))
}

struct TokenHandle(win::Handle);

impl Drop for TokenHandle {
    fn drop(&mut self) {
        if self.0 != 0 {
            // SAFETY: `self.0` is a non-zero token handle owned solely by this `TokenHandle`.
            unsafe {
                win::close_handle(self.0);
            }
        }
    }
}

pub fn ensure_current_user_owner(directory: &Path) -> bool {
    if !directory.is_dir() {
        return false;
    }
    let mut token_raw: win::Handle = 0;
    // SAFETY: GetCurrentProcess returns a valid pseudo handle and `token_raw` is a writable output
    // slot initialized to zero; OpenProcessToken failure is checked below.
    if unsafe {
        win::open_process_token(win::get_current_process(), win::TOKEN_QUERY, &mut token_raw)
    } == 0
        || token_raw == 0
    {
        return false;
    }
    let _token = TokenHandle(token_raw);
    let mut required: u32 = 0;
    // SAFETY: `token_raw` is a valid token handle opened with TOKEN_QUERY; passing a null buffer
    // and zero length queries the required TOKEN_USER size into `required`.
    unsafe {
        win::get_token_information(
            token_raw,
            win::TOKEN_USER_CLASS,
            ptr::null_mut(),
            0,
            &mut required,
        );
    }
    if required == 0 {
        return false;
    }
    let Ok(required_size) = usize::try_from(required) else {
        return false;
    };
    let words = required_size.div_ceil(std::mem::size_of::<usize>());
    let mut buffer = vec![0usize; words];
    let buffer_bytes = words * std::mem::size_of::<usize>();
    let Ok(buffer_bytes) = u32::try_from(buffer_bytes) else {
        return false;
    };
    let mut actual: u32 = 0;
    // SAFETY: `token_raw` is a valid token handle, `buffer` is allocated with at least
    // `required_size` bytes, and `buffer_bytes` is the exact allocated byte length.
    if unsafe {
        win::get_token_information(
            token_raw,
            win::TOKEN_USER_CLASS,
            buffer.as_mut_ptr() as *mut c_void,
            buffer_bytes,
            &mut actual,
        )
    } == 0
        || actual != required
    {
        return false;
    }
    // SAFETY: `buffer` starts with a properly aligned TOKEN_USER written by
    // GetTokenInformation, and the borrow is used only within this function.
    let token_user = unsafe { &*(buffer.as_ptr() as *const win::TokenUser) };
    if token_user.user_sid.is_null() {
        return false;
    }
    let mut wide = win::wide(directory.as_os_str());
    // SAFETY: `wide` is a mutable null-terminated path buffer, the SID points into the live
    // `buffer`, and all optional security descriptors are intentionally null.
    let result = unsafe {
        win::set_named_security_info_w(
            wide.as_mut_ptr(),
            win::SE_FILE_OBJECT,
            win::OWNER_SECURITY_INFORMATION,
            token_user.user_sid,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    result == 0
}

#[cfg(test)]
mod tests {
    use super::{
        BRANCH_DIAGNOSTICS_RELATIVE_PATH, GENERATIONS_DIRECTORY_NAME, LAUNCHER_ENTRY_RELATIVE_PATH,
        MARKER_PROGRAM_ROOT_VALUE_NAME, MARKER_SCHEMA_VALUE_NAME, MARKER_SUB_KEY,
        POINTER_FILE_NAME, POINTER_SCHEMA, PRODUCT_DISPLAY_NAME, PRODUCT_PUBLISHER,
        REGISTRATION_SCHEMA_VERSION, REMOVAL_MARKER_RELATIVE_PATH, ROLLBACK_POINTER_FILE_NAME,
        SetupLayout, UNINSTALL_SUB_KEY, UNINSTALLER_RELATIVE_PATH, current_user_desktop_directory,
        current_user_local_application_data, current_user_start_menu_programs_directory,
        ensure_current_user_owner, is_path_inside, is_reparse_path, is_running_from,
        is_running_from_image, normalize_absolute,
    };
    use crate::failure::{SetupError, SetupFailure};
    use crate::win::test_support::{TempDir, create_junction};
    use std::fs;

    fn layout_for(root: &std::path::Path) -> SetupLayout {
        SetupLayout::resolve(Some(root)).expect("layout")
    }

    #[test]
    fn constants_match_csharp_layout_contract() {
        assert_eq!(MARKER_SUB_KEY, r"Software\GameBuddy\Registration\v1");
        assert_eq!(MARKER_SCHEMA_VALUE_NAME, "schema");
        assert_eq!(MARKER_PROGRAM_ROOT_VALUE_NAME, "programRoot");
        assert_eq!(
            REGISTRATION_SCHEMA_VERSION,
            "gamebuddy-windows-root-registration/v1"
        );
        assert_eq!(
            UNINSTALL_SUB_KEY,
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy"
        );
        assert_eq!(PRODUCT_DISPLAY_NAME, "GameBuddy");
        assert_eq!(PRODUCT_PUBLISHER, "GameBuddy");
        assert_eq!(UNINSTALLER_RELATIVE_PATH, r"uninstall\GameBuddy.Setup.exe");
        assert_eq!(POINTER_FILE_NAME, "current.json");
        assert_eq!(POINTER_SCHEMA, "gamebuddy-host-production-current/v2");
        assert_eq!(GENERATIONS_DIRECTORY_NAME, "generations");
        assert_eq!(LAUNCHER_ENTRY_RELATIVE_PATH, "GameBuddy.Desktop.exe");
        assert_eq!(ROLLBACK_POINTER_FILE_NAME, "rollback.json");
        assert_eq!(
            REMOVAL_MARKER_RELATIVE_PATH,
            r"GameBuddy\uninstall-removal-complete.txt"
        );
        assert_eq!(
            BRANCH_DIAGNOSTICS_RELATIVE_PATH,
            r"GameBuddy\uninstall-branch.txt"
        );
    }

    #[test]
    fn resolves_derived_roots_under_absolute_local_app_data() {
        let temp = TempDir::new("layout-resolve");
        let local = temp.path().join("Local App");
        let layout = layout_for(&local);
        assert_eq!(layout.local_application_data, local);
        assert_eq!(
            layout.program_root,
            local.join("Programs").join("GameBuddy")
        );
        assert_eq!(layout.data_root, local.join("GameBuddy").join("data"));
        assert_eq!(
            layout.operational_root,
            local.join("GameBuddy").join("operational")
        );
        assert_eq!(
            layout.presentation_root,
            local.join("GameBuddy").join("presentation")
        );
        assert_eq!(
            layout.uninstaller_path(),
            layout
                .program_root
                .join("uninstall")
                .join("GameBuddy.Setup.exe")
        );
        assert_eq!(
            layout.removal_marker_path(),
            local
                .join("GameBuddy")
                .join("uninstall-removal-complete.txt")
        );
        assert_eq!(
            layout.update_active_marker_path(),
            layout.program_root.join(".update-active")
        );
    }

    #[test]
    fn trims_trailing_separator_and_rejects_relative_override() {
        let temp = TempDir::new("layout-trim");
        let local = temp.path().join("Local");
        let with_separator = format!("{}\\", local.display());
        let layout = SetupLayout::resolve(Some(std::path::Path::new(&with_separator)))
            .expect("trailing separator layout");
        assert_eq!(layout.local_application_data, local);

        let relative = std::path::Path::new(r"relative\LocalAppData");
        assert_eq!(
            SetupLayout::resolve(Some(relative)).unwrap_err().failure(),
            SetupFailure::ProgramRootUnavailable
        );
        assert_eq!(
            SetupLayout::resolve(Some(std::path::Path::new("C:relative")))
                .unwrap_err()
                .failure(),
            SetupFailure::ProgramRootUnavailable
        );
    }

    #[test]
    fn default_resolution_reads_known_folders_without_writing() {
        let local = current_user_local_application_data().expect("LocalAppData known folder");
        assert!(local.is_absolute());
        let layout = SetupLayout::resolve(None).expect("default layout");
        assert!(layout.program_root.ends_with(r"Programs\GameBuddy"));
        let _desktop = current_user_desktop_directory().expect("Desktop known folder");
        let start_menu =
            current_user_start_menu_programs_directory().expect("Start Menu Programs known folder");
        assert!(start_menu.ends_with(r"Microsoft\Windows\Start Menu\Programs"));
    }

    #[test]
    fn start_menu_shortcut_path_stays_under_roaming_app_data_programs() {
        use super::{start_menu_programs_directory, start_menu_shortcut_path};
        let temp = TempDir::new("layout-start-menu");
        let roaming = temp.path().join("Roaming");
        let programs = start_menu_programs_directory(&roaming);
        assert_eq!(
            programs,
            roaming
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
        );
        assert_eq!(
            start_menu_shortcut_path(&roaming),
            programs.join("GameBuddy.lnk")
        );
        assert_eq!(
            super::START_MENU_PROGRAMS_RELATIVE_PATH,
            r"Microsoft\Windows\Start Menu\Programs"
        );
    }

    #[test]
    fn ensure_ordinary_ancestors_creates_local_root_and_accepts_descendants() {
        let temp = TempDir::new("layout-ancestors");
        let local = temp.path().join("Local");
        let layout = layout_for(&local);
        layout
            .ensure_ordinary_ancestors(&layout.program_root)
            .expect("ordinary target");
        assert!(local.is_dir());

        let nested = local.join("Programs").join("Other").join("Leaf");
        layout
            .ensure_ordinary_ancestors(&nested)
            .expect("nested target");
    }

    #[test]
    fn ensure_ordinary_ancestors_rejects_outside_and_parent_traversal() {
        let temp = TempDir::new("layout-outside");
        let local = temp.path().join("Local");
        let outside = temp.path().join("Outside").join("GameBuddy");
        let layout = layout_for(&local);
        assert_eq!(
            layout
                .ensure_ordinary_ancestors(&outside)
                .unwrap_err()
                .failure(),
            SetupFailure::ProgramRootUnavailable
        );

        let traversal = local.join("Programs").join("..").join("Outside");
        assert_eq!(
            layout
                .ensure_ordinary_ancestors(&traversal)
                .unwrap_err()
                .failure(),
            SetupFailure::ProgramRootUnavailable
        );
        let parent_component = local.join("..").join("Outside");
        assert_eq!(
            layout
                .ensure_ordinary_ancestors(&parent_component)
                .unwrap_err()
                .failure(),
            SetupFailure::ProgramRootUnavailable
        );
    }

    #[test]
    fn ensure_ordinary_ancestors_rejects_reparse_point_and_file_ancestor() {
        let temp = TempDir::new("layout-reparse");
        let local = temp.path().join("Local");
        let target = temp.path().join("Target");
        fs::create_dir_all(&target).expect("target dir");
        fs::create_dir_all(local.join("Programs")).expect("programs dir");
        let link = local.join("Programs").join("GameBuddy");
        create_junction(&link, &target).expect("junction");
        assert!(is_reparse_path(&link));
        let layout = layout_for(&local);
        assert_eq!(
            layout
                .ensure_ordinary_ancestors(&layout.program_root)
                .unwrap_err()
                .failure(),
            SetupFailure::ProgramRootUnavailable
        );

        let file_local = temp.path().join("FileLocal");
        fs::create_dir_all(file_local.join("Programs")).expect("file local");
        fs::write(file_local.join("Programs").join("GameBuddy"), b"file").expect("file");
        let file_layout = layout_for(&file_local);
        assert_eq!(
            file_layout
                .ensure_ordinary_ancestors(&file_layout.program_root)
                .unwrap_err()
                .failure(),
            SetupFailure::ProgramRootUnavailable
        );
    }

    #[test]
    fn running_from_image_uses_image_folder_and_is_case_insensitive() {
        let temp = TempDir::new("layout-running");
        let program_root = temp.path().join("GameBuddy");
        let uninstall_dir = program_root.join("uninstall");
        let image = uninstall_dir.join("GameBuddy.Setup.exe");
        assert!(is_running_from_image(&program_root, &image));
        let upper = std::path::PathBuf::from(format!(
            "{}\\UNINSTALL\\GameBuddy.Setup.exe",
            program_root.display()
        ));
        assert!(is_running_from_image(&program_root, &upper));
        let equal_dir = program_root.join("Other.exe");
        assert!(is_running_from_image(&program_root, &equal_dir));
        let sibling = temp.path().join("GameBuddy2").join("x.exe");
        assert!(!is_running_from_image(&program_root, &sibling));
        let unrelated = temp.path().join("Elsewhere").join("x.exe");
        assert!(!is_running_from_image(&program_root, &unrelated));
        assert!(!is_running_from_image(
            &program_root,
            std::path::Path::new(r"relative\x.exe")
        ));
    }

    #[test]
    fn running_from_current_image_without_program_root() {
        let current_dir = std::env::current_exe()
            .expect("current exe")
            .parent()
            .expect("parent")
            .to_path_buf();
        assert!(is_running_from(&current_dir));
        let temp = TempDir::new("layout-not-running");
        assert!(!is_running_from(temp.path()));
    }

    #[test]
    fn path_helpers_normalize_and_compare_components() {
        let temp = TempDir::new("layout-compare");
        let local = temp.path().join("Local");
        let normalized = normalize_absolute(&local).expect("absolute");
        assert_eq!(normalized, local);
        assert!(normalize_absolute(std::path::Path::new("relative")).is_none());
        assert!(is_path_inside(
            &local.join("Programs"),
            &local.join("Programs").join("GameBuddy")
        ));
        assert!(is_path_inside(&local, &local));
        assert!(!is_path_inside(
            &local.join("Programs"),
            &local.join("Programs2")
        ));
    }

    #[test]
    fn ensure_current_user_owner_accepts_own_directory_and_missing_path() {
        let temp = TempDir::new("layout-owner");
        assert!(ensure_current_user_owner(temp.path()));
        assert!(!ensure_current_user_owner(&temp.path().join("missing")));
    }

    #[test]
    fn branch_diagnostics_written_best_effort() {
        let temp = TempDir::new("layout-branch");
        let layout = layout_for(temp.path());
        layout.write_branch_diagnostics();
        let content = fs::read_to_string(layout.branch_diagnostics_path()).expect("diagnostics");
        assert!(content.contains("processPath="));
        assert!(content.contains("baseDirectory="));
        assert!(content.contains("programRoot="));
        assert!(content.contains("runningFromProgramRoot="));
    }

    #[test]
    fn error_helper_maps_program_root_failure() {
        let error: SetupError = super::program_root_unavailable();
        assert_eq!(error.failure(), SetupFailure::ProgramRootUnavailable);
    }
}

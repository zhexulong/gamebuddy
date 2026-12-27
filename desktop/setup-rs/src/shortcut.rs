use crate::layout::PRODUCT_DISPLAY_NAME;
use crate::win;
use std::ffi::c_void;
use std::fs;
use std::path::Path;
use std::ptr;

pub const SHORTCUT_FILE_NAME: &str = "GameBuddy.lnk";
pub const LEGACY_SHORTCUT_FILE_NAME: &str = "星露谷AI伴侣.lnk";
pub const SHORTCUT_DESCRIPTION: &str = PRODUCT_DISPLAY_NAME;
pub const SHORTCUT_CREATION_FAILED_DIAGNOSTIC: &str = "shortcut:create_failed";
pub const START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC: &str =
    "shortcut:start_menu_create_failed";

const CLSID_SHELL_LINK: win::Guid = win::Guid {
    data1: 0x0002_1401,
    data2: 0x0000,
    data3: 0x0000,
    data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
};

const IID_ISHELL_LINK_W: win::Guid = win::Guid {
    data1: 0x0002_14F9,
    data2: 0x0000,
    data3: 0x0000,
    data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
};

const IID_IPERSIST_FILE: win::Guid = win::Guid {
    data1: 0x0000_010B,
    data2: 0x0000,
    data3: 0x0000,
    data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
};

struct ComInit;

impl ComInit {
    fn new() -> Option<Self> {
        let result = unsafe {
            win::co_initialize_ex(
                ptr::null_mut(),
                win::COINIT_APARTMENTTHREADED | win::COINIT_DISABLE_OLE1DDE,
            )
        };
        if result < 0 {
            None
        } else {
            Some(Self)
        }
    }
}

impl Drop for ComInit {
    fn drop(&mut self) {
        unsafe {
            win::co_uninitialize();
        }
    }
}

struct ComPtr {
    raw: *mut c_void,
}

impl ComPtr {
    fn new(raw: *mut c_void) -> Option<Self> {
        if raw.is_null() {
            None
        } else {
            Some(Self { raw })
        }
    }
}

impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe {
                com_release(self.raw);
            }
        }
    }
}

unsafe fn vtable_entry(pointer: *mut c_void, index: usize) -> *const c_void {
    let table = *(pointer as *const *const *const c_void);
    *table.add(index)
}

unsafe fn com_release(pointer: *mut c_void) -> u32 {
    let function: unsafe extern "system" fn(*mut c_void) -> u32 =
        std::mem::transmute(vtable_entry(pointer, 2));
    function(pointer)
}

unsafe fn com_query_interface(
    pointer: *mut c_void,
    interface_id: *const win::Guid,
    result: *mut *mut c_void,
) -> win::HkResult {
    let function: unsafe extern "system" fn(
        *mut c_void,
        *const win::Guid,
        *mut *mut c_void,
    ) -> win::HkResult = std::mem::transmute(vtable_entry(pointer, 0));
    function(pointer, interface_id, result)
}

unsafe fn shell_link_get_path(
    pointer: *mut c_void,
    path: *mut u16,
    capacity: i32,
    find_data: *mut c_void,
    flags: u32,
) -> win::HkResult {
    let function: unsafe extern "system" fn(
        *mut c_void,
        *mut u16,
        i32,
        *mut c_void,
        u32,
    ) -> win::HkResult = std::mem::transmute(vtable_entry(pointer, 3));
    function(pointer, path, capacity, find_data, flags)
}

unsafe fn shell_link_set_description(
    pointer: *mut c_void,
    description: *const u16,
) -> win::HkResult {
    let function: unsafe extern "system" fn(*mut c_void, *const u16) -> win::HkResult =
        std::mem::transmute(vtable_entry(pointer, 7));
    function(pointer, description)
}

unsafe fn shell_link_set_working_directory(
    pointer: *mut c_void,
    directory: *const u16,
) -> win::HkResult {
    let function: unsafe extern "system" fn(*mut c_void, *const u16) -> win::HkResult =
        std::mem::transmute(vtable_entry(pointer, 9));
    function(pointer, directory)
}

unsafe fn shell_link_set_icon_location(
    pointer: *mut c_void,
    icon_path: *const u16,
    icon_index: i32,
) -> win::HkResult {
    let function: unsafe extern "system" fn(*mut c_void, *const u16, i32) -> win::HkResult =
        std::mem::transmute(vtable_entry(pointer, 17));
    function(pointer, icon_path, icon_index)
}

unsafe fn shell_link_set_path(pointer: *mut c_void, path: *const u16) -> win::HkResult {
    let function: unsafe extern "system" fn(*mut c_void, *const u16) -> win::HkResult =
        std::mem::transmute(vtable_entry(pointer, 20));
    function(pointer, path)
}

unsafe fn persist_file_load(
    pointer: *mut c_void,
    file_name: *const u16,
    mode: u32,
) -> win::HkResult {
    let function: unsafe extern "system" fn(*mut c_void, *const u16, u32) -> win::HkResult =
        std::mem::transmute(vtable_entry(pointer, 5));
    function(pointer, file_name, mode)
}

unsafe fn persist_file_save(
    pointer: *mut c_void,
    file_name: *const u16,
    remember: i32,
) -> win::HkResult {
    let function: unsafe extern "system" fn(*mut c_void, *const u16, i32) -> win::HkResult =
        std::mem::transmute(vtable_entry(pointer, 6));
    function(pointer, file_name, remember)
}

fn create_shell_link() -> Option<ComPtr> {
    let mut raw: *mut c_void = ptr::null_mut();
    let result = unsafe {
        win::co_create_instance(
            &CLSID_SHELL_LINK,
            ptr::null_mut(),
            win::CLSCTX_INPROC_SERVER,
            &IID_ISHELL_LINK_W,
            &mut raw,
        )
    };
    if result < 0 {
        if !raw.is_null() {
            unsafe {
                com_release(raw);
            }
        }
        return None;
    }
    ComPtr::new(raw)
}

fn query_persist_file(link: &ComPtr) -> Option<ComPtr> {
    let mut raw: *mut c_void = ptr::null_mut();
    let result = unsafe { com_query_interface(link.raw, &IID_IPERSIST_FILE, &mut raw) };
    if result < 0 {
        if !raw.is_null() {
            unsafe {
                com_release(raw);
            }
        }
        return None;
    }
    ComPtr::new(raw)
}

pub fn try_create(
    desktop_directory: &Path,
    target_executable: &Path,
    working_directory: &Path,
) -> bool {
    if desktop_directory.as_os_str().is_empty() || !desktop_directory.is_dir() {
        return false;
    }
    if !target_executable.is_file() {
        return false;
    }
    remove_legacy(desktop_directory);
    let Some(_com) = ComInit::new() else {
        return false;
    };
    let Some(link) = create_shell_link() else {
        return false;
    };
    let Some(persist) = query_persist_file(&link) else {
        return false;
    };
    let target_wide = win::wide(target_executable.as_os_str());
    let working_wide = win::wide(working_directory.as_os_str());
    let description_wide = win::wide_str(SHORTCUT_DESCRIPTION);
    let shortcut_path = desktop_directory.join(SHORTCUT_FILE_NAME);
    let shortcut_wide = win::wide(shortcut_path.as_os_str());
    unsafe {
        if shell_link_set_path(link.raw, target_wide.as_ptr()) < 0 {
            return false;
        }
        if shell_link_set_working_directory(link.raw, working_wide.as_ptr()) < 0 {
            return false;
        }
        if shell_link_set_description(link.raw, description_wide.as_ptr()) < 0 {
            return false;
        }
        if shell_link_set_icon_location(link.raw, target_wide.as_ptr(), 0) < 0 {
            return false;
        }
        if persist_file_save(persist.raw, shortcut_wide.as_ptr(), 1) < 0 {
            return false;
        }
    }
    shortcut_path.is_file()
}

pub fn read_target_for_testing(shortcut_path: &Path) -> Option<String> {
    if !shortcut_path.is_file() {
        return None;
    }
    let _com = ComInit::new()?;
    let link = create_shell_link()?;
    let persist = query_persist_file(&link)?;
    let shortcut_wide = win::wide(shortcut_path.as_os_str());
    unsafe {
        if persist_file_load(persist.raw, shortcut_wide.as_ptr(), 0) < 0 {
            return None;
        }
        let mut buffer = vec![0u16; 32_768];
        if shell_link_get_path(
            link.raw,
            buffer.as_mut_ptr(),
            buffer.len() as i32,
            ptr::null_mut(),
            0,
        ) < 0
        {
            return None;
        }
        let end = buffer
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(buffer.len());
        Some(String::from_utf16_lossy(&buffer[..end]))
    }
}

fn remove_if_present(directory: &Path, file_name: &str) {
    if directory.as_os_str().is_empty() {
        return;
    }
    let shortcut_path = directory.join(file_name);
    if fs::symlink_metadata(&shortcut_path).is_ok() {
        let _ = fs::remove_file(shortcut_path);
    }
}

pub fn remove_legacy(directory: &Path) {
    remove_if_present(directory, LEGACY_SHORTCUT_FILE_NAME);
}

pub fn remove(desktop_directory: &Path) {
    remove_if_present(desktop_directory, SHORTCUT_FILE_NAME);
    remove_legacy(desktop_directory);
}

#[cfg(test)]
mod tests {
    use super::{
        read_target_for_testing, remove, remove_legacy, try_create, LEGACY_SHORTCUT_FILE_NAME,
        SHORTCUT_FILE_NAME,
    };
    use crate::win::test_support::TempDir;
    use std::fs;
    use std::path::Path;

    #[test]
    fn creates_verifiable_shortcut_and_removes_it() {
        let temp = TempDir::new("shortcut");
        let desktop = temp.path().join("Desktop");
        let program_root = temp.path().join("Programs").join("GameBuddy");
        fs::create_dir_all(&desktop).expect("desktop");
        fs::create_dir_all(&program_root).expect("program root");
        let target = program_root.join("GameBuddy.Desktop.exe");
        fs::write(&target, b"launcher").expect("target");

        assert!(try_create(&desktop, &target, &program_root));
        let shortcut = desktop.join(SHORTCUT_FILE_NAME);
        assert!(shortcut.is_file());
        assert_eq!(
            read_target_for_testing(&shortcut).as_deref(),
            Some(target.to_string_lossy().as_ref())
        );

        remove(&desktop);
        assert!(!shortcut.exists());
        remove(&desktop);
        assert!(!shortcut.exists());
    }

    #[test]
    fn creates_and_removes_start_menu_shortcut_under_sandboxed_app_data() {
        use super::{read_target_for_testing, remove, try_create};
        use crate::layout::{start_menu_programs_directory, start_menu_shortcut_path};
        let temp = TempDir::new("start-menu-shortcut");
        let roaming = temp.path().join("Roaming");
        let programs = start_menu_programs_directory(&roaming);
        let program_root = temp.path().join("Programs").join("GameBuddy");
        fs::create_dir_all(&programs).expect("start menu programs");
        fs::create_dir_all(&program_root).expect("program root");
        let target = program_root.join("GameBuddy.Desktop.exe");
        fs::write(&target, b"launcher").expect("target");

        assert!(try_create(&programs, &target, &program_root));
        let shortcut = start_menu_shortcut_path(&roaming);
        assert!(shortcut.is_file());
        assert_eq!(
            read_target_for_testing(&shortcut).as_deref(),
            Some(target.to_string_lossy().as_ref())
        );

        remove(&programs);
        assert!(!shortcut.exists());
        assert!(roaming.is_dir());
    }

    #[test]
    fn shortcut_display_name_unifies_with_interactive_product_dialogs() {
        use super::{
            SHORTCUT_CREATION_FAILED_DIAGNOSTIC, SHORTCUT_DESCRIPTION,
            START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC,
        };
        use crate::failure::SetupFailure;
        use crate::layout::PRODUCT_DISPLAY_NAME;
        assert_eq!(PRODUCT_DISPLAY_NAME, "GameBuddy");
        assert_eq!(SHORTCUT_FILE_NAME, format!("{PRODUCT_DISPLAY_NAME}.lnk"));
        assert_eq!(SHORTCUT_DESCRIPTION, PRODUCT_DISPLAY_NAME);
        assert_eq!(
            SHORTCUT_CREATION_FAILED_DIAGNOSTIC,
            "shortcut:create_failed"
        );
        assert_eq!(
            START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC,
            "shortcut:start_menu_create_failed"
        );
        assert_ne!(
            SHORTCUT_CREATION_FAILED_DIAGNOSTIC,
            START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC
        );
        assert!(SetupFailure::None
            .dialog_title()
            .contains(PRODUCT_DISPLAY_NAME));
        assert!(SetupFailure::ProductRunning
            .dialog_title()
            .contains(PRODUCT_DISPLAY_NAME));
    }

    #[test]
    fn creates_canonical_shortcut_and_removes_legacy_dotnet_shortcut() {
        let temp = TempDir::new("shortcut-legacy");
        let desktop = temp.path().join("Desktop");
        let program_root = temp.path().join("Programs").join("GameBuddy");
        fs::create_dir_all(&desktop).expect("desktop");
        fs::create_dir_all(&program_root).expect("program root");
        let target = program_root.join("GameBuddy.Desktop.exe");
        fs::write(&target, b"launcher").expect("target");
        let legacy = desktop.join(LEGACY_SHORTCUT_FILE_NAME);
        fs::write(&legacy, b"legacy-link").expect("legacy shortcut");

        assert!(try_create(&desktop, &target, &program_root));
        let shortcut = desktop.join(SHORTCUT_FILE_NAME);
        assert!(shortcut.is_file());
        assert!(!legacy.exists());
        assert_eq!(
            read_target_for_testing(&shortcut).as_deref(),
            Some(target.to_string_lossy().as_ref())
        );

        fs::write(&legacy, b"legacy-link").expect("stale legacy shortcut");
        remove(&desktop);
        assert!(!shortcut.exists());
        assert!(!legacy.exists());
    }

    #[test]
    fn legacy_shortcut_removal_tolerates_absent_file_and_missing_or_empty_directory() {
        let temp = TempDir::new("shortcut-legacy-absent");
        let desktop = temp.path().join("Desktop");
        fs::create_dir_all(&desktop).expect("desktop");
        assert!(!desktop.join(LEGACY_SHORTCUT_FILE_NAME).exists());

        remove_legacy(&desktop);
        remove(&desktop);
        assert!(!desktop.join(LEGACY_SHORTCUT_FILE_NAME).exists());
        assert!(!desktop.join(SHORTCUT_FILE_NAME).exists());

        remove_legacy(&temp.path().join("MissingDesktop"));
        remove(&temp.path().join("MissingDesktop"));
        remove_legacy(Path::new(""));
        remove(Path::new(""));
    }

    #[test]
    fn refuses_missing_desktop_or_target() {
        let temp = TempDir::new("shortcut-missing");
        let desktop = temp.path().join("Desktop");
        let missing_desktop = temp.path().join("MissingDesktop");
        let target = temp.path().join("GameBuddy.Desktop.exe");
        fs::create_dir_all(&desktop).expect("desktop");
        fs::write(&target, b"launcher").expect("target");
        assert!(!try_create(&missing_desktop, &target, temp.path()));
        assert!(!try_create(
            &desktop,
            &temp.path().join("missing.exe"),
            temp.path()
        ));
        let not_a_directory = temp.path().join("not-a-directory");
        fs::write(&not_a_directory, b"file").expect("file");
        assert!(!try_create(&not_a_directory, &target, temp.path()));
        assert!(!try_create(Path::new(""), &target, temp.path()));
        assert_eq!(
            read_target_for_testing(&temp.path().join("missing.lnk")),
            None
        );
        remove(&missing_desktop);
    }
}

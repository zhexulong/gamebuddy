use std::ffi::{OsStr, c_void};
use std::os::windows::ffi::OsStrExt;

pub type Handle = isize;
pub type HkResult = i32;

pub const INVALID_HANDLE_VALUE: Handle = -1;
pub const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;
pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
pub const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
pub const SYNCHRONIZE: u32 = 0x0010_0000;
pub const TH32CS_SNAPPROCESS: u32 = 0x2;

pub const TOKEN_QUERY: u32 = 0x0008;
pub const TOKEN_USER_CLASS: u32 = 1;
pub const OWNER_SECURITY_INFORMATION: u32 = 0x0000_0001;
pub const SE_FILE_OBJECT: i32 = 1;

pub const HKEY_CURRENT_USER: Handle = -0x7FFF_FFFF;
pub const KEY_READ: u32 = 0x0002_0019;
pub const KEY_WRITE: u32 = 0x0002_0006;
pub const REG_SZ: u32 = 1;
pub const ERROR_SUCCESS: i32 = 0;
pub const ERROR_FILE_NOT_FOUND: i32 = 2;
pub const ERROR_PATH_NOT_FOUND: i32 = 3;

pub const COINIT_APARTMENTTHREADED: u32 = 0x2;
pub const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
pub const CLSCTX_INPROC_SERVER: u32 = 0x1;

pub const WAIT_OBJECT_0: u32 = 0;
pub const WAIT_TIMEOUT: u32 = 0x0000_0102;
pub const INFINITE: u32 = 0xFFFF_FFFF;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

pub const FOLDERID_LOCAL_APP_DATA: Guid = Guid {
    data1: 0xF1B3_2785,
    data2: 0x6FBA,
    data3: 0x4FCF,
    data4: [0x9D, 0x55, 0x7B, 0x8E, 0x7F, 0x15, 0x70, 0x91],
};

pub const FOLDERID_DESKTOP: Guid = Guid {
    data1: 0xB4BF_CC3A,
    data2: 0xDB2C,
    data3: 0x424C,
    data4: [0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41],
};

pub const FOLDERID_ROAMING_APP_DATA: Guid = Guid {
    data1: 0x3EB6_85DB,
    data2: 0x65F9,
    data3: 0x4CF6,
    data4: [0xA0, 0x3A, 0xE3, 0xEF, 0x65, 0x72, 0x9F, 0x3D],
};

#[repr(C)]
pub struct ProcessEntry32W {
    pub dw_size: u32,
    pub cnt_usage: u32,
    pub th32_process_id: u32,
    pub th32_default_heap_id: usize,
    pub th32_module_id: u32,
    pub cnt_threads: u32,
    pub th32_parent_process_id: u32,
    pub pc_pri_class_base: i32,
    pub dw_flags: u32,
    pub sz_exe_file: [u16; 260],
}

#[repr(C)]
pub struct TokenUser {
    pub user_sid: *mut c_void,
    pub attributes: u32,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    #[link_name = "GetFileAttributesW"]
    pub fn get_file_attributes_w(path: *const u16) -> u32;

    #[link_name = "CreateToolhelp32Snapshot"]
    pub fn create_toolhelp32_snapshot(flags: u32, process_id: u32) -> Handle;

    #[link_name = "Process32FirstW"]
    pub fn process32_first_w(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;

    #[link_name = "Process32NextW"]
    pub fn process32_next_w(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;

    #[link_name = "CloseHandle"]
    pub fn close_handle(handle: Handle) -> i32;

    #[link_name = "OpenProcess"]
    pub fn open_process(desired_access: u32, inherit_handle: i32, process_id: u32) -> Handle;

    #[link_name = "QueryFullProcessImageNameW"]
    pub fn query_full_process_image_name_w(
        process: Handle,
        flags: u32,
        exe_name: *mut u16,
        size: *mut u32,
    ) -> i32;

    #[link_name = "WaitForSingleObject"]
    pub fn wait_for_single_object(handle: Handle, milliseconds: u32) -> u32;

    #[link_name = "GetCurrentProcess"]
    pub fn get_current_process() -> Handle;
}

#[link(name = "advapi32")]
unsafe extern "system" {
    #[link_name = "OpenProcessToken"]
    pub fn open_process_token(process: Handle, access: u32, token: *mut Handle) -> i32;

    #[link_name = "GetTokenInformation"]
    pub fn get_token_information(
        token: Handle,
        information_class: u32,
        information: *mut c_void,
        length: u32,
        return_length: *mut u32,
    ) -> i32;

    #[link_name = "SetNamedSecurityInfoW"]
    pub fn set_named_security_info_w(
        object_name: *mut u16,
        object_type: i32,
        security_information: u32,
        owner: *mut c_void,
        group: *mut c_void,
        dacl: *mut c_void,
        sacl: *mut c_void,
    ) -> u32;

    #[link_name = "RegCreateKeyExW"]
    pub fn reg_create_key_ex_w(
        key: Handle,
        sub_key: *const u16,
        reserved: u32,
        class: *mut u16,
        options: u32,
        desired: u32,
        security_attributes: *const c_void,
        result: *mut Handle,
        disposition: *mut u32,
    ) -> i32;

    #[link_name = "RegSetValueExW"]
    pub fn reg_set_value_ex_w(
        key: Handle,
        value_name: *const u16,
        reserved: u32,
        value_type: u32,
        data: *const u8,
        data_length: u32,
    ) -> i32;

    #[link_name = "RegDeleteTreeW"]
    pub fn reg_delete_tree_w(key: Handle, sub_key: *const u16) -> i32;

    #[link_name = "RegOpenKeyExW"]
    pub fn reg_open_key_ex_w(
        key: Handle,
        sub_key: *const u16,
        options: u32,
        desired: u32,
        result: *mut Handle,
    ) -> i32;

    #[link_name = "RegQueryInfoKeyW"]
    pub fn reg_query_info_key_w(
        key: Handle,
        class: *mut u16,
        class_length: *mut u32,
        reserved: *mut u32,
        sub_key_count: *mut u32,
        max_sub_key_length: *mut u32,
        max_class_length: *mut u32,
        value_count: *mut u32,
        max_value_name_length: *mut u32,
        max_value_length: *mut u32,
        security_descriptor: *mut u32,
        last_write_time: *mut u64,
    ) -> i32;

    #[link_name = "RegCloseKey"]
    pub fn reg_close_key(key: Handle) -> i32;
}

#[link(name = "shell32")]
unsafe extern "system" {
    #[link_name = "SHGetKnownFolderPath"]
    pub fn sh_get_known_folder_path(
        folder_id: *const Guid,
        flags: u32,
        token: Handle,
        path: *mut *mut u16,
    ) -> HkResult;
}

#[link(name = "ole32")]
unsafe extern "system" {
    #[link_name = "CoTaskMemFree"]
    pub fn co_task_mem_free(memory: *mut c_void);

    #[link_name = "CoInitializeEx"]
    pub fn co_initialize_ex(reserved: *mut c_void, coinit: u32) -> HkResult;

    #[link_name = "CoUninitialize"]
    pub fn co_uninitialize();

    #[link_name = "CoCreateInstance"]
    pub fn co_create_instance(
        class_id: *const Guid,
        outer: *mut c_void,
        class_context: u32,
        interface_id: *const Guid,
        result: *mut *mut c_void,
    ) -> HkResult;
}

pub fn wide(value: &OsStr) -> Vec<u16> {
    let mut units: Vec<u16> = value.encode_wide().collect();
    units.push(0);
    units
}

pub fn wide_str(value: &str) -> Vec<u16> {
    wide(OsStr::new(value))
}

#[cfg(test)]
pub mod test_support {
    use std::ffi::{OsStr, c_void};
    use std::fs;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::ptr;
    use std::sync::atomic::{AtomicU64, Ordering};

    const GENERIC_WRITE: u32 = 0x4000_0000;
    const OPEN_EXISTING: u32 = 3;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    const INVALID_HANDLE_VALUE: isize = -1;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateFileW(
            path: *const u16,
            desired_access: u32,
            share_mode: u32,
            security_attributes: *const c_void,
            creation_disposition: u32,
            flags_and_attributes: u32,
            template_file: isize,
        ) -> isize;

        fn DeviceIoControl(
            device: isize,
            io_control_code: u32,
            in_buffer: *const c_void,
            in_buffer_size: u32,
            out_buffer: *mut c_void,
            out_buffer_size: u32,
            bytes_returned: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;

        fn CloseHandle(handle: isize) -> i32;
        fn GetLastError() -> u32;
    }

    pub struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        pub fn new(tag: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "gb-setup-{}-{}-{}",
                std::process::id(),
                tag,
                unique
            ));
            fs::create_dir_all(&path).expect("create temp dir");
            Self { path }
        }

        pub fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn wide(path: &Path) -> Vec<u16> {
        let mut units: Vec<u16> = path.as_os_str().encode_wide().collect();
        units.push(0);
        units
    }

    pub fn create_junction(link: &Path, target: &Path) -> Result<(), String> {
        let substitute: Vec<u16> = OsStr::new("\\??\\")
            .encode_wide()
            .chain(target.as_os_str().encode_wide())
            .collect();
        let print: Vec<u16> = target.as_os_str().encode_wide().collect();
        let name_units = substitute.len() + 1 + print.len() + 1;
        let data_length_usize = 8 + name_units * 2;
        let total_bytes = 8 + data_length_usize;
        let words = total_bytes.div_ceil(8);
        let mut buffer = vec![0u64; words];
        // SAFETY: `buffer` owns `words * 8 >= total_bytes` bytes, and this mutable byte view is
        // only used before the buffer is passed to `DeviceIoControl`.
        let bytes =
            unsafe { std::slice::from_raw_parts_mut(buffer.as_mut_ptr() as *mut u8, total_bytes) };
        let data_length =
            u16::try_from(data_length_usize).expect("reparse data length fits in u16");
        bytes[0..4].copy_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
        bytes[4..6].copy_from_slice(&data_length.to_le_bytes());
        bytes[6..8].copy_from_slice(&0u16.to_le_bytes());
        let substitute_bytes =
            u16::try_from(substitute.len() * 2).expect("substitute name length fits in u16");
        let print_offset =
            u16::try_from((substitute.len() + 1) * 2).expect("print offset fits in u16");
        let print_bytes = u16::try_from(print.len() * 2).expect("print name length fits in u16");
        bytes[8..10].copy_from_slice(&0u16.to_le_bytes());
        bytes[10..12].copy_from_slice(&substitute_bytes.to_le_bytes());
        bytes[12..14].copy_from_slice(&print_offset.to_le_bytes());
        bytes[14..16].copy_from_slice(&print_bytes.to_le_bytes());
        let mut cursor = 16;
        for unit in substitute.iter().chain(std::iter::once(&0u16)) {
            bytes[cursor..cursor + 2].copy_from_slice(&unit.to_le_bytes());
            cursor += 2;
        }
        for unit in print.iter().chain(std::iter::once(&0u16)) {
            bytes[cursor..cursor + 2].copy_from_slice(&unit.to_le_bytes());
            cursor += 2;
        }
        assert_eq!(cursor, total_bytes);
        if !link.exists() {
            fs::create_dir(link).map_err(|error| format!("create link dir failed: {error}"))?;
        }
        let link_wide = wide(link);
        // SAFETY: `link_wide` is a null-terminated wide path, and CreateFileW takes an optional
        // null security attributes pointer; the returned handle is validated below.
        let handle = unsafe {
            CreateFileW(
                link_wide.as_ptr(),
                GENERIC_WRITE,
                0,
                ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                0,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            // SAFETY: GetLastError reads the thread-local last error after CreateFileW failed.
            return Err(format!("CreateFileW failed with win32 error {}", unsafe {
                GetLastError()
            }));
        }
        let mut returned = 0u32;
        let total_bytes_u32 = u32::try_from(total_bytes).expect("reparse buffer fits in u32");
        // SAFETY: `handle` is a valid handle opened for GENERIC_WRITE, `buffer` is live for
        // `total_bytes`, and `returned` is a writable output slot; null overlapped is allowed.
        let ok = unsafe {
            DeviceIoControl(
                handle,
                FSCTL_SET_REPARSE_POINT,
                buffer.as_ptr() as *const c_void,
                total_bytes_u32,
                ptr::null_mut(),
                0,
                &mut returned,
                ptr::null_mut(),
            )
        };
        let error = if ok == 0 {
            // SAFETY: GetLastError reads the thread-local last error after DeviceIoControl failed.
            let code = unsafe { GetLastError() };
            Some(code)
        } else {
            None
        };
        // SAFETY: `handle` is a valid non-invalid handle owned here and is closed exactly once.
        unsafe {
            CloseHandle(handle);
        }
        if let Some(code) = error {
            return Err(format!("DeviceIoControl failed with win32 error {}", code));
        }
        Ok(())
    }
}

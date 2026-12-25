use std::ffi::c_void;

pub type Handle = isize;
pub type Bool = i32;

pub const INVALID_HANDLE_VALUE: Handle = -1;
pub const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;

pub const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
pub const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
pub const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
pub const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
pub const FILE_SHARE_READ: u32 = 0x1;
pub const FILE_SHARE_WRITE: u32 = 0x2;
pub const FILE_SHARE_DELETE: u32 = 0x4;
pub const OPEN_EXISTING: u32 = 3;
pub const OPEN_ALWAYS: u32 = 4;
pub const GENERIC_READ: u32 = 0x8000_0000;
pub const GENERIC_WRITE: u32 = 0x4000_0000;

pub const FSCTL_GET_REPARSE_POINT: u32 = 0x0009_00A8;
pub const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;
pub const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
pub const IO_REPARSE_TAG_AF_UNIX: u32 = 0x8000_0023;

pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
pub const TOKEN_QUERY: u32 = 0x0008;
pub const TOKEN_USER: u32 = 1;

pub const AF_INET: u32 = 2;
pub const TCP_TABLE_OWNER_PID_LISTENER: u32 = 3;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct FileTime {
    pub low: u32,
    pub high: u32,
}

#[link(name = "kernel32")]
extern "system" {
    #[link_name = "GetFileAttributesW"]
    pub fn get_file_attributes_w(path: *const u16) -> u32;

    #[link_name = "CreateFileW"]
    pub fn create_file_w(
        path: *const u16,
        desired_access: u32,
        share_mode: u32,
        security_attributes: *const c_void,
        creation_disposition: u32,
        flags_and_attributes: u32,
        template_file: Handle,
    ) -> Handle;

    #[link_name = "DeviceIoControl"]
    pub fn device_io_control(
        device: Handle,
        io_control_code: u32,
        in_buffer: *const c_void,
        in_buffer_size: u32,
        out_buffer: *mut c_void,
        out_buffer_size: u32,
        bytes_returned: *mut u32,
        overlapped: *mut c_void,
    ) -> Bool;

    #[link_name = "CloseHandle"]
    pub fn close_handle(handle: Handle) -> Bool;

    #[link_name = "GetLastError"]
    pub fn get_last_error() -> u32;

    #[link_name = "OpenProcess"]
    pub fn open_process(desired_access: u32, inherit_handle: Bool, process_id: u32) -> Handle;

    #[link_name = "GetProcessTimes"]
    pub fn get_process_times(
        process: Handle,
        creation_time: *mut FileTime,
        exit_time: *mut FileTime,
        kernel_time: *mut FileTime,
        user_time: *mut FileTime,
    ) -> Bool;

    #[link_name = "QueryFullProcessImageNameW"]
    pub fn query_full_process_image_name_w(
        process: Handle,
        flags: u32,
        exe_name: *mut u16,
        size: *mut u32,
    ) -> Bool;

    #[link_name = "GetCurrentProcess"]
    pub fn get_current_process() -> Handle;
}

#[link(name = "advapi32")]
extern "system" {
    #[link_name = "OpenProcessToken"]
    pub fn open_process_token(process: Handle, access: u32, token: *mut Handle) -> Bool;

    #[link_name = "GetTokenInformation"]
    pub fn get_token_information(
        token: Handle,
        information_class: u32,
        information: *mut c_void,
        information_length: u32,
        return_length: *mut u32,
    ) -> Bool;

    #[link_name = "EqualSid"]
    pub fn equal_sid(sid1: *mut c_void, sid2: *mut c_void) -> Bool;
}

#[link(name = "iphlpapi")]
extern "system" {
    #[link_name = "GetExtendedTcpTable"]
    pub fn get_extended_tcp_table(
        table: *mut c_void,
        size: *mut u32,
        order: Bool,
        address_family: u32,
        table_class: u32,
        reserved: u32,
    ) -> u32;
}

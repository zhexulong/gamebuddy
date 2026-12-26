use std::ffi::c_void;

pub type Handle = isize;
pub type Bool = i32;
pub type HResult = i32;
pub type Psid = *mut c_void;
pub type Pacl = *mut c_void;
pub type Psd = *mut c_void;

pub const INVALID_HANDLE_VALUE: Handle = -1;
pub const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;

pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
pub const FILE_ATTRIBUTE_DEVICE: u32 = 0x40;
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
pub const AF_UNIX: i32 = 1;
pub const SOCK_STREAM: i32 = 1;

pub const FILE_LIST_DIRECTORY: u32 = 0x0000_0001;
pub const FILE_READ_DATA: u32 = 0x0000_0001;
pub const FILE_READ_ATTRIBUTES: u32 = 0x0000_0080;
pub const READ_CONTROL: u32 = 0x0002_0000;
pub const DELETE_ACCESS: u32 = 0x0001_0000;
pub const SYNCHRONIZE_ACCESS: u32 = 0x0010_0000;
pub const FILE_FLAG_SYNCHRONOUS_IO_NONALERT: u32 = 0x0000_0020;
pub const FILE_OPEN_DISPOSITION: u32 = 0x0000_0001;
pub const FILE_DIRECTORY_FILE: u32 = 0x0000_0001;
pub const FILE_NON_DIRECTORY_FILE: u32 = 0x0000_0040;
pub const FILE_OPEN_FOR_BACKUP_INTENT: u32 = 0x0000_4000;
pub const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x0000_0020;
pub const FILE_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
pub const OBJECT_CASE_INSENSITIVE: u32 = 0x0000_0040;
pub const FILE_CLASS_BASIC: i32 = 0;
pub const FILE_CLASS_STANDARD: i32 = 1;
pub const FILE_CLASS_DISPOSITION: i32 = 4;
pub const FILE_CLASS_ID: i32 = 18;
pub const STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xC000_0034;
pub const STATUS_OBJECT_PATH_NOT_FOUND: u32 = 0xC000_003A;
pub const STATUS_NOT_A_DIRECTORY: u32 = 0xC000_0103;
pub const STATUS_FILE_IS_A_DIRECTORY: u32 = 0xC000_00BA;
pub const STATUS_FAILURE_PLACEHOLDER: u32 = 0xC000_0001;

pub const OWNER_SECURITY_INFORMATION: u32 = 0x0000_0001;
pub const SE_FILE_OBJECT: i32 = 1;

pub const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
pub const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
pub const CREATE_SUSPENDED: u32 = 0x0000_0004;
pub const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
pub const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
pub const HANDLE_FLAG_INHERIT: u32 = 0x0000_0001;
pub const STD_INPUT_HANDLE: u32 = (-10i32) as u32;
pub const STD_OUTPUT_HANDLE: u32 = (-11i32) as u32;
pub const STD_ERROR_HANDLE: u32 = (-12i32) as u32;
pub const INFINITE: u32 = 0xFFFF_FFFF;

pub const COINIT_APARTMENTTHREADED: u32 = 0x2;
pub const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
pub const CLSCTX_INPROC_SERVER: u32 = 0x1;

pub const WAIT_OBJECT_0: u32 = 0x0000_0000;
pub const WAIT_ABANDONED: u32 = 0x0000_0080;
pub const WAIT_TIMEOUT: u32 = 0x0000_0102;
pub const ERROR_IO_PENDING: u32 = 997;
pub const ERROR_OPERATION_ABORTED: u32 = 995;
pub const ERROR_BROKEN_PIPE: u32 = 109;
pub const ERROR_PIPE_NOT_CONNECTED: u32 = 233;
pub const ERROR_PIPE_CONNECTED: u32 = 535;
pub const ERROR_NO_DATA: u32 = 232;
pub const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;

pub const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
pub const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
pub const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x0000_0008;
pub const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
pub const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
pub const PIPE_WAIT: u32 = 0x0000_0000;
pub const SDDL_REVISION_1: u32 = 1;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct FileBasicInfo {
    pub creation_time: i64,
    pub last_access_time: i64,
    pub last_write_time: i64,
    pub change_time: i64,
    pub file_attributes: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct FileStandardInfo {
    pub allocation_size: i64,
    pub end_of_file: i64,
    pub number_of_links: u32,
    pub delete_pending: u8,
    pub directory: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct FileIdInfo {
    pub volume_serial_number: u64,
    pub file_id: [u8; 16],
}

#[repr(C)]
pub struct Win32FindData {
    pub file_attributes: u32,
    pub creation_time: FileTime,
    pub last_access_time: FileTime,
    pub last_write_time: FileTime,
    pub file_size_high: u32,
    pub file_size_low: u32,
    pub reserved0: u32,
    pub reserved1: u32,
    pub file_name: [u16; 260],
    pub alternate_file_name: [u16; 14],
}

#[repr(C)]
pub struct UnicodeString {
    pub length: u16,
    pub maximum_length: u16,
    pub buffer: *const u16,
}

#[repr(C)]
pub struct ObjectAttributes {
    pub length: u32,
    pub root_directory: Handle,
    pub object_name: *const UnicodeString,
    pub attributes: u32,
    pub security_descriptor: *mut c_void,
    pub security_quality_of_service: *mut c_void,
}

#[repr(C)]
pub struct IoStatusBlock {
    pub status: isize,
    pub information: isize,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct FileTime {
    pub low: u32,
    pub high: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct JobObjectBasicLimitInformation {
    pub per_process_user_time_limit: i64,
    pub per_job_user_time_limit: i64,
    pub limit_flags: u32,
    pub minimum_working_set_size: usize,
    pub maximum_working_set_size: usize,
    pub active_process_limit: u32,
    pub affinity: usize,
    pub priority_class: u32,
    pub scheduling_class: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct IoCounters {
    pub read_operation_count: u64,
    pub write_operation_count: u64,
    pub other_operation_count: u64,
    pub read_transfer_count: u64,
    pub write_transfer_count: u64,
    pub other_transfer_count: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct JobObjectExtendedLimitInformation {
    pub basic_limit_information: JobObjectBasicLimitInformation,
    pub io_info: IoCounters,
    pub process_memory_limit: usize,
    pub job_memory_limit: usize,
    pub peak_process_memory_used: usize,
    pub peak_job_memory_used: usize,
}

#[repr(C)]
pub struct StartupInfoW {
    pub cb: u32,
    pub lp_reserved: *mut u16,
    pub lp_desktop: *mut u16,
    pub lp_title: *mut u16,
    pub dw_x: u32,
    pub dw_y: u32,
    pub dw_x_size: u32,
    pub dw_y_size: u32,
    pub dw_x_count_chars: u32,
    pub dw_y_count_chars: u32,
    pub dw_fill_attribute: u32,
    pub dw_flags: u32,
    pub w_show_window: u16,
    pub cb_reserved2: u16,
    pub lp_reserved2: *mut u8,
    pub h_std_input: Handle,
    pub h_std_output: Handle,
    pub h_std_error: Handle,
}

#[repr(C)]
pub struct ProcessInformation {
    pub process: Handle,
    pub thread: Handle,
    pub process_id: u32,
    pub thread_id: u32,
}

#[repr(C)]
pub struct SecurityAttributes {
    pub length: u32,
    pub security_descriptor: *mut c_void,
    pub inherit_handle: Bool,
}

#[repr(C)]
pub struct Overlapped {
    pub internal: usize,
    pub internal_high: usize,
    pub offset: u32,
    pub offset_high: u32,
    pub h_event: Handle,
}

impl Default for Overlapped {
    fn default() -> Self {
        Self {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            h_event: 0,
        }
    }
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

    #[link_name = "FindFirstFileW"]
    pub fn find_first_file_w(path: *const u16, find_file_data: *mut Win32FindData) -> Handle;

    #[link_name = "FindClose"]
    pub fn find_close(find_file: Handle) -> Bool;
}

#[link(name = "kernel32")]
extern "system" {
    #[link_name = "SetFilePointerEx"]
    pub fn set_file_pointer_ex(
        file: Handle,
        distance: i64,
        new_pointer: *mut i64,
        method: u32,
    ) -> Bool;

    #[link_name = "GetFileInformationByHandleEx"]
    pub fn get_file_information_by_handle_ex(
        file: Handle,
        info_class: i32,
        info: *mut c_void,
        size: u32,
    ) -> Bool;

    #[link_name = "SetFileInformationByHandle"]
    pub fn set_file_information_by_handle(
        file: Handle,
        info_class: i32,
        info: *const c_void,
        size: u32,
    ) -> Bool;

    #[link_name = "LocalFree"]
    pub fn local_free(memory: *mut c_void) -> *mut c_void;

    #[link_name = "CreateJobObjectW"]
    pub fn create_job_object_w(attributes: *const c_void, name: *const u16) -> Handle;

    #[link_name = "SetInformationJobObject"]
    pub fn set_information_job_object(
        job: Handle,
        info_class: u32,
        info: *const c_void,
        info_length: u32,
    ) -> Bool;

    #[link_name = "AssignProcessToJobObject"]
    pub fn assign_process_to_job_object(job: Handle, process: Handle) -> Bool;

    #[link_name = "CreateProcessW"]
    pub fn create_process_w(
        application_name: *const u16,
        command_line: *mut u16,
        process_attributes: *const c_void,
        thread_attributes: *const c_void,
        inherit_handles: Bool,
        creation_flags: u32,
        environment: *const c_void,
        current_directory: *const u16,
        startup_info: *mut StartupInfoW,
        process_information: *mut ProcessInformation,
    ) -> Bool;

    #[link_name = "ResumeThread"]
    pub fn resume_thread(thread: Handle) -> u32;

    #[link_name = "TerminateProcess"]
    pub fn terminate_process(process: Handle, exit_code: u32) -> Bool;

    #[link_name = "WaitForSingleObject"]
    pub fn wait_for_single_object(handle: Handle, milliseconds: u32) -> u32;

    #[link_name = "GetExitCodeProcess"]
    pub fn get_exit_code_process(process: Handle, exit_code: *mut u32) -> Bool;

    #[link_name = "GetStdHandle"]
    pub fn get_std_handle(std_handle: u32) -> Handle;

    #[link_name = "SetHandleInformation"]
    pub fn set_handle_information(handle: Handle, mask: u32, flags: u32) -> Bool;

    #[link_name = "CreateMutexW"]
    pub fn create_mutex_w(
        mutex_attributes: *const c_void,
        initial_owner: Bool,
        name: *const u16,
    ) -> Handle;

    #[link_name = "ReleaseMutex"]
    pub fn release_mutex(mutex: Handle) -> Bool;

    #[link_name = "CreateNamedPipeW"]
    pub fn create_named_pipe_w(
        pipe_name: *const u16,
        open_mode: u32,
        pipe_mode: u32,
        max_instances: u32,
        out_buffer_size: u32,
        in_buffer_size: u32,
        default_time_out: u32,
        security_attributes: *const SecurityAttributes,
    ) -> Handle;

    #[link_name = "ConnectNamedPipe"]
    pub fn connect_named_pipe(pipe: Handle, overlapped: *mut Overlapped) -> Bool;

    #[link_name = "ReadFile"]
    pub fn read_file(
        file: Handle,
        buffer: *mut c_void,
        bytes_to_read: u32,
        bytes_read: *mut u32,
        overlapped: *mut Overlapped,
    ) -> Bool;

    #[link_name = "WriteFile"]
    pub fn write_file(
        file: Handle,
        buffer: *const c_void,
        bytes_to_write: u32,
        bytes_written: *mut u32,
        overlapped: *mut Overlapped,
    ) -> Bool;

    #[link_name = "CreateEventW"]
    pub fn create_event_w(
        event_attributes: *const c_void,
        manual_reset: Bool,
        initial_state: Bool,
        name: *const u16,
    ) -> Handle;

    #[link_name = "SetEvent"]
    pub fn set_event(event: Handle) -> Bool;

    #[link_name = "ResetEvent"]
    pub fn reset_event(event: Handle) -> Bool;

    #[link_name = "WaitForMultipleObjects"]
    pub fn wait_for_multiple_objects(
        count: u32,
        handles: *const Handle,
        wait_all: Bool,
        milliseconds: u32,
    ) -> u32;

    #[link_name = "CancelIoEx"]
    pub fn cancel_io_ex(file: Handle, overlapped: *mut Overlapped) -> Bool;

    #[link_name = "GetOverlappedResult"]
    pub fn get_overlapped_result(
        file: Handle,
        overlapped: *mut Overlapped,
        bytes_transferred: *mut u32,
        wait: Bool,
    ) -> Bool;

    #[link_name = "GetCurrentThread"]
    pub fn get_current_thread() -> Handle;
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

    #[link_name = "GetSecurityInfo"]
    pub fn get_security_info(
        handle: Handle,
        object_type: i32,
        security_info: u32,
        owner_sid: *mut Psid,
        group_sid: *mut Psid,
        dacl: *mut Pacl,
        sacl: *mut Pacl,
        security_descriptor: *mut Psd,
    ) -> u32;

    #[link_name = "GetNamedSecurityInfoW"]
    pub fn get_named_security_info_w(
        object_name: *const u16,
        object_type: i32,
        security_info: u32,
        owner: *mut Psid,
        group: *mut Psid,
        dacl: *mut Pacl,
        sacl: *mut Pacl,
        security_descriptor: *mut Psd,
    ) -> u32;

    #[link_name = "SetNamedSecurityInfoW"]
    pub fn set_named_security_info_w(
        object_name: *mut u16,
        object_type: i32,
        security_info: u32,
        owner: Psid,
        group: Psid,
        dacl: Pacl,
        sacl: Pacl,
    ) -> u32;

    #[link_name = "ConvertSidToStringSidW"]
    pub fn convert_sid_to_string_sid_w(sid: Psid, string_sid: *mut *mut u16) -> Bool;

    #[link_name = "ConvertStringSecurityDescriptorToSecurityDescriptorW"]
    pub fn convert_string_security_descriptor_to_security_descriptor_w(
        string_sd: *const u16,
        revision: u32,
        security_descriptor: *mut Psd,
        security_descriptor_size: *mut u32,
    ) -> Bool;

    #[link_name = "ImpersonateNamedPipeClient"]
    pub fn impersonate_named_pipe_client(pipe: Handle) -> Bool;

    #[link_name = "RevertToSelf"]
    pub fn revert_to_self() -> Bool;

    #[link_name = "OpenThreadToken"]
    pub fn open_thread_token(
        thread: Handle,
        desired_access: u32,
        open_as_self: Bool,
        token: *mut Handle,
    ) -> Bool;
}

#[link(name = "ole32")]
extern "system" {
    #[link_name = "CoInitializeEx"]
    pub fn co_initialize_ex(reserved: *mut c_void, coinit: u32) -> HResult;

    #[link_name = "CoUninitialize"]
    pub fn co_uninitialize();

    #[link_name = "CoCreateInstance"]
    pub fn co_create_instance(
        rclsid: *const Guid,
        unk_outer: *mut c_void,
        cls_context: u32,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> HResult;

    #[link_name = "CoTaskMemFree"]
    pub fn co_task_mem_free(memory: *mut c_void);

    #[link_name = "CoCreateGuid"]
    pub fn co_create_guid(guid: *mut Guid) -> HResult;
}

#[link(name = "shell32")]
extern "system" {
    #[link_name = "SHCreateItemFromParsingName"]
    pub fn sh_create_item_from_parsing_name(
        path: *const u16,
        bind_ctx: *mut c_void,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> HResult;
}

#[link(name = "user32")]
extern "system" {
    #[link_name = "GetForegroundWindow"]
    pub fn get_foreground_window() -> Handle;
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

#[link(name = "ntdll")]
extern "system" {
    #[link_name = "NtCreateFile"]
    pub fn nt_create_file(
        file_handle: *mut Handle,
        desired_access: u32,
        object_attributes: *mut ObjectAttributes,
        io_status_block: *mut IoStatusBlock,
        allocation_size: *mut i64,
        file_attributes: u32,
        share_access: u32,
        create_disposition: u32,
        create_options: u32,
        ea_buffer: *mut c_void,
        ea_length: u32,
    ) -> i32;
}

#[link(name = "ws2_32")]
extern "system" {
    #[link_name = "WSAStartup"]
    pub fn wsa_startup(version_requested: u16, data: *mut c_void) -> i32;

    #[link_name = "WSACleanup"]
    pub fn wsa_cleanup() -> i32;

    #[link_name = "socket"]
    pub fn socket(address_family: i32, socket_type: i32, protocol: i32) -> usize;

    #[link_name = "bind"]
    pub fn bind(socket_handle: usize, name: *const c_void, name_length: i32) -> i32;

    #[link_name = "closesocket"]
    pub fn closesocket(socket_handle: usize) -> i32;

    #[link_name = "WSAGetLastError"]
    pub fn wsa_get_last_error() -> i32;
}

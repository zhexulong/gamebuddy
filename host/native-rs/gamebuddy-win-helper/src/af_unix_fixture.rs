use crate::win;
use std::ffi::{OsString, c_void};
use std::io::{self, Read, Write};

const INVALID_SOCKET: usize = usize::MAX;
const MAX_SOCKET_PATH_BYTES: usize = 108;

#[repr(C)]
struct SockAddrUn {
    sun_family: u16,
    sun_path: [u8; MAX_SOCKET_PATH_BYTES],
}

pub(crate) fn run(args: &[OsString]) -> i32 {
    if args.len() != 1 {
        return 2;
    }
    let Some(path) = args[0].to_str() else {
        return 2;
    };
    if !is_path_fully_qualified(path) {
        return 2;
    }
    let path_bytes = path.as_bytes();
    if path_bytes.is_empty() || path_bytes.len() >= MAX_SOCKET_PATH_BYTES || path_bytes.contains(&0)
    {
        return 2;
    }

    let mut wsa_data = [0u64; 64];
    // SAFETY: wsa_data is a valid, aligned 512-byte buffer large enough for WSADATA, and 0x0202 is a supported Winsock version request.
    let startup = unsafe { win::wsa_startup(0x0202, wsa_data.as_mut_ptr() as *mut c_void) };
    if startup != 0 {
        return 2;
    }

    // SAFETY: Winsock has been initialized by the successful WSAStartup call above, and socket() takes no pointer arguments.
    let handle = unsafe { win::socket(win::AF_UNIX, win::SOCK_STREAM, 0) };
    if handle == INVALID_SOCKET {
        // SAFETY: WSAGetLastError reads thread-local Winsock state and takes no arguments.
        let _ = unsafe { win::wsa_get_last_error() };
        // SAFETY: Winsock was initialized by the successful WSAStartup call above.
        unsafe {
            win::wsa_cleanup();
        }
        return 2;
    }

    let mut address = SockAddrUn {
        sun_family: 1,
        sun_path: [0u8; MAX_SOCKET_PATH_BYTES],
    };
    address.sun_path[..path_bytes.len()].copy_from_slice(path_bytes);
    let Ok(address_length) = i32::try_from(2 + path_bytes.len() + 1) else {
        return 2;
    };
    // SAFETY: handle is a live socket, address is a fully initialized SockAddrUn whose path length was checked to fit sun_path, and address_length covers the family plus the copied path bytes.
    let bind_result = unsafe {
        win::bind(
            handle,
            &address as *const SockAddrUn as *const c_void,
            address_length,
        )
    };
    if bind_result != 0 {
        // SAFETY: WSAGetLastError reads thread-local Winsock state and takes no arguments.
        let _ = unsafe { win::wsa_get_last_error() };
        // SAFETY: handle is a live socket and Winsock is initialized.
        unsafe {
            win::closesocket(handle);
            win::wsa_cleanup();
        }
        return 2;
    }

    let ready_written = {
        let stdout = io::stdout();
        let mut output = stdout.lock();
        output.write_all(b"ready\n").is_ok() && output.flush().is_ok()
    };
    if !ready_written {
        // SAFETY: handle is a live bound socket and Winsock is initialized.
        unsafe {
            win::closesocket(handle);
            win::wsa_cleanup();
        }
        return 2;
    }

    let drained = drain_stdin();
    // SAFETY: handle is a live bound socket and Winsock is initialized.
    unsafe {
        win::closesocket(handle);
        win::wsa_cleanup();
    }
    if drained { 0 } else { 2 }
}

fn drain_stdin() -> bool {
    let stdin = io::stdin();
    let mut input = stdin.lock();
    let mut buffer = [0u8; 4096];
    loop {
        match input.read(&mut buffer) {
            Ok(0) => return true,
            Ok(_) => continue,
            Err(ref error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    }
}

fn is_path_fully_qualified(path: &str) -> bool {
    let units: Vec<u16> = path.encode_utf16().collect();
    if units.len() < 2 {
        return false;
    }
    let is_separator = |unit: u16| unit == u16::from(b'\\') || unit == u16::from(b'/');
    if is_separator(units[0]) {
        return is_separator(units[1]);
    }
    let first = units[0];
    units.len() >= 3
        && first <= 0x7f
        && u8::try_from(first).is_ok_and(|byte| byte.is_ascii_alphabetic())
        && units[1] == u16::from(b':')
        && is_separator(units[2])
}

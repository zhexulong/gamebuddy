use crate::win;
use std::ffi::{c_void, OsString};
use std::io::{self, Read, Write};

const INVALID_SOCKET: usize = usize::MAX;
const MAX_SOCKET_PATH_BYTES: usize = 108;

#[repr(C)]
struct SockAddrUn {
    sun_family: u16,
    sun_path: [u8; MAX_SOCKET_PATH_BYTES],
}

pub fn run(args: &[OsString]) -> i32 {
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
    let startup = unsafe { win::wsa_startup(0x0202, wsa_data.as_mut_ptr() as *mut c_void) };
    if startup != 0 {
        return 2;
    }

    let handle = unsafe { win::socket(win::AF_UNIX, win::SOCK_STREAM, 0) };
    if handle == INVALID_SOCKET {
        let _ = unsafe { win::wsa_get_last_error() };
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
    let address_length = (2 + path_bytes.len() + 1) as i32;
    let bind_result = unsafe {
        win::bind(
            handle,
            &address as *const SockAddrUn as *const c_void,
            address_length,
        )
    };
    if bind_result != 0 {
        let _ = unsafe { win::wsa_get_last_error() };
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
        unsafe {
            win::closesocket(handle);
            win::wsa_cleanup();
        }
        return 2;
    }

    let drained = drain_stdin();
    unsafe {
        win::closesocket(handle);
        win::wsa_cleanup();
    }
    if drained {
        0
    } else {
        2
    }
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
        && (first as u8).is_ascii_alphabetic()
        && units[1] == u16::from(b':')
        && is_separator(units[2])
}

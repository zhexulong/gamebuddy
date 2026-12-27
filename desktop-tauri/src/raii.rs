use std::ffi::c_void;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, LocalFree};
use windows_sys::Win32::System::Registry::{HKEY, RegCloseKey};

// SAFETY: OwnedHandle uniquely owns a Win32 kernel handle; transferring ownership between threads cannot cause concurrent use.
unsafe impl Send for OwnedHandle {}
// SAFETY: OwnedHandle exposes only the immutable handle value through raw(); Win32 handles may be shared across threads.
unsafe impl Sync for OwnedHandle {}

pub(crate) struct OwnedHandle(HANDLE);

impl OwnedHandle {
    pub(crate) fn new(handle: HANDLE) -> Self {
        Self(handle)
    }

    pub(crate) fn raw(&self) -> HANDLE {
        self.0
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if self.0.is_null() || self.0 == INVALID_HANDLE_VALUE {
            return;
        }
        // SAFETY: OwnedHandle exclusively owns this valid Win32 handle and closes it exactly once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub(crate) struct LocalAllocGuard(*mut c_void);

impl LocalAllocGuard {
    pub(crate) fn new(pointer: *mut c_void) -> Self {
        Self(pointer)
    }

    pub(crate) fn raw(&self) -> *mut c_void {
        self.0
    }
}

impl Drop for LocalAllocGuard {
    fn drop(&mut self) {
        if self.0.is_null() {
            return;
        }
        // SAFETY: LocalAllocGuard exclusively owns this LocalAlloc-family allocation and frees it exactly once.
        unsafe {
            let _ = LocalFree(self.0);
        }
    }
}

pub(crate) struct RegKeyGuard(HKEY);

impl RegKeyGuard {
    pub(crate) fn new(key: HKEY) -> Self {
        Self(key)
    }

    pub(crate) fn raw(&self) -> HKEY {
        self.0
    }
}

impl Drop for RegKeyGuard {
    fn drop(&mut self) {
        if self.0.is_null() {
            return;
        }
        // SAFETY: RegKeyGuard exclusively owns this open registry key handle and closes it exactly once.
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

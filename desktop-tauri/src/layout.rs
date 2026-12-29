use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use crate::update::is_reparse;

pub(crate) const ROOT_REGISTRATION_SCHEMA: &str = "gamebuddy-windows-root-registration/v1";
pub(crate) const ROOT_REGISTRATION_SUBKEY: &str = r"Software\GameBuddy\Registration\v1";
pub(crate) const ROOT_REGISTRATION_SCHEMA_VALUE: &str = "schema";
pub(crate) const ROOT_REGISTRATION_PROGRAM_ROOT_VALUE: &str = "programRoot";
pub(crate) const ROOT_LAYOUT_SCHEMA: &str = "gamebuddy-windows-root-layout/v1";
pub(crate) const MUTABLE_ROOT_GROUP: &str = "GameBuddy";
pub(crate) const DATA_ROOT_DIRECTORY: &str = "data";
pub(crate) const OPERATIONAL_ROOT_DIRECTORY: &str = "operational";
pub(crate) const PRESENTATION_ROOT_DIRECTORY: &str = "presentation";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RegistryValueKind {
    String,
    ExpandString,
    Other(u32),
}

impl RegistryValueKind {
    pub(crate) fn from_raw(raw: u32) -> Self {
        match raw {
            1 => Self::String,
            2 => Self::ExpandString,
            other => Self::Other(other),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RegistrationValue {
    pub(crate) kind: RegistryValueKind,
    pub(crate) text: Option<String>,
}

impl RegistrationValue {
    pub(crate) fn string(text: impl Into<String>) -> Self {
        Self {
            kind: RegistryValueKind::String,
            text: Some(text.into()),
        }
    }

    #[cfg(test)]
    pub(crate) fn expand_string(text: impl Into<String>) -> Self {
        Self {
            kind: RegistryValueKind::ExpandString,
            text: Some(text.into()),
        }
    }

    #[cfg(test)]
    pub(crate) fn other(raw_kind: u32, text: Option<String>) -> Self {
        Self {
            kind: RegistryValueKind::Other(raw_kind),
            text,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RootRegistration {
    schema: String,
    program_root: String,
}

impl RootRegistration {
    pub(crate) fn schema(&self) -> &str {
        &self.schema
    }

    pub(crate) fn program_root(&self) -> &str {
        &self.program_root
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RootRegistrationError {
    StoreUnavailable,
    MissingValue(&'static str),
    WrongValueType(&'static str),
    EmptyValue(&'static str),
    UnsupportedSchema,
    ProgramRootNotFullyQualified,
}

impl fmt::Display for RootRegistrationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StoreUnavailable => write!(formatter, "root registration store is unavailable"),
            Self::MissingValue(name) => {
                write!(formatter, "root registration value is missing: {name}")
            }
            Self::WrongValueType(name) => {
                write!(
                    formatter,
                    "root registration value has the wrong type: {name}"
                )
            }
            Self::EmptyValue(name) => {
                write!(formatter, "root registration value is empty: {name}")
            }
            Self::UnsupportedSchema => write!(formatter, "root registration schema is unsupported"),
            Self::ProgramRootNotFullyQualified => {
                write!(
                    formatter,
                    "root registration programRoot is not fully qualified"
                )
            }
        }
    }
}

impl std::error::Error for RootRegistrationError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RootLayoutError {
    UnsupportedSchema,
    InvalidLocalApplicationData,
    LocalApplicationDataUnavailable,
    ProgramRootInvalid,
    OutsideLocalApplicationData,
    BoundaryUnavailable,
    BoundaryReparsePoint,
    BoundaryNotDirectory,
    BoundariesOverlap,
    OwnerVerificationFailed,
}

impl fmt::Display for RootLayoutError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema => write!(formatter, "root registration schema is unsupported"),
            Self::InvalidLocalApplicationData => {
                write!(
                    formatter,
                    "LocalApplicationData is not a fully qualified path"
                )
            }
            Self::LocalApplicationDataUnavailable => {
                write!(
                    formatter,
                    "LocalApplicationData is not an ordinary directory"
                )
            }
            Self::ProgramRootInvalid => {
                write!(formatter, "programRoot is not a fully qualified path")
            }
            Self::OutsideLocalApplicationData => {
                write!(formatter, "a root boundary is outside LocalApplicationData")
            }
            Self::BoundaryUnavailable => write!(formatter, "a root boundary is unavailable"),
            Self::BoundaryReparsePoint => {
                write!(formatter, "a root boundary crosses a reparse point")
            }
            Self::BoundaryNotDirectory => {
                write!(formatter, "a root boundary component is not a directory")
            }
            Self::BoundariesOverlap => write!(formatter, "root layout boundaries overlap"),
            Self::OwnerVerificationFailed => {
                write!(
                    formatter,
                    "a created mutable root is not owned by the current user"
                )
            }
        }
    }
}

impl std::error::Error for RootLayoutError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RootLayout {
    program: PathBuf,
    data: PathBuf,
    operational: PathBuf,
    presentation: PathBuf,
}

impl RootLayout {
    pub(crate) fn program_root(&self) -> &Path {
        &self.program
    }

    pub(crate) fn data_root(&self) -> &Path {
        &self.data
    }

    pub(crate) fn operational_root(&self) -> &Path {
        &self.operational
    }

    pub(crate) fn presentation_root(&self) -> &Path {
        &self.presentation
    }
}

pub(crate) fn is_fully_qualified_path(path: &str) -> bool {
    !path.is_empty()
        && !path.trim().is_empty()
        && path.trim() == path
        && !path.contains('\0')
        && Path::new(path).is_absolute()
}

pub(crate) fn canonicalize_absolute_path(path: &str) -> Option<PathBuf> {
    if !is_fully_qualified_path(path) {
        return None;
    }
    let absolute = std::path::absolute(Path::new(path)).ok()?;
    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(Component::RootDir.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return None;
                }
            }
            Component::Normal(segment) => normalized.push(segment),
        }
    }
    if normalized.as_os_str().is_empty() {
        return None;
    }
    Some(normalized)
}

pub(crate) fn canonicalize_path(path: &Path) -> Option<PathBuf> {
    canonicalize_absolute_path(path.to_str()?)
}

pub(crate) fn same_windows_path(left: &Path, right: &Path) -> bool {
    let left = left.to_string_lossy();
    let right = right.to_string_lossy();
    if cfg!(windows) {
        left.eq_ignore_ascii_case(&right)
    } else {
        left == right
    }
}

pub(crate) fn component_equals(left: Component<'_>, right: Component<'_>) -> bool {
    let left = left.as_os_str().to_string_lossy();
    let right = right.as_os_str().to_string_lossy();
    if cfg!(windows) {
        left.eq_ignore_ascii_case(&right)
    } else {
        left == right
    }
}

fn relative_normal_segments(base: &Path, candidate: &Path) -> Option<Vec<PathBuf>> {
    let base_components: Vec<Component<'_>> = base.components().collect();
    let candidate_components: Vec<Component<'_>> = candidate.components().collect();
    if candidate_components.len() < base_components.len() {
        return None;
    }
    for (base_component, candidate_component) in base_components.iter().zip(&candidate_components) {
        if !component_equals(*base_component, *candidate_component) {
            return None;
        }
    }
    let mut segments = Vec::new();
    for component in &candidate_components[base_components.len()..] {
        match component {
            Component::Normal(segment) => segments.push(PathBuf::from(segment)),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(segments)
}

pub(crate) fn path_is_within(candidate: &Path, ancestor: &Path) -> bool {
    relative_normal_segments(ancestor, candidate).is_some()
}

fn paths_overlap(first: &Path, second: &Path) -> bool {
    path_is_within(first, second) || path_is_within(second, first)
}

fn check_local_application_data(local: &Path) -> Result<(), RootLayoutError> {
    match fs::symlink_metadata(local) {
        Ok(metadata) if metadata.is_dir() && !is_reparse(&metadata) => Ok(()),
        _ => Err(RootLayoutError::LocalApplicationDataUnavailable),
    }
}

fn ensure_ordinary_directory(
    path: &Path,
    create_missing: bool,
    verify_owner: bool,
) -> Result<(), RootLayoutError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if is_reparse(&metadata) {
                Err(RootLayoutError::BoundaryReparsePoint)
            } else if !metadata.is_dir() {
                Err(RootLayoutError::BoundaryNotDirectory)
            } else {
                Ok(())
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if !create_missing {
                return Err(RootLayoutError::BoundaryUnavailable);
            }
            fs::create_dir(path).map_err(|_| RootLayoutError::BoundaryUnavailable)?;
            if verify_owner {
                let _ = ensure_current_user_owner(path);
                if !current_user_owns_directory(path) {
                    let _ = fs::remove_dir(path);
                    return Err(RootLayoutError::OwnerVerificationFailed);
                }
            }
            match fs::symlink_metadata(path) {
                Ok(metadata) if metadata.is_dir() && !is_reparse(&metadata) => Ok(()),
                Ok(metadata) if is_reparse(&metadata) => Err(RootLayoutError::BoundaryReparsePoint),
                _ => Err(RootLayoutError::BoundaryUnavailable),
            }
        }
        Err(_) => Err(RootLayoutError::BoundaryUnavailable),
    }
}

fn ensure_no_reparse_boundary(
    local: &Path,
    boundary: &Path,
    create_missing: bool,
    verify_owner: bool,
) -> Result<(), RootLayoutError> {
    check_local_application_data(local)?;
    let segments = relative_normal_segments(local, boundary)
        .ok_or(RootLayoutError::OutsideLocalApplicationData)?;
    let mut current = local.to_path_buf();
    for segment in segments {
        current.push(segment);
        ensure_ordinary_directory(&current, create_missing, verify_owner)?;
    }
    Ok(())
}

fn mutable_roots(local: &Path) -> Result<[PathBuf; 3], RootLayoutError> {
    let base = local.join(MUTABLE_ROOT_GROUP);
    let mut roots = Vec::with_capacity(3);
    for name in [
        DATA_ROOT_DIRECTORY,
        OPERATIONAL_ROOT_DIRECTORY,
        PRESENTATION_ROOT_DIRECTORY,
    ] {
        roots.push(
            canonicalize_path(&base.join(name))
                .ok_or(RootLayoutError::InvalidLocalApplicationData)?,
        );
    }
    Ok([roots[0].clone(), roots[1].clone(), roots[2].clone()])
}

pub(crate) fn derive(
    registration: &RootRegistration,
    local_application_data: &str,
) -> Result<RootLayout, RootLayoutError> {
    if registration.schema != ROOT_REGISTRATION_SCHEMA {
        return Err(RootLayoutError::UnsupportedSchema);
    }
    let local = canonicalize_absolute_path(local_application_data)
        .ok_or(RootLayoutError::InvalidLocalApplicationData)?;
    let program = canonicalize_absolute_path(&registration.program_root)
        .ok_or(RootLayoutError::ProgramRootInvalid)?;
    let [data, operational, presentation] = mutable_roots(&local)?;

    let boundaries = [&program, &data, &operational, &presentation];
    for boundary in boundaries {
        ensure_no_reparse_boundary(&local, boundary, false, false)?;
    }
    for left in 0..boundaries.len() {
        for right in (left + 1)..boundaries.len() {
            if paths_overlap(boundaries[left], boundaries[right]) {
                return Err(RootLayoutError::BoundariesOverlap);
            }
        }
    }
    Ok(RootLayout {
        program,
        data,
        operational,
        presentation,
    })
}

pub(crate) fn validate_on_disk(
    layout: &RootLayout,
    local_application_data: &str,
) -> Result<(), RootLayoutError> {
    let local = canonicalize_absolute_path(local_application_data)
        .ok_or(RootLayoutError::InvalidLocalApplicationData)?;
    let boundaries = [
        &layout.program,
        &layout.data,
        &layout.operational,
        &layout.presentation,
    ];
    for boundary in boundaries {
        ensure_no_reparse_boundary(&local, boundary, false, false)?;
    }
    for left in 0..boundaries.len() {
        for right in (left + 1)..boundaries.len() {
            if paths_overlap(boundaries[left], boundaries[right]) {
                return Err(RootLayoutError::BoundariesOverlap);
            }
        }
    }
    Ok(())
}

pub(crate) fn provision_mutable_roots(
    registration: &RootRegistration,
    local_application_data: &str,
) -> Result<(), RootLayoutError> {
    if registration.schema != ROOT_REGISTRATION_SCHEMA {
        return Err(RootLayoutError::UnsupportedSchema);
    }
    let local = canonicalize_absolute_path(local_application_data)
        .ok_or(RootLayoutError::InvalidLocalApplicationData)?;
    let [data, operational, presentation] = mutable_roots(&local)?;
    for boundary in [&data, &operational, &presentation] {
        ensure_no_reparse_boundary(&local, boundary, true, true)?;
    }
    Ok(())
}

fn parse_required_string(
    values: &BTreeMap<String, RegistrationValue>,
    name: &'static str,
) -> Result<String, RootRegistrationError> {
    let stored = values
        .get(name)
        .ok_or(RootRegistrationError::MissingValue(name))?;
    if stored.kind != RegistryValueKind::String {
        return Err(RootRegistrationError::WrongValueType(name));
    }
    let text = stored
        .text
        .as_deref()
        .ok_or(RootRegistrationError::EmptyValue(name))?;
    if text.trim().is_empty() {
        return Err(RootRegistrationError::EmptyValue(name));
    }
    Ok(text.to_owned())
}

pub(crate) fn parse_registration_values(
    values: &BTreeMap<String, RegistrationValue>,
) -> Result<RootRegistration, RootRegistrationError> {
    let schema = parse_required_string(values, ROOT_REGISTRATION_SCHEMA_VALUE)?;
    let program_root = parse_required_string(values, ROOT_REGISTRATION_PROGRAM_ROOT_VALUE)?;
    if schema != ROOT_REGISTRATION_SCHEMA {
        return Err(RootRegistrationError::UnsupportedSchema);
    }
    if !is_fully_qualified_path(&program_root) {
        return Err(RootRegistrationError::ProgramRootNotFullyQualified);
    }
    Ok(RootRegistration {
        schema,
        program_root,
    })
}

#[cfg(windows)]
pub(crate) fn read_current_user_root_registration()
-> Result<RootRegistration, RootRegistrationError> {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_READ, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE, RegOpenKeyExW,
        RegQueryValueExW,
    };

    use crate::raii::RegKeyGuard;

    fn query_value(key: HKEY, name: &str) -> Result<Option<RegistrationValue>, ()> {
        let wide_name: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        let mut value_type: REG_VALUE_TYPE = 0;
        let mut size: u32 = 0;
        // SAFETY: key is an open registry key and wide_name is NUL-terminated; data is null while querying size.
        let first = unsafe {
            RegQueryValueExW(
                key,
                wide_name.as_ptr(),
                std::ptr::null(),
                &mut value_type,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if first == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if first != ERROR_SUCCESS {
            return Err(());
        }
        let mut buffer = vec![0_u8; size as usize];
        let mut data_size = size;
        // SAFETY: key is open and wide_name is NUL-terminated; buffer can hold size bytes and data_size is valid.
        let second = unsafe {
            RegQueryValueExW(
                key,
                wide_name.as_ptr(),
                std::ptr::null(),
                &mut value_type,
                buffer.as_mut_ptr(),
                &mut data_size,
            )
        };
        if second != ERROR_SUCCESS {
            return Err(());
        }
        let kind = RegistryValueKind::from_raw(value_type);
        if value_type == REG_SZ || value_type == REG_EXPAND_SZ {
            let text = if data_size.is_multiple_of(2) {
                let units: Vec<u16> = buffer[..data_size as usize]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                    .collect();
                let trimmed = match units.last() {
                    Some(0) => &units[..units.len() - 1],
                    _ => &units[..],
                };
                Some(String::from_utf16(trimmed).map_err(|_| ())?)
            } else {
                return Err(());
            };
            return Ok(Some(RegistrationValue { kind, text }));
        }
        Ok(Some(RegistrationValue { kind, text: None }))
    }

    // SAFETY: Registry registration read uses a NUL-terminated subkey path; the opened HKEY is owned by RegKeyGuard and closed on every return path.
    unsafe {
        let subkey: Vec<u16> = ROOT_REGISTRATION_SUBKEY
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut key: HKEY = std::ptr::null_mut();
        let opened = RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut key);
        if opened != ERROR_SUCCESS {
            return Err(RootRegistrationError::StoreUnavailable);
        }
        let key = RegKeyGuard::new(key);
        let mut values = BTreeMap::new();
        for name in [
            ROOT_REGISTRATION_SCHEMA_VALUE,
            ROOT_REGISTRATION_PROGRAM_ROOT_VALUE,
        ] {
            match query_value(key.raw(), name) {
                Ok(Some(value)) => {
                    values.insert(name.to_owned(), value);
                }
                Ok(None) => {}
                Err(()) => {
                    return Err(RootRegistrationError::StoreUnavailable);
                }
            }
        }
        parse_registration_values(&values)
    }
}

#[cfg(windows)]
fn with_current_token_user_sid<R>(f: impl FnOnce(*mut core::ffi::c_void) -> R) -> Option<R> {
    use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TokenUser};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    use crate::raii::OwnedHandle;

    // SAFETY: OpenProcessToken and GetTokenInformation operate on the current process handle with a stack slot and sized heap buffer.
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        let token = OwnedHandle::new(token);
        let mut required = 0_u32;
        let _ = GetTokenInformation(
            token.raw(),
            TokenUser,
            std::ptr::null_mut(),
            0,
            &mut required,
        );
        if required == 0 {
            return None;
        }
        let mut buffer: Vec<u64> = vec![0; (required as usize).div_ceil(8)];
        if GetTokenInformation(
            token.raw(),
            TokenUser,
            buffer.as_mut_ptr() as *mut core::ffi::c_void,
            required,
            &mut required,
        ) == 0
        {
            return None;
        }
        let token_user = &*(buffer.as_ptr() as *const windows_sys::Win32::Security::TOKEN_USER);
        if token_user.User.Sid.is_null() {
            return None;
        }
        Some(f(token_user.User.Sid))
    }
}

#[cfg(windows)]
fn ensure_current_user_owner(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;

    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Security::Authorization::{SE_FILE_OBJECT, SetNamedSecurityInfoW};
    use windows_sys::Win32::Security::OWNER_SECURITY_INFORMATION;

    if !path.is_dir() {
        return false;
    }
    let mut wide_path: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    with_current_token_user_sid(|user_sid| {
        // SAFETY: `wide_path` is a mutable NUL-terminated UTF-16 path and `user_sid` is a live TokenUser SID for this call.
        let status = unsafe {
            SetNamedSecurityInfoW(
                wide_path.as_mut_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                user_sid,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        status == ERROR_SUCCESS
    })
    .unwrap_or(false)
}

#[cfg(not(windows))]
fn ensure_current_user_owner(_path: &Path) -> bool {
    false
}

#[cfg(windows)]
fn current_user_owns_directory(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;

    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{EqualSid, IsValidSid, OWNER_SECURITY_INFORMATION};

    use crate::raii::LocalAllocGuard;

    // SAFETY: GetNamedSecurityInfoW receives a NUL-terminated path and checked owner SID pointer owned by LocalAllocGuard.
    unsafe {
        let wide_path: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut owner_sid: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut descriptor = std::ptr::null_mut();
        let status = GetNamedSecurityInfoW(
            wide_path.as_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner_sid,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut descriptor,
        );
        let _descriptor = LocalAllocGuard::new(descriptor);
        if status != ERROR_SUCCESS || owner_sid.is_null() || IsValidSid(owner_sid) == 0 {
            return false;
        }
        with_current_token_user_sid(|user_sid| EqualSid(owner_sid, user_sid) != 0).unwrap_or(false)
    }
}

#[cfg(not(windows))]
fn current_user_owns_directory(_path: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Scratch {
        path: PathBuf,
        local: PathBuf,
        program: PathBuf,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "gamebuddy-layout-test-{name}-{}-{stamp}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            let local = path.join("LocalAppData");
            let program = local.join("Programs").join("GameBuddy");
            fs::create_dir_all(&local).unwrap();
            fs::create_dir_all(&program).unwrap();
            Self {
                path,
                local,
                program,
            }
        }

        fn create_mutable_roots(&self) {
            for name in ["data", "operational", "presentation"] {
                fs::create_dir_all(self.local.join("GameBuddy").join(name)).unwrap();
            }
        }

        fn registration(&self) -> RootRegistration {
            RootRegistration {
                schema: ROOT_REGISTRATION_SCHEMA.to_owned(),
                program_root: self.program.to_string_lossy().into_owned(),
            }
        }

        fn local_text(&self) -> String {
            self.local.to_string_lossy().into_owned()
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn values(
        schema: RegistrationValue,
        program_root: RegistrationValue,
    ) -> BTreeMap<String, RegistrationValue> {
        let mut map = BTreeMap::new();
        map.insert(ROOT_REGISTRATION_SCHEMA_VALUE.to_owned(), schema);
        map.insert(
            ROOT_REGISTRATION_PROGRAM_ROOT_VALUE.to_owned(),
            program_root,
        );
        map
    }

    fn create_junction(link: &Path, target: &Path) {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .status()
            .unwrap();
        assert!(status.success(), "junction creation failed");
    }

    #[test]
    fn registration_constants_and_kind_mapping_match_windows_registry_values() {
        assert_eq!(
            ROOT_REGISTRATION_SUBKEY,
            r"Software\GameBuddy\Registration\v1"
        );
        assert_eq!(ROOT_LAYOUT_SCHEMA, "gamebuddy-windows-root-layout/v1");
        assert_eq!(RegistryValueKind::from_raw(1), RegistryValueKind::String);
        assert_eq!(
            RegistryValueKind::from_raw(2),
            RegistryValueKind::ExpandString
        );
        assert_eq!(RegistryValueKind::from_raw(4), RegistryValueKind::Other(4));
        assert!(
            RootRegistrationError::StoreUnavailable
                .to_string()
                .contains("unavailable")
        );
        let _ = read_current_user_root_registration();
    }

    #[test]
    fn registration_parser_accepts_valid_values_and_ignores_extra_values() {
        let mut map = values(
            RegistrationValue::string(ROOT_REGISTRATION_SCHEMA),
            RegistrationValue::string(r"C:\Users\player\AppData\Local\Programs\GameBuddy"),
        );
        map.insert("extra".to_owned(), RegistrationValue::string("ignored"));
        let parsed = parse_registration_values(&map).unwrap();
        assert_eq!(parsed.schema(), ROOT_REGISTRATION_SCHEMA);
        assert_eq!(
            parsed.program_root(),
            r"C:\Users\player\AppData\Local\Programs\GameBuddy"
        );
    }

    #[test]
    fn registration_parser_rejects_missing_and_whitespace_values() {
        assert_eq!(
            parse_registration_values(&BTreeMap::new()),
            Err(RootRegistrationError::MissingValue("schema"))
        );
        let mut missing_program = values(
            RegistrationValue::string(ROOT_REGISTRATION_SCHEMA),
            RegistrationValue::string("C:\\GameBuddy"),
        );
        missing_program.remove(ROOT_REGISTRATION_PROGRAM_ROOT_VALUE);
        assert_eq!(
            parse_registration_values(&missing_program),
            Err(RootRegistrationError::MissingValue("programRoot"))
        );
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::string("   "),
                RegistrationValue::string("C:\\GameBuddy"),
            )),
            Err(RootRegistrationError::EmptyValue("schema"))
        );
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::string(ROOT_REGISTRATION_SCHEMA),
                RegistrationValue::string("\t"),
            )),
            Err(RootRegistrationError::EmptyValue("programRoot"))
        );
    }

    #[test]
    fn registration_parser_rejects_wrong_types_and_expand_string_values() {
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::expand_string(ROOT_REGISTRATION_SCHEMA),
                RegistrationValue::string("C:\\GameBuddy"),
            )),
            Err(RootRegistrationError::WrongValueType("schema"))
        );
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::string(ROOT_REGISTRATION_SCHEMA),
                RegistrationValue::expand_string(r"%LOCALAPPDATA%\GameBuddy\program"),
            )),
            Err(RootRegistrationError::WrongValueType("programRoot"))
        );
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::other(4, Some("C:\\GameBuddy".to_owned())),
                RegistrationValue::string("C:\\GameBuddy"),
            )),
            Err(RootRegistrationError::WrongValueType("schema"))
        );
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::string(ROOT_REGISTRATION_SCHEMA),
                RegistrationValue::string("%LOCALAPPDATA%\\GameBuddy\\program"),
            )),
            Err(RootRegistrationError::ProgramRootNotFullyQualified)
        );
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::string(ROOT_REGISTRATION_SCHEMA),
                RegistrationValue::string(r"GameBuddy\program"),
            )),
            Err(RootRegistrationError::ProgramRootNotFullyQualified)
        );
        assert_eq!(
            parse_registration_values(&values(
                RegistrationValue::string("gamebuddy-windows-root-registration/v2"),
                RegistrationValue::string("C:\\GameBuddy"),
            )),
            Err(RootRegistrationError::UnsupportedSchema)
        );
    }

    #[test]
    fn derivation_yields_four_non_overlapping_absolute_roots_under_local_application_data() {
        let scratch = Scratch::new("derive");
        scratch.create_mutable_roots();
        let layout = derive(&scratch.registration(), &scratch.local_text()).unwrap();
        assert_eq!(
            layout.data_root(),
            canonicalize_path(&scratch.local.join("GameBuddy").join("data")).unwrap()
        );
        assert_eq!(
            layout.operational_root(),
            canonicalize_path(&scratch.local.join("GameBuddy").join("operational")).unwrap()
        );
        assert_eq!(
            layout.presentation_root(),
            canonicalize_path(&scratch.local.join("GameBuddy").join("presentation")).unwrap()
        );
        assert_eq!(
            layout.program_root(),
            canonicalize_path(&scratch.program).unwrap()
        );
        let roots = [
            layout.program_root(),
            layout.data_root(),
            layout.operational_root(),
            layout.presentation_root(),
        ];
        for root in roots {
            assert!(path_is_within(
                root,
                &canonicalize_path(&scratch.local).unwrap()
            ));
            assert!(root.is_absolute());
        }
        for left in 0..roots.len() {
            for right in (left + 1)..roots.len() {
                assert!(!paths_overlap(roots[left], roots[right]));
            }
        }
        validate_on_disk(&layout, &scratch.local_text()).unwrap();
    }

    #[test]
    fn derivation_rejects_unsupported_schema_and_invalid_registration_program_root() {
        let scratch = Scratch::new("schema");
        scratch.create_mutable_roots();
        let mut registration = scratch.registration();
        registration.schema = "gamebuddy-windows-root-registration/v2".to_owned();
        assert_eq!(
            derive(&registration, &scratch.local_text()),
            Err(RootLayoutError::UnsupportedSchema)
        );
        let mut registration = scratch.registration();
        registration.program_root = r"relative\program".to_owned();
        assert_eq!(
            derive(&registration, &scratch.local_text()),
            Err(RootLayoutError::ProgramRootInvalid)
        );
        let mut registration = scratch.registration();
        registration.program_root = r"C:\Other\Programs\GameBuddy".to_owned();
        assert_eq!(
            derive(&registration, &scratch.local_text()),
            Err(RootLayoutError::OutsideLocalApplicationData)
        );
    }

    #[test]
    fn derivation_rejects_invalid_local_application_data() {
        let scratch = Scratch::new("local-invalid");
        scratch.create_mutable_roots();
        assert_eq!(
            derive(&scratch.registration(), r"not-absolute"),
            Err(RootLayoutError::InvalidLocalApplicationData)
        );
        assert_eq!(
            derive(&scratch.registration(), "  "),
            Err(RootLayoutError::InvalidLocalApplicationData)
        );
        let missing_local = scratch.path.join("missing-local");
        assert_eq!(
            derive(&scratch.registration(), &missing_local.to_string_lossy()),
            Err(RootLayoutError::LocalApplicationDataUnavailable)
        );
    }

    #[test]
    fn derivation_rejects_missing_non_directory_and_reparse_boundaries() {
        let scratch = Scratch::new("boundaries");
        scratch.create_mutable_roots();
        fs::remove_dir(scratch.local.join("GameBuddy").join("data")).unwrap();
        assert_eq!(
            derive(&scratch.registration(), &scratch.local_text()),
            Err(RootLayoutError::BoundaryUnavailable)
        );
        fs::create_dir(scratch.local.join("GameBuddy").join("data")).unwrap();
        fs::remove_dir(scratch.local.join("GameBuddy").join("operational")).unwrap();
        fs::write(
            scratch.local.join("GameBuddy").join("operational"),
            b"not a directory",
        )
        .unwrap();
        assert_eq!(
            derive(&scratch.registration(), &scratch.local_text()),
            Err(RootLayoutError::BoundaryNotDirectory)
        );
        fs::remove_file(scratch.local.join("GameBuddy").join("operational")).unwrap();
        fs::create_dir(scratch.local.join("GameBuddy").join("operational")).unwrap();

        let target = scratch.path.join("junction-target");
        fs::create_dir(&target).unwrap();
        let presentation = scratch.local.join("GameBuddy").join("presentation");
        fs::remove_dir(&presentation).unwrap();
        create_junction(&presentation, &target);
        assert_eq!(
            derive(&scratch.registration(), &scratch.local_text()),
            Err(RootLayoutError::BoundaryReparsePoint)
        );
    }

    #[test]
    fn derivation_rejects_program_root_overlapping_a_mutable_root() {
        let scratch = Scratch::new("overlap");
        scratch.create_mutable_roots();
        let mut registration = scratch.registration();
        registration.program_root = scratch
            .local
            .join("GameBuddy")
            .join("data")
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            derive(&registration, &scratch.local_text()),
            Err(RootLayoutError::BoundariesOverlap)
        );
        let mut registration = scratch.registration();
        registration.program_root = scratch
            .local
            .join("GameBuddy")
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            derive(&registration, &scratch.local_text()),
            Err(RootLayoutError::BoundariesOverlap)
        );
        let mut registration = scratch.registration();
        registration.program_root = scratch.program.to_string_lossy().into_owned();
        let mut layout = derive(&registration, &scratch.local_text()).unwrap();
        layout.data = layout.program.clone();
        assert_eq!(
            validate_on_disk(&layout, &scratch.local_text()),
            Err(RootLayoutError::BoundariesOverlap)
        );
    }

    #[test]
    fn validation_on_disk_rejects_missing_and_reparse_boundaries() {
        let scratch = Scratch::new("validate");
        scratch.create_mutable_roots();
        let layout = derive(&scratch.registration(), &scratch.local_text()).unwrap();
        let target = scratch.path.join("validation-target");
        fs::create_dir(&target).unwrap();
        let data = scratch.local.join("GameBuddy").join("data");
        fs::remove_dir(&data).unwrap();
        create_junction(&data, &target);
        assert_eq!(
            validate_on_disk(&layout, &scratch.local_text()),
            Err(RootLayoutError::BoundaryReparsePoint)
        );
        fs::remove_dir(&data).unwrap();
        assert_eq!(
            validate_on_disk(&layout, &scratch.local_text()),
            Err(RootLayoutError::BoundaryUnavailable)
        );
    }

    #[test]
    fn provisioning_creates_only_mutable_roots_idempotently_and_never_creates_program_root() {
        let scratch = Scratch::new("provision");
        let program_parent = scratch.program.parent().unwrap().to_path_buf();
        fs::remove_dir_all(&scratch.program).unwrap();
        fs::remove_dir(&program_parent).unwrap();
        provision_mutable_roots(&scratch.registration(), &scratch.local_text()).unwrap();
        for name in ["data", "operational", "presentation"] {
            assert!(is_ordinary_directory_for_test(
                &scratch.local.join("GameBuddy").join(name)
            ));
        }
        assert!(!scratch.program.exists());
        assert!(!program_parent.exists());

        let sentinel = scratch
            .local
            .join("GameBuddy")
            .join("data")
            .join("marker.txt");
        fs::write(&sentinel, b"keep").unwrap();
        provision_mutable_roots(&scratch.registration(), &scratch.local_text()).unwrap();
        assert_eq!(fs::read(&sentinel).unwrap(), b"keep");

        let derive_registration = scratch.registration();
        let layout = derive(&derive_registration, &scratch.local_text());
        assert_eq!(layout, Err(RootLayoutError::BoundaryUnavailable));
    }

    #[test]
    fn provisioning_refuses_reparse_boundary_and_does_not_adopt_it() {
        let scratch = Scratch::new("provision-reparse");
        fs::create_dir_all(scratch.local.join("GameBuddy")).unwrap();
        let target = scratch.path.join("provision-target");
        fs::create_dir(&target).unwrap();
        let data = scratch.local.join("GameBuddy").join("data");
        create_junction(&data, &target);
        assert_eq!(
            provision_mutable_roots(&scratch.registration(), &scratch.local_text()),
            Err(RootLayoutError::BoundaryReparsePoint)
        );
        assert!(is_ordinary_directory_for_test(&target));
    }

    fn is_ordinary_directory_for_test(path: &Path) -> bool {
        match fs::symlink_metadata(path) {
            Ok(metadata) => metadata.is_dir() && !is_reparse(&metadata),
            Err(_) => false,
        }
    }

    #[cfg(windows)]
    #[test]
    fn ensure_current_user_owner_succeeds_for_directory_and_rejects_missing() {
        let scratch = Scratch::new("ensure-owner");
        assert!(ensure_current_user_owner(&scratch.local));
        assert!(current_user_owns_directory(&scratch.local));
        assert!(!ensure_current_user_owner(&scratch.path.join("missing")));
    }
}

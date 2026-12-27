use crate::layout::{
    MARKER_PROGRAM_ROOT_VALUE_NAME, MARKER_SCHEMA_VALUE_NAME, MARKER_SUB_KEY, PRODUCT_DISPLAY_NAME,
    PRODUCT_PUBLISHER, REGISTRATION_SCHEMA_VERSION, SetupLayout, UNINSTALL_SUB_KEY,
};
use crate::win;
use std::collections::BTreeMap;
use std::ptr;
use std::sync::Mutex;

pub const LEGACY_UNINSTALL_SUB_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy.Setup";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegistrationError;

pub trait RegistrationStore {
    fn write(&self, layout: &SetupLayout, display_version: &str) -> Result<(), RegistrationError>;
    fn remove(&self) -> Result<(), RegistrationError>;
}

trait KeyBackend {
    fn ensure_key(&self, subkey: &str) -> Result<(), RegistrationError>;
    fn set_string(&self, subkey: &str, name: &str, value: &str) -> Result<(), RegistrationError>;
    fn delete_tree(&self, subkey: &str) -> Result<(), RegistrationError>;
    fn key_is_empty(&self, subkey: &str) -> Result<Option<bool>, RegistrationError>;
}

#[derive(Default)]
struct StoreCore<B: KeyBackend> {
    backend: B,
}

impl<B: KeyBackend> StoreCore<B> {
    fn write(&self, layout: &SetupLayout, display_version: &str) -> Result<(), RegistrationError> {
        self.backend.ensure_key(MARKER_SUB_KEY)?;
        self.backend.set_string(
            MARKER_SUB_KEY,
            MARKER_SCHEMA_VALUE_NAME,
            REGISTRATION_SCHEMA_VERSION,
        )?;
        let program_root = layout.program_root.to_string_lossy();
        self.backend.set_string(
            MARKER_SUB_KEY,
            MARKER_PROGRAM_ROOT_VALUE_NAME,
            &program_root,
        )?;

        self.backend.delete_tree(UNINSTALL_SUB_KEY)?;
        self.backend.delete_tree(LEGACY_UNINSTALL_SUB_KEY)?;
        self.backend.ensure_key(UNINSTALL_SUB_KEY)?;
        let uninstaller = layout.uninstaller_path();
        let uninstall_string = format!("\"{}\" --uninstall", uninstaller.to_string_lossy());
        self.backend
            .set_string(UNINSTALL_SUB_KEY, "DisplayName", PRODUCT_DISPLAY_NAME)?;
        self.backend
            .set_string(UNINSTALL_SUB_KEY, "Publisher", PRODUCT_PUBLISHER)?;
        self.backend
            .set_string(UNINSTALL_SUB_KEY, "DisplayVersion", display_version)?;
        self.backend
            .set_string(UNINSTALL_SUB_KEY, "InstallLocation", &program_root)?;
        self.backend
            .set_string(UNINSTALL_SUB_KEY, "UninstallString", &uninstall_string)?;
        Ok(())
    }

    fn remove(&self) -> Result<(), RegistrationError> {
        self.backend.delete_tree(UNINSTALL_SUB_KEY)?;
        self.backend.delete_tree(LEGACY_UNINSTALL_SUB_KEY)?;
        self.backend.delete_tree(MARKER_SUB_KEY)?;
        self.prune_empty_ancestors(r"Software\GameBuddy\Registration")?;
        self.prune_empty_ancestors(r"Software\GameBuddy")?;
        Ok(())
    }

    fn prune_empty_ancestors(&self, subkey: &str) -> Result<(), RegistrationError> {
        if self.backend.key_is_empty(subkey)? == Some(true) {
            self.backend.delete_tree(subkey)?;
        }
        Ok(())
    }
}

struct HkcuBackend;

struct RegKey(win::Handle);

impl Drop for RegKey {
    fn drop(&mut self) {
        if self.0 != 0 {
            // SAFETY: `self.0` is a non-zero registry key handle owned solely by this `RegKey`.
            unsafe {
                win::reg_close_key(self.0);
            }
        }
    }
}

fn registry_result(code: i32) -> Result<(), RegistrationError> {
    if code == win::ERROR_SUCCESS {
        Ok(())
    } else {
        Err(RegistrationError)
    }
}

fn delete_absent_ok(code: i32) -> Result<(), RegistrationError> {
    if code == win::ERROR_SUCCESS
        || code == win::ERROR_FILE_NOT_FOUND
        || code == win::ERROR_PATH_NOT_FOUND
    {
        Ok(())
    } else {
        Err(RegistrationError)
    }
}

impl HkcuBackend {
    fn create_key(&self, subkey: &str) -> Result<RegKey, RegistrationError> {
        let wide = win::wide_str(subkey);
        let mut handle: win::Handle = 0;
        let mut disposition: u32 = 0;
        // SAFETY: `wide` is a null-terminated registry subkey path; HKEY_CURRENT_USER is a valid
        // predefined key and `handle`/`disposition` are writable output slots.
        let result = unsafe {
            win::reg_create_key_ex_w(
                win::HKEY_CURRENT_USER,
                wide.as_ptr(),
                0,
                ptr::null_mut(),
                0,
                win::KEY_READ | win::KEY_WRITE,
                ptr::null(),
                &mut handle,
                &mut disposition,
            )
        };
        registry_result(result)?;
        if handle == 0 {
            return Err(RegistrationError);
        }
        Ok(RegKey(handle))
    }
}

impl KeyBackend for HkcuBackend {
    fn ensure_key(&self, subkey: &str) -> Result<(), RegistrationError> {
        let _key = self.create_key(subkey)?;
        Ok(())
    }

    fn set_string(&self, subkey: &str, name: &str, value: &str) -> Result<(), RegistrationError> {
        let key = self.create_key(subkey)?;
        let name_wide = win::wide_str(name);
        let value_wide = win::wide_str(value);
        let data_length = u32::try_from(value_wide.len() * std::mem::size_of::<u16>())
            .map_err(|_| RegistrationError)?;
        // SAFETY: `key.0` is a live registry key handle, both wide strings are null-terminated,
        // and `data_length` is the byte length of the live `value_wide` buffer.
        let result = unsafe {
            win::reg_set_value_ex_w(
                key.0,
                name_wide.as_ptr(),
                0,
                win::REG_SZ,
                value_wide.as_ptr() as *const u8,
                data_length,
            )
        };
        registry_result(result)
    }

    fn delete_tree(&self, subkey: &str) -> Result<(), RegistrationError> {
        let wide = win::wide_str(subkey);
        // SAFETY: HKEY_CURRENT_USER is a valid predefined key and `wide` is null-terminated.
        let result = unsafe { win::reg_delete_tree_w(win::HKEY_CURRENT_USER, wide.as_ptr()) };
        delete_absent_ok(result)
    }

    fn key_is_empty(&self, subkey: &str) -> Result<Option<bool>, RegistrationError> {
        let wide = win::wide_str(subkey);
        let mut handle: win::Handle = 0;
        // SAFETY: HKEY_CURRENT_USER is a valid predefined key, `wide` is null-terminated, and
        // `handle` is a writable output slot initialized to zero.
        let open = unsafe {
            win::reg_open_key_ex_w(
                win::HKEY_CURRENT_USER,
                wide.as_ptr(),
                0,
                win::KEY_READ,
                &mut handle,
            )
        };
        if open == win::ERROR_FILE_NOT_FOUND || open == win::ERROR_PATH_NOT_FOUND {
            return Ok(None);
        }
        registry_result(open)?;
        if handle == 0 {
            return Err(RegistrationError);
        }
        let key = RegKey(handle);
        let mut subkeys: u32 = 0;
        let mut values: u32 = 0;
        // SAFETY: `key.0` is a live registry handle, and all optional output pointers are
        // intentionally null except the writable `subkeys` and `values` counters.
        let query = unsafe {
            win::reg_query_info_key_w(
                key.0,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut subkeys,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut values,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
            )
        };
        registry_result(query)?;
        Ok(Some(subkeys == 0 && values == 0))
    }
}

pub struct HkcuRegistrationStore {
    core: StoreCore<HkcuBackend>,
}

impl HkcuRegistrationStore {
    pub fn new() -> Self {
        Self {
            core: StoreCore {
                backend: HkcuBackend,
            },
        }
    }
}

impl Default for HkcuRegistrationStore {
    fn default() -> Self {
        Self::new()
    }
}

impl RegistrationStore for HkcuRegistrationStore {
    fn write(&self, layout: &SetupLayout, display_version: &str) -> Result<(), RegistrationError> {
        self.core.write(layout, display_version)
    }

    fn remove(&self) -> Result<(), RegistrationError> {
        self.core.remove()
    }
}

#[derive(Default)]
struct MemoryBackend {
    keys: Mutex<BTreeMap<String, BTreeMap<String, String>>>,
}

impl MemoryBackend {
    fn with_keys<T>(
        &self,
        action: impl FnOnce(&mut BTreeMap<String, BTreeMap<String, String>>) -> T,
    ) -> T {
        let mut guard = self
            .keys
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        action(&mut guard)
    }

    fn ensure_path(keys: &mut BTreeMap<String, BTreeMap<String, String>>, subkey: &str) {
        let mut prefix = String::new();
        for segment in subkey.split('\\') {
            if !prefix.is_empty() {
                prefix.push('\\');
            }
            prefix.push_str(segment);
            keys.entry(prefix.clone()).or_default();
        }
    }
}

impl KeyBackend for MemoryBackend {
    fn ensure_key(&self, subkey: &str) -> Result<(), RegistrationError> {
        self.with_keys(|keys| Self::ensure_path(keys, subkey));
        Ok(())
    }

    fn set_string(&self, subkey: &str, name: &str, value: &str) -> Result<(), RegistrationError> {
        self.with_keys(|keys| {
            Self::ensure_path(keys, subkey);
            keys.entry(subkey.to_owned())
                .or_default()
                .insert(name.to_owned(), value.to_owned());
        });
        Ok(())
    }

    fn delete_tree(&self, subkey: &str) -> Result<(), RegistrationError> {
        let prefix = format!("{}\\", subkey);
        self.with_keys(|keys| {
            keys.retain(|key, _| key != subkey && !key.starts_with(&prefix));
        });
        Ok(())
    }

    fn key_is_empty(&self, subkey: &str) -> Result<Option<bool>, RegistrationError> {
        let prefix = format!("{}\\", subkey);
        Ok(self.with_keys(|keys| {
            let values = keys.get(subkey)?;
            let has_child = keys.keys().any(|key| key.starts_with(&prefix));
            Some(values.is_empty() && !has_child)
        }))
    }
}

#[derive(Default)]
pub struct InMemoryRegistrationStore {
    core: StoreCore<MemoryBackend>,
}

impl InMemoryRegistrationStore {
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub fn value(&self, subkey: &str, name: &str) -> Option<String> {
        self.core.backend.with_keys(|keys| {
            keys.get(subkey)
                .and_then(|values| values.get(name))
                .cloned()
        })
    }

    #[cfg(test)]
    pub fn has_key(&self, subkey: &str) -> bool {
        self.core
            .backend
            .with_keys(|keys| keys.contains_key(subkey))
    }

    #[cfg(test)]
    pub fn ensure_test_key(&self, subkey: &str) {
        self.core
            .backend
            .ensure_key(subkey)
            .expect("ensure test key");
    }

    #[cfg(test)]
    pub fn set_test_value(&self, subkey: &str, name: &str, value: &str) {
        self.core
            .backend
            .set_string(subkey, name, value)
            .expect("set test value");
    }

    #[cfg(test)]
    pub fn keys_snapshot(&self) -> Vec<String> {
        self.core
            .backend
            .with_keys(|keys| keys.keys().cloned().collect())
    }
}

impl RegistrationStore for InMemoryRegistrationStore {
    fn write(&self, layout: &SetupLayout, display_version: &str) -> Result<(), RegistrationError> {
        self.core.write(layout, display_version)
    }

    fn remove(&self) -> Result<(), RegistrationError> {
        self.core.remove()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        KeyBackend, LEGACY_UNINSTALL_SUB_KEY, MARKER_SUB_KEY, RegistrationError, RegistrationStore,
        StoreCore, UNINSTALL_SUB_KEY,
    };
    use crate::layout::{
        MARKER_PROGRAM_ROOT_VALUE_NAME, MARKER_SCHEMA_VALUE_NAME, REGISTRATION_SCHEMA_VERSION,
        SetupLayout,
    };
    use crate::registry::InMemoryRegistrationStore;
    use crate::win::test_support::TempDir;
    use std::fs;

    const PERSISTENT_SOFTWARE_KEY: &str = r"Software\GameBuddy";

    fn layout_for(temp: &TempDir) -> SetupLayout {
        let local = temp.path().join("Local");
        fs::create_dir_all(&local).expect("local");
        SetupLayout::resolve(Some(&local)).expect("layout")
    }

    #[test]
    fn write_sets_marker_and_uninstall_values() {
        let temp = TempDir::new("registry-write");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "2.1.0").expect("write");
        assert_eq!(
            store
                .value(MARKER_SUB_KEY, MARKER_SCHEMA_VALUE_NAME)
                .as_deref(),
            Some(REGISTRATION_SCHEMA_VERSION)
        );
        assert_eq!(
            store
                .value(MARKER_SUB_KEY, MARKER_PROGRAM_ROOT_VALUE_NAME)
                .as_deref(),
            Some(layout.program_root.to_string_lossy().as_ref())
        );
        assert_eq!(
            store.value(UNINSTALL_SUB_KEY, "DisplayName").as_deref(),
            Some("GameBuddy")
        );
        assert_eq!(
            store.value(UNINSTALL_SUB_KEY, "Publisher").as_deref(),
            Some("GameBuddy")
        );
        assert_eq!(
            store.value(UNINSTALL_SUB_KEY, "DisplayVersion").as_deref(),
            Some("2.1.0")
        );
        assert_eq!(
            store.value(UNINSTALL_SUB_KEY, "InstallLocation").as_deref(),
            Some(layout.program_root.to_string_lossy().as_ref())
        );
        assert_eq!(
            store.value(UNINSTALL_SUB_KEY, "UninstallString").as_deref(),
            Some(
                format!(
                    "\"{}\" --uninstall",
                    layout.uninstaller_path().to_string_lossy()
                )
                .as_str()
            )
        );
    }

    #[test]
    fn upgrade_replaces_values_and_clears_stale_legacy_arp_entry() {
        let temp = TempDir::new("registry-upgrade");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("first write");
        store.set_test_value(UNINSTALL_SUB_KEY, "LegacyDotNetValue", "stale");
        store.set_test_value(LEGACY_UNINSTALL_SUB_KEY, "DisplayName", "GameBuddy .NET");
        store.write(&layout, "1.1.0").expect("upgrade");
        assert_eq!(
            store.value(UNINSTALL_SUB_KEY, "DisplayVersion").as_deref(),
            Some("1.1.0")
        );
        assert_eq!(store.value(UNINSTALL_SUB_KEY, "LegacyDotNetValue"), None);
        assert!(!store.has_key(LEGACY_UNINSTALL_SUB_KEY));
    }

    #[test]
    fn remove_prunes_empty_ancestors_and_clears_legacy_entry() {
        let temp = TempDir::new("registry-prune");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("write");
        store.set_test_value(LEGACY_UNINSTALL_SUB_KEY, "DisplayName", "legacy");
        store.remove().expect("remove");
        assert!(!store.has_key(UNINSTALL_SUB_KEY));
        assert!(!store.has_key(LEGACY_UNINSTALL_SUB_KEY));
        assert!(!store.has_key(MARKER_SUB_KEY));
        assert!(!store.has_key(r"Software\GameBuddy\Registration"));
        assert!(!store.has_key(PERSISTENT_SOFTWARE_KEY));
        store.remove().expect("idempotent remove");
    }

    #[test]
    fn remove_preserves_nonempty_product_sibling_keys() {
        let temp = TempDir::new("registry-sibling");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("write");
        store.set_test_value(r"Software\GameBuddy\Other", "value", "keep");
        store.remove().expect("remove");
        assert!(!store.has_key(r"Software\GameBuddy\Registration"));
        assert!(!store.has_key(MARKER_SUB_KEY));
        assert!(store.has_key(PERSISTENT_SOFTWARE_KEY));
        assert!(store.has_key(r"Software\GameBuddy\Other"));
        assert_eq!(
            store.value(r"Software\GameBuddy\Other", "value").as_deref(),
            Some("keep")
        );
    }

    #[test]
    fn remove_preserves_nonempty_registration_sibling_key() {
        let temp = TempDir::new("registry-registration-sibling");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("write");
        store.set_test_value(r"Software\GameBuddy\Registration\v2", "schema", "future");
        store.remove().expect("remove");
        assert!(!store.has_key(MARKER_SUB_KEY));
        assert!(!store.has_key(UNINSTALL_SUB_KEY));
        assert!(store.has_key(r"Software\GameBuddy\Registration"));
        assert!(store.has_key(r"Software\GameBuddy\Registration\v2"));
        assert!(store.has_key(PERSISTENT_SOFTWARE_KEY));
    }

    #[test]
    fn remove_keeps_product_key_when_it_has_values() {
        let temp = TempDir::new("registry-product-value");
        let layout = layout_for(&temp);
        let store = InMemoryRegistrationStore::new();
        store.write(&layout, "1.0.0").expect("write");
        store.set_test_value(PERSISTENT_SOFTWARE_KEY, "shared", "present");
        store.remove().expect("remove");
        assert!(store.has_key(PERSISTENT_SOFTWARE_KEY));
        assert_eq!(
            store.value(PERSISTENT_SOFTWARE_KEY, "shared").as_deref(),
            Some("present")
        );
        let keys = store.keys_snapshot();
        assert!(!keys.contains(&String::from(r"Software\GameBuddy\Registration")));
        assert!(
            !keys
                .iter()
                .any(|key| key.starts_with(r"Software\GameBuddy\Registration\"))
        );
    }

    struct FailingBackend;

    impl KeyBackend for FailingBackend {
        fn ensure_key(&self, _subkey: &str) -> Result<(), RegistrationError> {
            Err(RegistrationError)
        }
        fn set_string(
            &self,
            _subkey: &str,
            _name: &str,
            _value: &str,
        ) -> Result<(), RegistrationError> {
            Err(RegistrationError)
        }
        fn delete_tree(&self, _subkey: &str) -> Result<(), RegistrationError> {
            Err(RegistrationError)
        }
        fn key_is_empty(&self, _subkey: &str) -> Result<Option<bool>, RegistrationError> {
            Err(RegistrationError)
        }
    }

    #[test]
    fn failures_propagate_as_bounded_registration_error() {
        let temp = TempDir::new("registry-fail");
        let layout = layout_for(&temp);
        let core = StoreCore {
            backend: FailingBackend,
        };
        assert_eq!(core.write(&layout, "1.0.0"), Err(RegistrationError));
        assert_eq!(core.remove(), Err(RegistrationError));
    }
}

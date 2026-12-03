//! Khoá thiết bị lưu trong Windows Credential Manager (không ghi vào tệp thường).

use erp_assistant::engine::TokenStore;

const SERVICE: &str = "SVN ERP Assistant";
const USER: &str = "device-token";

pub struct CredentialStore;

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, USER).map_err(|error| error.to_string())
}

impl TokenStore for CredentialStore {
    fn load(&self) -> Option<String> {
        entry().ok()?.get_password().ok().filter(|token| !token.trim().is_empty())
    }

    fn save(&self, token: &str) -> Result<(), String> {
        entry()?.set_password(token).map_err(|error| error.to_string())
    }

    fn clear(&self) {
        if let Ok(entry) = entry() {
            let _ = entry.delete_credential();
        }
    }
}

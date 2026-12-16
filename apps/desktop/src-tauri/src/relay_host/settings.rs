//! Relay host configuration and identity, stored outside the CLI-shared
//! `config.json`: `~/.ccem/relay/host.json` (0600). The owner token and the
//! host static secret are encrypted with the install key, like API keys.
//!
//! Named dev instances only get a relay host when `CCEM_RELAY_HOST_DIR` is set,
//! so a worktree never borrows the installed app's relay identity.

use super::e2ee::{b64, unb64_fixed, KeyPair};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const HOST_DIR_ENV: &str = "CCEM_RELAY_HOST_DIR";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSettings {
    #[serde(default)]
    relay_url: Option<String>,
    #[serde(default)]
    route: super::route::RelayRoute,
    #[serde(default)]
    owner_token_enc: Option<String>,
    #[serde(default)]
    host_secret_enc: Option<String>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    allow_yolo: bool,
}

#[derive(Clone)]
pub struct RelaySettings {
    pub route: super::route::RelayRoute,
    pub relay_origin: Option<String>,
    pub owner_token: Option<String>,
    pub host_key: KeyPair,
    pub label: String,
    pub enabled: bool,
    pub allow_yolo: bool,
}

impl RelaySettings {
    pub fn is_configured(&self) -> bool {
        self.relay_origin.is_some() && self.owner_token.as_deref().is_some_and(|t| !t.is_empty())
    }
}

/// Where this instance keeps its relay identity, or None when disabled.
pub fn resolve_host_dir() -> Option<PathBuf> {
    let override_dir = std::env::var(HOST_DIR_ENV).ok().filter(|v| !v.trim().is_empty());
    let dev_instance = std::env::var("CCEM_DESKTOP_DEV_INSTANCE_ID")
        .ok()
        .is_some_and(|v| !v.trim().is_empty());
    resolve_host_dir_for(cfg!(debug_assertions), dev_instance, override_dir.as_deref(), dirs::home_dir())
}

fn resolve_host_dir_for(
    debug_assertions: bool,
    dev_instance: bool,
    override_dir: Option<&str>,
    home: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(dir) = override_dir {
        return Some(PathBuf::from(dir));
    }
    if debug_assertions && dev_instance {
        return None;
    }
    home.map(|home| home.join(".ccem").join("relay"))
}

/// Accept http(s) URLs and reduce to an origin (`scheme://host[:port]`).
pub fn normalize_relay_origin(value: &str) -> Result<String, String> {
    let url = tauri::Url::parse(value.trim()).map_err(|_| "RELAY_URL_INVALID".to_string())?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err("RELAY_URL_INVALID".to_string());
    }
    if url.host_str().is_none() {
        return Err("RELAY_URL_INVALID".to_string());
    }
    Ok(url.origin().ascii_serialization())
}

/// The owner token travels on the host socket, so plain http is only
/// accepted for loopback relays (local testing); everything else needs https.
pub fn require_secure_origin(origin: &str) -> Result<(), String> {
    let Some(rest) = origin.strip_prefix("http://") else { return Ok(()) };
    let host = rest.rsplit_once(':').map(|(h, _)| h).unwrap_or(rest);
    if matches!(host, "127.0.0.1" | "localhost" | "[::1]") {
        Ok(())
    } else {
        Err("RELAY_URL_INSECURE".to_string())
    }
}

pub fn websocket_url(origin: &str, path: &str) -> String {
    if let Some(rest) = origin.strip_prefix("https://") {
        format!("wss://{rest}{path}")
    } else if let Some(rest) = origin.strip_prefix("http://") {
        format!("ws://{rest}{path}")
    } else {
        format!("{origin}{path}")
    }
}

fn settings_path(dir: &Path) -> PathBuf {
    dir.join("host.json")
}

fn default_label() -> String {
    std::process::Command::new("scutil")
        .args(["--get", "ComputerName"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "CCEM Desktop".to_string())
}

pub fn write_private(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&tmp, content).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).map_err(|e| format!("rename {}: {e}", path.display()))
}

fn read_stored(dir: &Path) -> StoredSettings {
    fs::read_to_string(settings_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Load settings, creating and persisting the host identity on first use.
pub fn load(dir: &Path) -> Result<RelaySettings, String> {
    let mut stored = read_stored(dir);
    let host_key = match stored.host_secret_enc.as_deref() {
        Some(enc) if !enc.is_empty() => {
            let secret = crate::crypto::decrypt(enc)?;
            KeyPair::from_secret(unb64_fixed::<32>(&secret, "host secret")?)
        }
        _ => {
            let key = KeyPair::generate();
            stored.host_secret_enc = Some(crate::crypto::encrypt(&b64(&key.secret_bytes()))?);
            save_stored(dir, &stored)?;
            key
        }
    };
    let owner_token = match stored.owner_token_enc.as_deref() {
        Some(enc) if !enc.is_empty() => Some(crate::crypto::decrypt(enc)?),
        _ => None,
    };
    Ok(RelaySettings {
        route: stored.route.validate(stored.relay_url.as_deref().unwrap_or_default())?,
        relay_origin: stored.relay_url.clone(),
        owner_token,
        host_key,
        label: stored.label.clone().filter(|l| !l.trim().is_empty()).unwrap_or_else(default_label),
        enabled: stored.enabled,
        allow_yolo: stored.allow_yolo,
    })
}

fn save_stored(dir: &Path, stored: &StoredSettings) -> Result<(), String> {
    let text = serde_json::to_vec_pretty(stored).map_err(|e| e.to_string())?;
    write_private(&settings_path(dir), &text)
}

pub fn save(dir: &Path, settings: &RelaySettings) -> Result<(), String> {
    let stored = StoredSettings {
        relay_url: settings.relay_origin.clone(),
        route: settings.route.clone(),
        owner_token_enc: match settings.owner_token.as_deref() {
            Some(token) if !token.is_empty() => Some(crate::crypto::encrypt(token)?),
            _ => None,
        },
        host_secret_enc: Some(crate::crypto::encrypt(&b64(&settings.host_key.secret_bytes()))?),
        label: Some(settings.label.clone()),
        enabled: settings.enabled,
        allow_yolo: settings.allow_yolo,
    };
    save_stored(dir, &stored)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_instances_need_an_explicit_host_dir() {
        let home = Some(PathBuf::from("/Users/me"));
        assert_eq!(resolve_host_dir_for(true, true, None, home.clone()), None);
        assert_eq!(
            resolve_host_dir_for(true, true, Some("/tmp/wt/.artifacts/relay-host"), home.clone()),
            Some(PathBuf::from("/tmp/wt/.artifacts/relay-host"))
        );
        assert_eq!(
            resolve_host_dir_for(false, false, None, home.clone()),
            Some(PathBuf::from("/Users/me/.ccem/relay"))
        );
        assert_eq!(
            resolve_host_dir_for(true, false, None, home),
            Some(PathBuf::from("/Users/me/.ccem/relay"))
        );
    }

    #[test]
    fn relay_urls_normalize_to_origins() {
        assert_eq!(normalize_relay_origin("https://r.example.com/app/").unwrap(), "https://r.example.com");
        assert_eq!(normalize_relay_origin(" http://127.0.0.1:8080 ").unwrap(), "http://127.0.0.1:8080");
        assert!(normalize_relay_origin("ftp://x").is_err());
        assert!(normalize_relay_origin("relay.example.com").is_err());
        assert_eq!(websocket_url("https://r.example.com", "/v1/host"), "wss://r.example.com/v1/host");
        assert!(require_secure_origin("https://r.example.com").is_ok());
        assert!(require_secure_origin("http://127.0.0.1:38617").is_ok());
        assert!(require_secure_origin("http://localhost:3000").is_ok());
        assert_eq!(require_secure_origin("http://relay.example.com").unwrap_err(), "RELAY_URL_INSECURE");
        assert_eq!(require_secure_origin("http://192.168.1.9:3000").unwrap_err(), "RELAY_URL_INSECURE");
    }

    #[test]
    fn identity_persists_and_secrets_are_not_plaintext() {
        let dir = std::env::temp_dir().join(format!("ccem-relay-settings-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut first = load(&dir).unwrap();
        first.relay_origin = Some("https://relay.example.com".into());
        first.owner_token = Some("rt_secret_owner_token".into());
        assert!(first.route.is_direct());
        first.route.proxy_url = "http://127.0.0.1:17890".into();
        first.route.target_ip = "100.64.0.1".into();
        first.enabled = true;
        save(&dir, &first).unwrap();
        let raw = fs::read_to_string(dir.join("host.json")).unwrap();
        assert!(!raw.contains("rt_secret_owner_token"));
        assert!(!raw.contains(&b64(&first.host_key.secret_bytes())));
        let second = load(&dir).unwrap();
        assert_eq!(second.host_key.public, first.host_key.public);
        assert_eq!(second.owner_token.as_deref(), Some("rt_secret_owner_token"));
        assert!(second.enabled);
        assert_eq!(second.route.proxy_url, first.route.proxy_url);
        assert_eq!(second.route.target_ip, first.route.target_ip);
        let _ = fs::remove_dir_all(&dir);
    }
}

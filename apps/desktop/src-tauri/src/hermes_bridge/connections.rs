use super::*;

// Deliberately not Serialize: callers must build a public view without cipher.
#[derive(Clone, Debug)]
pub struct ConnectionRecord {
    pub account_ref: String,
    pub platform: String,
    pub label: String,
    pub cipher: String,
    pub configured_fields: Vec<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotProfile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_data_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
}

impl BotProfile {
    pub fn is_empty(&self) -> bool {
        self.name.is_none()
            && self.handle.is_none()
            && self.avatar_data_url.is_none()
            && self.open_url.is_none()
            && self.avatar_url.is_none()
    }

    pub fn merge_from(&mut self, newer: &BotProfile) {
        if newer.name.is_some() {
            self.name = newer.name.clone();
        }
        if newer.handle.is_some() {
            self.handle = newer.handle.clone();
        }
        if newer.avatar_data_url.is_some() {
            self.avatar_data_url = newer.avatar_data_url.clone();
            self.avatar_url = None;
        } else if self.avatar_data_url.is_none() && newer.avatar_url.is_some() {
            self.avatar_url = newer.avatar_url.clone();
        }
        if newer.open_url.is_some() {
            self.open_url = newer.open_url.clone();
        }
    }

    pub fn public_value(&self) -> Value {
        if self.name.is_none()
            && self.handle.is_none()
            && self.avatar_data_url.is_none()
            && self.open_url.is_none()
        {
            return Value::Null;
        }
        let mut map = serde_json::Map::new();
        if let Some(ref name) = self.name {
            map.insert("name".into(), json!(name));
        }
        if let Some(ref handle) = self.handle {
            map.insert("handle".into(), json!(handle));
        }
        if let Some(ref avatar) = self.avatar_data_url {
            map.insert("avatarDataUrl".into(), json!(avatar));
        }
        if let Some(ref url) = self.open_url {
            map.insert("openUrl".into(), json!(url));
        }
        Value::Object(map)
    }
}

fn clean_profile_text(value: Option<&str>, max_chars: usize) -> Option<String> {
    let trimmed = value?.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > max_chars
        || trimmed.chars().any(char::is_control)
    {
        return None;
    }
    Some(trimmed.to_owned())
}

fn clean_avatar_data_url(value: Option<&str>) -> Option<String> {
    let raw = value?.trim();
    if raw.len() > 32_768 {
        return None;
    }
    let body = ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,", "data:image/gif;base64,"]
        .iter()
        .find_map(|prefix| raw.strip_prefix(prefix))?;
    if body.len() < 16
        || !body
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return None;
    }
    Some(raw.to_owned())
}

fn clean_open_url(platform: &str, value: Option<&str>) -> Option<String> {
    let raw = clean_profile_text(value, 512)?;
    let url = reqwest::Url::parse(&raw).ok()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let host = url.host_str()?;
    match platform {
        "telegram" => {
            let username = url.path().strip_prefix('/')?;
            (host == "t.me"
                && url.query().is_none()
                && (5..=32).contains(&username.len())
                && username.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
            .then(|| format!("https://t.me/{username}"))
        }
        "feishu" => {
            if !matches!(host, "applink.feishu.cn" | "applink.larksuite.com")
                || url.path() != "/client/bot/open"
            {
                return None;
            }
            let pairs: Vec<_> = url.query_pairs().collect();
            if pairs.len() != 1 || pairs[0].0 != "appId" {
                return None;
            }
            let app_id = pairs[0].1.as_ref();
            ((4..=64).contains(&app_id.len())
                && app_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
            .then(|| format!("https://{host}/client/bot/open?appId={app_id}"))
        }
        "discord" => {
            let uid = url.path().strip_prefix("/users/")?;
            (host == "discord.com"
                && url.query().is_none()
                && (5..=30).contains(&uid.len())
                && uid.bytes().all(|b| b.is_ascii_digit()))
            .then(|| format!("https://discord.com/users/{uid}"))
        }
        "slack" => {
            let rest = url.path().strip_prefix("/client/")?;
            let (team, user) = rest.split_once('/')?;
            (host == "app.slack.com"
                && url.query().is_none()
                && !user.contains('/')
                && (5..=24).contains(&team.len())
                && (5..=24).contains(&user.len())
                && team.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
                && user.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()))
            .then(|| format!("https://app.slack.com/client/{team}/{user}"))
        }
        _ => None,
    }
}

fn clean_https_avatar_url(value: Option<&str>) -> Option<String> {
    let raw = clean_profile_text(value, 2048)?;
    let url = reqwest::Url::parse(&raw).ok()?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    Some(raw)
}

pub fn sanitize_bot_profile(platform: &str, value: &Value) -> BotProfile {
    let Some(obj) = value.as_object() else {
        return BotProfile::default();
    };
    let avatar_data_url = clean_avatar_data_url(obj.get("avatarDataUrl").and_then(Value::as_str));
    let avatar_url = if avatar_data_url.is_some() {
        None
    } else {
        clean_https_avatar_url(obj.get("avatarUrl").and_then(Value::as_str))
    };
    BotProfile {
        name: clean_profile_text(obj.get("name").and_then(Value::as_str), 120),
        handle: clean_profile_text(obj.get("handle").and_then(Value::as_str), 120),
        avatar_data_url,
        open_url: clean_open_url(platform, obj.get("openUrl").and_then(Value::as_str)),
        avatar_url,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(account: &str, platform: &str) -> Source {
        Source {
            account_ref: account.into(),
            platform: platform.into(),
            profile: "profile".into(),
            transport_profile: "transport".into(),
            user_id: "same-user".into(),
            chat_id: "same-chat".into(),
            thread_id: None,
            chat_type: "dm".into(),
        }
    }

    fn seed_legacy(store: &Store) {
        store
            .db
            .execute("DELETE FROM settings WHERE id='connectionsMigratedV1'", [])
            .unwrap();
        for (key, value) in [
            ("accountRef", "legacy-account"),
            ("platform", "wecom"),
            ("channelSecrets", "unchanged-encrypted-credentials"),
            ("configuredFields", "[\"WECOM_BOT_ID\",\"WECOM_SECRET\"]"),
            ("enabled", "true"),
        ] {
            store.set_setting(key, value).unwrap();
        }
    }

    #[test]
    fn legacy_migration_retains_identity_cipher_and_route_and_never_resurrects_removed_account() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        seed_legacy(&store);
        let source = source("legacy-account", "wecom");
        let route = store
            .approve_route(
                source.clone(),
                vec![root.path().to_string_lossy().into()],
                true,
                true,
            )
            .unwrap();
        drop(store);
        let mut store = Store::open(root.path()).unwrap();
        let connections = store.connections().unwrap();
        assert_eq!(connections.len(), 1);
        assert_eq!(connections[0].account_ref, "legacy-account");
        assert_eq!(connections[0].cipher, "unchanged-encrypted-credentials");
        assert!(connections[0].enabled);
        assert_eq!(
            connections[0].configured_fields,
            ["WECOM_BOT_ID", "WECOM_SECRET"]
        );
        assert_eq!(
            json!(store.route_for_account("legacy-account", &source).unwrap()),
            json!(route)
        );
        assert!(store.setting("channelSecrets").unwrap().is_none());
        store.remove_connection("legacy-account").unwrap();
        drop(store);
        let store = Store::open(root.path()).unwrap();
        assert!(store.connections().unwrap().is_empty());
        assert!(!store.routes().unwrap()[0].enabled);
    }

    #[test]
    fn failed_legacy_migration_keeps_original_config_for_retry() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        seed_legacy(&store);
        store.db.execute_batch("CREATE TRIGGER fail_migration BEFORE INSERT ON connections BEGIN SELECT RAISE(ABORT,'injected migration failure'); END;").unwrap();
        drop(store);
        assert!(Store::open(root.path())
            .err()
            .unwrap()
            .contains("injected migration failure"));
        let db = Connection::open(root.path().join("bridge.sqlite3")).unwrap();
        let cipher: String = db
            .query_row(
                "SELECT data FROM settings WHERE id='channelSecrets'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cipher, "unchanged-encrypted-credentials");
        assert_eq!(
            db.query_row(
                "SELECT COUNT(*) FROM settings WHERE id='connectionsMigratedV1'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER fail_migration").unwrap();
        drop(db);
        assert_eq!(
            Store::open(root.path())
                .unwrap()
                .connections()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn add_edit_stop_resume_and_remove_are_scoped_to_one_connection() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        let fields = ["TOKEN".into()];
        let a = store
            .save_connection(None, "test", Some("A"), "cipher-A", &fields, true)
            .unwrap();
        let source_a = source(&a.account_ref, "test");
        let route_a = store
            .approve_route(
                source_a.clone(),
                vec![root.path().to_string_lossy().into()],
                true,
                true,
            )
            .unwrap();
        let pending_a = store
            .prepare(&route_a, "input", "runtime", "continue A")
            .unwrap();
        let delivery_a =
            super::super::super::make_delivery(&route_a, "complete", "A completed".into());
        store
            .enqueue_page("seed-delivery", 1, &[delivery_a.clone()])
            .unwrap();

        // This is the same insert path used by QR and manual onboarding.
        let b = store
            .save_connection(None, "test", Some("B"), "cipher-B", &fields, true)
            .unwrap();
        assert_ne!(a.account_ref, b.account_ref);
        assert!(store.route_for_account(&a.account_ref, &source_a).is_ok());
        let source_b = source(&b.account_ref, "test");
        let route_b = store
            .approve_route(
                source_b.clone(),
                vec![root.path().to_string_lossy().into()],
                true,
                true,
            )
            .unwrap();
        let pending_b = store
            .prepare(&route_b, "input", "runtime", "continue B")
            .unwrap();
        assert!(
            store.route_for_account(&a.account_ref, &source_b).is_err(),
            "a token cannot claim b's source"
        );
        let renamed = store
            .save_connection(
                Some(&a.account_ref),
                "test",
                Some("Renamed A"),
                &a.cipher,
                &fields,
                false,
            )
            .unwrap();
        assert_eq!(renamed.account_ref, a.account_ref);
        assert_eq!(renamed.label, "Renamed A");
        assert_eq!(json!(store.route(&source_a).unwrap()), json!(route_a));

        store.set_connection_enabled(&a.account_ref, false).unwrap();
        assert!(store.route_for_account(&a.account_ref, &source_a).is_err());
        assert!(store.route_for_account(&b.account_ref, &source_b).is_ok());
        assert!(
            store.route(&source_a).unwrap().enabled,
            "stop preserves authorization"
        );
        assert_eq!(
            store.delivery(&delivery_a.id).unwrap().unwrap().status,
            "pending"
        );
        store.set_connection_enabled(&a.account_ref, true).unwrap();
        assert!(store.route_for_account(&a.account_ref, &source_a).is_ok());

        store
            .save_connection(
                Some(&a.account_ref),
                "test",
                None,
                "rotated-A",
                &fields,
                true,
            )
            .unwrap();
        assert!(store.route_for_account(&a.account_ref, &source_a).is_err());
        assert_eq!(
            store.delivery(&delivery_a.id).unwrap().unwrap().status,
            "revoked"
        );
        assert!(store
            .confirm(
                &route_a,
                "confirm",
                pending_a["challenge"].as_str().unwrap(),
                "runtime"
            )
            .is_err());
        assert!(
            store
                .confirm(
                    &route_b,
                    "confirm",
                    pending_b["challenge"].as_str().unwrap(),
                    "runtime"
                )
                .unwrap()
                .1
        );
        store.remove_connection(&a.account_ref).unwrap();
        assert_eq!(store.connections().unwrap().len(), 1);
        assert!(store.route_for_account(&b.account_ref, &source_b).is_ok());
        assert_eq!(store.connection(&b.account_ref).unwrap().cipher, "cipher-B");
        assert!(store.connection(&a.account_ref).is_err());
    }

    #[test]
    fn public_connection_view_never_contains_cipher_or_field_values() {
        let record = ConnectionRecord {
            account_ref: "account".into(),
            platform: "wecom".into(),
            label: "Bot".into(),
            cipher: "private-ciphertext-value".into(),
            configured_fields: vec!["WECOM_SECRET".into()],
            enabled: true,
        };
        let public = record.public_status();
        assert_eq!(public["configuredFields"], json!(["WECOM_SECRET"]));
        assert!(public.get("cipher").is_none());
        assert!(!public.to_string().contains("private-ciphertext-value"));
    }

    #[test]
    fn bot_profile_sanitizes_urls_persists_across_restarts_and_renames_without_revoking_routes() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        let cipher = crate::crypto::encrypt(
            &json!({
                "FEISHU_APP_ID": "cli_prod_bot_01",
                "FEISHU_APP_SECRET": "private-secret-never-exposed",
                "FEISHU_DOMAIN": "feishu"
            })
            .to_string(),
        )
        .unwrap();
        let fields = [
            "FEISHU_APP_ID".into(),
            "FEISHU_APP_SECRET".into(),
            "FEISHU_DOMAIN".into(),
        ];
        let conn = store
            .save_connection(None, "feishu", None, &cipher, &fields, true)
            .unwrap();
        let src = source(&conn.account_ref, "feishu");
        let route = store
            .approve_route(
                src.clone(),
                vec![root.path().to_string_lossy().into()],
                true,
                true,
            )
            .unwrap();

        // Derived hints provide handle + official AppLink before live gateway hydration
        let derived = super::super::super::derived_bot_profile_hints("feishu", &conn.cipher);
        assert_eq!(derived.handle.as_deref(), Some("cli_prod_bot_01"));
        assert_eq!(
            derived.open_url.as_deref(),
            Some("https://applink.feishu.cn/client/bot/open?appId=cli_prod_bot_01")
        );
        assert!(!json!(derived).to_string().contains("private-secret-never-exposed"));

        // Sanitizer blocks SVG/script data URLs and untrusted openUrl hosts
        let bad = sanitize_bot_profile(
            "feishu",
            &json!({
                "name": "  飞书值班助手  ",
                "handle": "cli_prod_bot_01",
                "avatarDataUrl": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
                "avatarUrl": "https://s1.feishucdn.com/avatar.png",
                "openUrl": "https://evil.example.com/client/bot/open?appId=cli_prod_bot_01"
            }),
        );
        assert_eq!(bad.name.as_deref(), Some("飞书值班助手"));
        assert!(bad.avatar_data_url.is_none());
        assert!(bad.open_url.is_none());
        assert!(
            bad.public_value().get("avatarUrl").is_none(),
            "raw external avatarUrl must never reach public renderer state"
        );

        let valid_avatar = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        let hydrated = sanitize_bot_profile(
            "feishu",
            &json!({
                "name": "飞书值班助手",
                "handle": "cli_prod_bot_01",
                "avatarDataUrl": valid_avatar,
                "openUrl": "https://applink.feishu.cn/client/bot/open?appId=cli_prod_bot_01"
            }),
        );
        store.save_bot_profile(&conn.account_ref, &hydrated).unwrap();

        // Renaming and resetting custom label preserves paired route generation
        let custom = store
            .rename_connection(&conn.account_ref, "核心告警机器人")
            .unwrap();
        assert_eq!(custom.label, "核心告警机器人");
        assert_eq!(
            store.route_for_account(&conn.account_ref, &src).unwrap().generation,
            route.generation
        );
        let reset = store.rename_connection(&conn.account_ref, "   ").unwrap();
        assert_eq!(reset.label, "feishu");
        assert_eq!(
            super::super::super::effective_bot_label(&reset, Some(&hydrated)),
            "飞书值班助手"
        );

        // Rotating credentials clears stale bot profile; removing cleans settings
        store
            .save_connection(
                Some(&conn.account_ref),
                "feishu",
                None,
                &cipher,
                &fields,
                true,
            )
            .unwrap();
        assert!(store.bot_profile(&conn.account_ref).unwrap().is_none());
        store.save_bot_profile(&conn.account_ref, &hydrated).unwrap();
        store.remove_connection(&conn.account_ref).unwrap();
        assert!(store
            .setting(&format!("botProfile:{}", conn.account_ref))
            .unwrap()
            .is_none());
    }
}

impl ConnectionRecord {
    pub fn public_status(&self) -> Value {
        json!({"accountRef":self.account_ref,"platform":self.platform,"label":self.label,
            "configuredFields":self.configured_fields,"enabled":self.enabled,
            "state":"stopped","pending":[],"pairing":null})
    }
}

fn read_connection(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectionRecord> {
    let raw: String = row.get(4)?;
    let configured_fields = serde_json::from_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(ConnectionRecord {
        account_ref: row.get(0)?,
        platform: row.get(1)?,
        label: row.get(2)?,
        cipher: row.get(3)?,
        configured_fields,
        enabled: row.get(5)?,
    })
}

fn revoke_account(
    tx: &rusqlite::Transaction<'_>,
    routes: Vec<Route>,
    account: &str,
) -> Result<(), String> {
    for mut route in routes
        .into_iter()
        .filter(|r| r.source.account_ref == account && r.enabled)
    {
        route.enabled = false;
        route.generation += 1;
        tx.execute(
            "UPDATE routes SET data=?1 WHERE id=?2",
            params![serde_json::to_string(&route).map_err(err)?, route.id],
        )
        .map_err(err)?;
        tx.execute(
            "UPDATE challenges SET state='revoked' WHERE route_id=?1 AND state='pending'",
            [&route.id],
        )
        .map_err(err)?;
        tx.execute("UPDATE outbox SET data=json_set(data,'$.status','revoked') WHERE route_id=?1 AND json_extract(data,'$.status')='pending'", [&route.id]).map_err(err)?;
    }
    Ok(())
}

impl Store {
    pub(super) fn migrate_connections(&mut self) -> Result<(), String> {
        if self.setting("connectionsMigratedV1")?.is_some() {
            return Ok(());
        }
        let platform = self.setting("platform")?;
        let cipher = self.setting("channelSecrets")?;
        let account = self.setting("accountRef")?;
        let configured_fields = self.setting("configuredFields")?.unwrap_or("[]".into());
        let enabled = self.setting("enabled")?.as_deref() == Some("true");
        // An incomplete legacy config is never silently converted into a new identity.
        if platform.is_some() != cipher.is_some() || (platform.is_some() && account.is_none()) {
            return Err("legacy_connection_incomplete".into());
        }
        serde_json::from_str::<Vec<String>>(&configured_fields)
            .map_err(|_| "legacy_connection_incomplete")?;
        let tx = self.db.transaction().map_err(err)?;
        if let (Some(platform), Some(cipher), Some(account)) = (platform, cipher, account) {
            tx.execute(
                "INSERT INTO connections VALUES(?1,?2,?2,?3,?4,?5)",
                params![account, platform, cipher, configured_fields, enabled],
            )
            .map_err(err)?;
        }
        tx.execute("DELETE FROM settings WHERE id IN ('accountRef','platform','channelSecrets','configuredFields','enabled')", []).map_err(err)?;
        tx.execute(
            "INSERT INTO settings VALUES('connectionsMigratedV1','true')",
            [],
        )
        .map_err(err)?;
        tx.commit().map_err(err)
    }

    pub fn connections(&self) -> Result<Vec<ConnectionRecord>, String> {
        let mut statement = self.db.prepare("SELECT account_ref,platform,label,cipher,configured_fields,enabled FROM connections ORDER BY rowid").map_err(err)?;
        let rows = statement.query_map([], read_connection).map_err(err)?;
        rows.map(|row| row.map_err(err)).collect()
    }

    pub fn connection(&self, account: &str) -> Result<ConnectionRecord, String> {
        self.db.query_row("SELECT account_ref,platform,label,cipher,configured_fields,enabled FROM connections WHERE account_ref=?1", [account], read_connection)
            .optional().map_err(err)?.ok_or_else(|| "connection_not_found".into())
    }

    pub fn route_for_account(&self, account: &str, source: &Source) -> Result<Route, String> {
        let connection = self.connection(account)?;
        if account != source.account_ref
            || connection.platform != source.platform
            || !connection.enabled
        {
            return Err("account_not_authorized".into());
        }
        self.route(source)
    }

    pub fn save_connection(
        &mut self,
        account: Option<&str>,
        platform: &str,
        label: Option<&str>,
        cipher: &str,
        fields: &[String],
        credentials_changed: bool,
    ) -> Result<ConnectionRecord, String> {
        let existing = account.map(|id| self.connection(id)).transpose()?;
        if existing
            .as_ref()
            .is_some_and(|old| old.platform != platform)
        {
            return Err("connection_platform_immutable".into());
        }
        let account = existing
            .as_ref()
            .map(|old| old.account_ref.clone())
            .unwrap_or_else(random_id);
        let label = label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| existing.as_ref().map(|old| old.label.clone()))
            .unwrap_or_else(|| platform.into());
        if label.len() > 120 || label.chars().any(char::is_control) {
            return Err("invalid_connection_label".into());
        }
        let enabled = existing.as_ref().is_none_or(|old| old.enabled);
        let routes = self.routes()?;
        let tx = self.db.transaction().map_err(err)?;
        if existing.is_some() && credentials_changed {
            revoke_account(&tx, routes, &account)?;
            tx.execute(
                "DELETE FROM settings WHERE id=?1",
                [format!("botProfile:{account}")],
            )
            .map_err(err)?;
        }
        tx.execute("INSERT INTO connections VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(account_ref) DO UPDATE SET label=excluded.label,cipher=excluded.cipher,configured_fields=excluded.configured_fields",
            params![account, platform, label, cipher, json!(fields).to_string(), enabled]).map_err(err)?;
        tx.commit().map_err(err)?;
        self.connection(&account)
    }

    pub fn rename_connection(
        &mut self,
        account: &str,
        label: &str,
    ) -> Result<ConnectionRecord, String> {
        let existing = self.connection(account)?;
        let trimmed = label.trim();
        if trimmed.len() > 120 || trimmed.chars().any(char::is_control) {
            return Err("invalid_connection_label".into());
        }
        let resolved = if trimmed.is_empty() {
            existing.platform.clone()
        } else {
            trimmed.to_owned()
        };
        self.db
            .execute(
                "UPDATE connections SET label=?2 WHERE account_ref=?1",
                params![account, resolved],
            )
            .map_err(err)?;
        self.connection(account)
    }

    pub fn bot_profile(&self, account: &str) -> Result<Option<BotProfile>, String> {
        let connection = self.connection(account)?;
        let Some(raw) = self.setting(&format!("botProfile:{account}"))? else {
            return Ok(None);
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            return Ok(None);
        };
        let profile = sanitize_bot_profile(&connection.platform, &parsed);
        Ok((!profile.is_empty()).then_some(profile))
    }

    pub fn save_bot_profile(&self, account: &str, profile: &BotProfile) -> Result<(), String> {
        let key = format!("botProfile:{account}");
        if profile.is_empty() {
            self.db
                .execute("DELETE FROM settings WHERE id=?1", [key])
                .map_err(err)?;
            return Ok(());
        }
        self.set_setting(&key, &serde_json::to_string(profile).map_err(err)?)
    }

    pub fn custom_avatar(&self, account: &str) -> Result<Option<String>, String> {
        let saved = self.setting(&format!("botAvatar:{account}"))?;
        Ok(clean_avatar_data_url(saved.as_deref()))
    }

    pub fn save_custom_avatar(&self, account: &str, avatar: Option<&str>) -> Result<(), String> {
        self.connection(account)?;
        let key = format!("botAvatar:{account}");
        let Some(avatar) = avatar else {
            self.db
                .execute("DELETE FROM settings WHERE id=?1", [key])
                .map_err(err)?;
            return Ok(());
        };
        let avatar = clean_avatar_data_url(Some(avatar)).ok_or("invalid_bot_avatar")?;
        self.set_setting(&key, &avatar)
    }

    pub fn set_connection_enabled(&self, account: &str, enabled: bool) -> Result<(), String> {
        let changed = self
            .db
            .execute(
                "UPDATE connections SET enabled=?2 WHERE account_ref=?1",
                params![account, enabled],
            )
            .map_err(err)?;
        if changed != 1 {
            return Err("connection_not_found".into());
        }
        Ok(())
    }

    pub fn remove_connection(&mut self, account: &str) -> Result<(), String> {
        self.connection(account)?;
        let routes = self.routes()?;
        let tx = self.db.transaction().map_err(err)?;
        revoke_account(&tx, routes, account)?;
        tx.execute("DELETE FROM connections WHERE account_ref=?1", [account])
            .map_err(err)?;
        tx.execute(
            "DELETE FROM settings WHERE id IN (?1,?2)",
            [format!("botProfile:{account}"), format!("botAvatar:{account}")],
        )
        .map_err(err)?;
        tx.commit().map_err(err)
    }
}

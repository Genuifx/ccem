//! Principal-scoped control RPC dispatch shared by the loopback control server
//! (`external_control`, LocalAdmin) and the relay host (`relay_host`,
//! MobileDevice). Each principal has its own allowlist; method bodies are
//! shared so a phone and the CLI see identical semantics.

use crate::config;
use crate::external_control::{
    control_capabilities, deserialize_params, rpc_client_message_id, session_matches,
    ControlReplayBatch, ControlRpcError, ControlSessionSummary, CreateSessionParams,
    CronTriggerParams, EnvironmentNameParams, EventsParams, ExternalControlManager,
    LeadAskParams, ListSessionsParams, OpenSessionParams, RenameEnvironmentParams, RuntimeIdParams,
};
use crate::native_runtime::PromptImage;
use crate::proxy_debug::ProxyDebugManager;
use crate::router::{validate_router_config, RouterConfig, RouterManager, UpdateSessionRouterRequest};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

/// Who is calling. LocalAdmin is the loopback CLI/agent bearer token;
/// MobileDevice is a paired phone/browser reaching us through the relay.
#[derive(Debug, Clone)]
pub enum Principal {
    LocalAdmin,
    MobileDevice {
        device_id: String,
        label: String,
        allow_yolo: bool,
    },
}

/// Methods a paired device may call (plan §6.4). Everything else — env
/// rename/delete, router settings, openSession, secrets — stays local-only.
pub const MOBILE_DEVICE_METHODS: &[&str] = &[
    "ccem.health",
    "ccem.workspace.listSessions",
    "ccem.workspace.getSession",
    "ccem.workspace.getEventPage",
    "ccem.workspace.listProjects",
    "ccem.environment.list",
    "ccem.cron.list",
    "ccem.workspace.createSession",
    "ccem.workspace.sendInput",
    "ccem.workspace.respondPermission",
    "ccem.workspace.respondPrompt",
    "ccem.workspace.stopSession",
    "ccem.cron.trigger",
    "ccem.workspace.readPromptImage",
    "ccem.workspace.uploadFile",
    "ccem.workspace.readWorkspaceImage",
    "ccem.workspace.updateSettings",
    "ccem.agy.listModels",
];

/// Mutating mobile methods; these require `clientRequestId` for idempotency.
pub const MOBILE_MUTATING_METHODS: &[&str] = &[
    "ccem.workspace.createSession",
    "ccem.workspace.sendInput",
    "ccem.workspace.respondPermission",
    "ccem.workspace.respondPrompt",
    "ccem.workspace.stopSession",
    "ccem.cron.trigger",
    "ccem.workspace.uploadFile",
    "ccem.workspace.updateSettings",
];

impl Principal {
    pub fn allows(&self, method: &str) -> bool {
        match self {
            Principal::LocalAdmin => crate::external_control::is_allowed_method(method),
            Principal::MobileDevice { .. } => MOBILE_DEVICE_METHODS.contains(&method),
        }
    }

    fn is_mobile(&self) -> bool {
        matches!(self, Principal::MobileDevice { .. })
    }

    fn client_message_id(&self, rpc_id: Option<&Value>) -> Option<String> {
        match self {
            Principal::LocalAdmin => rpc_client_message_id(rpc_id),
            Principal::MobileDevice { .. } => None,
        }
    }

    fn check_create_session(&self, params: &CreateSessionParams) -> Result<(), ControlRpcError> {
        let Principal::MobileDevice { allow_yolo, .. } = self else {
            return Ok(());
        };
        let requested = params
            .permission_mode
            .as_deref()
            .map(str::trim)
            .filter(|mode| !mode.is_empty())
            .map(str::to_string)
            .or_else(|| config::read_config().ok().and_then(|cfg| cfg.default_mode))
            .unwrap_or_else(|| "dev".to_string());
        // Both the launch mode and the runtime override must respect the gate.
        let runtime = params.runtime_permission_mode.as_deref().map(str::trim).unwrap_or("");
        let wants_yolo = requested.eq_ignore_ascii_case("yolo") || runtime.eq_ignore_ascii_case("yolo");
        if wants_yolo && !allow_yolo {
            return Err("YOLO_NOT_ALLOWED: enable yolo for remote devices on the desktop first".into());
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventPageParams {
    runtime_id: String,
    after_seq: Option<u64>,
    snapshot_newest_seq: Option<u64>,
    limit: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RespondPermissionParams {
    runtime_id: String,
    request_id: String,
    approved: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RespondPromptParams {
    runtime_id: String,
    tool_use_id: String,
    expected_attention_seq: u64,
    prompt_type: String,
    display_text: Option<String>,
    #[serde(default)]
    answers: HashMap<String, String>,
}

const MOBILE_EVENT_PAGE_MAX: u64 = 200;
const MOBILE_SESSION_LIST_DEFAULT: usize = 50;
const MOBILE_SESSION_LIST_MAX: usize = 200;

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct MobileListParams {
    limit: Option<usize>,
}

/// First user prompt of a runtime, as a fallback title. Cached per runtime:
/// it never changes, and phones refresh the list every few seconds.
fn first_prompt_title(manager: &ExternalControlManager, runtime_id: &str) -> Option<String> {
    static CACHE: std::sync::LazyLock<std::sync::Mutex<HashMap<String, Option<String>>>> =
        std::sync::LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));
    if let Some(hit) = CACHE.lock().ok()?.get(runtime_id) {
        return hit.clone();
    }
    let page = manager.native_runtime.replay_event_page(runtime_id, Some(0), None, 8).ok()?;
    let title = page.events.iter().find_map(|event| match &event.payload {
        crate::event_bus::SessionEventPayload::UserPrompt { text, .. } => {
            let line = text.lines().find(|l| !l.trim().is_empty())?.trim().to_string();
            Some(line)
        }
        _ => None,
    });
    let settled = title.is_some() || page.events.len() >= 8;
    if let (true, Ok(mut cache)) = (settled, CACHE.lock()) {
        if cache.len() > 2000 {
            cache.clear();
        }
        cache.insert(runtime_id.to_string(), title.clone());
    }
    title
}

/// Devices get the newest sessions first, capped (a desktop can hold hundreds
/// of runtimes, far too much for every phone refresh), with a short title and
/// the same attention kind the desktop sidebar shows.
fn mobile_list_sessions(manager: &ExternalControlManager, params: Value) -> Result<Value, ControlRpcError> {
    let _mutation_guard = manager.environment_mutations.lock()?;
    let filter = deserialize_params::<ListSessionsParams>(params.clone())?;
    let limit = deserialize_params::<MobileListParams>(params)
        .unwrap_or_default()
        .limit
        .unwrap_or(MOBILE_SESSION_LIST_DEFAULT)
        .clamp(1, MOBILE_SESSION_LIST_MAX);
    let mut sessions = manager
        .native_runtime
        .list_sessions()
        .into_iter()
        .filter(|session| session_matches(session, &filter))
        .collect::<Vec<_>>();
    let total = sessions.len();
    sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
    sessions.truncate(limit);
    let items = sessions
        .into_iter()
        .map(|session| {
            let title = session
                .display_title
                .clone()
                .filter(|t| !t.trim().is_empty())
                .or_else(|| session.initial_user_prompt.clone().filter(|t| !t.trim().is_empty()))
                .or_else(|| first_prompt_title(manager, &session.runtime_id))
                .map(|t| t.trim().chars().take(80).collect::<String>());
            let attention = (session.is_active && crate::workspace_decorations::should_replay_decoration_events(&session.status))
                .then(|| manager.native_runtime.attention_summary(&session.runtime_id).ok())
                .flatten()
                .and_then(|summary| summary.attention_kind());
            let mut value = serde_json::to_value(ControlSessionSummary::from(session)).unwrap_or(Value::Null);
            value["title"] = json!(title);
            value["attentionKind"] = json!(attention);
            value
        })
        .collect::<Vec<_>>();
    Ok(json!({ "sessions": items, "total": total }))
}

pub(crate) fn dispatch(
    manager: &ExternalControlManager,
    app: &AppHandle,
    principal: &Principal,
    method: &str,
    params: Value,
    rpc_id: Option<&Value>,
) -> Result<Value, ControlRpcError> {
    if !principal.allows(method) {
        return Err(format!("Method not found: {}", method).into());
    }
    if principal.is_mobile() && method == "ccem.workspace.listSessions" {
        return mobile_list_sessions(manager, params);
    }
    if method == "ccem.workspace.uploadFile" {
        let root = crate::relay_host::uploads::default_upload_root();
        return crate::relay_host::uploads::write_chunk(&root, params).map_err(Into::into);
    }
    if method == "ccem.workspace.readPromptImage" {
        return read_prompt_image_chunk(params).map_err(Into::into);
    }
    if method == "ccem.workspace.readWorkspaceImage" {
        return read_workspace_image_chunk(manager, params).map_err(Into::into);
    }
    if method == "ccem.agy.listModels" {
        // Model ids and effort levels only; the composer's model menu.
        let catalog = crate::agy_models::list_agy_models(false)?;
        return Ok(serde_json::to_value(catalog).map_err(|error| error.to_string())?);
    }
    if method == "ccem.workspace.updateSettings" {
        return update_session_settings(manager, app, principal, params);
    }
    match method {

        "ccem.health" => Ok(json!({
            "ok": true,
            "pid": std::process::id(),
            "running": true,
            "version": env!("CARGO_PKG_VERSION"),
            "capabilities": control_capabilities(),
        })),
        "ccem.cron.notificationTargets" => {
            let bridge = app.try_state::<Arc<crate::hermes_bridge::HermesBridgeManager>>()
                .ok_or("hermes_unavailable")?;
            Ok(bridge.cron_notification_targets()?)
        }
        "ccem.cron.list" => {
            let tasks = crate::cron::list_cron_tasks()?;
            Ok(serde_json::to_value(tasks).map_err(|error| error.to_string())?)
        }
        "ccem.cron.trigger" => {
            let params = deserialize_params::<CronTriggerParams>(params)?;
            let id = params.id.trim();
            if id.is_empty() {
                return Err("Task id cannot be empty".into());
            }
            // Same execution path as the UI "run now" button: resolve the
            // unified runtime manager from managed state and let
            // run_cron_task_now spawn the background execution thread.
            let unified_runtime_manager = app
                .try_state::<Arc<crate::unified_runtime::UnifiedSessionManager>>()
                .ok_or("unified_runtime_unavailable")?;
            let task = crate::cron::run_cron_task_now(
                app.clone(),
                unified_runtime_manager.inner().clone(),
                id,
            )?;
            Ok(serde_json::to_value(task).map_err(|error| error.to_string())?)
        }
        "ccem.workspace.listSessions" => {
            let _mutation_guard = manager.environment_mutations.lock()?;
            let params = deserialize_params::<ListSessionsParams>(params)?;
            let sessions = manager
                .native_runtime
                .list_sessions()
                .into_iter()
                .filter(|session| session_matches(session, &params))
                .map(ControlSessionSummary::from)
                .collect::<Vec<_>>();
            Ok(serde_json::to_value(sessions).map_err(|error| error.to_string())?)
        }
        "ccem.environment.references" => {
            let _mutation_guard = manager.environment_mutations.lock()?;
            let params = deserialize_params::<EnvironmentNameParams>(params)?;
            let name = params.name.trim();
            if name.is_empty() {
                return Err("Environment name cannot be empty".into());
            }
            let references = manager.native_runtime.router_environment_references(name)?;
            Ok(json!({ "references": references }))
        }
        "ccem.environment.rename" => {
            let params = deserialize_params::<RenameEnvironmentParams>(params)?;
            manager.rename_environment(app, params)
        }
        "ccem.environment.delete" => {
            let params = deserialize_params::<EnvironmentNameParams>(params)?;
            manager.delete_environment(params)
        }
        "ccem.workspace.getSession" => {
            let _mutation_guard = manager.environment_mutations.lock()?;
            let params = deserialize_params::<RuntimeIdParams>(params)?;
            let session = manager
                .native_runtime
                .list_sessions()
                .into_iter()
                .find(|session| session.runtime_id == params.runtime_id)
                .map(ControlSessionSummary::from)
                .ok_or_else(|| format!("Native runtime {} not found", params.runtime_id))?;
            Ok(serde_json::to_value(session).map_err(|error| error.to_string())?)
        }
        "ccem.remote.getEvents" => {
            let params = deserialize_params::<EventsParams>(params)?;
            let since = Some(params.since_seq.unwrap_or(0));
            let batch = manager.native_runtime.replay_event_page(
                &params.runtime_id,
                since,
                None,
                params.limit.unwrap_or(100),
            )?;
            Ok(crate::remote_bridge::project_batch(batch, since))
        }
        "ccem.workspace.getEvents" => {
            let params = deserialize_params::<EventsParams>(params)?;
            let events = manager.native_runtime.replay_events_limited(
                &params.runtime_id,
                params.since_seq,
                params.limit,
            )?;
            Ok(serde_json::to_value(ControlReplayBatch::from(events))
                .map_err(|error| error.to_string())?)
        }
        "ccem.workspace.sendInput" => {
            let params = deserialize_params::<SendInputParams>(params)?;
            let images = validate_prompt_images(params.images)?;
            let client_message_id = params
                .client_message_id
                .clone()
                .or_else(|| principal.client_message_id(rpc_id));
            {
                let _mutation_guard = manager.environment_mutations.lock()?;
                manager.native_runtime.send_user_message(
                    app,
                    &params.runtime_id,
                    &params.text,
                    params.display_text.as_deref(),
                    images.as_ref(),
                    params.annotations.as_ref().filter(|items| !items.is_empty()),
                    client_message_id.as_deref(),
                )?;
            }
            match principal {
                // `ccem desktop send`: how a lead sends work, so it takes the follow-up back.
                Principal::LocalAdmin => manager.native_runtime.resume_report_back(&params.runtime_id),
                // The user, writing from their phone.
                Principal::MobileDevice { .. } => manager.native_runtime.note_user_followup(app, &params.runtime_id),
            }
            Ok(json!({ "ok": true }))
        }
        "ccem.workspace.openSession" => {
            let params = deserialize_params::<OpenSessionParams>(params)?;
            app.emit(
                "ccem-control-request",
                json!({
                    "kind": "openSession",
                    "link": params.link,
                }),
            )
            .map_err(|error| format!("Failed to emit workspace open request: {}", error))?;
            if let Some(window) = app.get_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            Ok(json!({ "ok": true }))
        }
        "ccem.workspace.createSession" => {
            let params = deserialize_params::<CreateSessionParams>(params)?;
            principal.check_create_session(&params)?;
            let summary = manager.create_session(app.clone(), params)?;
            Ok(serde_json::to_value(summary).map_err(|error| error.to_string())?)
        }
        "ccem.lead.ask" => {
            let params = deserialize_params::<LeadAskParams>(params)?;
            let ask = crate::lead::raise_ask(
                app,
                &manager.native_runtime,
                crate::lead::AskRequest {
                    runtime_id: params.runtime_id.trim().to_string(),
                    title: params.title,
                    body: params.body,
                    options: params.options,
                },
            )?;
            Ok(json!({ "id": ask.id, "status": "open" }))
        }
        method if method.starts_with("ccem.team.") => {
            Ok(crate::team::handle_rpc(app, &manager.native_runtime, method, params)?)
        }
        "ccem.router.getSettings" => {
            let _mutation_guard = manager.environment_mutations.lock()?;
            let settings = config::read_config()?.router;
            Ok(serde_json::to_value(settings).map_err(|error| error.to_string())?)
        }
        "ccem.router.updateSettings" => {
            let settings = deserialize_params::<RouterConfig>(params)?;
            let _mutation_guard = manager.environment_mutations.lock()?;
            validate_router_config(&settings).map_err(|error| error.to_string())?;
            let proxy = app
                .try_state::<Arc<ProxyDebugManager>>()
                .ok_or_else(|| "Router listener manager is unavailable.".to_string())?
                .inner()
                .clone();
            proxy.validate_router_config_change(&settings)?;
            config::update_ccem_config(|config| {
                config::validate_router_config_environment_targets(
                    &settings,
                    &config.registries,
                )?;
                config.router = settings.clone();
                Ok(())
            })?;
            let status = tauri::async_runtime::block_on(proxy.apply_router_config(settings))?;
            Ok(serde_json::to_value(status).map_err(|error| error.to_string())?)
        }
        "ccem.router.status" => {
            let router = app
                .try_state::<Arc<RouterManager>>()
                .ok_or_else(|| "Router manager is unavailable.".to_string())?;
            Ok(serde_json::to_value(router.status()).map_err(|error| error.to_string())?)
        }
        "ccem.workspace.getRouter" => {
            let _mutation_guard = manager.environment_mutations.lock()?;
            let params = deserialize_params::<RuntimeIdParams>(params)?;
            let state = manager
                .native_runtime
                .get_session_router(&params.runtime_id)
                .map_err(|error| {
                    let data = serde_json::to_value(&error).unwrap_or(Value::Null);
                    ControlRpcError::with_data(error.to_string(), data)
                })?;
            Ok(serde_json::to_value(state).map_err(|error| error.to_string())?)
        }
        "ccem.workspace.updateRouter" => {
            let request = deserialize_params::<UpdateSessionRouterRequest>(params)?;
            let _mutation_guard = manager.environment_mutations.lock()?;
            let state = manager
                .native_runtime
                .update_session_router(app, request, "externalControl")
                .map_err(|error| {
                    let data = serde_json::to_value(&error).unwrap_or(Value::Null);
                    ControlRpcError::with_data(error.to_string(), data)
                })?;
            Ok(serde_json::to_value(state).map_err(|error| error.to_string())?)
        }
        "ccem.workspace.restartDirect" => {
            let params = deserialize_params::<RuntimeIdParams>(params)?;
            let _mutation_guard = manager.environment_mutations.lock()?;
            let state = manager
                .native_runtime
                .restart_session_direct(app, &params.runtime_id)
                .map_err(|error| {
                    let data = serde_json::to_value(&error).unwrap_or(Value::Null);
                    ControlRpcError::with_data(error.to_string(), data)
                })?;
            Ok(serde_json::to_value(state).map_err(|error| error.to_string())?)
        }
        "ccem.workspace.getEventPage" => {
            let params = deserialize_params::<EventPageParams>(params)?;
            let limit = params.limit.unwrap_or(100).clamp(1, MOBILE_EVENT_PAGE_MAX);
            let page = manager.native_runtime.replay_event_page(
                &params.runtime_id,
                params.after_seq,
                params.snapshot_newest_seq,
                limit,
            )?;
            Ok(serde_json::to_value(page).map_err(|error| error.to_string())?)
        }
        "ccem.workspace.listProjects" => {
            let mut latest: BTreeMap<String, String> = BTreeMap::new();
            for session in manager.native_runtime.list_sessions() {
                let updated = session.updated_at.to_rfc3339();
                let entry = latest.entry(session.project_dir.clone()).or_default();
                if *entry < updated {
                    *entry = updated;
                }
            }
            let mut projects = latest
                .into_iter()
                .map(|(path, updated_at)| json!({ "path": path, "updatedAt": updated_at }))
                .collect::<Vec<_>>();
            projects.sort_by(|a, b| b["updatedAt"].as_str().cmp(&a["updatedAt"].as_str()));
            projects.truncate(30);
            Ok(json!({
                "projects": projects,
                "defaultDir": config::get_default_working_dir(),
            }))
        }
        "ccem.environment.list" => {
            // Names and model labels only. Never base URLs or tokens.
            let cfg = config::read_config()?;
            let mut environments = cfg
                .registries
                .iter()
                .map(|(name, env)| {
                    json!({
                        "name": name,
                        "model": env.model.clone().or_else(|| env.default_sonnet_model.clone()),
                        // Model ids feed the composer's environment menu labels.
                        "runtimeModel": env.model,
                        "defaultOpusModel": env.default_opus_model,
                        "defaultSonnetModel": env.default_sonnet_model,
                        "defaultHaikuModel": env.default_haiku_model,
                        "subagentModel": env.subagent_model,
                    })
                })
                .collect::<Vec<_>>();
            environments.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
            let enabled = config::read_settings().ok().and_then(|settings| settings.enabled_environments);
            Ok(json!({ "environments": environments, "current": cfg.current, "enabledEnvironments": enabled }))
        }
        "ccem.workspace.respondPermission" => {
            let params = deserialize_params::<RespondPermissionParams>(params)?;
            let _mutation_guard = manager.environment_mutations.lock()?;
            manager.native_runtime.respond_to_permission(
                &params.runtime_id,
                &params.request_id,
                params.approved,
            )?;
            Ok(json!({ "ok": true }))
        }
        "ccem.workspace.respondPrompt" => {
            let params = deserialize_params::<RespondPromptParams>(params)?;
            let _mutation_guard = manager.environment_mutations.lock()?;
            manager.native_runtime.respond_to_prompt(
                Some(app),
                &params.runtime_id,
                &params.tool_use_id,
                params.expected_attention_seq,
                &params.prompt_type,
                params.display_text.as_deref(),
                &params.answers,
                None,
                None,
            )?;
            Ok(json!({ "ok": true }))
        }
        "ccem.workspace.stopSession" => {
            let params = deserialize_params::<RuntimeIdParams>(params)?;
            let source = if principal.is_mobile() { "relayDevice" } else { "externalControl" };
            manager
                .native_runtime
                .stop_session_from(app, &params.runtime_id, Some(source))?;
            Ok(json!({ "ok": true }))
        }
        method => Err(format!("Unknown method: {}", method).into()),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendInputParams {
    runtime_id: String,
    client_message_id: Option<String>,
    text: String,
    display_text: Option<String>,
    /// Optional inline images (phone photos). Same shape the desktop composer
    /// sends through `send_native_session_input`.
    #[serde(default)]
    images: Option<Vec<PromptImage>>,
    /// Transcript quotes with notes, as the desktop composer sends them.
    #[serde(default)]
    annotations: Option<Vec<crate::event_bus::SessionPromptAnnotation>>,
}

const MAX_CONTROL_PROMPT_IMAGES: usize = 4;
const CONTROL_IMAGE_MEDIA_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

fn validate_prompt_images(images: Option<Vec<PromptImage>>) -> Result<Option<Vec<PromptImage>>, String> {
    let Some(images) = images.filter(|images| !images.is_empty()) else {
        return Ok(None);
    };
    if images.len() > MAX_CONTROL_PROMPT_IMAGES {
        return Err(format!("At most {MAX_CONTROL_PROMPT_IMAGES} images per message"));
    }
    for image in &images {
        if !CONTROL_IMAGE_MEDIA_TYPES.contains(&image.media_type.as_str()) {
            return Err(format!("Unsupported image type: {}", image.media_type));
        }
        if image.base64_data.trim().is_empty() {
            return Err("Image data is empty".to_string());
        }
    }
    Ok(Some(images))
}

/// Raw bytes per chunk: base64 (x1.33) inside an encrypted, re-encoded relay
/// frame (x1.33 again) must stay under the 1 MiB frame cap.
const PROMPT_IMAGE_CHUNK_BYTES: usize = 480 * 1024;
const MAX_REMOTE_PROMPT_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadPromptImageParams {
    storage_path: String,
    media_type: String,
    #[serde(default)]
    offset: u64,
}

/// Read a stored transcript image in chunks so a phone can render images that
/// are larger than one relay frame. Paths are confined to the attachment store.
fn read_prompt_image_chunk(params: Value) -> Result<Value, String> {
    read_prompt_image_chunk_from(&crate::prompt_image_store::PromptImageStore::default(), params)
}

fn read_prompt_image_chunk_from(
    store: &crate::prompt_image_store::PromptImageStore,
    params: Value,
) -> Result<Value, String> {
    let params = deserialize_params::<ReadPromptImageParams>(params)?;
    let (path, media_type) = store.resolve_image_file(&params.storage_path, &params.media_type)?;
    read_file_chunk(&path, &media_type, params.offset)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateSettingsParams {
    runtime_id: String,
    env_name: Option<String>,
    perm_mode: Option<String>,
    effort: Option<String>,
    model: Option<String>,
}

/// The composer's env / permission / effort / model menus. Same path as the
/// desktop `update_native_session_settings` command, behind the yolo gate.
fn update_session_settings(
    manager: &ExternalControlManager,
    app: &AppHandle,
    principal: &Principal,
    params: Value,
) -> Result<Value, ControlRpcError> {
    let params = deserialize_params::<UpdateSettingsParams>(params)?;
    if let Principal::MobileDevice { allow_yolo: false, .. } = principal {
        if params.perm_mode.as_deref().map(str::trim).is_some_and(|mode| mode.eq_ignore_ascii_case("yolo")) {
            return Err("YOLO_NOT_ALLOWED: enable yolo for remote devices on the desktop first".into());
        }
    }
    let clean = |value: Option<String>| value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    crate::update_native_session_settings_blocking(
        app.clone(),
        manager.native_runtime.clone(),
        manager.environment_mutations.clone(),
        params.runtime_id,
        clean(params.env_name),
        clean(params.perm_mode),
        clean(params.effort),
        clean(params.model),
        Some(false),
    )?;
    Ok(json!({ "ok": true }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadWorkspaceImageParams {
    runtime_id: String,
    path: String,
    #[serde(default)]
    offset: u64,
}

/// Images an agent links from its reply (`![](file:///…png)`), confined to the
/// session's own project directory like the desktop media preview.
fn read_workspace_image_chunk(manager: &ExternalControlManager, params: Value) -> Result<Value, String> {
    let params = deserialize_params::<ReadWorkspaceImageParams>(params)?;
    let project_dir = manager
        .native_runtime
        .list_sessions()
        .into_iter()
        .find(|session| session.runtime_id == params.runtime_id)
        .map(|session| session.project_dir)
        .ok_or_else(|| format!("Native runtime {} not found", params.runtime_id))?;
    read_workspace_image_chunk_in(&project_dir, &params.path, params.offset)
}

fn read_workspace_image_chunk_in(project_dir: &str, path: &str, offset: u64) -> Result<Value, String> {
    let Some(("image", media_type)) = crate::media_kind_for_extension(path) else {
        return Err("Not an image file".to_string());
    };
    let resolved = crate::resolve_workspace_media_path(project_dir, path)?;
    read_file_chunk(&resolved, media_type, offset)
}

fn read_file_chunk(path: &std::path::Path, media_type: &str, offset: u64) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::io::{Read, Seek, SeekFrom};

    let mut file = std::fs::File::open(path).map_err(|error| format!("Failed to open image: {error}"))?;
    let total = file.metadata().map_err(|error| error.to_string())?.len();
    if total > MAX_REMOTE_PROMPT_IMAGE_BYTES {
        return Err("Image is too large to send to a remote device".to_string());
    }
    if offset > total {
        return Err("Offset is past the end of the image".to_string());
    }
    file.seek(SeekFrom::Start(offset)).map_err(|error| error.to_string())?;
    let mut chunk = Vec::with_capacity(PROMPT_IMAGE_CHUNK_BYTES);
    file.take(PROMPT_IMAGE_CHUNK_BYTES as u64)
        .read_to_end(&mut chunk)
        .map_err(|error| error.to_string())?;
    Ok(json!({
        "mediaType": media_type,
        "totalBytes": total,
        "offset": offset,
        "data": STANDARD.encode(&chunk),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_images_stay_inside_the_project() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        std::fs::create_dir_all(project.join("shots")).unwrap();
        std::fs::write(project.join("shots/a.png"), b"png-bytes").unwrap();
        std::fs::write(root.path().join("outside.png"), b"secret").unwrap();
        std::fs::write(project.join("notes.txt"), b"text").unwrap();
        let dir = project.to_str().unwrap();

        let chunk = read_workspace_image_chunk_in(dir, &project.join("shots/a.png").to_string_lossy(), 0).unwrap();
        assert_eq!(chunk["mediaType"], "image/png");
        assert_eq!(STANDARD.decode(chunk["data"].as_str().unwrap()).unwrap(), b"png-bytes");
        assert!(read_workspace_image_chunk_in(dir, "shots/a.png", 0).is_ok());
        assert!(read_workspace_image_chunk_in(dir, "../outside.png", 0).is_err());
        assert!(read_workspace_image_chunk_in(dir, &root.path().join("outside.png").to_string_lossy(), 0).is_err());
        assert!(read_workspace_image_chunk_in(dir, "notes.txt", 0).is_err());
    }

    #[test]
    fn read_prompt_image_streams_chunks_and_stays_in_store() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let root = std::env::temp_dir().join(format!("ccem-img-chunk-{}", std::process::id()));
        let store = crate::prompt_image_store::PromptImageStore::new(root.clone());
        let bytes: Vec<u8> = (0..(PROMPT_IMAGE_CHUNK_BYTES + 1000)).map(|i| (i % 251) as u8).collect();
        let stored = store.store_base64_image("image/png", &STANDARD.encode(&bytes)).unwrap();
        let first = read_prompt_image_chunk_from(&store, json!({ "storagePath": stored.storage_path, "mediaType": "image/png" })).unwrap();
        assert_eq!(first["totalBytes"], json!(bytes.len()));
        let first_len = STANDARD.decode(first["data"].as_str().unwrap()).unwrap().len();
        assert_eq!(first_len, PROMPT_IMAGE_CHUNK_BYTES);
        let second = read_prompt_image_chunk_from(&store, json!({ "storagePath": stored.storage_path, "mediaType": "image/png", "offset": first_len })).unwrap();
        let mut joined = STANDARD.decode(first["data"].as_str().unwrap()).unwrap();
        joined.extend(STANDARD.decode(second["data"].as_str().unwrap()).unwrap());
        assert_eq!(joined, bytes);
        assert!(read_prompt_image_chunk_from(&store, json!({ "storagePath": "../secret.png", "mediaType": "image/png" })).is_err());
        assert!(read_prompt_image_chunk_from(&store, json!({ "storagePath": "/etc/hosts", "mediaType": "image/png" })).is_err());
        assert!(Principal::MobileDevice { device_id: "d".into(), label: "p".into(), allow_yolo: false }.allows("ccem.workspace.readPromptImage"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn send_input_images_are_optional_and_validated() {
        let img = |media: &str, data: &str| PromptImage {
            media_type: media.into(),
            base64_data: data.into(),
            placeholder: None,
        };
        assert!(validate_prompt_images(None).unwrap().is_none());
        assert!(validate_prompt_images(Some(vec![])).unwrap().is_none());
        assert_eq!(validate_prompt_images(Some(vec![img("image/jpeg", "abc")])).unwrap().unwrap().len(), 1);
        assert!(validate_prompt_images(Some(vec![img("image/svg+xml", "abc")])).is_err());
        assert!(validate_prompt_images(Some(vec![img("image/png", " ")])).is_err());
        assert!(validate_prompt_images(Some(vec![img("image/png", "a"); 5])).is_err());
        let parsed: SendInputParams = deserialize_params(json!({ "runtimeId": "r", "text": "hi" })).unwrap();
        assert!(parsed.images.is_none());
    }

    fn params(value: Value) -> CreateSessionParams {
        deserialize_params(value).expect("create params")
    }

    #[test]
    fn mobile_yolo_gate_covers_launch_and_runtime_modes() {
        let device = |allow_yolo| Principal::MobileDevice { device_id: "d".into(), label: "p".into(), allow_yolo };
        let yolo = params(json!({ "provider": "claude", "prompt": "x", "permissionMode": "yolo" }));
        let sneaky = params(json!({ "provider": "claude", "prompt": "x", "permissionMode": "dev", "runtimePermissionMode": "YOLO" }));
        let safe = params(json!({ "provider": "claude", "prompt": "x", "permissionMode": "safe" }));
        for p in [&yolo, &sneaky] {
            assert!(device(false).check_create_session(p).unwrap_err().message.starts_with("YOLO_NOT_ALLOWED"));
            assert!(device(true).check_create_session(p).is_ok());
        }
        assert!(device(false).check_create_session(&safe).is_ok());
        assert!(Principal::LocalAdmin.check_create_session(&yolo).is_ok());
    }
}

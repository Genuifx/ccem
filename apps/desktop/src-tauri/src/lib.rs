#![allow(dead_code)]
#![allow(clippy::too_many_arguments)]

mod agent_home;
mod agent_profile;
mod agy_history;
mod agy_models;
mod analytics;
mod app_update_engine;
mod app_updates;
mod bot_binding;
mod browser;
mod browser_overlay;
mod lead;
mod channel;
mod claude_runtime;
mod codex_migration;
mod companion;
mod config;
mod cron;
mod crypto;
mod desktop_instance_lock;
mod dev_instance;
mod diagnostic_log;
mod webcontent_recovery;
#[cfg(target_os = "macos")]
mod wheel_phase;
mod doctor;
mod dsh_history;
mod event_bus;
mod event_dispatcher;
mod external_control;
mod git_env;
mod hermes_bridge;
mod hermes_installer;
mod history;
mod interactive_runtime;
#[cfg(test)]
mod ipc_isolation_tests;
mod jsonl_watcher;
mod native_event_log;
#[cfg(target_os = "macos")]
mod native_execution_domain;
mod native_helper_resource;
mod native_input_queue;
mod native_runtime;
mod native_session_coordinator;
mod notifications;
mod opencode;
mod permission;
mod permission_preview;
mod pet_notifications;
#[cfg(target_os = "macos")]
mod pet_native;
// The web page version, which macOS does not use.
#[cfg_attr(target_os = "macos", allow(dead_code))]
mod pet_window;
mod prompt_image_store;
mod proxy_debug;
mod remote;
mod control_api;
mod relay_host;
mod remote_bridge;
mod router;
mod runtime;
mod secure_fs;
mod session;
mod session_annotations;
mod session_lineage;
mod session_next_steps;
mod session_provenance;
mod session_references;
mod session_titles;
mod shared_memory;
mod side_panel_window;
mod skills;
mod slash_commands;
mod startup;
mod system_proxy;
mod team;
mod telegram;
mod terminal;
mod title_overrides;
mod updater_replacement_smoke;

mod tmux;
mod tray;
#[cfg(target_os = "macos")]
mod tray_native;
mod tray_panel;
mod tray_window;
mod unified_runtime;
mod unified_session;
mod user_prompt_display;
mod wecom;
mod weixin;
mod workspace_decorations;
mod workspace_search;
mod workspace_file_preview;
mod workspace_open_with;

#[cfg(target_os = "windows")]
mod windows_bootstrap;

use analytics::{
    get_continuous_usage_days, get_usage_history, get_usage_model_breakdown, get_usage_stats,
};
use bot_binding::{
    BindSessionToBotRequest, BotBindingInboundRequest, BotBindingInfo, BotBindingManager,
    BotBindingOutboxFrame,
};
use browser::BrowserManager;
use channel::ChannelKind;
use config::{
    create_env_with_encrypted_key, resolve_claude_env, resolve_codex_runtime,
    resolve_opencode_runtime, AppConfig, DesktopSettings, EnvConfig, FavoriteProject,
    JetBrainsProject, RecentProject, VSCodeProject,
};
use cron::{start_cron_scheduler, CronScheduler};
use event_bus::SessionPromptAnnotation;
use event_dispatcher::EventDispatcher;
use external_control::ExternalControlManager;
use history::{
    get_conversation_detail, get_conversation_history, get_conversation_messages,
    get_conversation_segments, get_session_subagents, get_workspace_overview_snapshot,
    search_conversation_history,
    get_archived_sessions,
};
use interactive_runtime::{
    InteractiveReplayBatch, InteractiveRuntimeManager, InteractiveSessionOptions,
};
use native_runtime::{
    validate_router_create_selection, InteractivePromptAnnotation, NativeHandoffResult,
    NativeProvider, NativeRuntimeManager, NativeSessionOptions, NativeSessionSummary, PromptImage,
    RouterLaunchDraft,
};
use opencode::{snapshot_known_session_ids, track_launched_session};
use prompt_image_store::PromptImageStore;
use proxy_debug::{
    ProxyDebugManager, ProxyDebugState, ProxyTrafficDetail, ProxyTrafficPage, RegisterRouteRequest,
};
use remote::RemotePlatform;
use router::{
    rename_router_config_environment, router_config_environment_references, validate_router_config,
    RouterConfig, RouterManager, RouterServiceError, RouterStatus, SessionRouterPatch,
    SessionRouterState, UpdateSessionRouterRequest,
};
use runtime::{
    cleanup_orphaned_runtime_processes, clear_runtime_recovery_candidates_by_claude_session_id,
    dismiss_runtime_recovery_candidate as dismiss_runtime_recovery_candidate_entry,
    list_runtime_recovery_candidates as list_runtime_recovery_candidates_entries,
    HeadlessRuntimeManager, HeadlessSessionOptions, HeadlessSessionSource, HeadlessSessionSummary,
    RuntimeRecoveryCandidate,
};
use session::{
    cleanup_exit_file, cleanup_stale_exit_files_except, start_session_monitor, Session,
    SessionManager,
};
use session_provenance::{
    register_launch, spawn_claude_source_binding, SessionProvenanceUpsert, DEFAULT_CONFIG_SOURCE,
};
use std::collections::HashMap;
use std::collections::HashSet;
use std::fs;
use std::process::Command;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use telegram::{
    TelegramBridgeManager, TelegramBridgeStatus, TelegramForumTopic, TelegramSettings,
    TelegramTopicBinding,
};
use tmux::ClaudeTerminalState;
use unified_runtime::UnifiedSessionManager;
use unified_session::{RuntimeInput, UnifiedSessionDebugComparison, UnifiedSessionInfo};
use wecom::{WecomBridgeManager, WecomBridgeStatus, WecomSettings, WecomTaskBindingTargetType};
use weixin::{WeixinBridgeManager, WeixinBridgeStatus, WeixinLoginSession, WeixinSettings};
use workspace_decorations::{
    build_workspace_session_decorations, legacy_interactive_runtime_descriptor,
    native_runtime_descriptor, should_replay_decoration_events, unified_runtime_descriptor,
    WorkspaceDecorationSessionInput, WorkspaceSessionDecoration,
};
use workspace_search::{get_workspace_recent_files, list_workspace_dir, search_workspace_files};

/// Global flag: when true, CloseRequested should NOT be intercepted.
static FORCE_QUIT: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
use tauri::window::Color;
use tauri::{webview::PageLoadEvent, Emitter, Manager, RunEvent, State, WindowEvent};
use terminal::{
    ArrangeLayout, ArrangeSessionInfo, TerminalInfo, TerminalType, TmuxAttachTerminalInfo,
    TmuxAttachTerminalType,
};
use tray::create_tray;
use tray_window::TRAY_COCKPIT_LABEL;

#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
struct LoadedEnv {
    name: String,
    original_name: String,
    renamed: bool,
}

#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
struct LoadResult {
    count: usize,
    environments: Vec<LoadedEnv>,
}

#[derive(Debug, serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
enum WindowControlAction {
    Close,
    Minimize,
    ToggleFullscreen,
    ExitFullscreen,
}

/// The page's own `--background`, for the moments the page lets the window through.
#[cfg(target_os = "macos")]
fn window_background_color(light: bool) -> Color {
    if light {
        Color(251, 250, 249, 255)
    } else {
        Color(29, 28, 27, 255)
    }
}

/// No vibrancy here: the page is opaque, so nobody would see it, yet macOS blurs what is
/// behind the whole window again on every frame. On a 4K screen that was most of the GPU load.
#[cfg(target_os = "macos")]
fn sync_macos_window_appearance(
    main_window: &tauri::WebviewWindow,
    settings: &DesktopSettings,
) -> Result<(), String> {
    let light = match settings.theme.as_str() {
        "light" => true,
        "dark" => false,
        _ => matches!(main_window.theme(), Ok(tauri::Theme::Light)),
    };
    // The window alone: the webview stays clear so the embedded browser below it can show.
    main_window
        .as_ref()
        .window()
        .set_background_color(Some(window_background_color(light)))
        .map_err(|error| format!("Failed to set the window background: {}", error))
}

fn generate_session_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    format!("session-{}", timestamp)
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! Welcome to CCEM Desktop.", name)
}

#[tauri::command]
fn get_system_username() -> String {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "developer".to_string())
}

#[tauri::command]
fn window_control(app: tauri::AppHandle, action: WindowControlAction) -> Result<(), String> {
    let main_window = app
        .get_window("main")
        .ok_or_else(|| "Main window not available".to_string())?;

    match action {
        WindowControlAction::Close => main_window
            .close()
            .map_err(|error| format!("Failed to close window: {}", error))?,
        WindowControlAction::Minimize => main_window
            .minimize()
            .map_err(|error| format!("Failed to minimize window: {}", error))?,
        WindowControlAction::ToggleFullscreen => {
            let is_fullscreen = main_window
                .is_fullscreen()
                .map_err(|error| format!("Failed to inspect fullscreen state: {}", error))?;
            main_window
                .set_fullscreen(!is_fullscreen)
                .map_err(|error| format!("Failed to toggle fullscreen: {}", error))?;
        }
        WindowControlAction::ExitFullscreen => {
            main_window
                .set_fullscreen(false)
                .map_err(|error| format!("Failed to exit fullscreen: {}", error))?;
        }
    }

    Ok(())
}

#[tauri::command]
async fn get_environments(
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<HashMap<String, EnvConfig>, String> {
    let environment_mutations = environment_mutations.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation_guard = environment_mutations.lock()?;
        #[cfg(debug_assertions)]
        let start = std::time::Instant::now();
        let cfg = config::read_config()?;
        let decrypted: HashMap<String, EnvConfig> = cfg
            .registries
            .iter()
            .map(|(k, v)| config::get_env_with_decrypted_key(v).map(|env| (k.clone(), env)))
            .collect::<Result<_, String>>()?;

        #[cfg(debug_assertions)]
        {
            let elapsed_ms = start.elapsed().as_millis();
            if elapsed_ms > 100 {
                eprintln!("CCEM perf: get_environments took {}ms", elapsed_ms);
            }
        }

        Ok(decrypted)
    })
    .await
    .map_err(|e| format!("Failed to join get_environments task: {}", e))?
}

#[tauri::command]
async fn get_current_env(
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<String, String> {
    let environment_mutations = environment_mutations.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation_guard = environment_mutations.lock()?;
        let cfg = config::read_config()?;
        Ok(cfg.current.unwrap_or_else(|| "official".to_string()))
    }).await.map_err(|error| format!("Failed to load current environment: {error}"))?
}

#[tauri::command]
fn set_current_env(
    name: String,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<(), String> {
    let _mutation_guard = environment_mutations.lock()?;
    let mut cfg = config::read_config()?;

    // 校验环境是否存在
    if !cfg.registries.contains_key(&name) {
        return Err(format!("Environment '{}' does not exist", name));
    }

    cfg.current = Some(name);
    config::write_config(&cfg)
}

#[tauri::command]
fn add_environment(
    name: String,
    base_url: String,
    auth_token: Option<String>,
    default_opus_model: String,
    default_sonnet_model: Option<String>,
    default_haiku_model: Option<String>,
    runtime_model: Option<String>,
    subagent_model: Option<String>,
    bypass_proxy: Option<bool>,
    limit_write_tools: Option<bool>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<(), String> {
    let _mutation_guard = environment_mutations.lock()?;
    let mut cfg = config::read_config()?;

    if cfg.registries.contains_key(&name) {
        return Err(format!("Environment '{}' already exists", name));
    }

    let mut env_config = create_env_with_encrypted_key(
        Some(base_url),
        auth_token,
        Some(default_opus_model),
        default_sonnet_model,
        default_haiku_model,
        runtime_model,
        subagent_model,
    )?;
    env_config.bypass_proxy = bypass_proxy.unwrap_or(false);
    env_config.limit_write_tools = limit_write_tools.unwrap_or(false);

    cfg.registries.insert(name.clone(), env_config);
    config::write_config(&cfg)
}

#[tauri::command]
fn update_environment(
    app: tauri::AppHandle,
    old_name: String,
    name: String,
    base_url: String,
    auth_token: Option<String>,
    default_opus_model: String,
    default_sonnet_model: Option<String>,
    default_haiku_model: Option<String>,
    runtime_model: Option<String>,
    subagent_model: Option<String>,
    bypass_proxy: Option<bool>,
    limit_write_tools: Option<bool>,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<(), String> {
    config::ensure_environment_rename_allowed(&old_name, &name)?;
    let _mutation_guard = environment_mutations.lock()?;
    if old_name == name {
        return config::update_ccem_config(|cfg| {
            let previous_limit_write_tools = cfg
                .registries
                .get(&old_name)
                .ok_or_else(|| format!("Environment '{}' does not exist", old_name))?
                .limit_write_tools;
            let mut env_config = create_env_with_encrypted_key(
                Some(base_url),
                auth_token,
                Some(default_opus_model),
                default_sonnet_model,
                default_haiku_model,
                runtime_model,
                subagent_model,
            )?;
            env_config.bypass_proxy = bypass_proxy.unwrap_or(cfg.registries[&old_name].bypass_proxy);
            env_config.limit_write_tools = limit_write_tools.unwrap_or(previous_limit_write_tools);
            cfg.registries.insert(name, env_config);
            Ok(())
        });
    }

    let (events, _final_config) = config::commit_environment_rename(
        &old_name,
        &name,
        |cfg| {
            if !cfg.registries.contains_key(&old_name) {
                return Err(format!("Environment '{}' does not exist", old_name));
            }
            if cfg.registries.contains_key(&name) {
                return Err(format!("Environment '{}' already exists", name));
            }
            let previous_limit_write_tools = cfg
                .registries
                .get(&old_name)
                .map(|env| env.limit_write_tools)
                .unwrap_or(false);
            let mut env_config = create_env_with_encrypted_key(
                Some(base_url),
                auth_token,
                Some(default_opus_model),
                default_sonnet_model,
                default_haiku_model,
                runtime_model,
                subagent_model,
            )?;
            env_config.bypass_proxy = bypass_proxy.unwrap_or(cfg.registries[&old_name].bypass_proxy);
            env_config.limit_write_tools = limit_write_tools.unwrap_or(previous_limit_write_tools);
            cfg.registries.remove(&old_name);
            if cfg.current.as_ref() == Some(&old_name) {
                cfg.current = Some(name.clone());
            }
            rename_router_config_environment(&mut cfg.router, &old_name, &name);
            cfg.registries.insert(name.clone(), env_config);
            Ok(())
        },
        |from, to| native_state.rename_router_environment_references(from, to),
    )
    .map_err(|error| error.to_string())?;
    for event in events {
        if let Err(error) = app.emit("native-session-router-updated", event) {
            eprintln!("Failed to emit router environment rename event: {error}");
        }
    }
    Ok(())
}

#[tauri::command]
fn get_environment_router_references(
    name: String,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<Vec<String>, String> {
    let _mutation_guard = environment_mutations.lock()?;
    let cfg = config::read_config()?;
    let native_references = native_state.router_environment_references(&name)?;
    Ok(collect_environment_router_references(
        &cfg.router,
        &name,
        native_references,
    ))
}

fn collect_environment_router_references(
    router: &RouterConfig,
    name: &str,
    native_references: Vec<String>,
) -> Vec<String> {
    let mut references = router_config_environment_references(router, name);
    references.extend(native_references);
    references.sort();
    references.dedup();
    references
}

#[tauri::command]
fn delete_environment(
    name: String,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<(), String> {
    config::ensure_environment_delete_allowed(&name)?;
    let _mutation_guard = environment_mutations.lock()?;

    config::update_ccem_config(|cfg| {
        if !cfg.registries.contains_key(&name) {
            return Err(format!("Environment '{}' does not exist", name));
        }

        let references = collect_environment_router_references(
            &cfg.router,
            &name,
            native_state.router_environment_references(&name)?,
        );
        if !references.is_empty() {
            return Err(format!(
                "Cannot delete environment '{}'; it is referenced by {}",
                name,
                references.join(", ")
            ));
        }

        cfg.registries.remove(&name);
        if cfg.current.as_ref() == Some(&name) {
            cfg.current = Some(config::OFFICIAL_ENV_NAME.to_string());
        }
        Ok(())
    })
}

// ============================================
// App Config Commands (Favorites & Recent)
// ============================================

#[tauri::command]
fn get_app_config() -> Result<AppConfig, String> {
    config::read_app_config()
}

#[tauri::command]
fn add_favorite(path: String, name: String) -> Result<(), String> {
    let mut cfg = config::read_app_config()?;
    // Don't add if already exists
    if cfg.favorites.iter().any(|f| f.path == path) {
        return Ok(());
    }
    cfg.favorites.push(FavoriteProject { path, name });
    config::write_app_config(&cfg)
}

#[tauri::command]
fn remove_favorite(path: String) -> Result<(), String> {
    let mut cfg = config::read_app_config()?;
    cfg.favorites.retain(|f| f.path != path);
    config::write_app_config(&cfg)
}

#[tauri::command]
fn add_recent(path: String) -> Result<(), String> {
    let mut cfg = config::read_app_config()?;
    // Remove if already exists (will re-add at front)
    cfg.recent.retain(|r| r.path != path);
    // Add to front
    cfg.recent.insert(
        0,
        RecentProject {
            path,
            last_used: chrono::Utc::now().to_rfc3339(),
        },
    );
    // Keep max 10
    cfg.recent.truncate(10);
    config::write_app_config(&cfg)
}

// ============================================
// Terminal Management Commands
// ============================================

#[tauri::command]
fn detect_terminals() -> Vec<TerminalInfo> {
    terminal::detect_terminals()
}

#[tauri::command]
fn list_tmux_attach_terminals() -> Vec<TmuxAttachTerminalInfo> {
    if !terminal::tmux_supported_on_current_platform() {
        return Vec::new();
    }

    terminal::detect_tmux_attach_terminals()
}

#[tauri::command]
fn get_preferred_terminal() -> TerminalType {
    terminal::get_preferred_terminal()
}

#[tauri::command]
fn set_preferred_terminal(terminal_type: TerminalType) -> Result<(), String> {
    terminal::set_preferred_terminal(terminal_type)
}

// ============================================
// Interactive Runtime v0 Commands (external terminal-backed)
// ============================================

#[tauri::command]
async fn launch_claude_code(
    state: State<'_, Arc<SessionManager>>,
    proxy_state: State<'_, Arc<ProxyDebugManager>>,
    env_name: String,
    perm_mode: Option<String>,
    working_dir: Option<String>,
    resume_session_id: Option<String>,
    client: Option<String>,
    codex_isolated: Option<bool>,
    model: Option<String>,
    effort: Option<String>,
) -> Result<Session, String> {
    let client_name = history::validate_launch_client(client.as_deref())?;

    println!("=== launch_claude_code called ===");
    println!(
        "client: {}, env_name: {}, perm_mode: {:?}, working_dir: {:?}, resume_session_id: {:?}",
        client_name, env_name, perm_mode, working_dir, resume_session_id
    );

    if (client_name == "codex" || client_name == "opencode" || client_name == "agy")
        && perm_mode
            .as_ref()
            .is_some_and(|mode| !mode.trim().is_empty())
    {
        println!("{client_name} launch ignores permission mode");
    }

    // Generate session ID first (needed for launch tracking + proxy route binding)
    let session_id = generate_session_id();

    // Build environment variables map
    let mut env_vars: HashMap<String, String> = HashMap::new();
    let mut bypass_proxy = false;
    let mut claude_upstream_base_url: Option<String> = None;
    let mut resolved_env_name = env_name.clone();
    let mut config_source = Some(DEFAULT_CONFIG_SOURCE.to_string());
    if client_name == "claude" {
        let resolved = resolve_claude_env(&env_name)?;
        bypass_proxy = resolved.bypass_proxy;
        claude_upstream_base_url = resolved.upstream_base_url;
        env_vars = resolved.env_vars;
    } else if client_name == "codex" {
        env_vars = system_proxy::resolve_codex_proxy_env();
    } else if client_name == "agy" {
        env_vars = system_proxy::resolve_codex_proxy_env();
        if resolved_env_name.trim().is_empty() {
            resolved_env_name = "Antigravity".to_string();
        }
    } else if client_name == "opencode" {
        let resolved = resolve_opencode_runtime(&env_name)?;
        resolved_env_name = resolved.env_name;
        config_source = Some(resolved.config_source);
        env_vars = resolved.env_vars;
    }
    if client_name == "codex"
        && resume_session_id.as_deref().is_some_and(|id| !id.trim().is_empty())
    {
        if let Some(isolated) = codex_isolated {
            env_vars.insert("CCEM_CODEX_ISOLATED".into(), if isolated { "1" } else { "0" }.into());
        }
    }
    agent_profile::prepare_env(&client_name, &mut env_vars)?;
    let codex_isolated = (client_name == "codex")
        .then(|| agent_profile::codex_isolated_for_env(&env_vars));

    if proxy_state.is_enabled() {
        if client_name == "opencode" || client_name == "agy" {
            println!("{client_name} launch ignores proxy debug routing");
        } else {
            let upstream_base_url = if client_name == "claude" {
                claude_upstream_base_url
                    .clone()
                    .unwrap_or_else(|| "https://api.anthropic.com".to_string())
            } else {
                proxy_state.codex_upstream_base_url()
            };

            let proxy_route_base_url = proxy_state
                .register_route(RegisterRouteRequest {
                    session_id: session_id.clone(),
                    client: client_name.clone(),
                    env_name: resolved_env_name.clone(),
                    bypass_proxy,
                    upstream_base_url,
                })
                .await?;

            if client_name == "claude" {
                env_vars.insert("ANTHROPIC_BASE_URL".to_string(), proxy_route_base_url);
            } else {
                env_vars.insert("OPENAI_BASE_URL".to_string(), proxy_route_base_url);
            }
        }
    }

    let work_dir = working_dir.clone().unwrap_or_else(|| {
        dirs::home_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "~".to_string())
    });

    let perm = if client_name == "claude" {
        resolve_effective_perm_mode(perm_mode.clone())
    } else {
        "n/a".to_string()
    };

    println!("Session ID: {}", session_id);
    println!("Work dir: {}", work_dir);
    println!("Env vars count: {}", env_vars.len());
    let opencode_known_sessions = if client_name == "opencode" {
        Some(snapshot_known_session_ids())
    } else {
        None
    };

    // Get preferred terminal and launch
    let preferred_terminal = terminal::get_preferred_terminal();
    println!("Preferred terminal: {:?}", preferred_terminal);

    let launch_result = terminal::launch_in_terminal_with_options(
        preferred_terminal,
        env_vars,
        &work_dir,
        &session_id,
        &resolved_env_name,
        if client_name == "claude" {
            Some(perm.as_str())
        } else {
            perm_mode.as_deref()
        },
        resume_session_id.as_deref(),
        &client_name,
        model.as_deref(),
        effort.as_deref(),
    );

    let (window_id, iterm_session_id) = match &launch_result {
        Ok((wid, sid)) => {
            println!(
                "Terminal launch SUCCESS, window_id: {:?}, iterm_session_id: {:?}",
                wid, sid
            );
            (wid.clone(), sid.clone())
        }
        Err(e) => {
            println!("Terminal launch FAILED: {}", e);
            proxy_state.remove_session_routes(&session_id);
            return Err(e.clone());
        }
    };

    if client_name == "opencode" {
        track_launched_session(
            opencode_known_sessions.unwrap_or_default(),
            resolved_env_name.clone(),
            config_source
                .clone()
                .unwrap_or_else(|| "native".to_string()),
            work_dir.clone(),
            resume_session_id.clone(),
            Some(session_id.clone()),
        );
    }

    let started_at = chrono::Utc::now();

    // Determine terminal type string for session metadata
    let terminal_type_str = match preferred_terminal {
        TerminalType::ITerm2 => "iterm2",
        TerminalType::TerminalApp => "terminalapp",
    };

    let session = Session {
        codex_isolated,
        id: session_id,
        pid: None, // Terminal-launched sessions don't have direct PID access
        client: client_name,
        env_name: resolved_env_name,
        config_source,
        perm_mode: perm,
        working_dir: work_dir,
        start_time: chrono::Utc::now().to_rfc3339(),
        status: "running".to_string(),
        terminal_type: Some(terminal_type_str.to_string()),
        window_id,        // Store window ID for later operations
        iterm_session_id, // Store iTerm2 session unique ID for arrange
        tmux_target: None,
    };

    state.add_session(session.clone());

    if let Err(error) = register_launch(SessionProvenanceUpsert {
        ccem_session_id: session.id.clone(),
        client: session.client.clone(),
        env_name: session.env_name.clone(),
        config_source: session.config_source.clone(),
        working_dir: session.working_dir.clone(),
        perm_mode: Some(session.perm_mode.clone()),
        launch_mode: "external_terminal".to_string(),
        started_via: "desktop".to_string(),
        source_session_id: resume_session_id.clone(),
    }) {
        eprintln!(
            "Failed to register desktop external launch provenance for {}: {}",
            session.id, error
        );
    }

    if session.client == "claude" {
        spawn_claude_source_binding(
            session.id.clone(),
            session.working_dir.clone(),
            started_at,
            resume_session_id.clone(),
        );
    } else if session.client == "codex" {
        session_provenance::spawn_codex_source_binding_for_mode(
            session.id.clone(),
            session.working_dir.clone(),
            started_at,
            resume_session_id.clone(),
            session.codex_isolated.unwrap_or(false),
        );
    }

    Ok(session)
}

fn resolve_headless_working_dir(working_dir: Option<String>) -> String {
    working_dir
        .filter(|dir| !dir.trim().is_empty())
        .or_else(config::get_default_working_dir)
        .or_else(|| dirs::home_dir().map(|path| path.to_string_lossy().to_string()))
        .unwrap_or_else(|| ".".to_string())
}

fn resolve_default_perm_mode() -> String {
    config::read_config()
        .ok()
        .and_then(|cfg| cfg.default_mode)
        .map(|mode| mode.trim().to_string())
        .filter(|mode| !mode.is_empty())
        .unwrap_or_else(|| "dev".to_string())
}

fn resolve_effective_perm_mode(perm_mode: Option<String>) -> String {
    perm_mode
        .map(|mode| mode.trim().to_string())
        .filter(|mode| !mode.is_empty())
        .unwrap_or_else(resolve_default_perm_mode)
}

fn parse_native_provider(provider: &str) -> Result<NativeProvider, String> {
    match provider.trim().to_lowercase().as_str() {
        "claude" => Ok(NativeProvider::Claude),
        "codex" => Ok(NativeProvider::Codex),
        "agy" => Ok(NativeProvider::Agy),
        other => Err(format!(
            "Unsupported native provider '{}'. Use claude, codex, or agy.",
            other
        )),
    }
}

// ============================================
// Headless Runtime Commands (`claude -p` / stream-json)
// ============================================

#[tauri::command]
async fn create_managed_session(
    app: tauri::AppHandle,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    env_name: String,
    perm_mode: Option<String>,
    working_dir: Option<String>,
    resume_session_id: Option<String>,
    initial_prompt: Option<String>,
) -> Result<HeadlessSessionSummary, String> {
    let resolved = resolve_claude_env(&env_name)?;
    let effective_working_dir = resolve_headless_working_dir(working_dir);
    let resume_target = resume_session_id.clone();

    let summary = runtime_state.create_session(
        app,
        HeadlessSessionOptions {
            env_name: resolved.env_name,
            perm_mode: resolve_effective_perm_mode(perm_mode),
            working_dir: effective_working_dir,
            resume_session_id,
            initial_prompt,
            max_budget_usd: None,
            allowed_tools: Vec::new(),
            disallowed_tools: Vec::new(),
            env_vars: resolved.env_vars,
            source: HeadlessSessionSource::Desktop,
        },
    )?;

    if let Some(session_id) = resume_target.as_deref() {
        if let Err(error) = clear_runtime_recovery_candidates_by_claude_session_id(session_id) {
            eprintln!(
                "Failed to clear recovery candidate for resumed headless session {}: {}",
                session_id, error
            );
        }
    }

    if let Err(error) = register_launch(SessionProvenanceUpsert {
        ccem_session_id: summary.runtime_id.clone(),
        client: "claude".to_string(),
        env_name: summary.env_name.clone(),
        config_source: Some(DEFAULT_CONFIG_SOURCE.to_string()),
        working_dir: summary.project_dir.clone(),
        perm_mode: Some(summary.perm_mode.clone()),
        launch_mode: "headless".to_string(),
        started_via: "desktop".to_string(),
        source_session_id: resume_target.clone(),
    }) {
        eprintln!(
            "Failed to register desktop headless launch provenance for {}: {}",
            summary.runtime_id, error
        );
    }

    Ok(summary)
}

#[tauri::command]
fn list_managed_sessions(
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
) -> Vec<HeadlessSessionSummary> {
    runtime_state.list_sessions()
}

#[tauri::command]
fn send_to_managed_session(
    app: tauri::AppHandle,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
    text: String,
) -> Result<(), String> {
    runtime_state.send_user_message(&app, &runtime_id, &text)
}

#[tauri::command]
fn get_managed_session_events(
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
    since_seq: Option<u64>,
) -> Result<event_bus::ReplayBatch, String> {
    runtime_state.replay_events(&runtime_id, since_seq)
}

#[tauri::command]
fn stop_managed_session(
    app: tauri::AppHandle,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
) -> Result<(), String> {
    runtime_state.stop_session(&app, &runtime_id)
}

#[tauri::command]
fn remove_managed_session(
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
) -> Result<(), String> {
    runtime_state.remove_session(&runtime_id)
}

#[tauri::command]
async fn create_headless_session(
    app: tauri::AppHandle,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    env_name: String,
    perm_mode: Option<String>,
    working_dir: Option<String>,
    resume_session_id: Option<String>,
    initial_prompt: Option<String>,
) -> Result<HeadlessSessionSummary, String> {
    create_managed_session(
        app,
        runtime_state,
        env_name,
        perm_mode,
        working_dir,
        resume_session_id,
        initial_prompt,
    )
    .await
}

#[tauri::command]
fn list_headless_sessions(
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
) -> Vec<HeadlessSessionSummary> {
    list_managed_sessions(runtime_state)
}

#[tauri::command]
fn send_to_headless_session(
    app: tauri::AppHandle,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
    text: String,
) -> Result<(), String> {
    send_to_managed_session(app, runtime_state, runtime_id, text)
}

#[tauri::command]
fn get_headless_session_events(
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
    since_seq: Option<u64>,
) -> Result<event_bus::ReplayBatch, String> {
    get_managed_session_events(runtime_state, runtime_id, since_seq)
}

#[tauri::command]
fn stop_headless_session(
    app: tauri::AppHandle,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
) -> Result<(), String> {
    stop_managed_session(app, runtime_state, runtime_id)
}

#[tauri::command]
fn remove_headless_session(
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    runtime_id: String,
) -> Result<(), String> {
    remove_managed_session(runtime_state, runtime_id)
}

#[tauri::command]
fn respond_headless_permission(
    app: tauri::AppHandle,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    request_id: String,
    approved: bool,
    responder: Option<String>,
) -> Result<(), String> {
    runtime_state.respond_to_permission(
        &app,
        &request_id,
        approved,
        responder.as_deref().unwrap_or("desktop"),
    )
}

#[tauri::command]
fn list_unified_sessions(
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
) -> Vec<UnifiedSessionInfo> {
    unified_state.list_sessions()
}

#[tauri::command]
fn get_session_events(
    app: tauri::AppHandle,
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    runtime_id: String,
    since_seq: Option<u64>,
) -> Result<event_bus::ReplayBatch, String> {
    unified_state.get_session_events(&app, &runtime_id, since_seq)
}

#[tauri::command]
async fn get_workspace_session_decorations(
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    session_state: State<'_, Arc<SessionManager>>,
    sessions: Vec<WorkspaceDecorationSessionInput>,
) -> Result<Vec<WorkspaceSessionDecoration>, String> {
    let unified_state = unified_state.inner().clone();
    let native_state = native_state.inner().clone();
    let session_state = session_state.inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let unified_sessions = unified_state.list_sessions();
        let native_sessions = native_state.list_sessions();
        let unified_runtime_ids = unified_sessions
            .iter()
            .map(|runtime| runtime.id.as_str())
            .collect::<HashSet<_>>();
        let legacy_interactive_sessions = session_state
            .list_sessions()
            .into_iter()
            .filter(|session| {
                !unified_runtime_ids.contains(session.id.as_str())
                    && session.terminal_type.as_deref() != Some("embedded")
                    && session.status == "running"
            })
            .collect::<Vec<_>>();

        let mut runtimes = Vec::new();
        runtimes.extend(unified_sessions.iter().map(unified_runtime_descriptor));
        runtimes.extend(native_sessions.iter().map(native_runtime_descriptor));
        runtimes.extend(
            legacy_interactive_sessions
                .iter()
                .map(legacy_interactive_runtime_descriptor),
        );

        let mut attention_by_runtime = unified_sessions
            .iter()
            .filter(|runtime| runtime.is_active && should_replay_decoration_events(&runtime.status))
            .filter_map(|runtime| {
                unified_state
                    .attention_summary(&runtime.id)
                    .ok()
                    .map(|summary| (runtime.id.clone(), summary))
            })
            .collect::<HashMap<_, _>>();
        attention_by_runtime.extend(
            native_sessions
                .iter()
                .filter(|runtime| {
                    runtime.is_active && should_replay_decoration_events(&runtime.status)
                })
                .filter_map(|runtime| {
                    native_state
                        .attention_summary(&runtime.runtime_id)
                        .ok()
                        .map(|summary| (runtime.runtime_id.clone(), summary))
                }),
        );

        Ok(build_workspace_session_decorations(
            &sessions,
            &runtimes,
            &attention_by_runtime,
        ))
    })
    .await
    .map_err(|error| {
        format!(
            "Failed to join workspace session decoration task: {}",
            error
        )
    })?
}

#[tauri::command]
fn send_session_input(
    app: tauri::AppHandle,
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    runtime_id: String,
    input: RuntimeInput,
) -> Result<(), String> {
    unified_state.send_input(&app, &runtime_id, input)
}

#[tauri::command]
fn stop_unified_session(
    app: tauri::AppHandle,
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    runtime_id: String,
) -> Result<(), String> {
    unified_state.stop_session(&app, &runtime_id)
}

#[tauri::command]
fn attach_channel(
    app: tauri::AppHandle,
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    runtime_id: String,
    channel: ChannelKind,
) -> Result<(), String> {
    match channel {
        ChannelKind::DesktopUi => unified_state.attach_desktop_channel(&app, &runtime_id),
        channel if channel.is_managed_remote() => {
            let platform = channel
                .remote_peer_ref()
                .map(|remote| remote.platform.display_name())
                .unwrap_or("Remote");
            Err(format!(
                "{platform} channels are managed internally by the {platform} bridge"
            ))
        }
        other => Err(format!("Unsupported channel attachment for {:?}", other)),
    }
}

#[tauri::command]
fn detach_channel(
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    runtime_id: String,
    channel: ChannelKind,
) -> Result<(), String> {
    unified_state.detach_channel(&runtime_id, &channel)
}

#[tauri::command]
fn bind_session_to_bot(
    app: tauri::AppHandle,
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    bot_binding_state: State<'_, Arc<BotBindingManager>>,
    wecom_state: State<'_, Arc<WecomBridgeManager>>,
    request: BindSessionToBotRequest,
) -> Result<BotBindingInfo, String> {
    let send_task_card = request.send_task_card;
    let info = bot_binding_state.bind_any_session(
        &app,
        &unified_state,
        native_state.inner().clone(),
        request,
    )?;
    if !send_task_card {
        return Ok(info);
    }
    deliver_bot_binding_task_card(bot_binding_state.inner(), wecom_state.inner(), &info)
}

#[tauri::command]
fn list_session_bot_bindings(
    bot_binding_state: State<'_, Arc<BotBindingManager>>,
    runtime_id: Option<String>,
) -> Vec<BotBindingInfo> {
    bot_binding_state.list_bindings(runtime_id)
}

#[tauri::command]
fn get_session_bot_binding_outbox(
    bot_binding_state: State<'_, Arc<BotBindingManager>>,
    binding_id: Option<String>,
) -> Vec<BotBindingOutboxFrame> {
    bot_binding_state.outbox(binding_id)
}

#[tauri::command]
fn send_bot_bound_session_input(
    app: tauri::AppHandle,
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    bot_binding_state: State<'_, Arc<BotBindingManager>>,
    request: BotBindingInboundRequest,
) -> Result<(), String> {
    bot_binding_state.send_inbound_command(
        &app,
        &unified_state,
        native_state.inner().clone(),
        request,
    )
}

#[tauri::command]
fn process_bot_binding_requests(
    app: tauri::AppHandle,
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    bot_binding_state: State<'_, Arc<BotBindingManager>>,
    wecom_state: State<'_, Arc<WecomBridgeManager>>,
) -> Result<Vec<BotBindingInfo>, String> {
    let infos = bot_binding_state.process_file_requests(
        &app,
        &unified_state,
        native_state.inner().clone(),
    )?;
    infos
        .into_iter()
        .map(|info| {
            if info.send_task_card {
                deliver_bot_binding_task_card(bot_binding_state.inner(), wecom_state.inner(), &info)
            } else {
                Ok(info)
            }
        })
        .collect()
}

fn deliver_bot_binding_task_card(
    bot_binding_manager: &Arc<BotBindingManager>,
    wecom_manager: &Arc<WecomBridgeManager>,
    info: &BotBindingInfo,
) -> Result<BotBindingInfo, String> {
    if info.platform != RemotePlatform::Wecom {
        return Ok(info.clone());
    }

    let relay_cursor = bot_binding_manager
        .outbox(Some(info.binding_id.clone()))
        .len();
    let pending = bot_binding_manager.mark_task_card_delivery_pending(&info.binding_id)?;
    match wecom_manager.send_markdown_message(
        pending.bot_id.as_deref(),
        &pending.peer_id,
        &format_wecom_task_binding_card(&pending),
    ) {
        Ok(message_id) => {
            let delivered =
                bot_binding_manager.mark_task_card_delivered(&pending.binding_id, message_id)?;
            if let Err(error) = wecom::start_bot_binding_markdown_relay(
                Arc::clone(wecom_manager),
                Arc::clone(bot_binding_manager),
                delivered.clone(),
                relay_cursor,
            ) {
                eprintln!("WeCom bot binding markdown relay start warning: {}", error);
            }
            Ok(delivered)
        }
        Err(error) => {
            bot_binding_manager.mark_task_card_delivery_failed(&pending.binding_id, error)
        }
    }
}

fn format_wecom_task_binding_card(info: &BotBindingInfo) -> String {
    let summary = info
        .task_summary
        .as_deref()
        .filter(|summary| !summary.trim().is_empty())
        .unwrap_or("无摘要");
    let route_id = crate::bot_binding::bot_binding_route_id(info);
    let project = info
        .project_label
        .as_deref()
        .filter(|label| !label.trim().is_empty())
        .map(|label| format!("\n目录：{label}"))
        .unwrap_or_default();
    format!(
        "{}\n\nID：#{}{}\n摘要：{}\n\n回复时带 #{}，或直接引用任意带这个 ID 的消息，即可继续这个 CCEM 会话。",
        info.task_title, route_id, project, summary, route_id
    )
}

#[tauri::command]
fn debug_compare_sessions(
    unified_state: State<'_, Arc<UnifiedSessionManager>>,
) -> UnifiedSessionDebugComparison {
    unified_state.debug_compare_sessions()
}

fn prepare_workspace_initial_prompt(
    initial_prompt: &str,
    limit_write_tools: bool,
    provider_session_id: Option<&str>,
) -> String {
    // Provider commands must reach their parser unchanged, including on resume.
    // A guidance-only prompt must not start an otherwise empty session turn.
    if initial_prompt.trim().is_empty() || initial_prompt.trim_start().starts_with('/') {
        return initial_prompt.to_string();
    }
    let is_resume = provider_session_id.is_some_and(|id| !id.trim().is_empty());
    let mut prompt = String::new();
    // Restored and forked sessions already carry their conversation guidance.
    if !is_resume {
        prompt.push_str(&format!(
            "<system_tip>{}</system_tip>\n\n",
            user_prompt_display::WORKSPACE_FILE_PREVIEW_SYSTEM_TIP,
        ));
    }
    if limit_write_tools {
        prompt.push_str(&format!(
            "<system_tip>{}</system_tip>\n\n",
            user_prompt_display::WRITE_TOOL_LIMIT_SYSTEM_TIP,
        ));
    }
    prompt.push_str(initial_prompt);
    prompt
}

// Only use this before NativeRuntimeManager::create_session is called: errors
// after runtime creation begins can no longer prove the prompt was not sent.
fn native_create_rejection(error: String) -> String {
    if error == codex_migration::PREFLIGHT_CHANGED_ERROR {
        return error;
    }
    format!("NATIVE_CREATE_REJECTED: {error}")
}

fn validate_native_working_dir(working_dir: &str) -> Result<(), String> {
    let metadata = std::fs::metadata(working_dir).map_err(|error| {
        format!("Cannot open working directory '{working_dir}': {error}")
    })?;
    if !metadata.is_dir() {
        return Err(format!("Working directory '{working_dir}' is not a directory"));
    }
    Ok(())
}

#[tauri::command]
async fn create_native_session(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    provider: String,
    env_name: String,
    perm_mode: Option<String>,
    runtime_perm_mode: Option<String>,
    working_dir: Option<String>,
    initial_prompt: String,
    initial_display_prompt: Option<String>,
    use_shared_memory: Option<bool>,
    initial_images: Option<Vec<PromptImage>>,
    initial_annotations: Option<Vec<SessionPromptAnnotation>>,
    provider_session_id: Option<String>,
    effort: Option<String>,
    seed_boundary_message_count: Option<u64>,
    fork_from_message_id: Option<String>,
    router_launch_draft: Option<RouterLaunchDraft>,
    resume_router_from_runtime_id: Option<String>,
    codex_migration_proof_token: Option<String>,
    codex_isolated: Option<bool>,
    model: Option<String>,
) -> Result<NativeSessionSummary, String> {
    let mutation_guard = environment_mutations.lock().map_err(native_create_rejection)?;
    let provider = parse_native_provider(&provider).map_err(native_create_rejection)?;
    validate_router_create_selection(
        router_launch_draft.as_ref(),
        resume_router_from_runtime_id.as_deref(),
    )
    .map_err(native_create_rejection)?;
    if fork_from_message_id.is_some() {
        if provider != NativeProvider::Claude {
            return Err(native_create_rejection(
                "FORK_PROVIDER_UNSUPPORTED: forking from a message is only available for Claude sessions"
                    .to_string(),
            ));
        }
        if provider_session_id
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
        {
            return Err(native_create_rejection(
                "FORK_MISSING_PARENT: forking requires provider_session_id of the parent session"
                    .to_string(),
            ));
        }
    }
    let fork_from_message_id = fork_from_message_id.filter(|value| !value.trim().is_empty());
    if provider != NativeProvider::Claude && router_launch_draft.is_some() {
        return Err(native_create_rejection(
            "ROUTER_PROVIDER_UNSUPPORTED: dynamic routing is only available for Claude sessions"
                .to_string(),
        ));
    }
    let effective_working_dir = resolve_headless_working_dir(working_dir);
    validate_native_working_dir(&effective_working_dir).map_err(native_create_rejection)?;
    let codex_isolated = if provider == NativeProvider::Codex {
        Some(match provider_session_id.as_ref().and(codex_isolated) {
            Some(mode) => mode,
            None => match native_state
                .codex_profile_for_resume(provider_session_id.as_deref(), &effective_working_dir)
                .map_err(native_create_rejection)?
            {
                Some(mode) => mode,
                None => agent_home::codex_isolation_preference().map_err(native_create_rejection)?,
            },
        })
    } else { None };
    let verified_codex_path = if provider == NativeProvider::Codex {
        codex_migration::runtime_path_for_verified_launch(
            &env_name,
            &effective_working_dir,
            codex_migration_proof_token.as_deref(),
            codex_isolated,
        )
        .map_err(native_create_rejection)?
    } else {
        None
    };
    let resumed_router_record = resume_router_from_runtime_id
        .as_deref()
        .map(|source_runtime_id| {
            native_state.clone_router_record_for_history_resume(
                source_runtime_id,
                provider,
                provider_session_id.as_deref(),
                &effective_working_dir,
            )
        })
        .transpose()
        .map_err(native_create_rejection)?;
    let effective_perm_mode = resolve_effective_perm_mode(perm_mode);
    let effective_runtime_perm_mode = runtime_perm_mode
        .map(|mode| mode.trim().to_string())
        .filter(|mode| !mode.is_empty() && mode != &effective_perm_mode);
    let initial_images = initial_images.filter(|images| !images.is_empty());
    let user_visible_initial_prompt =
        initial_display_prompt.unwrap_or_else(|| initial_prompt.clone());
    let initial_prompt = shared_memory::prepare(
        initial_prompt,
        &effective_working_dir,
        use_shared_memory.unwrap_or(false),
        provider_session_id.is_some(),
        effective_runtime_perm_mode.as_deref().unwrap_or(&effective_perm_mode),
    )
    .map_err(native_create_rejection)?;

    let options = match provider {
        NativeProvider::Claude => {
            let effective_env_name = resumed_router_record
                .as_ref()
                .map(|router| router.default_env.as_str())
                .unwrap_or(&env_name);
            let resolved = resolve_claude_env(effective_env_name).map_err(native_create_rejection)?;
            NativeSessionOptions {
                model: None,
                provider,
                codex_isolated: None,
                env_name: resolved.env_name,
                perm_mode: effective_perm_mode,
                runtime_perm_mode: effective_runtime_perm_mode.clone(),
                working_dir: effective_working_dir,
                initial_prompt: Some(prepare_workspace_initial_prompt(
                    &initial_prompt,
                    resolved.limit_write_tools,
                    provider_session_id.as_deref(),
                )),
                display_prompt: Some(user_visible_initial_prompt.clone()),
                initial_images: initial_images.clone(),
                initial_annotations: initial_annotations.clone(),
                provider_session_id: provider_session_id.clone(),
                fork_from_message_id,
                seed_boundary_message_count,
                helper_env_vars: resolved.env_vars.clone(),
                terminal_env_vars: resolved.env_vars,
                claude_path: Some(claude_runtime::shared().resolve_for_launch().map_err(native_create_rejection)?.path),
                codex_path: None,
                codex_base_url: None,
                codex_api_key: None,
                agy_path: None,
                effort: effort.clone(),
                router_launch_draft,
                router_record: resumed_router_record,
                report_to: None,
            }
        }
        NativeProvider::Codex => {
            let resolved = resolve_codex_runtime(&env_name).map_err(native_create_rejection)?;
            let proxy_env_vars = system_proxy::resolve_codex_proxy_env();
            NativeSessionOptions {
                model,
                provider,
                codex_isolated,
                env_name: if resolved.env_name.is_empty() {
                    env_name
                } else {
                    resolved.env_name
                },
                perm_mode: effective_perm_mode,
                runtime_perm_mode: effective_runtime_perm_mode,
                working_dir: effective_working_dir,
                initial_prompt: Some(prepare_workspace_initial_prompt(
                    &initial_prompt,
                    resolved.limit_write_tools,
                    provider_session_id.as_deref(),
                )),
                display_prompt: Some(user_visible_initial_prompt.clone()),
                initial_images: initial_images.clone(),
                initial_annotations: initial_annotations.clone(),
                provider_session_id: provider_session_id.clone(),
                fork_from_message_id: None,
                seed_boundary_message_count,
                helper_env_vars: proxy_env_vars.clone(),
                terminal_env_vars: proxy_env_vars,
                claude_path: None,
                codex_path: verified_codex_path.or_else(terminal::resolve_codex_path),
                codex_base_url: None,
                codex_api_key: None,
                agy_path: None,
                effort,
                router_launch_draft: None,
                router_record: None,
                report_to: None,
            }
        }
        NativeProvider::Agy => {
            let proxy_env_vars = system_proxy::resolve_codex_proxy_env();
            let resolved_env_name = if env_name.trim().is_empty() {
                "Antigravity".to_string()
            } else {
                env_name
            };
            NativeSessionOptions {
                model,
                provider,
                codex_isolated: None,
                env_name: resolved_env_name,
                perm_mode: effective_perm_mode,
                runtime_perm_mode: effective_runtime_perm_mode,
                working_dir: effective_working_dir,
                initial_prompt: Some(prepare_workspace_initial_prompt(
                    &initial_prompt,
                    false,
                    provider_session_id.as_deref(),
                )),
                display_prompt: Some(user_visible_initial_prompt.clone()),
                initial_images: initial_images.clone(),
                initial_annotations: initial_annotations.clone(),
                provider_session_id: provider_session_id.clone(),
                fork_from_message_id: None,
                seed_boundary_message_count,
                helper_env_vars: proxy_env_vars.clone(),
                terminal_env_vars: proxy_env_vars,
                claude_path: None,
                codex_path: None,
                codex_base_url: None,
                codex_api_key: None,
                agy_path: terminal::resolve_agy_path(),
                effort,
                router_launch_draft: None,
                router_record: None,
                report_to: None,
            }
        }
    };

    let mut summary = native_state.create_session(app, options)?;
    drop(mutation_guard);

    if let Err(error) = register_launch(SessionProvenanceUpsert {
        ccem_session_id: summary.runtime_id.clone(),
        client: summary.provider.as_str().to_string(),
        env_name: summary.env_name.clone(),
        config_source: Some(DEFAULT_CONFIG_SOURCE.to_string()),
        working_dir: summary.project_dir.clone(),
        perm_mode: Some(summary.perm_mode.clone()),
        launch_mode: "native_sdk".to_string(),
        started_via: "desktop".to_string(),
        source_session_id: summary.provider_session_id.clone(),
    }) {
        eprintln!(
            "Failed to register native runtime launch provenance for {}: {}",
            summary.runtime_id, error
        );
    }

    title_overrides::TitleOverrides::enrich_native_session_title(&mut summary);
    native_state.enrich_initial_user_prompts(std::slice::from_mut(&mut summary));
    Ok(summary)
}

#[tauri::command]
async fn list_native_sessions(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    include_initial_prompts: Option<bool>,
) -> Result<Vec<NativeSessionSummary>, String> {
    let native_state = native_state.inner().clone();
    let should_enrich_initial_prompts = include_initial_prompts.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        let mut sessions = native_state.list_sessions();
        title_overrides::TitleOverrides::enrich_native_session_titles(&mut sessions);
        if should_enrich_initial_prompts {
            native_state.enrich_initial_user_prompts(&mut sessions);
        }
        sessions
    }).await.map_err(|error| format!("Failed to load native sessions: {error}"))
}

#[tauri::command]
async fn get_native_session_summary(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
) -> Result<Option<NativeSessionSummary>, String> {
    let native_state = native_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut summary = native_state.get_session_summary(&runtime_id)?;
        if let Some(summary) = summary.as_mut() {
            title_overrides::TitleOverrides::enrich_native_session_title(summary);
            native_state.enrich_initial_user_prompts(std::slice::from_mut(summary));
        }
        Ok(summary)
    })
    .await
    .map_err(|error| format!("Native session summary task failed: {}", error))?
}

#[tauri::command]
fn get_native_browser_activation(
    window: tauri::WebviewWindow,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    request_id: String,
) -> Result<NativeSessionSummary, String> {
    if window.label() != "main" {
        return Err("Browser activation is restricted to the trusted main window.".to_string());
    }
    native_state.get_browser_activation(&runtime_id, &request_id)
}

#[tauri::command]
fn reject_native_browser_activation(
    window: tauri::WebviewWindow,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    request_id: String,
    reason: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Browser activation is restricted to the trusted main window.".to_string());
    }
    native_state.reject_browser_activation(&runtime_id, &request_id, &reason)
}

/// `send_native_session_input` for in-app callers with plain text (the tray).
pub(crate) fn send_user_input(app: &tauri::AppHandle, runtime_id: &str, text: &str) -> Result<(), String> {
    let native_state = app.state::<Arc<NativeRuntimeManager>>();
    {
        let mutations = app.state::<Arc<config::EnvironmentMutationCoordinator>>();
        let _mutation_guard = mutations.lock()?;
        native_state.send_user_message(app, runtime_id, text, None, None, None, None)?;
    }
    lead::settle_asks_on_user_reply(app, runtime_id, text);
    native_state.note_user_followup(app, runtime_id);
    Ok(())
}

#[tauri::command]
async fn send_native_session_input(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
    text: String,
    display_text: Option<String>,
    images: Option<Vec<PromptImage>>,
    annotations: Option<Vec<SessionPromptAnnotation>>,
    client_message_id: Option<String>,
) -> Result<(), String> {
    // Admission may wait on the settings-ACK condvar: run off the main thread.
    let native_state = Arc::clone(native_state.inner());
    let environment_mutations = Arc::clone(environment_mutations.inner());
    tauri::async_runtime::spawn_blocking(move || {
        {
            let _mutation_guard = environment_mutations.lock()?;
            native_state.send_user_message(
                &app,
                &runtime_id,
                &text,
                display_text.as_deref(),
                images.as_ref(),
                annotations.as_ref(),
                client_message_id.as_deref(),
            )?;
        }
        // Replying in the session that asked settles its open asks.
        lead::settle_asks_on_user_reply(&app, &runtime_id, display_text.as_deref().unwrap_or(&text));
        // Writing to a lead's worker yourself takes its follow-up off the lead.
        native_state.note_user_followup(&app, &runtime_id);
        Ok(())
    })
    .await
    .map_err(|error| format!("Native send task failed: {error}"))?
}

#[tauri::command]
async fn flush_native_session_input_queue(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
) -> Result<(), String> {
    let native_state = Arc::clone(native_state.inner());
    let environment_mutations = Arc::clone(environment_mutations.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation_guard = environment_mutations.lock()?;
        native_state.flush_visible_queued_input(&app, &runtime_id)
    })
    .await
    .map_err(|error| format!("Native queue flush task failed: {error}"))?
}

#[tauri::command]
fn get_native_quota_resume(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
) -> Result<Option<native_runtime::QuotaResume>, String> {
    native_state.get_quota_resume(&runtime_id)
}

#[tauri::command]
fn set_native_quota_resume(
    window: tauri::WebviewWindow,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    incident_seq: u64,
    enabled: bool,
) -> Result<Option<native_runtime::QuotaResume>, String> {
    if window.label() != "main" {
        return Err("Quota continuation is available only to the main workspace".into());
    }
    native_state.set_quota_resume(&runtime_id, incident_seq, enabled)
}

#[tauri::command]
async fn get_native_session_input_queue(
    window: tauri::WebviewWindow,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
) -> Result<Vec<native_input_queue::QueuedNativeInputSnapshotItem>, String> {
    if window.label() != "main" {
        return Err("Native input queue previews are available only to the main workspace".into());
    }
    let native_state = native_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_state.input_queue_snapshot(&runtime_id))
        .await
        .map_err(|error| format!("Native input queue task failed: {}", error))?
}

#[tauri::command]
async fn steer_native_session_input_queue(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    expected_command_id: String,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Native queued prompts can be steered only from the main workspace".into());
    }
    let native_state = Arc::clone(native_state.inner());
    tauri::async_runtime::spawn_blocking(move ||
        native_state.steer_queued_input(&app, &runtime_id, &expected_command_id))
        .await.map_err(|error| format!("Native steer task failed: {error}"))?
}

#[tauri::command]
async fn cancel_native_session_queued_input(
    window: tauri::WebviewWindow,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    client_message_id: String,
) -> Result<usize, String> {
    if window.label() != "main" {
        return Err("Native queued prompts can be cancelled only from the main workspace".into());
    }
    let native_state = Arc::clone(native_state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        native_state.cancel_pending_queued_input(&runtime_id, &client_message_id)
    })
    .await
    .map_err(|error| format!("Native queue cancel task failed: {error}"))?
}

#[tauri::command]
fn respond_native_session_permission(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
    request_id: String,
    approved: bool,
) -> Result<(), String> {
    let _mutation_guard = environment_mutations.lock()?;
    native_state.respond_to_permission(&runtime_id, &request_id, approved)
}

#[tauri::command]
async fn respond_native_session_prompt(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
    tool_use_id: String,
    expected_attention_seq: u64,
    prompt_type: String,
    display_text: Option<String>,
    answers: HashMap<String, String>,
    annotations: Option<HashMap<String, InteractivePromptAnnotation>>,
    prompt_annotations: Option<Vec<SessionPromptAnnotation>>,
) -> Result<(), String> {
    let native_state = Arc::clone(native_state.inner());
    let environment_mutations = Arc::clone(environment_mutations.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation_guard = environment_mutations.lock()?;
        native_state.respond_to_prompt(
            Some(&app),
            &runtime_id,
            &tool_use_id,
            expected_attention_seq,
            &prompt_type,
            display_text.as_deref(),
            &answers,
            annotations.as_ref(),
            prompt_annotations.as_ref(),
        )
    })
    .await
    .map_err(|error| format!("Native interactive response task failed: {error}"))?
}

#[tauri::command]
fn rewind_native_session_files(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
    checkpoint_id: String,
) -> Result<(), String> {
    let _mutation_guard = environment_mutations.lock()?;
    native_state.rewind_files(&app, &runtime_id, &checkpoint_id)
}

#[tauri::command]
fn query_native_session_usage(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
) -> Result<(), String> {
    native_state.query_session_usage(&app, &runtime_id)
}

#[tauri::command]
async fn get_native_session_events(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    since_seq: Option<u64>,
    limit: Option<u64>,
    preview: Option<bool>,
) -> Result<event_bus::ReplayBatch, String> {
    let native_state = native_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let (Some(true), None, Some(limit @ 1..)) = (preview, since_seq, limit) {
            return native_state.replay_preview(&runtime_id, limit);
        }
        native_state.replay_events_limited(&runtime_id, since_seq, limit)
    })
    .await
    .map_err(|error| format!("Native session events task failed: {}", error))?
}

#[tauri::command]
async fn get_native_session_event_page(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    after_seq: Option<u64>,
    snapshot_newest_seq: Option<u64>,
    limit: u64,
    fold_text_through_seq: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    let native_state = native_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        native_state
            .replay_event_page_json(&runtime_id, after_seq, snapshot_newest_seq, limit, fold_text_through_seq)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| format!("Native event page task failed: {}", error))?
}

#[tauri::command]
fn read_prompt_image_attachment(
    storage_path: String,
    media_type: String,
) -> Result<String, String> {
    PromptImageStore::default().read_data_url(&storage_path, &media_type)
}

#[allow(clippy::too_many_arguments)]
fn apply_native_session_settings_ordered(
    app: &tauri::AppHandle,
    native_state: &Arc<NativeRuntimeManager>,
    claude_managed: bool,
    runtime_id: &str,
    env_name: Option<&str>,
    perm_mode: Option<&str>,
    env_vars: Option<&HashMap<String, String>>,
    effort: Option<&str>,
    model: Option<&str>,
    force_restart: bool,
) -> Result<(), String> {
    if claude_managed
        && perm_mode.is_some()
        && (env_name.is_some() || env_vars.is_some() || effort.is_some() || model.is_some())
    {
        // Claude applies permission-only changes to the live query, while
        // environment/effort may defer until turn end. Keep their ACK lanes
        // ordered so an older mixed patch cannot later undo the permission.
        native_state
            .update_session_settings(app, runtime_id, None, perm_mode, None, None, None, false)?;
        return native_state.update_session_settings(
            app,
            runtime_id,
            env_name,
            None,
            env_vars,
            effort,
            model,
            force_restart,
        );
    }
    native_state.update_session_settings(
        app,
        runtime_id,
        env_name,
        perm_mode,
        env_vars,
        effort,
        model,
        force_restart,
    )
}

#[allow(clippy::too_many_arguments)]
fn update_native_session_settings_blocking(
    app: tauri::AppHandle,
    native_state: Arc<NativeRuntimeManager>,
    environment_mutations: Arc<config::EnvironmentMutationCoordinator>,
    runtime_id: String,
    env_name: Option<String>,
    perm_mode: Option<String>,
    effort: Option<String>,
    model: Option<String>,
    force_restart: Option<bool>,
) -> Result<(), String> {
    // Settings writes can lazily reconnect an interrupted helper. Serialize the
    // whole operation even when the environment itself is unchanged so a
    // reconnect cannot snapshot router defaults while an environment is deleted.
    let _environment_mutation_guard = environment_mutations.lock()?;
    let current = native_state
        .list_sessions()
        .into_iter()
        .find(|session| session.runtime_id == runtime_id)
        .ok_or_else(|| format!("Native runtime {} not found", runtime_id))?;
    if let (Some(name), Some(router)) = (env_name.as_deref(), current.router.as_ref()) {
        if !name.trim().is_empty() {
            let mut allowed_envs = router.allowed_envs.clone();
            if !allowed_envs.iter().any(|allowed| allowed == name) {
                allowed_envs.push(name.to_string());
            }
            native_state
                .update_session_router(
                    &app,
                    UpdateSessionRouterRequest {
                        runtime_id: runtime_id.clone(),
                        expected_revision: router.revision,
                        patch: SessionRouterPatch {
                            default_env: Some(name.to_string()),
                            allowed_envs: Some(allowed_envs),
                            ..SessionRouterPatch::default()
                        },
                    },
                    "environment",
                )
                .map_err(|error| error.to_string())?;
            if perm_mode.is_none() && effort.is_none() && model.is_none() {
                return Ok(());
            }
            return apply_native_session_settings_ordered(
                &app,
                &native_state,
                current.provider == NativeProvider::Claude,
                &runtime_id,
                None,
                perm_mode.as_deref(),
                None,
                effort.as_deref(),
                model.as_deref(),
                force_restart.unwrap_or(false),
            );
        }
    }
    let (resolved_env_name, env_vars) = match env_name.as_deref() {
        Some(name) if !name.trim().is_empty() => match current.provider {
            NativeProvider::Claude => {
                let resolved = resolve_claude_env(name)?;
                (Some(resolved.env_name), Some(resolved.env_vars))
            }
            NativeProvider::Codex => {
                let resolved = resolve_codex_runtime(name)?;
                let resolved_name = if resolved.env_name.is_empty() {
                    name.to_string()
                } else {
                    resolved.env_name
                };
                (
                    Some(resolved_name),
                    Some(system_proxy::resolve_codex_proxy_env()),
                )
            }
            NativeProvider::Agy => (
                Some(name.trim().to_string()),
                Some(system_proxy::resolve_codex_proxy_env()),
            ),
        },
        _ => (None, None),
    };
    apply_native_session_settings_ordered(
        &app,
        &native_state,
        current.provider == NativeProvider::Claude,
        &runtime_id,
        resolved_env_name.as_deref(),
        perm_mode.as_deref(),
        env_vars.as_ref(),
        effort.as_deref(),
        model.as_deref(),
        force_restart.unwrap_or(false),
    )
}

#[tauri::command]
async fn update_native_session_settings(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
    env_name: Option<String>,
    perm_mode: Option<String>,
    effort: Option<String>,
    model: Option<String>,
    force_restart: Option<bool>,
) -> Result<(), String> {
    let native_state = native_state.inner().clone();
    let environment_mutations = environment_mutations.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        update_native_session_settings_blocking(
            app,
            native_state,
            environment_mutations,
            runtime_id,
            env_name,
            perm_mode,
            effort,
            model,
            force_restart,
        )
    })
    .await
    .map_err(|error| format!("Native settings task failed: {error}"))?
}

#[tauri::command]
async fn set_native_session_runtime_perm_mode(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
    runtime_perm_mode: Option<String>,
    attention_id: Option<String>,
    expected_attention_seq: Option<u64>,
) -> Result<(), String> {
    let native_state = native_state.inner().clone();
    let environment_mutations = environment_mutations.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation_guard = environment_mutations.lock()?;
        native_state.update_session_runtime_perm_mode(
            &app,
            &runtime_id,
            runtime_perm_mode.as_deref(),
            attention_id.as_deref(),
            expected_attention_seq,
        )
    })
    .await
    .map_err(|error| format!("Native permission settings task failed: {error}"))?
}

#[tauri::command]
fn stop_native_session(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
    source: Option<String>,
    expected_command_id: Option<String>,
) -> Result<(), String> {
    native_state.stop_session_from_expected(
        &runtime_id,
        source.as_deref(),
        expected_command_id.as_deref(),
    )?;
    // An explicit stop may safely abandon an uncertain command after its old
    // helper generation retired. Resume any later FIFO item once the stop
    // locks are gone; a still-active normal interrupt simply returns Busy and
    // keeps the queue in place until its real terminal.
    let _mutation_guard = environment_mutations.lock()?;
    native_state.flush_visible_queued_input(&app, &runtime_id)
}

#[tauri::command]
fn stop_native_background_task(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    task_id: String,
) -> Result<(), String> {
    native_state.stop_background_task(&runtime_id, &task_id)
}

#[tauri::command]
async fn handoff_native_session_to_terminal(
    app: tauri::AppHandle,
    state: State<'_, Arc<SessionManager>>,
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    runtime_id: String,
    terminal_type: Option<TerminalType>,
    allow_background_task_termination: Option<bool>,
) -> Result<NativeHandoffResult, String> {
    let state = state.inner().clone();
    let interactive_state = interactive_state.inner().clone();
    let native_state = native_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        handoff_native_session_to_terminal_blocking(
            app,
            state,
            interactive_state,
            native_state,
            runtime_id,
            terminal_type,
            allow_background_task_termination,
        )
    })
    .await
    .map_err(|error| format!("Native terminal handoff task failed: {error}"))?
}

fn handoff_native_session_to_terminal_blocking(
    app: tauri::AppHandle,
    state: Arc<SessionManager>,
    interactive_state: Arc<InteractiveRuntimeManager>,
    native_state: Arc<NativeRuntimeManager>,
    runtime_id: String,
    terminal_type: Option<TerminalType>,
    allow_background_task_termination: Option<bool>,
) -> Result<NativeHandoffResult, String> {
    let allow_background_task_termination = allow_background_task_termination.unwrap_or(false);
    let managed_handoff = native_state.run_managed_terminal_handoff(
        &runtime_id,
        terminal_type,
        allow_background_task_termination,
        |handoff| {
            let attach_terminal = attach_terminal_for_native_terminal(handoff.terminal);
            let session_manager = state.clone();
            let session = interactive_state.create_session(
                app.clone(),
                session_manager,
                InteractiveSessionOptions {
                    session_id: handoff.runtime_id.clone(),
                    client: handoff.provider.as_str().to_string(),
                    env_name: handoff.env_name.clone(),
                    config_source: Some(DEFAULT_CONFIG_SOURCE.to_string()),
                    perm_mode: handoff.perm_mode.clone(),
                    working_dir: handoff.project_dir.clone(),
                    resume_session_id: Some(handoff.resume_session_id.clone()),
                    initial_prompt: None,
                    env_vars: handoff.env_vars.clone(),
                    launch_trace_id: format!("handoff-{}", handoff.runtime_id),
                },
            )?;

            if let Err(error) =
                open_tmux_backed_session_in_terminal(&state, &session.id, attach_terminal)
            {
                let _ = interactive_state.stop_session(&session.id);
                state.remove_session(&session.id);
                return Err(error);
            }
            Ok(session)
        },
        |session| {
            let _ = interactive_state.stop_session(&session.id);
            state.remove_session(&session.id);
        },
    );
    let (handoff, session) = match managed_handoff {
        Ok(result) => result,
        Err(error) if error == "Session id is not ready for terminal handoff yet" => {
            return native_state.handoff_to_terminal(
                &runtime_id,
                terminal_type,
                allow_background_task_termination,
            );
        }
        Err(error) => return Err(error),
    };
    if let Err(error) = register_launch(SessionProvenanceUpsert {
        ccem_session_id: session.id.clone(),
        client: session.client.clone(),
        env_name: session.env_name.clone(),
        config_source: session.config_source.clone(),
        working_dir: session.working_dir.clone(),
        perm_mode: Some(session.perm_mode.clone()),
        launch_mode: "interactive_handoff".to_string(),
        started_via: "desktop".to_string(),
        source_session_id: Some(handoff.resume_session_id.clone()),
    }) {
        eprintln!(
            "Failed to register native terminal handoff launch provenance for {}: {}",
            session.id, error
        );
    }

    if let Err(error) =
        clear_runtime_recovery_candidates_by_claude_session_id(&handoff.resume_session_id)
    {
        eprintln!(
            "Failed to clear recovery candidate for native handoff {}: {}",
            handoff.resume_session_id, error
        );
    }

    Ok(NativeHandoffResult {
        status: native_runtime::NativeHandoffStatus::Opened,
    })
}

#[tauri::command]
fn launch_opencode_web(
    working_dir: Option<String>,
    env_name: Option<String>,
) -> Result<(), String> {
    let effective_working_dir = resolve_headless_working_dir(working_dir);
    let opencode_path = terminal::resolve_opencode_path()
        .ok_or_else(|| "OpenCode CLI is not installed".to_string())?;
    let resolved = env_name
        .as_deref()
        .filter(|name| !name.trim().is_empty())
        .map(resolve_opencode_runtime)
        .transpose()?;

    let mut command = Command::new(opencode_path);
    command.arg("web").current_dir(&effective_working_dir);
    if let Some(runtime) = resolved {
        command.envs(runtime.env_vars);
    }

    command
        .spawn()
        .map_err(|error| format!("Failed to launch OpenCode Web UI: {}", error))?;
    Ok(())
}

#[tauri::command]
async fn create_interactive_session(
    app: tauri::AppHandle,
    state: State<'_, Arc<SessionManager>>,
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    proxy_state: State<'_, Arc<ProxyDebugManager>>,
    env_name: String,
    perm_mode: Option<String>,
    working_dir: Option<String>,
    resume_session_id: Option<String>,
    client: Option<String>,
    codex_isolated: Option<bool>,
    initial_prompt: Option<String>,
    launch_trace_id: Option<String>,
) -> Result<Session, String> {
    let trace_id = launch_trace_id
        .unwrap_or_else(|| format!("backend-{}", chrono::Utc::now().timestamp_millis()));
    let raw_client = client.as_deref().unwrap_or("claude");
    diagnostic_log::append_session_launch_event(
        "backend.create_interactive_session.entry",
        serde_json::json!({
            "trace_id": &trace_id,
            "client": raw_client,
            "env_name": &env_name,
            "perm_mode": &perm_mode,
            "working_dir": &working_dir,
            "resume": resume_session_id.as_ref().is_some_and(|value| !value.trim().is_empty()),
            "initial_prompt": initial_prompt.as_ref().is_some_and(|value| !value.trim().is_empty()),
        }),
    );
    let client_name = match history::validate_launch_client(client.as_deref()) {
        Ok(name) => name,
        Err(error) => {
            diagnostic_log::append_session_launch_event(
                "backend.create_interactive_session.unsupported_client",
                serde_json::json!({
                    "trace_id": &trace_id,
                    "client": raw_client,
                }),
            );
            return Err(error);
        }
    };

    if tmux::TmuxManager::check_tmux_installed().is_err() {
        println!(
            "tmux unavailable, falling back to external terminal launch for {}",
            client_name
        );
        return launch_claude_code(
            state,
            proxy_state,
            env_name,
            perm_mode,
            working_dir,
            resume_session_id,
            Some(client_name),
            codex_isolated,
            None,
            None,
        )
        .await;
    }

    if client_name == "codex"
        && !resume_session_id
            .as_ref()
            .is_some_and(|value| value.trim().is_empty())
        && resume_session_id.is_some()
    {
        let session_id = generate_session_id();
        let effective_working_dir = resolve_headless_working_dir(working_dir);
        let mut env_vars = HashMap::new();
        if let Some(isolated) = codex_isolated {
            env_vars.insert("CCEM_CODEX_ISOLATED".into(), if isolated { "1" } else { "0" }.into());
        }
        let resume_target = resume_session_id.clone();
        let started_at = chrono::Utc::now();

        if proxy_state.is_enabled() {
            let proxy_route_base_url = proxy_state
                .register_route(RegisterRouteRequest {
                    session_id: session_id.clone(),
                    client: client_name.clone(),
                    env_name: env_name.clone(),
                    bypass_proxy: false,
                    upstream_base_url: proxy_state.codex_upstream_base_url(),
                })
                .await?;
            env_vars.insert("OPENAI_BASE_URL".to_string(), proxy_route_base_url);
        }

        let session_manager = state.inner().clone();
        let create_result = interactive_state.create_session(
            app,
            session_manager,
            InteractiveSessionOptions {
                session_id: session_id.clone(),
                client: client_name.clone(),
                env_name,
                config_source: Some(DEFAULT_CONFIG_SOURCE.to_string()),
                perm_mode: "n/a".to_string(),
                working_dir: effective_working_dir,
                resume_session_id,
                initial_prompt: initial_prompt.clone(),
                env_vars,
                launch_trace_id: trace_id.clone(),
            },
        );

        if create_result.is_err() {
            proxy_state.remove_session_routes(&session_id);
        }

        let session = match create_result {
            Ok(session) => session,
            Err(error) => {
                diagnostic_log::append_session_launch_event(
                    "backend.create_interactive_session.error",
                    serde_json::json!({
                        "trace_id": &trace_id,
                        "session_id": &session_id,
                        "client": &client_name,
                        "error": &error,
                    }),
                );
                return Err(error);
            }
        };
        diagnostic_log::append_session_launch_event(
            "backend.create_interactive_session.ok",
            serde_json::json!({
                "trace_id": &trace_id,
                "session_id": &session.id,
                "client": &session.client,
                "tmux_target": &session.tmux_target,
            }),
        );
        if let Err(error) = register_launch(SessionProvenanceUpsert {
            ccem_session_id: session.id.clone(),
            client: session.client.clone(),
            env_name: session.env_name.clone(),
            config_source: session.config_source.clone(),
            working_dir: session.working_dir.clone(),
            perm_mode: Some(session.perm_mode.clone()),
            launch_mode: "interactive".to_string(),
            started_via: "desktop".to_string(),
            source_session_id: resume_target.clone(),
        }) {
            eprintln!(
                "Failed to register desktop interactive launch provenance for {}: {}",
                session.id, error
            );
        }
        session_provenance::spawn_codex_source_binding_for_mode(
            session.id.clone(),
            session.working_dir.clone(),
            started_at,
            resume_target.clone(),
            session.codex_isolated.unwrap_or(false),
        );
        if let Some(session_id) = resume_target.as_deref() {
            if let Err(error) = clear_runtime_recovery_candidates_by_claude_session_id(session_id) {
                eprintln!(
                    "Failed to clear recovery candidate for resumed interactive session {}: {}",
                    session_id, error
                );
            }
        }

        return Ok(session);
    }

    if client_name == "codex" || client_name == "agy" {
        return launch_claude_code(
            state,
            proxy_state,
            env_name,
            perm_mode,
            working_dir,
            resume_session_id,
            Some(client_name),
            codex_isolated,
            None,
            None,
        )
        .await;
    }

    if client_name == "opencode" {
        let session_id = generate_session_id();
        let resolved = resolve_opencode_runtime(&env_name)?;
        let resolved_env_name = resolved.env_name.clone();
        let resolved_config_source = resolved.config_source.clone();
        let effective_working_dir = resolve_headless_working_dir(working_dir);
        let resume_target = resume_session_id.clone();
        let before_session_ids = snapshot_known_session_ids();
        let env_vars = resolved.env_vars;

        if proxy_state.is_enabled() {
            println!("OpenCode interactive sessions ignore proxy debug routing");
        }

        let session_manager = state.inner().clone();
        let create_result = interactive_state.create_session(
            app,
            session_manager,
            InteractiveSessionOptions {
                session_id: session_id.clone(),
                client: client_name.clone(),
                env_name: resolved_env_name.clone(),
                config_source: Some(resolved_config_source.clone()),
                perm_mode: "n/a".to_string(),
                working_dir: effective_working_dir.clone(),
                resume_session_id,
                initial_prompt: initial_prompt.clone(),
                env_vars,
                launch_trace_id: trace_id.clone(),
            },
        );

        let session = match create_result {
            Ok(session) => session,
            Err(error) => {
                diagnostic_log::append_session_launch_event(
                    "backend.create_interactive_session.error",
                    serde_json::json!({
                        "trace_id": &trace_id,
                        "session_id": &session_id,
                        "client": &client_name,
                        "error": &error,
                    }),
                );
                return Err(error);
            }
        };
        diagnostic_log::append_session_launch_event(
            "backend.create_interactive_session.ok",
            serde_json::json!({
                "trace_id": &trace_id,
                "session_id": &session.id,
                "client": &session.client,
                "tmux_target": &session.tmux_target,
            }),
        );
        if let Err(error) = register_launch(SessionProvenanceUpsert {
            ccem_session_id: session.id.clone(),
            client: session.client.clone(),
            env_name: session.env_name.clone(),
            config_source: session.config_source.clone(),
            working_dir: session.working_dir.clone(),
            perm_mode: Some(session.perm_mode.clone()),
            launch_mode: "interactive".to_string(),
            started_via: "desktop".to_string(),
            source_session_id: resume_target.clone(),
        }) {
            eprintln!(
                "Failed to register desktop interactive launch provenance for {}: {}",
                session.id, error
            );
        }
        track_launched_session(
            before_session_ids,
            resolved_env_name,
            resolved_config_source,
            effective_working_dir.clone(),
            resume_target.clone(),
            Some(session.id.clone()),
        );
        if let Some(session_id) = resume_target.as_deref() {
            if let Err(error) = clear_runtime_recovery_candidates_by_claude_session_id(session_id) {
                eprintln!(
                    "Failed to clear recovery candidate for resumed interactive session {}: {}",
                    session_id, error
                );
            }
        }

        return Ok(session);
    }

    let session_id = generate_session_id();
    let resolved = resolve_claude_env(&env_name)?;
    let effective_working_dir = resolve_headless_working_dir(working_dir);
    let effective_perm_mode = resolve_effective_perm_mode(perm_mode);
    let mut env_vars = resolved.env_vars;
    let resume_target = resume_session_id.clone();

    if proxy_state.is_enabled() {
        let upstream_base_url = resolved
            .upstream_base_url
            .clone()
            .unwrap_or_else(|| "https://api.anthropic.com".to_string());
        let proxy_route_base_url = proxy_state
            .register_route(RegisterRouteRequest {
                session_id: session_id.clone(),
                client: client_name.clone(),
                bypass_proxy: resolved.bypass_proxy,
                env_name: resolved.env_name.clone(),
                upstream_base_url,
            })
            .await?;
        env_vars.insert("ANTHROPIC_BASE_URL".to_string(), proxy_route_base_url);
    }

    let session_manager = state.inner().clone();
    let create_result = interactive_state.create_session(
        app,
        session_manager,
        InteractiveSessionOptions {
            session_id: session_id.clone(),
            client: client_name.clone(),
            env_name: resolved.env_name,
            config_source: Some(DEFAULT_CONFIG_SOURCE.to_string()),
            perm_mode: effective_perm_mode,
            working_dir: effective_working_dir,
            resume_session_id,
            initial_prompt,
            env_vars,
            launch_trace_id: trace_id.clone(),
        },
    );

    if create_result.is_err() {
        proxy_state.remove_session_routes(&session_id);
    }

    let session = match create_result {
        Ok(session) => session,
        Err(error) => {
            diagnostic_log::append_session_launch_event(
                "backend.create_interactive_session.error",
                serde_json::json!({
                    "trace_id": &trace_id,
                    "session_id": &session_id,
                    "client": &client_name,
                    "error": &error,
                }),
            );
            return Err(error);
        }
    };
    diagnostic_log::append_session_launch_event(
        "backend.create_interactive_session.ok",
        serde_json::json!({
            "trace_id": &trace_id,
            "session_id": &session.id,
            "client": &session.client,
            "tmux_target": &session.tmux_target,
        }),
    );
    if let Err(error) = register_launch(SessionProvenanceUpsert {
        ccem_session_id: session.id.clone(),
        client: session.client.clone(),
        env_name: session.env_name.clone(),
        config_source: session.config_source.clone(),
        working_dir: session.working_dir.clone(),
        perm_mode: Some(session.perm_mode.clone()),
        launch_mode: "interactive".to_string(),
        started_via: "desktop".to_string(),
        source_session_id: resume_target.clone(),
    }) {
        eprintln!(
            "Failed to register desktop interactive launch provenance for {}: {}",
            session.id, error
        );
    }
    if let Some(session_id) = resume_target.as_deref() {
        if let Err(error) = clear_runtime_recovery_candidates_by_claude_session_id(session_id) {
            eprintln!(
                "Failed to clear recovery candidate for resumed interactive session {}: {}",
                session_id, error
            );
        }
    }

    Ok(session)
}

#[tauri::command]
fn list_runtime_recovery_candidates() -> Result<Vec<RuntimeRecoveryCandidate>, String> {
    list_runtime_recovery_candidates_entries().map_err(|error| error.to_string())
}

#[tauri::command]
fn record_session_launch_trace(event: String, details: Option<serde_json::Value>) {
    diagnostic_log::append_session_launch_event(
        &format!("frontend.{}", event),
        details.unwrap_or_else(|| serde_json::json!({})),
    );
}

#[tauri::command]
fn get_session_launch_log_path() -> String {
    diagnostic_log::launch_log_path()
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
fn dismiss_runtime_recovery_candidate(runtime_id: String) -> Result<(), String> {
    dismiss_runtime_recovery_candidate_entry(&runtime_id).map_err(|error| error.to_string())
}

#[tauri::command]
fn list_interactive_sessions(state: State<'_, Arc<SessionManager>>) -> Vec<Session> {
    list_sessions(state)
}

fn session_terminal_window_type(session: &Session) -> Option<TerminalType> {
    match session.terminal_type.as_deref() {
        Some("iterm2") => Some(TerminalType::ITerm2),
        Some("terminalapp") => Some(TerminalType::TerminalApp),
        _ => None,
    }
}

fn session_has_window_control(session: &Session) -> bool {
    session_terminal_window_type(session).is_some()
        && session
            .window_id
            .as_ref()
            .is_some_and(|value| !value.trim().is_empty())
}

fn attach_terminal_for_native_terminal(terminal: TerminalType) -> TmuxAttachTerminalType {
    match terminal {
        TerminalType::TerminalApp => TmuxAttachTerminalType::TerminalApp,
        TerminalType::ITerm2 => TmuxAttachTerminalType::ITerm2,
    }
}

fn open_tmux_backed_session_in_terminal(
    state: &Arc<SessionManager>,
    session_id: &str,
    attach_terminal: TmuxAttachTerminalType,
) -> Result<(), String> {
    let session = state
        .get_session(session_id)
        .ok_or_else(|| format!("Session {} not found", session_id))?;

    if !session.is_tmux_backed() {
        return Err(
            "Only tmux-backed interactive sessions can be opened in a new terminal".to_string(),
        );
    }

    if session.status != "running" {
        return Err(format!("Interactive session {} is not running", session_id));
    }

    let persisted_target = session.resolved_tmux_target();
    let target = match tmux::TmuxManager::default()
        .resolve_live_attach_target(session_id, persisted_target)
    {
        Ok(target) => target,
        Err(error) => {
            state.update_session_status(session_id, "stopped");
            return Err(format!(
                "Interactive session {} is no longer available: {}",
                session_id, error
            ));
        }
    };

    let (window_id, iterm_session_id) =
        terminal::open_tmux_target_in_attach_terminal(attach_terminal, &target)?;

    match attach_terminal {
        TmuxAttachTerminalType::TerminalApp => {
            state.attach_tmux_terminal(session_id, "terminalapp", window_id.as_deref(), None);
        }
        TmuxAttachTerminalType::ITerm2 => {
            state.attach_tmux_terminal(
                session_id,
                "iterm2",
                window_id.as_deref(),
                iterm_session_id.as_deref(),
            );
        }
        TmuxAttachTerminalType::Ghostty => {}
    }

    Ok(())
}

#[tauri::command]
fn stop_interactive_session(
    state: State<'_, Arc<SessionManager>>,
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    proxy_state: State<'_, Arc<ProxyDebugManager>>,
    session_id: String,
) -> Result<(), String> {
    if state
        .get_session(&session_id)
        .is_some_and(|session| session.is_tmux_backed())
    {
        interactive_state.stop_session(&session_id)?;
        state.update_session_status(&session_id, "stopped");
        proxy_state.remove_session_routes(&session_id);
        return Ok(());
    }

    stop_session(state, proxy_state, session_id)
}

#[tauri::command]
fn focus_interactive_session(
    state: State<'_, Arc<SessionManager>>,
    session_id: String,
) -> Result<(), String> {
    if let Some(session) = state.get_session(&session_id) {
        if session.is_tmux_backed() {
            if session_has_window_control(&session) {
                return focus_session(state, session_id);
            }
            return Ok(());
        }
    }

    focus_session(state, session_id)
}

#[tauri::command]
fn open_interactive_session_in_terminal(
    state: State<'_, Arc<SessionManager>>,
    session_id: String,
    terminal_type: Option<TmuxAttachTerminalType>,
) -> Result<(), String> {
    let attach_terminal =
        terminal_type.unwrap_or_else(|| match terminal::get_preferred_terminal() {
            TerminalType::TerminalApp => TmuxAttachTerminalType::TerminalApp,
            TerminalType::ITerm2 => TmuxAttachTerminalType::ITerm2,
        });
    open_tmux_backed_session_in_terminal(state.inner(), &session_id, attach_terminal)
}

#[tauri::command]
fn close_interactive_session(
    state: State<'_, Arc<SessionManager>>,
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    proxy_state: State<'_, Arc<ProxyDebugManager>>,
    session_id: String,
) -> Result<(), String> {
    if let Some(session) = state.get_session(&session_id) {
        if session.is_tmux_backed() {
            if session_has_window_control(&session) {
                if let (Some(term_type), Some(window_id)) = (
                    session_terminal_window_type(&session),
                    session.window_id.as_deref(),
                ) {
                    let _ = terminal::close_terminal_session(term_type, window_id);
                }
            }

            let _ = interactive_state.stop_session(&session_id);
            interactive_state.remove_session(&session_id);
            cleanup_exit_file(&session_id);
            state.remove_session(&session_id);
            proxy_state.remove_session_routes(&session_id);
            return Ok(());
        }
    }

    close_session(state, proxy_state, session_id)
}

/// Close a unified interactive session with full cleanup.
///
/// Unlike `stop_unified_session` (which only stops the runtime but leaves the
/// handle/records intact), this command mirrors `close_interactive_session`
/// semantics: stop runtime, remove handle, clean exit file, remove persisted
/// session, and clear proxy routes. It succeeds even when the legacy
/// `SessionManager` record is absent, as long as an interactive runtime
/// handle existed.
#[tauri::command]
fn close_unified_interactive_session(
    state: State<'_, Arc<SessionManager>>,
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    proxy_state: State<'_, Arc<ProxyDebugManager>>,
    runtime_id: String,
) -> Result<(), String> {
    let interactive_exists = interactive_state.summary(&runtime_id).is_some();

    if !interactive_exists {
        return Err(format!(
            "Unified interactive session not found: {}",
            runtime_id
        ));
    }

    // Best-effort: close external terminal window if we have legacy metadata.
    if let Some(session) = state.get_session(&runtime_id) {
        if session.is_tmux_backed() && session_has_window_control(&session) {
            if let (Some(term_type), Some(window_id)) = (
                session_terminal_window_type(&session),
                session.window_id.as_deref(),
            ) {
                let _ = terminal::close_terminal_session(term_type, window_id);
            }
        }
    }

    // Best-effort stop — ok if it fails because the session was already stopped.
    let _ = interactive_state.stop_session(&runtime_id);
    interactive_state.remove_session(&runtime_id);
    cleanup_exit_file(&runtime_id);
    state.remove_session(&runtime_id);
    proxy_state.remove_session_routes(&runtime_id);

    Ok(())
}

#[tauri::command]
fn minimize_interactive_session(
    state: State<'_, Arc<SessionManager>>,
    session_id: String,
) -> Result<(), String> {
    if let Some(session) = state.get_session(&session_id) {
        if session.is_tmux_backed() {
            if session_has_window_control(&session) {
                return minimize_session(state, session_id);
            }
            return Ok(());
        }
    }

    minimize_session(state, session_id)
}

#[tauri::command]
fn write_interactive_input(
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    interactive_state.write_input(&session_id, &data)
}

#[tauri::command]
fn send_interactive_input(
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    session_id: String,
    text: String,
) -> Result<(), String> {
    interactive_state.send_message(&session_id, &text)
}

#[tauri::command]
fn send_interactive_approval(
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    session_id: String,
    approved: bool,
) -> Result<(), String> {
    interactive_state.send_approval(&session_id, approved)
}

#[tauri::command]
fn get_interactive_session_output(
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    session_id: String,
    since_seq: Option<u64>,
) -> Result<InteractiveReplayBatch, String> {
    interactive_state.replay_output(&session_id, since_seq)
}

#[tauri::command]
fn get_interactive_session_events(
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    session_id: String,
    since_seq: Option<u64>,
) -> Result<event_bus::ReplayBatch, String> {
    interactive_state.replay_events(&session_id, since_seq)
}

#[tauri::command]
fn get_interactive_state(
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
    session_id: String,
) -> Result<ClaudeTerminalState, String> {
    interactive_state.get_state(&session_id)
}

#[tauri::command]
fn resize_interactive_session(
    state: State<'_, Arc<SessionManager>>,
    session_id: String,
    _cols: u16,
    _rows: u16,
) -> Result<(), String> {
    let _ = state
        .get_session(&session_id)
        .ok_or_else(|| format!("Session not found: {}", session_id))?;
    Ok(())
}

#[tauri::command]
fn list_sessions(state: State<Arc<SessionManager>>) -> Vec<Session> {
    state.list_sessions()
}

#[tauri::command]
fn stop_session(
    state: State<Arc<SessionManager>>,
    proxy_state: State<Arc<ProxyDebugManager>>,
    session_id: String,
) -> Result<(), String> {
    let session = state
        .get_session(&session_id)
        .ok_or_else(|| format!("Session not found: {}", session_id))?;

    if let Some(pid) = session.pid {
        #[cfg(unix)]
        {
            Command::new("kill")
                .arg("-15")
                .arg(pid.to_string())
                .output()
                .map_err(|e| format!("Failed to stop process: {}", e))?;
        }

        #[cfg(windows)]
        {
            Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/F"])
                .output()
                .map_err(|e| format!("Failed to stop process: {}", e))?;
        }
    }

    state.update_session_status(&session_id, "stopped");
    proxy_state.remove_session_routes(&session_id);
    Ok(())
}

#[tauri::command]
fn remove_session(
    state: State<Arc<SessionManager>>,
    interactive_state: State<Arc<InteractiveRuntimeManager>>,
    proxy_state: State<Arc<ProxyDebugManager>>,
    session_id: String,
) {
    if state
        .get_session(&session_id)
        .is_some_and(|session| session.is_tmux_backed())
    {
        interactive_state.remove_session(&session_id);
    }

    // Clean up exit file when removing session
    cleanup_exit_file(&session_id);
    state.remove_session(&session_id);
    proxy_state.remove_session_routes(&session_id);
}

#[tauri::command]
fn focus_session(state: State<Arc<SessionManager>>, session_id: String) -> Result<(), String> {
    let session = state
        .get_session(&session_id)
        .ok_or_else(|| format!("Session not found: {}", session_id))?;

    let terminal_type = session
        .terminal_type
        .as_ref()
        .ok_or("Session has no terminal type")?;
    let window_id = session
        .window_id
        .as_ref()
        .ok_or("Session has no window ID")?;

    let term_type = match terminal_type.as_str() {
        "iterm2" => TerminalType::ITerm2,
        "terminalapp" => TerminalType::TerminalApp,
        _ => return Err(format!("Unknown terminal type: {}", terminal_type)),
    };

    terminal::focus_terminal_window(term_type, window_id)
}

#[tauri::command]
fn close_session(
    state: State<Arc<SessionManager>>,
    proxy_state: State<Arc<ProxyDebugManager>>,
    session_id: String,
) -> Result<(), String> {
    let session = state
        .get_session(&session_id)
        .ok_or_else(|| format!("Session not found: {}", session_id))?;

    let terminal_type = session
        .terminal_type
        .as_ref()
        .ok_or("Session has no terminal type")?;
    let window_id = session
        .window_id
        .as_ref()
        .ok_or("Session has no window ID")?;

    let term_type = match terminal_type.as_str() {
        "iterm2" => TerminalType::ITerm2,
        "terminalapp" => TerminalType::TerminalApp,
        _ => return Err(format!("Unknown terminal type: {}", terminal_type)),
    };

    terminal::close_terminal_session(term_type, window_id)?;

    // Clean up and remove session after closing
    cleanup_exit_file(&session_id);
    state.remove_session(&session_id);
    proxy_state.remove_session_routes(&session_id);
    Ok(())
}

#[tauri::command]
fn minimize_session(state: State<Arc<SessionManager>>, session_id: String) -> Result<(), String> {
    let session = state
        .get_session(&session_id)
        .ok_or_else(|| format!("Session not found: {}", session_id))?;

    let terminal_type = session
        .terminal_type
        .as_ref()
        .ok_or("Session has no terminal type")?;
    let window_id = session
        .window_id
        .as_ref()
        .ok_or("Session has no window ID")?;

    let term_type = match terminal_type.as_str() {
        "iterm2" => TerminalType::ITerm2,
        "terminalapp" => TerminalType::TerminalApp,
        _ => return Err(format!("Unknown terminal type: {}", terminal_type)),
    };

    terminal::minimize_terminal_window(term_type, window_id)
}

// ============================================
// Arrange Windows Commands
// ============================================

#[derive(Debug, serde::Deserialize)]
struct ArrangeRequest {
    session_ids: Vec<String>,
    layout: ArrangeLayout,
}

#[tauri::command]
fn arrange_sessions(
    state: State<Arc<SessionManager>>,
    request: ArrangeRequest,
) -> Result<String, String> {
    let sessions = state.list_sessions();

    // Collect the requested sessions, verify they're running
    let mut arrange_infos: Vec<ArrangeSessionInfo> = Vec::new();
    let mut terminal_type: Option<TerminalType> = None;

    for sid in &request.session_ids {
        let session = sessions
            .iter()
            .find(|s| &s.id == sid)
            .ok_or_else(|| format!("Session not found: {}", sid))?;

        if session.status != "running" {
            return Err(format!("Session {} is not running", sid));
        }

        let term_type_str = session
            .terminal_type
            .as_ref()
            .ok_or_else(|| format!("Session {} has no terminal type", sid))?;
        let term_type = match term_type_str.as_str() {
            "iterm2" => TerminalType::ITerm2,
            "terminalapp" => TerminalType::TerminalApp,
            _ => return Err(format!("Unknown terminal type: {}", term_type_str)),
        };

        // All sessions must be the same terminal type
        if let Some(ref expected) = terminal_type {
            if *expected != term_type {
                return Err("Cannot arrange sessions from different terminal types".to_string());
            }
        } else {
            terminal_type = Some(term_type);
        }

        let window_id = session
            .window_id
            .clone()
            .ok_or_else(|| format!("Session {} has no window ID", sid))?;

        // For iTerm2, try to get session ID (backfill if missing)
        let iterm_session_id = if term_type == TerminalType::ITerm2 {
            match &session.iterm_session_id {
                Some(id) => Some(id.clone()),
                None => {
                    // Try to backfill from iTerm2
                    match terminal::get_iterm_session_id(&window_id) {
                        Ok(id) => {
                            // Update the session manager with the backfilled ID
                            state.update_session_iterm_id(sid, &id);
                            Some(id)
                        }
                        Err(e) => {
                            eprintln!(
                                "Warning: could not backfill iTerm2 session ID for {}: {}",
                                sid, e
                            );
                            None
                        }
                    }
                }
            }
        } else {
            None
        };

        arrange_infos.push(ArrangeSessionInfo {
            window_id,
            iterm_session_id,
        });
    }

    let term = terminal_type.ok_or("No sessions to arrange")?;

    // Perform the arrangement
    let result = terminal::arrange_sessions(term, &arrange_infos, &request.layout)?;

    // For iTerm2, update all sessions with the new shared window ID
    if term == TerminalType::ITerm2 && result != "arranged" {
        for sid in &request.session_ids {
            state.update_session_window_id(sid, &result);
        }
    }

    Ok(result)
}

#[tauri::command]
fn check_arrange_support() -> Result<bool, String> {
    terminal::check_arrange_support()
}

// ============================================
// Directory & VS Code Sync Commands
// ======================================================

#[tauri::command]
async fn open_directory_dialog(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    if let Some(path) = std::env::var("CCEM_TEST_DIRECTORY_PICKER_PATH")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        return Ok(Some(path));
    }

    let (tx, rx) = std::sync::mpsc::channel();

    app.dialog().file().pick_folder(move |folder_path| {
        let _ = tx.send(folder_path.map(|p| p.to_string()));
    });

    rx.recv().map_err(|e| format!("Dialog error: {}", e))
}

#[tauri::command]
async fn open_files_dialog(
    app: tauri::AppHandle,
    default_dir: Option<String>,
) -> Result<Vec<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    if let Ok(raw_paths) = std::env::var("CCEM_TEST_FILE_PICKER_PATHS") {
        let paths = raw_paths
            .lines()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        return Ok(paths);
    }

    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app.dialog().file();
    if let Some(dir) = default_dir
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let dir_path = std::path::Path::new(dir);
        if dir_path.is_dir() {
            dialog = dialog.set_directory(dir_path);
        }
    }

    dialog.pick_files(move |file_paths| {
        let selected = file_paths
            .unwrap_or_default()
            .into_iter()
            .map(|p| {
                let fallback = p.to_string();
                p.into_path()
                    .map(|pb| pb.to_string_lossy().into_owned())
                    .unwrap_or(fallback)
            })
            .collect::<Vec<_>>();
        let _ = tx.send(selected);
    });

    rx.recv().map_err(|e| format!("Dialog error: {}", e))
}

#[tauri::command]
fn sync_vscode_projects() -> Result<Vec<VSCodeProject>, String> {
    let home = dirs::home_dir().ok_or("Could not find home directory")?;
    let storage_path =
        home.join("Library/Application Support/Code/User/globalStorage/storage.json");

    if !storage_path.exists() {
        return Ok(vec![]);
    }

    let content = std::fs::read_to_string(&storage_path)
        .map_err(|e| format!("Failed to read VS Code storage: {}", e))?;

    // Parse the JSON
    let json: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse VS Code storage: {}", e))?;

    let mut projects = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();
    let now = chrono::Utc::now().to_rfc3339();

    // Helper function to recursively extract openRecentFolder items
    fn extract_recent_folders(
        value: &serde_json::Value,
        projects: &mut Vec<VSCodeProject>,
        seen_paths: &mut std::collections::HashSet<String>,
        now: &str,
    ) {
        match value {
            serde_json::Value::Object(map) => {
                // Check if this is an openRecentFolder entry with uri.path
                if let Some(id) = map.get("id").and_then(|v| v.as_str()) {
                    if id == "openRecentFolder" {
                        if let Some(path) = map
                            .get("uri")
                            .and_then(|u| u.get("path"))
                            .and_then(|p| p.as_str())
                        {
                            if !seen_paths.contains(path) {
                                seen_paths.insert(path.to_string());
                                projects.push(VSCodeProject {
                                    path: path.to_string(),
                                    synced_at: now.to_string(),
                                });
                            }
                        }
                    }
                }
                // Recurse into all values
                for v in map.values() {
                    extract_recent_folders(v, projects, seen_paths, now);
                }
            }
            serde_json::Value::Array(arr) => {
                for item in arr {
                    extract_recent_folders(item, projects, seen_paths, now);
                }
            }
            _ => {}
        }
    }

    extract_recent_folders(&json, &mut projects, &mut seen_paths, &now);

    // Update app config with synced projects
    let mut cfg = config::read_app_config()?;
    cfg.vscode_projects = projects.clone();
    config::write_app_config(&cfg)?;

    Ok(projects)
}

#[tauri::command]
fn sync_jetbrains_projects() -> Result<Vec<JetBrainsProject>, String> {
    let home = dirs::home_dir().ok_or("Could not find home directory")?;
    let jetbrains_dir = home.join("Library/Application Support/JetBrains");

    if !jetbrains_dir.exists() {
        return Ok(vec![]);
    }

    let mut projects = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();
    let now = chrono::Utc::now().to_rfc3339();

    // Map directory prefixes to IDE names
    let ide_prefixes = [
        ("WebStorm", "WebStorm"),
        ("IntelliJIdea", "IntelliJ IDEA"),
        ("PyCharm", "PyCharm"),
        ("GoLand", "GoLand"),
        ("RustRover", "RustRover"),
        ("CLion", "CLion"),
        ("PhpStorm", "PhpStorm"),
        ("Rider", "Rider"),
        ("DataGrip", "DataGrip"),
        ("RubyMine", "RubyMine"),
        ("AppCode", "AppCode"),
        ("AndroidStudio", "Android Studio"),
    ];

    // Iterate through JetBrains directories
    if let Ok(entries) = std::fs::read_dir(&jetbrains_dir) {
        for entry in entries.flatten() {
            let dir_name = entry.file_name().to_string_lossy().to_string();

            // Find matching IDE
            let ide_name = ide_prefixes
                .iter()
                .find(|(prefix, _)| dir_name.starts_with(prefix))
                .map(|(_, name)| *name);

            if let Some(ide) = ide_name {
                let recent_path = entry.path().join("options/recentProjects.xml");

                if recent_path.exists() {
                    if let Ok(content) = std::fs::read_to_string(&recent_path) {
                        // Parse XML to extract project paths
                        extract_jetbrains_projects(
                            &content,
                            ide,
                            &mut projects,
                            &mut seen_paths,
                            &now,
                        );
                    }
                }
            }
        }
    }

    // Update app config with synced projects
    let mut cfg = config::read_app_config()?;
    cfg.jetbrains_projects = projects.clone();
    config::write_app_config(&cfg)?;

    Ok(projects)
}

/// Extract project paths from JetBrains recentProjects.xml
fn extract_jetbrains_projects(
    xml_content: &str,
    ide: &str,
    projects: &mut Vec<JetBrainsProject>,
    seen_paths: &mut std::collections::HashSet<String>,
    now: &str,
) {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml_content);

    let mut buf = Vec::new();
    let mut in_recent_project_manager = false;
    let mut in_additional_info = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let name = e.name();
                let name_str = std::str::from_utf8(name.as_ref()).unwrap_or("");

                if name_str == "component" {
                    // Check if this is RecentProjectsManager
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"name" {
                            let value = String::from_utf8_lossy(&attr.value);
                            if value == "RecentProjectsManager" {
                                in_recent_project_manager = true;
                            }
                        }
                    }
                } else if name_str == "map" && in_recent_project_manager {
                    // We're in the additionalInfo map
                    in_additional_info = true;
                } else if name_str == "entry" && in_additional_info {
                    // Extract project path from key attribute
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"key" {
                            let value = String::from_utf8_lossy(&attr.value);
                            // Path format: $USER_HOME$/path/to/project
                            let path = value.replace(
                                "$USER_HOME$",
                                &dirs::home_dir()
                                    .map(|p| p.to_string_lossy().to_string())
                                    .unwrap_or_else(|| "~".to_string()),
                            );

                            if !seen_paths.contains(&path) && std::path::Path::new(&path).exists() {
                                seen_paths.insert(path.clone());
                                projects.push(JetBrainsProject {
                                    path,
                                    ide: ide.to_string(),
                                    synced_at: now.to_string(),
                                });
                            }
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let name_bytes = e.name();
                let name = std::str::from_utf8(name_bytes.as_ref()).unwrap_or("");
                if name == "component" {
                    in_recent_project_manager = false;
                    in_additional_info = false;
                } else if name == "map" {
                    in_additional_info = false;
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
}

// ============================================
// Remote Environment Loading Commands
// ============================================

#[tauri::command]
async fn check_ccem_installed() -> bool {
    tauri::async_runtime::spawn_blocking(terminal::is_ccem_installed).await.unwrap_or(false)
}

#[tauri::command]
async fn check_claude_installed() -> bool {
    tauri::async_runtime::spawn_blocking(terminal::is_claude_installed).await.unwrap_or(false)
}

#[tauri::command]
async fn get_claude_runtime_status(refresh: Option<bool>) -> Result<claude_runtime::ClaudeRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || claude_runtime::shared().status(refresh.unwrap_or(false)))
        .await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn set_claude_runtime_source(source: claude_runtime::ClaudeRuntimeSource) -> Result<claude_runtime::ClaudeRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || claude_runtime::shared().set_preference(source))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn set_claude_runtime_registry(registry_url: String) -> Result<claude_runtime::ClaudeRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || claude_runtime::shared().set_registry(&registry_url))
        .await
        .map_err(|e| format!("Claude runtime registry task failed: {e}"))?
}

#[tauri::command]
async fn install_claude_runtime() -> Result<claude_runtime::ClaudeRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let manager = claude_runtime::shared();
        let prepared = manager.prepare_install()?;
        let status = manager.status(false);
        tauri::async_runtime::spawn_blocking(move || { let _ = prepared.run(); });
        Ok(status)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn cancel_claude_runtime_install() -> Result<claude_runtime::ClaudeRuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(|| claude_runtime::shared().cancel_install())
        .await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn check_codex_installed() -> bool {
    tauri::async_runtime::spawn_blocking(terminal::is_codex_installed).await.unwrap_or(false)
}

#[tauri::command]
async fn check_opencode_installed() -> bool {
    tauri::async_runtime::spawn_blocking(terminal::is_opencode_installed).await.unwrap_or(false)
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AgyRuntimeStatus {
    installed: bool,
    resolved_path: Option<String>,
    custom_path: Option<String>,
    default_home_dir: String,
}

fn build_agy_runtime_status(custom_path: Option<String>) -> AgyRuntimeStatus {
    let custom_path = custom_path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let resolved_path = terminal::resolve_agy_path_with_custom(custom_path.as_deref());
    AgyRuntimeStatus {
        installed: resolved_path.is_some(),
        resolved_path,
        custom_path,
        default_home_dir: terminal::default_agy_home_dir(),
    }
}

fn validate_agy_custom_path(path: Option<String>) -> Result<Option<String>, String> {
    let Some(trimmed) = path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    else {
        return Ok(None);
    };
    let candidate = std::path::Path::new(&trimmed);
    if !candidate.exists() {
        return Err(format!("Antigravity binary path does not exist: {trimmed}"));
    }
    if !candidate.is_file() {
        return Err(format!("Antigravity binary path is not a file: {trimmed}"));
    }
    Ok(Some(trimmed))
}

#[tauri::command]
async fn check_agy_installed() -> bool {
    tauri::async_runtime::spawn_blocking(terminal::is_agy_installed).await.unwrap_or(false)
}

#[tauri::command]
fn get_agy_runtime_status() -> AgyRuntimeStatus {
    let custom_path = config::read_settings()
        .ok()
        .and_then(|settings| settings.agy_path);
    build_agy_runtime_status(custom_path)
}

#[tauri::command]
fn set_agy_custom_path(path: Option<String>) -> Result<AgyRuntimeStatus, String> {
    let validated = validate_agy_custom_path(path)?;
    let updated = config::update_settings(|settings| {
        settings.agy_path = validated.clone();
    })?;
    agy_models::invalidate_cache();
    Ok(build_agy_runtime_status(updated.agy_path))
}

#[tauri::command]
async fn list_agy_models(
    force_refresh: Option<bool>,
) -> Result<agy_models::AgyModelCatalogResponse, String> {
    let refresh = force_refresh.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || agy_models::list_agy_models(refresh))
        .await
        .map_err(|error| format!("Antigravity model discovery task failed: {error}"))?
}

#[tauri::command]
async fn check_tmux_installed() -> bool {
    tauri::async_runtime::spawn_blocking(|| {
        terminal::tmux_supported_on_current_platform()
            && tmux::TmuxManager::check_tmux_installed().is_ok()
    }).await.unwrap_or(false)
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformCapabilities {
    os: &'static str,
    is_windows: bool,
    is_macos: bool,
    is_linux: bool,
    tmux_supported: bool,
    tmux_installed: bool,
    interactive_tmux_supported: bool,
    external_terminal_launch_supported: bool,
    native_runtime_supported: bool,
    headless_runtime_supported: bool,
    tmux_install_command: Option<&'static str>,
}

fn current_os_label() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "unknown"
    }
}

fn tmux_install_command_for_current_platform() -> Option<&'static str> {
    if cfg!(target_os = "macos") {
        Some("brew install tmux")
    } else if cfg!(target_os = "linux") {
        Some("sudo apt install tmux")
    } else {
        None
    }
}

#[tauri::command]
fn get_platform_capabilities() -> PlatformCapabilities {
    let tmux_supported = terminal::tmux_supported_on_current_platform();
    let tmux_installed = if tmux_supported {
        tmux::TmuxManager::check_tmux_installed().is_ok()
    } else {
        false
    };

    PlatformCapabilities {
        os: current_os_label(),
        is_windows: cfg!(target_os = "windows"),
        is_macos: cfg!(target_os = "macos"),
        is_linux: cfg!(target_os = "linux"),
        tmux_supported,
        tmux_installed,
        interactive_tmux_supported: tmux_supported && tmux_installed,
        external_terminal_launch_supported: terminal::external_terminal_launch_supported(),
        native_runtime_supported: true,
        headless_runtime_supported: true,
        tmux_install_command: tmux_install_command_for_current_platform(),
    }
}

#[derive(Debug, serde::Deserialize)]
struct RemoteResponse {
    encrypted: String,
}

#[derive(Debug, serde::Deserialize)]
struct RemoteEnvConfig {
    #[serde(rename = "ANTHROPIC_BASE_URL")]
    base_url: Option<String>,
    #[serde(rename = "ANTHROPIC_AUTH_TOKEN")]
    auth_token: Option<String>,
    #[serde(rename = "ANTHROPIC_API_KEY")]
    api_key: Option<String>,
    #[serde(rename = "ANTHROPIC_DEFAULT_OPUS_MODEL")]
    default_opus_model: Option<String>,
    #[serde(rename = "ANTHROPIC_DEFAULT_SONNET_MODEL")]
    default_sonnet_model: Option<String>,
    #[serde(rename = "ANTHROPIC_DEFAULT_HAIKU_MODEL")]
    default_haiku_model: Option<String>,
    #[serde(rename = "ANTHROPIC_MODEL")]
    model: Option<String>,
    #[serde(rename = "ANTHROPIC_SMALL_FAST_MODEL")]
    small_fast_model: Option<String>,
    #[serde(rename = "CLAUDE_CODE_SUBAGENT_MODEL")]
    subagent_model: Option<String>,
    #[serde(rename = "CCEM_LIMIT_WRITE_TOOLS", default)]
    limit_write_tools: bool,
}

#[derive(Debug, serde::Deserialize)]
struct RemoteEnvironments {
    environments: HashMap<String, RemoteEnvConfig>,
}

/// Build the argv vector for invoking `ccem load` (Path A).
///
/// Credentials are deliberately NOT placed in argv: process listings, crash
/// dumps, and diagnostic collectors can capture argv. Instead the CLI reads
/// credentials from stdin via `--credentials-stdin`; see
/// [`build_remote_load_stdin_payload`].
fn build_remote_load_args(url: &str) -> Vec<String> {
    vec![
        "load".into(),
        url.to_string(),
        "--credentials-stdin".into(),
        "--json".into(),
    ]
}

/// Build the JSON payload piped to the CLI's stdin for `--credentials-stdin`.
///
/// Kept separate from [`build_remote_load_args`] so unit tests can assert that
/// no secret/key value ever lands in the argv vector. `key` is omitted when
/// empty — the CLI then falls back to `secret` for authentication (legacy
/// compat).
fn build_remote_load_stdin_payload(key: &str, secret: &str) -> String {
    let mut obj = serde_json::json!({ "secret": secret });
    if !key.is_empty() {
        obj["key"] = serde_json::Value::String(key.to_string());
    }
    obj.to_string()
}

#[tauri::command]
fn load_from_remote(url: String, key: String, secret: String) -> Result<LoadResult, String> {
    // Path A: try CLI if installed. Credentials are piped via stdin, never argv.
    if let Some(ccem_path) = terminal::resolve_ccem_path() {
        let args = build_remote_load_args(&url);
        let stdin_payload = build_remote_load_stdin_payload(&key, &secret);

        let spawn_result = Command::new(&ccem_path)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();

        if let Ok(mut child) = spawn_result {
            if let Some(stdin) = child.stdin.as_mut() {
                use std::io::Write;
                let _ = stdin.write_all(stdin_payload.as_bytes());
            }
            // Drop stdin handle to signal EOF so the CLI proceeds to read.
            child.stdin.take();

            let output = child.wait_with_output();

            if let Ok(out) = output {
                if out.status.success() {
                    // CLI succeeded — parse JSON output to get imported environments
                    let stdout = String::from_utf8_lossy(&out.stdout);

                    // 查找 JSON 输出（跳过前面的日志行）
                    if let Some(json_line) =
                        stdout.lines().find(|line| line.trim().starts_with('{'))
                    {
                        if let Ok(result) = serde_json::from_str::<LoadResult>(json_line) {
                            return Ok(result);
                        }
                    }

                    // 如果无法解析 JSON，返回错误
                    return Err("Failed to parse CLI output".to_string());
                }
                // CLI failed — fall through to native path
            }
            // wait_with_output failed — fall through to native path (no credential values logged)
        }
    }

    // Path B: native Rust implementation
    // Use key for auth header; fall back to secret for backward compatibility
    let header_val = if key.is_empty() { &secret } else { &key };
    let client = reqwest::blocking::Client::new();
    let response = client
        .get(&url)
        .header("X-CCEM-Key", header_val)
        .send()
        .map_err(|e| format!("Network error: {}", e))?;

    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: invalid credentials".to_string());
    }
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("Rate limited: please try again later".to_string());
    }
    if !status.is_success() {
        return Err(format!("Server returned HTTP {}", status.as_u16()));
    }

    let remote_resp: RemoteResponse = response
        .json()
        .map_err(|e| format!("Invalid server response: {}", e))?;

    let decrypted = crypto::decrypt_remote(&remote_resp.encrypted, &secret)?;

    let remote_envs: RemoteEnvironments =
        serde_json::from_str(&decrypted).map_err(|e| format!("Invalid environment data: {}", e))?;

    let mut cfg = config::read_config()?;
    let mut loaded: Vec<LoadedEnv> = Vec::new();

    for (orig_name, env) in remote_envs.environments {
        // Generate unique name if duplicate
        let mut final_name = orig_name.clone();
        if cfg.registries.contains_key(&final_name) {
            final_name = format!("{}-remote", orig_name);
            let mut counter = 2;
            while cfg.registries.contains_key(&final_name) {
                final_name = format!("{}-remote-{}", orig_name, counter);
                counter += 1;
            }
        }

        let renamed = final_name != orig_name;

        let has_tier_defaults = env.default_opus_model.is_some()
            || env.default_sonnet_model.is_some()
            || env.default_haiku_model.is_some();
        let default_opus_model = env.default_opus_model.or_else(|| {
            if has_tier_defaults {
                None
            } else {
                env.model.clone()
            }
        });
        let default_sonnet_model = env
            .default_sonnet_model
            .or_else(|| default_opus_model.clone())
            .or_else(|| {
                if has_tier_defaults {
                    None
                } else {
                    env.model.clone()
                }
            });
        let default_haiku_model = env.default_haiku_model.or(env.small_fast_model);
        let runtime_model = Some(if has_tier_defaults {
            env.model.unwrap_or_else(|| "opus".to_string())
        } else {
            "opus".to_string()
        });

        let mut env_config = create_env_with_encrypted_key(
            env.base_url,
            env.auth_token.or(env.api_key),
            default_opus_model,
            default_sonnet_model,
            default_haiku_model,
            runtime_model,
            env.subagent_model,
        )?;
        env_config.limit_write_tools = env.limit_write_tools;

        cfg.registries.insert(final_name.clone(), env_config);
        loaded.push(LoadedEnv {
            name: final_name,
            original_name: orig_name,
            renamed,
        });
    }

    config::write_config(&cfg)?;

    Ok(LoadResult {
        count: loaded.len(),
        environments: loaded,
    })
}

#[tauri::command]
fn get_default_working_dir() -> Result<Option<String>, String> {
    let cfg = config::read_app_config()?;
    Ok(cfg.default_working_dir)
}

#[tauri::command]
fn set_default_working_dir(path: Option<String>) -> Result<(), String> {
    let mut cfg = config::read_app_config()?;
    cfg.default_working_dir = path;
    config::write_app_config(&cfg)
}

// ============================================
// Settings Commands
// ============================================

#[tauri::command]
async fn get_settings(app: tauri::AppHandle) -> Result<DesktopSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut settings = config::read_settings()?;
        // Merge defaultMode from config.json (source of truth for permission mode)
        let cfg = config::read_config()?;
        settings.default_mode = cfg.default_mode;
        // Reflect actual system autostart state
        {
            use tauri_plugin_autostart::ManagerExt;
            let autostart = app.autolaunch();
            if let Ok(enabled) = autostart.is_enabled() {
                settings.auto_start = enabled;
            }
        }
        Ok(settings)
    })
    .await
    .map_err(|error| format!("Failed to load desktop settings: {error}"))?
}

fn set_desktop_pet_enabled(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return pet_native::set_enabled(app, enabled);
    #[cfg(not(target_os = "macos"))]
    pet_window::sync_pet_window_visibility(app, enabled)
}

fn merge_settings_page_update(
    mut current: DesktopSettings,
    update: DesktopSettings,
) -> DesktopSettings {
    current.theme = update.theme;
    // Language has a dedicated, serialized command. Generic settings saves must
    // never carry an unconfirmed locale change into the backend.
    current.auto_start = update.auto_start;
    current.start_minimized = update.start_minimized;
    current.close_to_tray = update.close_to_tray;
    current.desktop_pet_enabled = update.desktop_pet_enabled;
    current.default_mode = update.default_mode;
    current.performance_mode = update.performance_mode;
    current.desktop_notifications_enabled = update.desktop_notifications_enabled;
    current.notify_on_task_completed = update.notify_on_task_completed;
    current.notify_on_task_failed = update.notify_on_task_failed;
    current.notify_on_action_required = update.notify_on_action_required;
    current.ai_enhanced = update.ai_enhanced;
    current.ai_env_name = update.ai_env_name;
    // Only overwrite enablement when the payload explicitly includes it.
    // Settings page saves omit this field; environment page writes include it.
    if update.enabled_environments.is_some() {
        current.enabled_environments = update.enabled_environments;
    }
    current
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: DesktopSettings) -> Result<(), String> {
    let mut errors: Vec<String> = Vec::new();

    // Save defaultMode to config.json (shared with CLI)
    match config::read_config() {
        Ok(mut cfg) => {
            cfg.default_mode = settings.default_mode.clone();
            if let Err(e) = config::write_config(&cfg) {
                errors.push(format!("config.json: {}", e));
            }
        }
        Err(e) => errors.push(format!("read config: {}", e)),
    }

    // A named development instance must not rewrite the machine-level launch
    // agent while an installed release or another worktree is running.
    if dev_instance::automatic_background_services_enabled() {
        use tauri_plugin_autostart::ManagerExt;
        let autostart = app.autolaunch();
        let result = if settings.auto_start {
            autostart.enable()
        } else {
            autostart.disable()
        };
        if let Err(e) = result {
            errors.push(format!("autostart: {}", e));
        }
    }

    // Save desktop-specific settings to settings.json.
    // Merge fields that are not part of the Settings page payload to avoid resetting
    // proxy-debug config when users change unrelated options.
    let merged_settings = config::update_settings(move |current| {
        *current = merge_settings_page_update(current.clone(), settings);
    })?;
    if let Err(e) =
        set_desktop_pet_enabled(&app, merged_settings.desktop_pet_enabled)
    {
        errors.push(format!("desktop pet: {}", e));
    }
    if let Some(notification_prefs_state) = app.try_state::<notifications::NotificationPrefsState>()
    {
        notification_prefs_state.replace_preferences_from_settings(&merged_settings);
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(main_window) = app.get_webview_window("main") {
            if let Err(error) = sync_macos_window_appearance(&main_window, &merged_settings) {
                errors.push(format!("window appearance: {}", error));
            }
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("Partial save failures: {}", errors.join("; ")))
    }
}

#[tauri::command]
fn save_language(app: tauri::AppHandle, language: String) -> Result<(), String> {
    let language = match language.as_str() {
        "zh" => "zh",
        "en" => "en",
        _ => return Err("language must be either zh or en".to_string()),
    };
    let settings = config::update_settings(|settings| {
        settings.language = Some(language.to_string());
    })?;

    if let Some(notification_prefs_state) = app.try_state::<notifications::NotificationPrefsState>()
    {
        notification_prefs_state.replace_language_from_settings(&settings);
    }
    Ok(())
}

fn apply_enabled_environments_update(settings: &mut DesktopSettings, names: Option<Vec<String>>) {
    settings.enabled_environments = names;
}

#[tauri::command]
fn save_enabled_environments(names: Option<Vec<String>>) -> Result<(), String> {
    config::update_settings(|settings| {
        apply_enabled_environments_update(settings, names);
    })?;
    Ok(())
}

#[cfg(test)]
mod desktop_settings_command_tests {
    use super::{apply_enabled_environments_update, merge_settings_page_update, DesktopSettings};

    #[test]
    fn generic_settings_save_preserves_backend_owned_language() {
        let current = DesktopSettings {
            language: Some("en".to_string()),
            ..DesktopSettings::default()
        };
        let update = DesktopSettings {
            language: Some("zh".to_string()),
            theme: "dark".to_string(),
            ..DesktopSettings::default()
        };

        let merged = merge_settings_page_update(current, update);

        assert_eq!(merged.language.as_deref(), Some("en"));
        assert_eq!(merged.theme, "dark");
    }

    #[test]
    fn enabled_environment_update_preserves_unrelated_settings() {
        let mut settings = DesktopSettings {
            theme: "dark".to_string(),
            language: Some("en".to_string()),
            close_to_tray: false,
            enabled_environments: Some(vec!["old".to_string()]),
            ..DesktopSettings::default()
        };

        apply_enabled_environments_update(
            &mut settings,
            Some(vec!["official".to_string(), "staging".to_string()]),
        );

        assert_eq!(settings.theme, "dark");
        assert_eq!(settings.language.as_deref(), Some("en"));
        assert!(!settings.close_to_tray);
        assert_eq!(
            settings.enabled_environments,
            Some(vec!["official".to_string(), "staging".to_string()])
        );
    }
}

#[tauri::command]
fn send_test_notification(app: tauri::AppHandle) -> Result<(), String> {
    notifications::send_test_notification(&app)
}

#[tauri::command]
fn get_telegram_settings() -> Result<TelegramSettings, String> {
    telegram::read_telegram_settings()
}

#[tauri::command]
fn get_weixin_settings() -> Result<WeixinSettings, String> {
    weixin::read_weixin_settings()
}

#[tauri::command]
fn get_wecom_settings() -> Result<WecomSettings, String> {
    wecom::read_wecom_settings()
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WecomTaskBindingDefault {
    bot_id: String,
    target_type: WecomTaskBindingTargetType,
    peer_id: String,
    auto_send_card: bool,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WecomTaskBindingTargetOption {
    target_type: WecomTaskBindingTargetType,
    peer_id: String,
    label: String,
    is_default: bool,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WecomTaskBindingOption {
    bot_id: String,
    name: String,
    auto_send_card: bool,
    targets: Vec<WecomTaskBindingTargetOption>,
}

#[tauri::command]
fn get_wecom_task_binding_defaults() -> Result<Vec<WecomTaskBindingDefault>, String> {
    let settings = wecom::read_wecom_settings()?;
    Ok(settings
        .bots
        .into_iter()
        .filter_map(|bot| {
            let peer_id = bot.task_binding_default_peer_id?.trim().to_string();
            if !bot.enabled || bot.bot_id.trim().is_empty() || peer_id.is_empty() {
                return None;
            }
            Some(WecomTaskBindingDefault {
                bot_id: bot.bot_id,
                target_type: bot
                    .task_binding_default_target_type
                    .unwrap_or(WecomTaskBindingTargetType::User),
                peer_id,
                auto_send_card: bot.task_binding_auto_send_card,
            })
        })
        .collect())
}

#[tauri::command]
fn get_wecom_task_binding_options() -> Result<Vec<WecomTaskBindingOption>, String> {
    let settings = wecom::read_wecom_settings()?;
    Ok(settings
        .bots
        .into_iter()
        .filter(|bot| bot.enabled && !bot.bot_id.trim().is_empty())
        .map(|bot| {
            let default_target_type = bot
                .task_binding_default_target_type
                .clone()
                .unwrap_or(WecomTaskBindingTargetType::User);
            let mut targets = Vec::<WecomTaskBindingTargetOption>::new();
            if let Some(peer_id) = bot
                .task_binding_default_peer_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                push_wecom_task_target(
                    &mut targets,
                    default_target_type.clone(),
                    peer_id,
                    "Default",
                    true,
                );
            }
            for user_id in &bot.admin_user_ids {
                push_wecom_task_target(
                    &mut targets,
                    WecomTaskBindingTargetType::User,
                    user_id,
                    "Admin",
                    false,
                );
            }
            for user_id in &bot.allowed_user_ids {
                push_wecom_task_target(
                    &mut targets,
                    WecomTaskBindingTargetType::User,
                    user_id,
                    "User",
                    false,
                );
            }
            for group_id in &bot.allowed_group_chat_ids {
                push_wecom_task_target(
                    &mut targets,
                    WecomTaskBindingTargetType::Group,
                    group_id,
                    "Group",
                    false,
                );
            }
            WecomTaskBindingOption {
                bot_id: bot.bot_id,
                name: if bot.name.trim().is_empty() {
                    bot.id
                } else {
                    bot.name
                },
                auto_send_card: bot.task_binding_auto_send_card,
                targets,
            }
        })
        .collect())
}

fn push_wecom_task_target(
    targets: &mut Vec<WecomTaskBindingTargetOption>,
    target_type: WecomTaskBindingTargetType,
    peer_id: &str,
    kind: &str,
    is_default: bool,
) {
    let peer_id = peer_id.trim();
    if peer_id.is_empty()
        || targets
            .iter()
            .any(|target| target.target_type == target_type && target.peer_id == peer_id)
    {
        return;
    }
    let scope = match &target_type {
        WecomTaskBindingTargetType::User => "user",
        WecomTaskBindingTargetType::Group => "group",
    };
    targets.push(WecomTaskBindingTargetOption {
        target_type,
        peer_id: peer_id.to_string(),
        label: format!("{kind} {scope} · {}", compact_wecom_peer_id(peer_id)),
        is_default,
    });
}

fn compact_wecom_peer_id(peer_id: &str) -> String {
    if peer_id.chars().count() <= 18 {
        return peer_id.to_string();
    }
    let start = peer_id.chars().take(8).collect::<String>();
    let end = peer_id
        .chars()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<String>();
    format!("{start}...{end}")
}

#[tauri::command]
async fn save_telegram_settings(
    telegram_state: State<'_, Arc<TelegramBridgeManager>>,
    settings: TelegramSettings,
) -> Result<(), String> {
    let manager = telegram_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let was_running = manager.status().running;
        let previous_settings = telegram::read_telegram_settings().ok();
        telegram::write_telegram_settings(&settings)?;
        manager.sync_settings(&settings);
        if was_running {
            telegram::reconcile_registered_commands(previous_settings.as_ref(), &settings)?;
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("Failed to join save_telegram_settings task: {}", error))?
}

#[tauri::command]
async fn save_weixin_settings(
    weixin_state: State<'_, Arc<WeixinBridgeManager>>,
    settings: WeixinSettings,
) -> Result<(), String> {
    let manager = weixin_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        weixin::write_weixin_settings(&settings)?;
        manager.sync_settings(&settings);
        Ok(())
    })
    .await
    .map_err(|error| format!("Failed to join save_weixin_settings task: {}", error))?
}

#[tauri::command]
async fn save_wecom_settings(
    wecom_state: State<'_, Arc<WecomBridgeManager>>,
    settings: WecomSettings,
) -> Result<(), String> {
    let manager = wecom_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        wecom::write_wecom_settings(&settings)?;
        manager.sync_settings(&settings);
        Ok(())
    })
    .await
    .map_err(|error| format!("Failed to join save_wecom_settings task: {}", error))?
}

#[tauri::command]
fn get_telegram_bridge_status(
    telegram_state: State<'_, Arc<TelegramBridgeManager>>,
) -> TelegramBridgeStatus {
    telegram_state.status()
}

#[tauri::command]
fn get_weixin_bridge_status(
    weixin_state: State<'_, Arc<WeixinBridgeManager>>,
) -> WeixinBridgeStatus {
    weixin_state.status()
}

#[tauri::command]
fn get_wecom_bridge_status(wecom_state: State<'_, Arc<WecomBridgeManager>>) -> WecomBridgeStatus {
    wecom_state.status()
}

#[tauri::command]
async fn start_telegram_bridge(
    app: tauri::AppHandle,
    telegram_state: State<'_, Arc<TelegramBridgeManager>>,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
    interactive_state: State<'_, Arc<InteractiveRuntimeManager>>,
) -> Result<TelegramBridgeStatus, String> {
    let manager = telegram_state.inner().clone();
    let runtime_manager = runtime_state.inner().clone();
    let interactive_manager = interactive_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.start(app, runtime_manager, interactive_manager)
    })
    .await
    .map_err(|error| format!("Failed to join start_telegram_bridge task: {}", error))?
}

#[tauri::command]
async fn start_wecom_bridge(
    app: tauri::AppHandle,
    wecom_state: State<'_, Arc<WecomBridgeManager>>,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
) -> Result<WecomBridgeStatus, String> {
    let manager = wecom_state.inner().clone();
    let runtime_manager = runtime_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.start(app, runtime_manager))
        .await
        .map_err(|error| format!("Failed to join start_wecom_bridge task: {}", error))?
}

#[tauri::command]
async fn start_weixin_bridge(
    app: tauri::AppHandle,
    weixin_state: State<'_, Arc<WeixinBridgeManager>>,
    runtime_state: State<'_, Arc<HeadlessRuntimeManager>>,
) -> Result<WeixinBridgeStatus, String> {
    let manager = weixin_state.inner().clone();
    let runtime_manager = runtime_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.start(app, runtime_manager))
        .await
        .map_err(|error| format!("Failed to join start_weixin_bridge task: {}", error))?
}

#[tauri::command]
async fn stop_wecom_bridge(
    wecom_state: State<'_, Arc<WecomBridgeManager>>,
) -> Result<WecomBridgeStatus, String> {
    let manager = wecom_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.stop())
        .await
        .map_err(|error| format!("Failed to join stop_wecom_bridge task: {}", error))
}

#[tauri::command]
async fn stop_telegram_bridge(
    telegram_state: State<'_, Arc<TelegramBridgeManager>>,
) -> Result<TelegramBridgeStatus, String> {
    let manager = telegram_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.stop())
        .await
        .map_err(|error| format!("Failed to join stop_telegram_bridge task: {}", error))
}

#[tauri::command]
async fn stop_weixin_bridge(
    weixin_state: State<'_, Arc<WeixinBridgeManager>>,
) -> Result<WeixinBridgeStatus, String> {
    let manager = weixin_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.stop())
        .await
        .map_err(|error| format!("Failed to join stop_weixin_bridge task: {}", error))
}

#[tauri::command]
async fn start_weixin_login(
    weixin_state: State<'_, Arc<WeixinBridgeManager>>,
) -> Result<WeixinLoginSession, String> {
    let manager = weixin_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.start_login())
        .await
        .map_err(|error| format!("Failed to join start_weixin_login task: {}", error))?
}

#[tauri::command]
async fn poll_weixin_login(
    weixin_state: State<'_, Arc<WeixinBridgeManager>>,
    session_key: String,
) -> Result<WeixinLoginSession, String> {
    let manager = weixin_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.poll_login(&session_key))
        .await
        .map_err(|error| format!("Failed to join poll_weixin_login task: {}", error))?
}

#[tauri::command]
fn get_telegram_forum_topics(
    telegram_state: State<'_, Arc<TelegramBridgeManager>>,
) -> Result<Vec<TelegramForumTopic>, String> {
    telegram::get_known_forum_topics(telegram_state.inner())
}

#[tauri::command]
async fn bind_telegram_topic(
    telegram_state: State<'_, Arc<TelegramBridgeManager>>,
    project_dir: String,
    env_name: Option<String>,
    perm_mode: Option<String>,
    thread_id: Option<i64>,
    create_new_topic: bool,
) -> Result<TelegramTopicBinding, String> {
    let manager = telegram_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        telegram::bind_topic_from_desktop(
            &manager,
            project_dir,
            env_name,
            perm_mode,
            thread_id,
            create_new_topic,
        )
    })
    .await
    .map_err(|error| format!("Failed to join bind_telegram_topic task: {}", error))?
}

#[tauri::command]
fn get_proxy_debug_state(state: State<Arc<ProxyDebugManager>>) -> ProxyDebugState {
    state.get_state()
}

#[tauri::command]
fn get_router_settings(
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
) -> Result<RouterConfig, String> {
    let _mutation_guard = environment_mutations.lock()?;
    Ok(config::read_config()?.router)
}

#[tauri::command]
fn update_router_settings(
    proxy_state: State<'_, Arc<ProxyDebugManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    settings: RouterConfig,
) -> Result<RouterStatus, String> {
    let _mutation_guard = environment_mutations.lock()?;
    validate_router_config(&settings).map_err(|error| error.to_string())?;
    proxy_state.validate_router_config_change(&settings)?;
    config::update_ccem_config(|config| {
        config::validate_router_config_environment_targets(&settings, &config.registries)?;
        config.router = settings.clone();
        Ok(())
    })?;
    tauri::async_runtime::block_on(proxy_state.apply_router_config(settings))
}

#[tauri::command]
fn router_status(state: State<'_, Arc<RouterManager>>) -> RouterStatus {
    state.status()
}

#[tauri::command]
fn get_session_router(
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
) -> Result<SessionRouterState, RouterServiceError> {
    let _mutation_guard = environment_mutations
        .lock()
        .map_err(|error| RouterServiceError::new("ROUTER_STATE_UNAVAILABLE", error))?;
    native_state.get_session_router(&runtime_id)
}

#[tauri::command]
async fn update_session_router(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    request: UpdateSessionRouterRequest,
) -> Result<SessionRouterState, RouterServiceError> {
    let native_state = native_state.inner().clone();
    let environment_mutations = environment_mutations.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation_guard = environment_mutations
            .lock()
            .map_err(|error| RouterServiceError::new("ROUTER_STATE_UNAVAILABLE", error))?;
        native_state.update_session_router(&app, request, "ipc")
    })
    .await
    .map_err(|error| {
        RouterServiceError::new(
            "ROUTER_STATE_UNAVAILABLE",
            format!("Native router settings task failed: {error}"),
        )
    })?
}

#[tauri::command]
fn restart_native_session_direct(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    environment_mutations: State<'_, Arc<config::EnvironmentMutationCoordinator>>,
    runtime_id: String,
) -> Result<SessionRouterState, RouterServiceError> {
    let _mutation_guard = environment_mutations
        .lock()
        .map_err(|error| RouterServiceError::new("ROUTER_STATE_UNAVAILABLE", error))?;
    native_state.restart_session_direct(&app, &runtime_id)
}

#[tauri::command]
async fn set_proxy_debug_enabled(
    state: State<'_, Arc<ProxyDebugManager>>,
    enabled: bool,
) -> Result<ProxyDebugState, String> {
    state.set_enabled(enabled).await
}

#[tauri::command]
async fn update_proxy_debug_config(
    state: State<'_, Arc<ProxyDebugManager>>,
    codex_upstream_base_url: String,
    record_mode: Option<String>,
) -> Result<ProxyDebugState, String> {
    state
        .update_config(codex_upstream_base_url, record_mode)
        .await
}

#[tauri::command]
fn list_proxy_traffic(
    state: State<Arc<ProxyDebugManager>>,
    limit: u32,
    cursor: Option<String>,
) -> Result<ProxyTrafficPage, String> {
    state.list_traffic(limit, cursor)
}

#[tauri::command]
fn get_proxy_traffic_detail(
    state: State<Arc<ProxyDebugManager>>,
    id: String,
) -> Result<ProxyTrafficDetail, String> {
    state.get_traffic_detail(id)
}

#[tauri::command]
fn clear_proxy_traffic(state: State<Arc<ProxyDebugManager>>) -> Result<(), String> {
    state.clear_traffic()
}

#[derive(Debug, serde::Serialize)]
struct WorkspaceGitChangedFile {
    path: String,
    status: String,
    additions: Option<u64>,
    deletions: Option<u64>,
}

#[derive(Debug, serde::Serialize)]
struct WorkspaceGitSnapshot {
    is_repo: bool,
    root: Option<String>,
    branch: Option<String>,
    sha: Option<String>,
    upstream: Option<String>,
    dirty_count: u64,
    files: Vec<WorkspaceGitChangedFile>,
    error: Option<String>,
}

fn run_git_command(working_dir: &str, args: &[&str]) -> Result<String, String> {
    run_git_command_raw(working_dir, args).map(|output| output.trim().to_string())
}

fn run_git_command_raw(working_dir: &str, args: &[&str]) -> Result<String, String> {
    let output = Command::new("git")
        .args(git_env::GIT_NO_FSMONITOR_ARGS)
        .arg("--literal-pathspecs")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .arg("-C")
        .arg(working_dir)
        .args(args)
        .output()
        .map_err(|error| format!("Failed to run git: {}", error))?;

    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).to_string());
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(if stderr.is_empty() {
        format!("git exited with status {}", output.status)
    } else {
        stderr
    })
}

fn parse_git_status(output: &str) -> Vec<(String, String)> {
    let mut records = output.split('\0');
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        let Some(status) = record.get(..2) else { continue; };
        let Some(path) = record.get(3..).filter(|path| !path.is_empty()) else { continue; };
        files.push((path.to_string(), status.trim().to_string()));
        // Porcelain -z puts the destination first, then the original path.
        if status.contains('R') || status.contains('C') { records.next(); }
    }
    files
}

fn merge_git_numstat(files: &mut HashMap<String, WorkspaceGitChangedFile>, output: &str) {
    let mut records = output.split('\0');
    while let Some(record) = records.next() {
        let mut parts = record.splitn(3, '\t');
        let additions = parts.next().and_then(|value| value.parse::<u64>().ok());
        let deletions = parts.next().and_then(|value| value.parse::<u64>().ok());
        let Some(mut path) = parts.next() else { continue; };
        if path.is_empty() {
            records.next(); // old rename path
            let Some(destination) = records.next() else { continue; };
            path = destination;
        }
        // Status is authoritative. Numstat must not invent another file.
        if let Some(entry) = files.get_mut(path) {
            entry.additions = additions.map(|value| entry.additions.unwrap_or(0) + value);
            entry.deletions = deletions.map(|value| entry.deletions.unwrap_or(0) + value);
        }
    }
}

pub(crate) fn build_workspace_git_snapshot(
    working_dir: &str,
) -> Result<WorkspaceGitSnapshot, String> {
    let root = match run_git_command(working_dir, &["rev-parse", "--show-toplevel"]) {
        Ok(value) if !value.is_empty() => value,
        Ok(_) => {
            return Ok(WorkspaceGitSnapshot {
                is_repo: false,
                root: None,
                branch: None,
                sha: None,
                upstream: None,
                dirty_count: 0,
                files: Vec::new(),
                error: Some("Not a git repository".to_string()),
            });
        }
        Err(error) => {
            return Ok(WorkspaceGitSnapshot {
                is_repo: false,
                root: None,
                branch: None,
                sha: None,
                upstream: None,
                dirty_count: 0,
                files: Vec::new(),
                error: Some(error),
            });
        }
    };

    let branch = run_git_command(working_dir, &["branch", "--show-current"])
        .ok()
        .filter(|value| !value.is_empty())
        .or_else(|| run_git_command(working_dir, &["rev-parse", "--short", "HEAD"]).ok());
    let sha = run_git_command(working_dir, &["rev-parse", "--short", "HEAD"]).ok();
    let upstream = run_git_command(
        working_dir,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .ok();

    let working = std::path::Path::new(working_dir).canonicalize().map_err(|error| error.to_string())?;
    let root_path = std::path::Path::new(&root).canonicalize().map_err(|error| error.to_string())?;
    let prefix = working.strip_prefix(&root_path).map_err(|error| error.to_string())?;
    let mut files = HashMap::new();
    let status_output = run_git_command_raw(working_dir, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."])?;
    for (repo_path, status) in parse_git_status(&status_output) {
        let Ok(relative) = std::path::Path::new(&repo_path).strip_prefix(prefix) else { continue; };
        let path = relative.to_string_lossy().to_string();
        files.insert(path.clone(), WorkspaceGitChangedFile { path, status, additions: None, deletions: None });
    }
    for args in [
        vec!["diff", "--numstat", "-z", "--relative", "--no-ext-diff", "--no-textconv", "--", "."],
        vec!["diff", "--cached", "--numstat", "-z", "--relative", "--no-ext-diff", "--no-textconv", "--", "."],
    ] {
        let output = run_git_command_raw(working_dir, &args)?;
        merge_git_numstat(&mut files, &output);
    }

    let mut file_list = files.into_values().collect::<Vec<_>>();
    file_list.sort_by(|left, right| left.path.cmp(&right.path));
    let dirty_count = file_list.len() as u64;

    Ok(WorkspaceGitSnapshot {
        is_repo: true,
        root: Some(root),
        branch,
        sha,
        upstream,
        dirty_count,
        files: file_list,
        error: None,
    })
}

#[tauri::command]
async fn get_workspace_git_snapshot(working_dir: String) -> Result<WorkspaceGitSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || build_workspace_git_snapshot(&working_dir))
        .await
        .map_err(|error| format!("Workspace git snapshot task failed: {}", error))?
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum WorkspaceDiffLineKind {
    Context,
    Addition,
    Deletion,
    Hunk,
    Meta,
}

#[derive(Debug, serde::Serialize)]
struct WorkspaceDiffLine {
    kind: WorkspaceDiffLineKind,
    text: String,
    old_line: Option<u64>,
    new_line: Option<u64>,
}

#[derive(Debug, serde::Serialize)]
struct WorkspaceFileDiff {
    path: String,
    is_repo: bool,
    is_binary: bool,
    is_untracked: bool,
    additions: u64,
    deletions: u64,
    lines: Vec<WorkspaceDiffLine>,
    truncated: bool,
    error: Option<String>,
    /// Short SHA when the diff was resolved from the file's latest commit.
    commit: Option<String>,
}

const MAX_DIFF_LINES: usize = 2000;

fn parse_unified_diff(
    raw: &str,
    untracked: bool,
) -> (Vec<WorkspaceDiffLine>, u64, u64, bool, bool) {
    let mut lines = Vec::new();
    let mut additions = 0u64;
    let mut deletions = 0u64;
    let mut is_binary = false;
    let mut old_line: u64 = 0;
    let mut new_line: u64 = 0;
    let mut truncated = false;

    for raw_line in raw.lines() {
        if lines.len() >= MAX_DIFF_LINES {
            truncated = true;
            break;
        }

        if raw_line.starts_with("Binary files") || raw_line.starts_with("GIT binary patch") {
            is_binary = true;
            continue;
        }
        // Skip the file header noise; hunks carry the useful signal.
        if raw_line.starts_with("diff --git")
            || raw_line.starts_with("index ")
            || raw_line.starts_with("--- ")
            || raw_line.starts_with("+++ ")
            || raw_line.starts_with("new file mode")
            || raw_line.starts_with("deleted file mode")
            || raw_line.starts_with("similarity index")
            || raw_line.starts_with("rename from")
            || raw_line.starts_with("rename to")
            || raw_line.starts_with("old mode")
            || raw_line.starts_with("new mode")
        {
            continue;
        }

        if let Some(rest) = raw_line.strip_prefix("@@") {
            // Format: @@ -oldStart,oldCount +newStart,newCount @@ optional
            if let Some(end) = rest.find("@@") {
                let spec = &rest[..end];
                for token in spec.split_whitespace() {
                    if let Some(value) = token.strip_prefix('-') {
                        old_line = value
                            .split(',')
                            .next()
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                    } else if let Some(value) = token.strip_prefix('+') {
                        new_line = value
                            .split(',')
                            .next()
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                    }
                }
            }
            lines.push(WorkspaceDiffLine {
                kind: WorkspaceDiffLineKind::Hunk,
                text: raw_line.to_string(),
                old_line: None,
                new_line: None,
            });
            continue;
        }

        if let Some(text) = raw_line.strip_prefix('+') {
            additions += 1;
            lines.push(WorkspaceDiffLine {
                kind: WorkspaceDiffLineKind::Addition,
                text: text.to_string(),
                old_line: None,
                new_line: Some(new_line),
            });
            new_line += 1;
        } else if let Some(text) = raw_line.strip_prefix('-') {
            deletions += 1;
            lines.push(WorkspaceDiffLine {
                kind: WorkspaceDiffLineKind::Deletion,
                text: text.to_string(),
                old_line: Some(old_line),
                new_line: None,
            });
            old_line += 1;
        } else if let Some(text) = raw_line.strip_prefix(' ') {
            lines.push(WorkspaceDiffLine {
                kind: WorkspaceDiffLineKind::Context,
                text: text.to_string(),
                old_line: Some(old_line),
                new_line: Some(new_line),
            });
            old_line += 1;
            new_line += 1;
        } else if raw_line == "\\ No newline at end of file" {
            lines.push(WorkspaceDiffLine {
                kind: WorkspaceDiffLineKind::Meta,
                text: raw_line.to_string(),
                old_line: None,
                new_line: None,
            });
        }
    }

    // For an untracked file rendered via --no-index, every body line counts as an addition.
    if untracked {
        deletions = 0;
    }

    (lines, additions, deletions, is_binary, truncated)
}

fn workspace_relative_path_is_safe(file_path: &str) -> bool {
    let path = std::path::Path::new(file_path);
    !path.is_absolute()
        && path.components().all(|component| {
            !matches!(component, std::path::Component::ParentDir | std::path::Component::RootDir)
        })
}

#[tauri::command]
fn get_workspace_file_diff(
    working_dir: String,
    file_path: String,
    committed: Option<bool>,
) -> Result<WorkspaceFileDiff, String> {
    let not_repo = |error: Option<String>| WorkspaceFileDiff {
        path: file_path.clone(),
        is_repo: false,
        is_binary: false,
        is_untracked: false,
        additions: 0,
        deletions: 0,
        lines: Vec::new(),
        truncated: false,
        error,
        commit: None,
    };

    match run_git_command(&working_dir, &["rev-parse", "--is-inside-work-tree"]) {
        Ok(value) if value.trim() == "true" => {}
        Ok(_) => return Ok(not_repo(Some("Not a git repository".to_string()))),
        Err(error) => return Ok(not_repo(Some(error))),
    }

    let absolute_path = std::path::Path::new(&working_dir).join(&file_path);
    let absolute = absolute_path.to_string_lossy();

    // Session edits may already be committed. Resolve the latest commit that
    // touched the file instead of pretending the working tree is the only
    // evidence the review surface can show.
    if committed.unwrap_or(false) {
        if !workspace_relative_path_is_safe(&file_path) {
            return Err("File path escapes working dir".to_string());
        }
        let sha = run_git_command(&working_dir, &["log", "-1", "--format=%H", "--", &absolute])?;
        let sha = sha.trim();
        if sha.is_empty() {
            return Ok(WorkspaceFileDiff {
                path: file_path,
                is_repo: true,
                is_binary: false,
                is_untracked: false,
                additions: 0,
                deletions: 0,
                lines: Vec::new(),
                truncated: false,
                error: Some("No commit history for this file".to_string()),
                commit: None,
            });
        }
        let raw = run_git_command_raw(
            &working_dir,
            &["show", "--format=", "--no-color", "--no-ext-diff", "--no-textconv", sha, "--", &absolute],
        )?;
        let (lines, additions, deletions, is_binary, truncated) =
            parse_unified_diff(&raw, false);
        return Ok(WorkspaceFileDiff {
            path: file_path,
            is_repo: true,
            is_binary,
            is_untracked: false,
            additions,
            deletions,
            lines,
            truncated,
            error: None,
            commit: Some(sha.chars().take(7).collect()),
        });
    }

    // Canonicalize to enforce the boundary, but preserve the leaf symlink's
    // identity when asking Git for its changes.
    resolve_workspace_path(&working_dir, &file_path)?;
    let status = run_git_command_raw(
        &working_dir, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", &absolute],
    )?;
    let is_untracked = parse_git_status(&status).iter().any(|(_, status)| status == "??");
    let has_head = run_git_command(&working_dir, &["rev-parse", "--verify", "HEAD"]).is_ok();
    let raw = if is_untracked || !has_head {
        let output = Command::new("git")
            .args(git_env::GIT_NO_FSMONITOR_ARGS)
            .arg("--literal-pathspecs").arg("-C").arg(&working_dir)
            .args(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-index", "--", "/dev/null", &absolute])
            .output().map_err(|error| format!("Failed to run git: {}", error))?;
        if !output.status.success() && output.status.code() != Some(1) {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        String::from_utf8_lossy(&output.stdout).to_string()
    } else {
        run_git_command_raw(&working_dir, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD", "--", &absolute])?
    };

    let (lines, additions, deletions, is_binary, truncated) =
        parse_unified_diff(&raw, is_untracked);

    Ok(WorkspaceFileDiff {
        path: file_path,
        is_repo: true,
        is_binary,
        is_untracked,
        additions,
        deletions,
        lines,
        truncated,
        error: None,
        commit: None,
    })
}

#[derive(Debug, serde::Serialize)]
struct WorkspaceMediaPreview {
    path: String,
    kind: String,
    media_type: String,
    data_url: Option<String>,
    byte_size: u64,
    error: Option<String>,
}

/// Cap media preview payloads to avoid base64 inflation in the IPC bridge.
/// Files above this ceiling return `error` instead of `data_url`.
const WORKSPACE_MEDIA_MAX_BYTES: u64 = 25 * 1024 * 1024;

fn media_kind_for_extension(path: &str) -> Option<(&'static str, &'static str)> {
    let lower = path.to_ascii_lowercase();
    let ext = lower.rsplit('.').next()?;
    if ext.is_empty() || ext.contains('/') || ext.contains('\\') {
        return None;
    }
    match ext {
        "png" => Some(("image", "image/png")),
        "jpg" | "jpeg" => Some(("image", "image/jpeg")),
        "gif" => Some(("image", "image/gif")),
        "webp" => Some(("image", "image/webp")),
        "bmp" => Some(("image", "image/bmp")),
        "svg" => Some(("image", "image/svg+xml")),
        "ico" => Some(("image", "image/x-icon")),
        "avif" => Some(("image", "image/avif")),
        "mp3" => Some(("audio", "audio/mpeg")),
        "wav" => Some(("audio", "audio/wav")),
        "ogg" => Some(("audio", "audio/ogg")),
        "m4a" => Some(("audio", "audio/mp4")),
        "flac" => Some(("audio", "audio/flac")),
        "aac" => Some(("audio", "audio/aac")),
        "mp4" => Some(("video", "video/mp4")),
        "webm" => Some(("video", "video/webm")),
        "mov" => Some(("video", "video/quicktime")),
        "mkv" => Some(("video", "video/x-matroska")),
        "avi" => Some(("video", "video/x-msvideo")),
        _ => None,
    }
}

fn resolve_workspace_media_path(
    working_dir: &str,
    file_path: &str,
) -> Result<std::path::PathBuf, String> {
    let working = std::path::Path::new(working_dir)
        .canonicalize()
        .map_err(|err| format!("Invalid working_dir {}: {}", working_dir, err))?;
    let candidate = if std::path::Path::new(file_path).is_absolute() {
        std::path::PathBuf::from(file_path)
    } else {
        working.join(file_path)
    };
    let resolved = candidate
        .canonicalize()
        .map_err(|err| format!("Cannot resolve path {}: {}", candidate.display(), err))?;
    if !resolved.starts_with(&working) {
        return Err(format!("Path '{}' escapes working dir", file_path));
    }
    Ok(resolved)
}

#[tauri::command]
fn get_workspace_media_preview(
    working_dir: String,
    file_path: String,
) -> Result<WorkspaceMediaPreview, String> {
    let unsupported = || WorkspaceMediaPreview {
        path: file_path.clone(),
        kind: "unsupported".to_string(),
        media_type: String::new(),
        data_url: None,
        byte_size: 0,
        error: Some("Not a recognized media file".to_string()),
    };

    let (kind, media_type) = match media_kind_for_extension(&file_path) {
        Some(value) => value,
        None => return Ok(unsupported()),
    };

    let absolute_path = match resolve_workspace_media_path(&working_dir, &file_path) {
        Ok(path) => path,
        Err(err) => {
            return Ok(WorkspaceMediaPreview {
                path: file_path,
                kind: kind.to_string(),
                media_type: media_type.to_string(),
                data_url: None,
                byte_size: 0,
                error: Some(err),
            });
        }
    };

    let metadata = match std::fs::metadata(&absolute_path) {
        Ok(meta) => meta,
        Err(err) => {
            return Ok(WorkspaceMediaPreview {
                path: file_path,
                kind: kind.to_string(),
                media_type: media_type.to_string(),
                data_url: None,
                byte_size: 0,
                error: Some(format!("Failed to stat file: {}", err)),
            });
        }
    };

    let byte_size = metadata.len();
    if byte_size > WORKSPACE_MEDIA_MAX_BYTES {
        return Ok(WorkspaceMediaPreview {
            path: file_path,
            kind: kind.to_string(),
            media_type: media_type.to_string(),
            data_url: None,
            byte_size,
            error: Some(format!(
                "File too large ({} bytes > {} bytes cap)",
                byte_size, WORKSPACE_MEDIA_MAX_BYTES
            )),
        });
    }

    let bytes = match std::fs::read(&absolute_path) {
        Ok(value) => value,
        Err(err) => {
            return Ok(WorkspaceMediaPreview {
                path: file_path,
                kind: kind.to_string(),
                media_type: media_type.to_string(),
                data_url: None,
                byte_size,
                error: Some(format!("Failed to read file: {}", err)),
            });
        }
    };

    // SVG is XML text — embed as UTF-8 when valid to skip base64 inflation.
    let data_url = if media_type == "image/svg+xml" {
        match std::str::from_utf8(&bytes) {
            Ok(text) => format!("data:{};utf8,{}", media_type, text),
            Err(_) => {
                use base64::Engine as _;
                let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                format!("data:{};base64,{}", media_type, encoded)
            }
        }
    } else {
        use base64::Engine as _;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        format!("data:{};base64,{}", media_type, encoded)
    };

    Ok(WorkspaceMediaPreview {
        path: file_path,
        kind: kind.to_string(),
        media_type: media_type.to_string(),
        data_url: Some(data_url),
        byte_size,
        error: None,
    })
}

/// Resolve a candidate `file_path` against `working_dir`, enforcing that the
/// final canonicalized path lives inside the canonicalized working dir.
///
/// Handles four escape vectors that a naive prefix check would miss:
/// * relative `../` escape — `Path::starts_with` runs after canonicalization
/// * symlink escape — parent dir canonicalization resolves symlinks; the leaf
///   component is appended post-resolution so we never follow a symlink at the
///   leaf without first checking its parent
/// * sibling-prefix absolute paths — `/proj-evil/...` must not match `/proj`,
///   which `Path::starts_with` (rather than `String::starts_with`) guarantees
/// * absolute paths outside the workspace — `starts_with` fails and we reject
///
/// The leaf file is allowed to not exist yet (so callers can open editors that
/// create it on focus); we canonicalize the parent and re-append the file name.
/// If the parent itself is missing we walk up until we find an existing
/// ancestor, canonicalize that, then re-append the remaining relative tail.
/// This bounds the lookup to the filesystem root and keeps the workspace guard
/// effective even when intermediate directories are pending creation.
fn resolve_workspace_path(
    working_dir: &str,
    file_path: &str,
) -> Result<std::path::PathBuf, String> {
    let working = std::path::Path::new(working_dir)
        .canonicalize()
        .map_err(|err| format!("Invalid working_dir {}: {}", working_dir, err))?;

    let candidate = if std::path::Path::new(file_path).is_absolute() {
        std::path::PathBuf::from(file_path)
    } else {
        working.join(file_path)
    };

    // Fast path: file exists, so canonicalize resolves the leaf too.
    if let Ok(resolved) = candidate.canonicalize() {
        if !resolved.starts_with(&working) {
            return Err(format!(
                "Path '{}' escapes working dir '{}'",
                file_path,
                working.display()
            ));
        }
        return Ok(resolved);
    }

    // Slow path: leaf (or some ancestor) does not exist. Walk up to the first
    // existing ancestor, canonicalize it (this resolves any symlinks in the
    // chain), then re-append the remaining tail components. After rejoining we
    // run `starts_with` on the canonical ancestor to keep the guard sound.
    let mut existing = candidate.clone();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        let filename = match existing.file_name() {
            Some(name) => name.to_os_string(),
            None => {
                return Err(format!(
                    "Cannot resolve path '{}' (reached root without matching working dir)",
                    file_path
                ));
            }
        };
        tail.push(filename);
        match existing.parent() {
            Some(parent) => existing = parent.to_path_buf(),
            None => {
                return Err(format!(
                    "Cannot resolve path '{}' (no parent to canonicalize)",
                    file_path
                ));
            }
        }
    }
    tail.reverse();

    let canonical_ancestor = existing
        .canonicalize()
        .map_err(|err| format!("Cannot canonicalize '{}': {}", existing.display(), err))?;

    // The canonicalized ancestor must itself be inside the working dir; this
    // catches symlink chains that escape before we even consider the tail.
    if !canonical_ancestor.starts_with(&working) && canonical_ancestor != working {
        return Err(format!(
            "Path '{}' escapes working dir '{}'",
            file_path,
            working.display()
        ));
    }

    let mut resolved = canonical_ancestor;
    for component in tail {
        resolved.push(component);
    }

    if !resolved.starts_with(&working) {
        return Err(format!(
            "Path '{}' escapes working dir '{}'",
            file_path,
            working.display()
        ));
    }

    Ok(resolved)
}

/// Open a file in the OS default editor, constrained to `working_dir`.
///
/// This is the IPC surface used by Workspace Review's "open file" affordance.
/// We deliberately do NOT expose a generic open-path command — every call must
/// pass the session's project_dir, which the guard canonicalizes and checks
/// via `Path::starts_with` (post-symlink-resolution).
///
/// `app_id` picks a catalog application (see `workspace_open_with`); `None`
/// keeps the OS default handler.
#[tauri::command]
fn open_file_in_workspace(
    working_dir: String,
    file_path: String,
    app_id: Option<String>,
) -> Result<bool, String> {
    let resolved = resolve_workspace_path(&working_dir, &file_path)?;

    // We intentionally do not canonicalize again right before spawn: the
    // earlier `resolve_workspace_path` already verified the path is inside the
    // workspace. A TOCTOU swap (e.g. replacing a file with a symlink between
    // resolve and spawn) can only redirect the OS handler, not escape the
    // workspace itself — and the OS open handler is the user's chosen editor,
    // which has no extra authority from this app.
    let spawn_result = workspace_open_with::open_command(&resolved, app_id.as_deref())?.spawn();

    match spawn_result {
        Ok(_) => Ok(true),
        Err(err) => Err(format!(
            "Failed to open file '{}': {}",
            resolved.display(),
            err
        )),
    }
}

/// Applications from the "open with" catalog that are installed locally.
/// Icon extraction spawns `sips`, so it stays off the main thread.
#[tauri::command]
async fn list_workspace_open_apps() -> Result<Vec<workspace_open_with::WorkspaceOpenApp>, String> {
    tauri::async_runtime::spawn_blocking(workspace_open_with::installed_apps)
        .await
        .map_err(|err| format!("Failed to list apps: {err}"))
}

#[cfg(test)]
mod workspace_guard_tests {
    use super::resolve_workspace_path;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::symlink;

    fn make_temp_dir() -> tempfile::TempDir {
        tempfile::tempdir().expect("create temp dir")
    }

    #[test]
    fn relative_path_inside_workspace_is_allowed() {
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        let src = project.join("src");
        fs::create_dir_all(&src).unwrap();
        let file = src.join("foo.ts");
        fs::write(&file, "// hi").unwrap();

        let resolved = resolve_workspace_path(project.to_str().unwrap(), "src/foo.ts")
            .expect("relative inside path should resolve");
        assert_eq!(resolved, file.canonicalize().unwrap());
    }

    #[test]
    fn absolute_path_inside_workspace_is_allowed() {
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        let src = project.join("src");
        fs::create_dir_all(&src).unwrap();
        let file = src.join("bar.ts");
        fs::write(&file, "").unwrap();

        let abs = file.to_str().unwrap().to_string();
        let resolved = resolve_workspace_path(project.to_str().unwrap(), &abs)
            .expect("absolute inside path should resolve");
        assert_eq!(resolved, file.canonicalize().unwrap());
    }

    #[test]
    fn dotdot_escape_outside_workspace_is_rejected() {
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        fs::create_dir_all(&project).unwrap();
        let sibling_secret = tmp.path().join("secret.txt");
        fs::write(&sibling_secret, "shh").unwrap();

        let err = resolve_workspace_path(project.to_str().unwrap(), "../../secret.txt")
            .expect_err("../ escape should be rejected");
        assert!(
            err.contains("escapes working dir"),
            "unexpected error: {}",
            err
        );
    }

    #[test]
    fn sibling_prefix_absolute_path_is_rejected() {
        // /tmp/proj-evil/x must NOT be considered inside /tmp/proj
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        fs::create_dir_all(&project).unwrap();
        let evil = tmp.path().join("proj-evil");
        fs::create_dir_all(&evil).unwrap();
        let evil_file = evil.join("payload.txt");
        fs::write(&evil_file, "").unwrap();

        let err = resolve_workspace_path(project.to_str().unwrap(), evil_file.to_str().unwrap())
            .expect_err("sibling-prefix absolute path must be rejected");
        assert!(
            err.contains("escapes working dir"),
            "unexpected error: {}",
            err
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escape_inside_workspace_is_rejected() {
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        fs::create_dir_all(&project).unwrap();
        // /tmp/proj/link -> /etc — canonicalize should resolve and reject
        let link = project.join("passwd-link");
        symlink("/etc", &link).unwrap();
        let candidate = link.join("passwd");

        let err = resolve_workspace_path(project.to_str().unwrap(), candidate.to_str().unwrap())
            .expect_err("symlink escape must be rejected");
        assert!(
            err.contains("escapes working dir"),
            "unexpected error: {}",
            err
        );
    }

    #[test]
    fn missing_leaf_file_under_existing_dir_is_allowed() {
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        let src = project.join("src");
        fs::create_dir_all(&src).unwrap();
        // file does not exist, but parent dir does. Canonicalize the parent so
        // the expected path matches (macOS `/var` -> `/private/var`).
        let canonical_src = src.canonicalize().unwrap();
        let missing = canonical_src.join("not-yet.ts");

        let resolved = resolve_workspace_path(project.to_str().unwrap(), "src/not-yet.ts")
            .expect("missing leaf under existing dir should resolve");
        assert_eq!(resolved, missing);
    }

    #[test]
    fn missing_intermediate_dir_under_workspace_is_allowed() {
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        fs::create_dir_all(&project).unwrap();
        // Canonicalize project root so expected path matches across symlinked
        // system temp dirs (macOS `/var` -> `/private/var`).
        let canonical_project = project.canonicalize().unwrap();
        let missing_file = canonical_project.join("newdir").join("deeper.ts");

        let resolved = resolve_workspace_path(project.to_str().unwrap(), "newdir/deeper.ts")
            .expect("missing intermediate dir should resolve via parent walk");
        assert_eq!(resolved, missing_file);
    }

    #[test]
    fn invalid_working_dir_is_rejected() {
        let tmp = make_temp_dir();
        let bogus = tmp.path().join("never-existed");
        let err = resolve_workspace_path(bogus.to_str().unwrap(), "anything.ts")
            .expect_err("invalid working_dir should be rejected");
        assert!(
            err.contains("Invalid working_dir"),
            "unexpected error: {}",
            err
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_inside_workspace_pointing_inside_is_allowed() {
        let tmp = make_temp_dir();
        let project = tmp.path().join("proj");
        let real = project.join("real");
        fs::create_dir_all(&real).unwrap();
        let real_file = real.join("inner.ts");
        fs::write(&real_file, "").unwrap();
        // proj/alias -> proj/real (alias is a symlink but stays inside)
        let alias = project.join("alias");
        symlink(&real, &alias).unwrap();

        let resolved = resolve_workspace_path(project.to_str().unwrap(), "alias/inner.ts")
            .expect("in-workspace symlink should be allowed");
        assert_eq!(resolved, real_file.canonicalize().unwrap());
    }
}

#[tauri::command]
fn open_text_in_vscode(content: String, suggested_name: Option<String>) -> Result<String, String> {
    let sanitized = sanitize_filename(suggested_name.as_deref().unwrap_or("proxy-debug"));
    let extension = if serde_json::from_str::<serde_json::Value>(&content).is_ok() {
        "json"
    } else {
        "txt"
    };

    let timestamp = chrono::Utc::now().timestamp_millis();
    let random_suffix = rand::random::<u32>();
    let filename = format!(
        "ccem-{}-{}-{:08x}.{}",
        sanitized, timestamp, random_suffix, extension
    );
    let temp_path = std::env::temp_dir().join(filename);

    fs::write(&temp_path, content)
        .map_err(|e| format!("Failed to write temp file for VS Code: {}", e))?;

    let code_result = Command::new("code").arg("-r").arg(&temp_path).spawn();

    if code_result.is_ok() {
        return Ok(temp_path.to_string_lossy().to_string());
    }

    #[cfg(target_os = "macos")]
    {
        let open_result = Command::new("open")
            .arg("-a")
            .arg("Visual Studio Code")
            .arg(&temp_path)
            .spawn();
        if open_result.is_ok() {
            return Ok(temp_path.to_string_lossy().to_string());
        }
    }

    Err("Failed to open VS Code. Ensure 'code' CLI is installed and available in PATH.".to_string())
}

fn sanitize_filename(raw: &str) -> String {
    let trimmed = raw.trim();
    let fallback = "proxy-debug".to_string();
    if trimmed.is_empty() {
        return fallback;
    }

    let sanitized: String = trimmed
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '-'
            }
        })
        .take(40)
        .collect();

    if sanitized.is_empty() {
        fallback
    } else {
        sanitized
    }
}

/// Save content to a file via native save dialog.
#[tauri::command]
async fn save_file_dialog(
    app: tauri::AppHandle,
    content: String,
    default_name: String,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = std::sync::mpsc::channel();

    app.dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("JSON", &["json"])
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });

    match rx.recv().map_err(|e| format!("Dialog error: {}", e))? {
        Some(path) => {
            fs::write(&path, &content).map_err(|e| format!("Failed to write file: {}", e))?;
            Ok(true)
        }
        None => Ok(false), // user cancelled
    }
}

#[tauri::command]
async fn save_image_dialog(
    app: tauri::AppHandle,
    base64_png: String,
    default_name: String,
) -> Result<bool, String> {
    use base64::Engine as _;
    use std::path::PathBuf;
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = std::sync::mpsc::channel();

    app.dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("PNG Image", &["png"])
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });

    match rx.recv().map_err(|e| format!("Dialog error: {}", e))? {
        Some(path) => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(base64_png)
                .map_err(|e| format!("Failed to decode image data: {}", e))?;
            let path_buf = PathBuf::from(path);
            let target_path = if path_buf.extension().is_some() {
                path_buf
            } else {
                path_buf.with_extension("png")
            };

            fs::write(&target_path, bytes)
                .map_err(|e| format!("Failed to write image file: {}", e))?;
            Ok(true)
        }
        None => Ok(false),
    }
}

#[cfg(target_os = "macos")]
fn copy_png_to_clipboard_native(app: &tauri::AppHandle, png_bytes: Vec<u8>) -> Result<(), String> {
    use objc2::runtime::ProtocolObject;
    use objc2::ClassType;
    use objc2_app_kit::{NSImage, NSPasteboard};
    use objc2_foundation::{NSArray, NSData};

    let (tx, rx) = std::sync::mpsc::channel();

    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            let data = NSData::with_bytes(&png_bytes);
            let image = NSImage::initWithData(NSImage::alloc(), &data)
                .ok_or_else(|| "Failed to decode PNG image".to_string())?;
            let pasteboard = unsafe { NSPasteboard::generalPasteboard() };
            let writer = ProtocolObject::from_retained(image);
            let writers = NSArray::from_vec(vec![writer]);

            unsafe {
                pasteboard.clearContents();
            }

            let wrote = unsafe { pasteboard.writeObjects(&writers) };
            if !wrote {
                return Err("Failed to write image to clipboard".to_string());
            }

            Ok(())
        })();

        let _ = tx.send(result);
    })
    .map_err(|e| format!("Failed to schedule clipboard copy: {}", e))?;

    rx.recv()
        .map_err(|e| format!("Clipboard copy channel error: {}", e))?
}

#[cfg(not(target_os = "macos"))]
fn copy_png_to_clipboard_native(
    _app: &tauri::AppHandle,
    _png_bytes: Vec<u8>,
) -> Result<(), String> {
    Err("Native image clipboard copy is not implemented on this platform".to_string())
}

#[tauri::command]
async fn copy_image_to_clipboard(app: tauri::AppHandle, base64_png: String) -> Result<(), String> {
    use base64::Engine as _;

    let png_bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_png)
        .map_err(|e| format!("Failed to decode image data: {}", e))?;

    copy_png_to_clipboard_native(&app, png_bytes)
}

/// Force-quit the app, bypassing closeToTray.
/// Called from frontend Cmd+Q handler.
#[tauri::command]
fn quit_app(
    app: tauri::AppHandle,
    native_state: State<'_, Arc<NativeRuntimeManager>>,
    force: Option<bool>,
) -> Result<(), String> {
    native_state.prepare_app_termination(force.unwrap_or(false))?;
    FORCE_QUIT.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

#[cfg(not(test))]
fn desktop_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[cfg(test)]
fn desktop_context() -> tauri::Context<tauri::Wry> {
    panic!("desktop context is not constructed by unit tests")
}

pub fn run_desktop_app() -> i32 {
    if std::env::args_os().any(|argument| argument == "--cef-bundle-smoke") {
        #[cfg(all(target_os = "macos", feature = "macos-adhoc-cef", not(debug_assertions)))]
        return browser::login::cef::adhoc_bundle_smoke::run_requested(desktop_context());
        #[cfg(not(all(target_os = "macos", feature = "macos-adhoc-cef", not(debug_assertions))))]
        {
            eprintln!("CEF bundle smoke requires a macOS release with macos-adhoc-cef enabled");
            return 78;
        }
    }
    if updater_replacement_smoke::is_requested() {
        return updater_replacement_smoke::run_requested(desktop_context());
    }

    match browser::login::cef::macos_safe_storage_smoke::gate_from_process_environment() {
        browser::login::cef::macos_safe_storage_smoke::MacosSafeStorageSmokeGate::Disabled => {}
        browser::login::cef::macos_safe_storage_smoke::MacosSafeStorageSmokeGate::Enabled(
            config,
        ) => {
            #[cfg(all(target_os = "macos", not(debug_assertions)))]
            return browser::login::cef::macos_safe_storage_smoke::run(*config, desktop_context());
            #[cfg(not(all(target_os = "macos", not(debug_assertions))))]
            {
                let _ = config;
                unreachable!("macOS Safe Storage smoke gate admitted an incompatible build");
            }
        }
        browser::login::cef::macos_safe_storage_smoke::MacosSafeStorageSmokeGate::Rejected(
            error,
        ) => {
            eprintln!(
                "{}",
                browser::login::cef::macos_safe_storage_smoke::rejection_json(&error)
            );
            return browser::login::cef::macos_safe_storage_smoke::EXIT_GATE_REJECTED;
        }
    }

    match browser::login::cef::debug_smoke::gate_from_process_environment() {
        browser::login::cef::debug_smoke::MacosDebugMode2SmokeGate::Disabled => {}
        browser::login::cef::debug_smoke::MacosDebugMode2SmokeGate::Enabled(config) => {
            #[cfg(all(target_os = "macos", debug_assertions))]
            return browser::login::cef::debug_smoke::run(config, desktop_context());
            #[cfg(not(all(target_os = "macos", debug_assertions)))]
            {
                let _ = config;
                unreachable!("macOS debug smoke gate admitted an incompatible build");
            }
        }
        browser::login::cef::debug_smoke::MacosDebugMode2SmokeGate::Rejected(error) => {
            eprintln!(
                "{}",
                browser::login::cef::debug_smoke::rejection_json(&error)
            );
            return browser::login::cef::debug_smoke::EXIT_GATE_REJECTED;
        }
    }

    let windows_mode2_ci_smoke =
        match browser::login::cef::ci_smoke::gate_from_process_environment() {
            browser::login::cef::ci_smoke::WindowsMode2SmokeGate::Disabled => None,
            browser::login::cef::ci_smoke::WindowsMode2SmokeGate::Enabled(config) => Some(config),
            browser::login::cef::ci_smoke::WindowsMode2SmokeGate::Rejected(error) => {
                eprintln!("Windows Mode 2 production smoke rejected: {error}");
                return browser::login::cef::ci_smoke::EXIT_GATE_REJECTED;
            }
        };

    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    let windows_mode2_ci_runtime = match windows_mode2_ci_smoke.as_ref() {
        Some(config) => match config.create_isolated_runtime() {
            Ok(runtime) => Some(runtime),
            Err(error) => {
                eprintln!("Windows Mode 2 production smoke failed: {error}");
                return browser::login::cef::ci_smoke::EXIT_SMOKE_FAILED;
            }
        },
        None => None,
    };
    let automatic_background_services_enabled =
        dev_instance::automatic_background_services_enabled();
    let desktop_instance_lock = match desktop_instance_lock::acquire_desktop_instance_lock() {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("{}", error);
            return if windows_mode2_ci_smoke.is_some() {
                browser::login::cef::ci_smoke::EXIT_SMOKE_FAILED
            } else {
                0
            };
        }
    };

    // Router session keys live in persisted native records. Migrate and lock
    // down storage before any manager reads state or publishes a control plane.
    if let Err(error) = config::migrate_if_needed() {
        eprintln!("CCEM startup blocked: config migration failed: {}", error);
        return 0;
    }
    if let Err(error) = secure_fs::harden_ccem_storage(&config::get_ccem_dir()) {
        eprintln!(
            "CCEM startup blocked: private storage migration failed: {}",
            error
        );
        return 0;
    }

    // Create SessionManager from persisted sessions (or empty if first run)
    let session_manager = Arc::new(SessionManager::load_from_disk());
    let interactive_runtime_manager = Arc::new(InteractiveRuntimeManager::default());
    let headless_runtime_manager = Arc::new(HeadlessRuntimeManager::default());
    let native_runtime_manager = match NativeRuntimeManager::try_new() {
        Ok(manager) => Arc::new(manager),
        Err(error) => {
            eprintln!("CCEM startup blocked: {}", error);
            return 0;
        }
    };
    let router_config = match config::read_config() {
        Ok(config) => config.router,
        Err(error) => {
            eprintln!(
                "CCEM startup blocked: failed to load router config: {}",
                error
            );
            return 0;
        }
    };
    let router_manager = Arc::new(RouterManager::new(router_config));
    if let Err(error) = native_runtime_manager.set_router_manager(router_manager.clone()) {
        eprintln!("CCEM startup blocked: {}", error);
        return 0;
    }
    let environment_mutation_coordinator =
        Arc::new(config::EnvironmentMutationCoordinator::default());
    let browser_manager = Arc::new(BrowserManager::default());
    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    let login_browser_session_manager = windows_mode2_ci_runtime
        .as_ref()
        .map(|runtime| runtime.sessions.clone())
        .unwrap_or_else(browser::create_login_browser_session_manager);
    #[cfg(not(all(target_os = "windows", not(debug_assertions))))]
    let login_browser_session_manager = browser::create_login_browser_session_manager();
    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    let login_browser_surface_manager = windows_mode2_ci_runtime
        .as_ref()
        .map(|runtime| runtime.surfaces.clone())
        .unwrap_or_else(|| {
            browser::create_login_browser_surface_manager(&login_browser_session_manager)
        });
    #[cfg(not(all(target_os = "windows", not(debug_assertions))))]
    let login_browser_surface_manager =
        browser::create_login_browser_surface_manager(&login_browser_session_manager);
    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    let cef_host_controller = windows_mode2_ci_runtime
        .as_ref()
        .map(|runtime| runtime.cef_host.clone())
        .unwrap_or_else(browser::create_cef_host_controller);
    #[cfg(any(target_os = "macos", all(target_os = "windows", debug_assertions)))]
    let cef_host_controller = browser::create_cef_host_controller();
    let external_control_manager = Arc::new(ExternalControlManager::new(
        native_runtime_manager.clone(),
        environment_mutation_coordinator.clone(),
    ));
    let hermes_bridge_manager = Arc::new(hermes_bridge::HermesBridgeManager::new(
        native_runtime_manager.clone(), environment_mutation_coordinator.clone(),
    ));
    let event_dispatcher = Arc::new(EventDispatcher::default());
    let unified_session_manager = Arc::new(UnifiedSessionManager::new(
        headless_runtime_manager.clone(),
        interactive_runtime_manager.clone(),
        event_dispatcher.clone(),
    ));
    let proxy_debug_manager =
        ProxyDebugManager::new(session_manager.clone(), router_manager.clone())
            .expect("failed to initialize proxy debug manager");
    // Router-forwarded requests carry the per-request env/model usage truth
    // the SDK cannot see (model rewritten upstream) — publish it on the
    // owning runtime's event bus as RoutedUsage events.
    {
        let native_for_router_usage = native_runtime_manager.clone();
        proxy_debug_manager.set_routed_usage_sink(Arc::new(
            move |runtime_id: &str, payload: event_bus::SessionEventPayload| {
                if let Err(error) =
                    native_for_router_usage.append_external_event(runtime_id, payload)
                {
                    eprintln!("Failed to append routed usage event for {runtime_id}: {error}");
                }
            },
        ));
    }
    let telegram_bridge_manager = Arc::new(TelegramBridgeManager::default());
    let wecom_bridge_manager = Arc::new(WecomBridgeManager::default());
    let weixin_bridge_manager = Arc::new(WeixinBridgeManager::default());
    let bot_binding_manager = Arc::new(BotBindingManager::load_from_disk());
    let session_manager_for_setup = session_manager.clone();
    let proxy_manager_for_setup = proxy_debug_manager.clone();
    let proxy_manager_for_run = proxy_debug_manager.clone();
    let external_control_manager_for_setup = external_control_manager.clone();
    let relay_host_manager = Arc::new(relay_host::RelayHostManager::new());
    let relay_host_manager_for_setup = relay_host_manager.clone();
    let relay_host_manager_for_run = relay_host_manager.clone();
    let external_control_manager_for_run = external_control_manager.clone();
    let hermes_bridge_manager_for_run = hermes_bridge_manager.clone();
    let interactive_manager_for_setup = interactive_runtime_manager.clone();
    let interactive_manager_for_run = interactive_runtime_manager.clone();
    let headless_manager_for_run = headless_runtime_manager.clone();
    let telegram_manager_for_setup = telegram_bridge_manager.clone();
    let telegram_manager_for_run = telegram_bridge_manager.clone();
    let wecom_manager_for_setup = wecom_bridge_manager.clone();
    let wecom_manager_for_run = wecom_bridge_manager.clone();
    let weixin_manager_for_setup = weixin_bridge_manager.clone();
    let weixin_manager_for_run = weixin_bridge_manager.clone();
    let bot_binding_manager_for_setup = bot_binding_manager.clone();
    #[cfg(any(target_os = "macos", windows))]
    let cef_host_controller_for_run = cef_host_controller.clone();
    #[cfg(any(target_os = "macos", windows))]
    let cef_host_controller_for_exit_prepare = cef_host_controller_for_run.clone();
    #[cfg(any(target_os = "macos", windows))]
    let login_browser_session_manager_for_exit = login_browser_session_manager.clone();
    #[cfg(any(target_os = "macos", windows))]
    let login_browser_surface_manager_for_exit = login_browser_surface_manager.clone();
    #[cfg(any(target_os = "macos", windows))]
    let cef_exit_prepare_attempted = Arc::new(AtomicBool::new(false));
    #[cfg(any(target_os = "macos", windows))]
    let cef_exit_prepare_attempted_for_run = cef_exit_prepare_attempted.clone();
    #[cfg(all(target_os = "macos", debug_assertions))]
    let cef_host_controller_for_setup = cef_host_controller.clone();
    #[cfg(any(
        all(target_os = "macos", debug_assertions),
        all(target_os = "windows", not(debug_assertions))
    ))]
    let cef_host_controller_for_page_load = cef_host_controller.clone();
    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    let windows_mode2_ci_smoke_for_page_load = windows_mode2_ci_smoke.clone();
    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    let windows_mode2_ci_runtime_for_page_load = windows_mode2_ci_runtime.clone();
    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    let browser_manager_for_windows_smoke = browser_manager.clone();
    let notification_prefs_state = notifications::NotificationPrefsState::new();
    let main_window_boot_shown = Arc::new(AtomicBool::new(false));
    let main_window_boot_shown_for_page_load = main_window_boot_shown.clone();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_decorum::init());

    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        None,
    ));

    #[cfg(debug_assertions)]
    let builder = builder.plugin(
        tauri_plugin_mcp_bridge::Builder::new()
            .base_port(dev_instance::mcp_base_port())
            .build(),
    );

    let builder = builder
        .manage(side_panel_window::SidePanelWindowState::default())
        .manage(Arc::new(startup::StartupState::default()))
        .manage(session_manager.clone())
        .manage(interactive_runtime_manager.clone())
        .manage(headless_runtime_manager.clone())
        .manage(native_runtime_manager.clone())
        .manage(environment_mutation_coordinator.clone())
        .manage(browser_manager.clone())
        .manage(login_browser_session_manager.clone())
        .manage(login_browser_surface_manager.clone())
        .manage(external_control_manager.clone())
        .manage(relay_host_manager.clone())
        .manage(hermes_bridge_manager.clone())
        .manage(event_dispatcher.clone())
        .manage(unified_session_manager.clone())
        .manage(telegram_bridge_manager.clone())
        .manage(wecom_bridge_manager.clone())
        .manage(weixin_bridge_manager.clone())
        .manage(bot_binding_manager.clone())
        .manage(proxy_debug_manager.clone())
        .manage(router_manager.clone())
        .manage(desktop_instance_lock)
        .manage(app_updates::PendingUpdate::default())
        .manage(notification_prefs_state);

    #[cfg(any(target_os = "macos", windows))]
    let builder = builder.manage(cef_host_controller.clone());
    #[cfg(all(target_os = "macos", debug_assertions))]
    let builder = builder.manage(browser_overlay::debug::SmokeState::default());

    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(webcontent_recovery::handle_termination);

    let app = builder
        .on_page_load(move |webview, payload| {
            webcontent_recovery::handle_page_load(webview, payload.event());
            if webview.window().label() != "main" || payload.event() != PageLoadEvent::Finished {
                return;
            }
            if main_window_boot_shown_for_page_load.swap(true, Ordering::SeqCst) {
                return;
            }

            #[cfg(all(target_os = "windows", not(debug_assertions)))]
            if let Some(config) = windows_mode2_ci_smoke_for_page_load.as_deref().cloned() {
                let smoke_app = webview.app_handle().clone();
                let main_window = webview.window();
                let prepare_window = main_window
                    .show()
                    .map_err(|error| format!("show Windows Mode 2 smoke host window: {error}"))
                    .and_then(|()| {
                        main_window.set_focus().map_err(|error| {
                            format!("focus Windows Mode 2 smoke host window: {error}")
                        })
                    });
                if let Err(error) = prepare_window {
                    eprintln!("Windows Mode 2 production smoke failed: {error}");
                    smoke_app.exit(browser::login::cef::ci_smoke::EXIT_SMOKE_FAILED);
                    return;
                }
                if let Err(error) = browser::login::cef::ci_smoke::spawn(
                    smoke_app.clone(),
                    windows_mode2_ci_runtime_for_page_load
                        .as_ref()
                        .expect("enabled Windows Mode 2 smoke has an isolated runtime")
                        .clone(),
                    browser_manager_for_windows_smoke.clone(),
                    config,
                ) {
                    eprintln!("Windows Mode 2 production smoke failed: {error}");
                    smoke_app.exit(browser::login::cef::ci_smoke::EXIT_SMOKE_FAILED);
                }
                return;
            }

            let start_minimized = config::read_settings()
                .map(|settings| settings.start_minimized)
                .unwrap_or(false);
            if start_minimized {
                return;
            }

            let main_window = webview.window();
            if let Err(error) = main_window.show() {
                eprintln!("Main window boot show warning: {}", error);
            }
            if let Err(error) = main_window.set_focus() {
                eprintln!("Main window boot focus warning: {}", error);
            }

            #[cfg(all(target_os = "macos", debug_assertions))]
            if std::env::var("CCEM_CEF_SURFACE_SMOKE").as_deref() == Ok("1") {
                use browser::login::cef::surface::{CefSurfaceRequest, LogicalViewport};
                use std::io::{Read, Write};
                use std::time::{Duration, Instant};

                const SMOKE_URL: &str = concat!(
                    "data:text/html,%3Cmeta%20charset%3Dutf-8%3E%3Ctitle%3ECCEM_CEF_TAURI_CHILD_READY%3C%2Ftitle%3E",
                    "%3Cstyle%3Ehtml%2Cbody%7Bheight%3A100%25%3Bmargin%3A0%7Dbody%7Bdisplay%3Agrid%3Bplace-items%3Acenter%3B",
                    "background%3A%230b1220%3Bcolor%3A%23e7f7ff%3Bfont%3A700%2030px%20system-ui%7D",
                    ".card%7Bpadding%3A38px%2048px%3Bborder%3A2px%20solid%20%235eead4%3Bborder-radius%3A20px%7D%3C%2Fstyle%3E",
                    "%3Cdiv%20class%3Dcard%3EMODE%202%20%C2%B7%20TAURI%20CEF%20CHILD%3C%2Fdiv%3E"
                );
                let request = CefSurfaceRequest {
                    surface_id: "mode2-tauri-smoke".to_string(),
                    profile_id: "profile-00000000000000000000000000000001".to_string(),
                    initial_url: SMOKE_URL.to_string(),
                    viewport: LogicalViewport {
                        x: 150.0,
                        y: 120.0,
                        width: 640.0,
                        height: 440.0,
                    },
                    visible: true,
                };
                let smoke_surface_id = request.surface_id.clone();
                let smoke_app = webview.app_handle().clone();
                let smoke_controller = cef_host_controller_for_page_load.clone();
                match cef_host_controller_for_page_load.open_surface(webview.app_handle(), request) {
                    Ok(mut connection) => {
                        let _ = std::thread::Builder::new()
                            .name("ccem-cef-surface-smoke".to_string())
                            .spawn(move || {
                                match connection.wait_until_ready(Duration::from_secs(12)) {
                                    Ok(snapshot) => eprintln!(
                                        "CEF Tauri child smoke ready surface={} url={}",
                                        snapshot.surface_id, snapshot.current_url
                                    ),
                                    Err(error) => {
                                        eprintln!("CEF Tauri child smoke failed: {error}");
                                        return;
                                    }
                                }
                                let mut command = br#"{"id":91001,"method":"Runtime.evaluate","params":{"expression":"({title:document.title,href:location.href})","returnByValue":true}}"#.to_vec();
                                command.push(0);
                                if let Err(error) = connection.writer.write_all(&command) {
                                    eprintln!("CEF Tauri child smoke CDP write failed: {error}");
                                    return;
                                }
                                let deadline = Instant::now() + Duration::from_secs(10);
                                let mut frame = Vec::new();
                                let mut cdp_ready = false;
                                while Instant::now() < deadline {
                                    let mut chunk = [0_u8; 4096];
                                    match connection.reader.read(&mut chunk) {
                                        Ok(0) => break,
                                        Ok(count) => {
                                            frame.extend_from_slice(&chunk[..count]);
                                            if frame.last() == Some(&0) {
                                                let payload = &frame[..frame.len() - 1];
                                                let response = serde_json::from_slice::<serde_json::Value>(payload).ok();
                                                let is_expected_document = response
                                                    .as_ref()
                                                    .filter(|value| value.get("id").and_then(|id| id.as_i64()) == Some(91001))
                                                    .is_some_and(|value| {
                                                        value.pointer("/result/result/value/title").and_then(|title| title.as_str())
                                                            == Some("CCEM_CEF_TAURI_CHILD_READY")
                                                            && value.pointer("/result/result/value/href").and_then(|href| href.as_str())
                                                                .is_some_and(|href| href.starts_with("data:text/html,"))
                                                    });
                                                if is_expected_document {
                                                    eprintln!(
                                                        "CEF Tauri child smoke CDP ready bytes={} payload={}",
                                                        payload.len(),
                                                        String::from_utf8_lossy(payload)
                                                    );
                                                    cdp_ready = true;
                                                    break;
                                                }
                                                frame.clear();
                                            }
                                        }
                                        Err(error) if error.kind() == std::io::ErrorKind::TimedOut => {}
                                        Err(error) => {
                                            eprintln!("CEF Tauri child smoke CDP read failed: {error}");
                                            break;
                                        }
                                    }
                                }
                                if !cdp_ready {
                                    eprintln!("CEF Tauri child smoke CDP did not reach the requested document");
                                }
                                let mut target_info_command = br#"{"id":91002,"method":"Target.getTargetInfo","params":{}}"#.to_vec();
                                target_info_command.push(0);
                                if let Err(error) = connection.writer.write_all(&target_info_command) {
                                    eprintln!("CEF Tauri child smoke target-info write failed: {error}");
                                    return;
                                }
                                let target_info_deadline = Instant::now() + Duration::from_secs(5);
                                let mut target_info_frame = Vec::new();
                                let mut target_info_ready = false;
                                while Instant::now() < target_info_deadline {
                                    let mut chunk = [0_u8; 4096];
                                    match connection.reader.read(&mut chunk) {
                                        Ok(0) => break,
                                        Ok(count) => {
                                            target_info_frame.extend_from_slice(&chunk[..count]);
                                            if target_info_frame.last() == Some(&0) {
                                                let payload = &target_info_frame[..target_info_frame.len() - 1];
                                                let response = serde_json::from_slice::<serde_json::Value>(payload).ok();
                                                if response
                                                    .as_ref()
                                                    .and_then(|value| value.get("id"))
                                                    .and_then(|id| id.as_i64())
                                                    == Some(91002)
                                                {
                                                    eprintln!(
                                                        "CEF Tauri child smoke target-info payload={}",
                                                        String::from_utf8_lossy(payload)
                                                    );
                                                    target_info_ready = true;
                                                    break;
                                                }
                                                target_info_frame.clear();
                                            }
                                        }
                                        Err(error) if error.kind() == std::io::ErrorKind::TimedOut => {}
                                        Err(error) => {
                                            eprintln!("CEF Tauri child smoke target-info read failed: {error}");
                                            break;
                                        }
                                    }
                                }
                                if !target_info_ready {
                                    eprintln!("CEF Tauri child smoke target-info did not return");
                                }
                                let interaction_result = (|| -> Result<(), String> {
                                    smoke_controller.set_surface_viewport(
                                        &smoke_app,
                                        smoke_surface_id.clone(),
                                        LogicalViewport {
                                            x: 170.0,
                                            y: 130.0,
                                            width: 620.0,
                                            height: 420.0,
                                        },
                                    )?;
                                    smoke_controller.set_surface_visible(
                                        &smoke_app,
                                        smoke_surface_id.clone(),
                                        false,
                                    )?;
                                    smoke_controller.set_surface_visible(
                                        &smoke_app,
                                        smoke_surface_id.clone(),
                                        true,
                                    )?;
                                    Ok(())
                                })();
                                match interaction_result {
                                    Ok(()) => eprintln!(
                                        "CEF Tauri child smoke interaction ready resize=true hide_show=true focus=native_click_required"
                                    ),
                                    Err(error) => eprintln!(
                                        "CEF Tauri child smoke interaction failed: {error}"
                                    ),
                                }
                                if let Err(error) = smoke_controller.close_surface(
                                    &smoke_app,
                                    smoke_surface_id.clone(),
                                ) {
                                    eprintln!("CEF Tauri child smoke close command failed: {error}");
                                    return;
                                }
                                match connection.wait_until_closed(Duration::from_secs(10)) {
                                    Ok(snapshot) => eprintln!(
                                        "CEF Tauri child smoke closed surface={} lifecycle={:?}",
                                        snapshot.surface_id, snapshot.lifecycle
                                    ),
                                    Err(error) => {
                                        eprintln!("CEF Tauri child smoke close failed: {error}");
                                        return;
                                    }
                                }

                                let reopen_request = CefSurfaceRequest {
                                    surface_id: smoke_surface_id.clone(),
                                    profile_id: "profile-00000000000000000000000000000001".to_string(),
                                    initial_url: SMOKE_URL.to_string(),
                                    viewport: LogicalViewport {
                                        x: 190.0,
                                        y: 140.0,
                                        width: 600.0,
                                        height: 400.0,
                                    },
                                    visible: true,
                                };
                                let reopened = match smoke_controller
                                    .open_surface(&smoke_app, reopen_request)
                                {
                                    Ok(connection) => connection,
                                    Err(error) => {
                                        eprintln!("CEF Tauri child smoke reopen failed: {error}");
                                        return;
                                    }
                                };
                                match reopened.wait_until_ready(Duration::from_secs(12)) {
                                    Ok(snapshot) => eprintln!(
                                        "CEF Tauri child smoke reopened surface={} url={}",
                                        snapshot.surface_id, snapshot.current_url
                                    ),
                                    Err(error) => {
                                        eprintln!("CEF Tauri child smoke reopen load failed: {error}");
                                        return;
                                    }
                                }
                                if let Err(error) = smoke_controller.close_surface(
                                    &smoke_app,
                                    smoke_surface_id.clone(),
                                ) {
                                    eprintln!("CEF Tauri child smoke reopen close command failed: {error}");
                                    return;
                                }
                                match reopened.wait_until_closed(Duration::from_secs(10)) {
                                    Ok(snapshot) => eprintln!(
                                        "CEF Tauri child smoke reclosed surface={} lifecycle={:?}",
                                        snapshot.surface_id, snapshot.lifecycle
                                    ),
                                    Err(error) => eprintln!(
                                        "CEF Tauri child smoke reopen close failed: {error}"
                                    ),
                                }
                                drop(reopened);
                                drop(connection);
                                smoke_app.exit(0);
                            });
                    }
                    Err(error) => eprintln!("CEF Tauri child smoke open failed: {error}"),
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            agent_profile::get_agent_profiles,
            cron::profile::inspect_claude_task_profile,
            cron::profile::repair_claude_task_profile,
            agent_profile::set_codex_isolation,
            agent_profile::login_agent_profile,
            hermes_bridge::hermes_status,
            hermes_bridge::hermes_sessions,
            hermes_bridge::hermes_chat_messages,
            hermes_bridge::hermes_notification_targets,
            hermes_bridge::hermes_action,
            #[cfg(all(target_os = "macos", debug_assertions))]
            webcontent_recovery::webcontent_debug_main_process_id,
            webcontent_recovery::webcontent_frontend_boot,
            webcontent_recovery::webcontent_browser_workspace_save,
            webcontent_recovery::webcontent_frontend_ready,
            webcontent_recovery::webcontent_frontend_sample,
            companion::get_companion,
            pet_notifications::get_pet_notification_read_state,
            pet_notifications::mark_pet_notification_read,
            pet_notifications::open_pet_notification,
            pet_window::resize_pet_window,
            pet_window::set_pet_window_content_visible,
            pet_window::get_pet_window_enabled,
            pet_window::set_pet_window_user_moved,
            pet_window::set_pet_window_document_hidden,
            pet_window::set_pet_window_hit_regions,
            pet_window::set_pet_window_dragging,
            pet_window::notify_pet_window_ready,
            pet_window::set_pet_window_ignore_cursor_events,
            pet_window::get_pet_window_ignore_cursor_events,
            pet_window::get_pet_window_cursor_position,
            #[cfg(all(target_os = "macos", debug_assertions))]
            browser_overlay::debug::browser_overlay_debug,
            browser_overlay::browser_overlay_initialize,
            browser_overlay::browser_overlay_sync,
            browser::login::surface_commands::ipc::browser_surface_acquire,
            browser::login::surface_commands::ipc::browser_surface_sync,
            browser::login::surface_commands::ipc::browser_surface_release,
            browser::login::surface_commands::ipc::browser_surface_navigate,
            browser::login::surface_commands::ipc::browser_surface_navigation_action,
            browser::login::surface_commands::ipc::browser_surface_control,
            browser::login::surface_commands::ipc::browser_surface_close_popup,
            tray_window::open_tray_cockpit,
            tray_window::resize_tray_cockpit,
            tray_panel::tray_panel_action,
            app_updates::get_app_version,
            app_updates::check_app_update,
            app_updates::install_app_update,
            app_updates::restart_app,
            doctor::collect_doctor_report,
            greet,
            get_system_username,
            get_environments,
            get_current_env,
            startup::get_startup_status,
            set_current_env,
            add_environment,
            update_environment,
            get_environment_router_references,
            delete_environment,
            get_app_config,
            add_favorite,
            remove_favorite,
            add_recent,
            detect_terminals,
            list_tmux_attach_terminals,
            get_preferred_terminal,
            set_preferred_terminal,
            launch_claude_code,
            create_interactive_session,
            record_session_launch_trace,
            get_session_launch_log_path,
            list_runtime_recovery_candidates,
            dismiss_runtime_recovery_candidate,
            list_interactive_sessions,
            stop_interactive_session,
            focus_interactive_session,
            open_interactive_session_in_terminal,
            close_interactive_session,
            close_unified_interactive_session,
            minimize_interactive_session,
            write_interactive_input,
            send_interactive_input,
            send_interactive_approval,
            get_interactive_session_output,
            get_interactive_session_events,
            get_interactive_state,
            resize_interactive_session,
            create_managed_session,
            list_managed_sessions,
            send_to_managed_session,
            get_managed_session_events,
            stop_managed_session,
            remove_managed_session,
            create_headless_session,
            list_headless_sessions,
            send_to_headless_session,
            get_headless_session_events,
            stop_headless_session,
            remove_headless_session,
            respond_headless_permission,
            codex_migration::preflight_codex_model_migration,
            create_native_session,
            list_native_sessions,
            shared_memory::read_shared_memory,
            shared_memory::save_shared_memory,
            shared_memory::maintenance::tidy_shared_memory,
            session_references::list_workspace_session_references,
            session_references::read_workspace_session_reference,
            session_references::send_workspace_session_handoff,
            get_native_session_summary,
            get_native_browser_activation,
            reject_native_browser_activation,
            send_native_session_input,
            get_native_quota_resume,
            set_native_quota_resume,
            flush_native_session_input_queue,
            get_native_session_input_queue,
            cancel_native_session_queued_input,
            steer_native_session_input_queue,
            respond_native_session_permission,
            respond_native_session_prompt,
            rewind_native_session_files,
            query_native_session_usage,
            get_native_session_events,
            get_native_session_event_page,
            read_prompt_image_attachment,
            update_native_session_settings,
            restart_native_session_direct,
            set_native_session_runtime_perm_mode,
            stop_native_session,
            relay_host::relay_get_status,
            relay_host::relay_configure,
            relay_host::relay_disconnect,
            relay_host::relay_create_pairing,
            relay_host::relay_cancel_pairing,
            relay_host::relay_list_devices,
            relay_host::relay_revoke_device,
            relay_host::relay_update_preferences,
            stop_native_background_task,
            handoff_native_session_to_terminal,
            launch_opencode_web,
            list_unified_sessions,
            get_session_events,
            get_workspace_session_decorations,
            send_session_input,
            stop_unified_session,
            attach_channel,
            detach_channel,
            bind_session_to_bot,
            list_session_bot_bindings,
            get_session_bot_binding_outbox,
            send_bot_bound_session_input,
            process_bot_binding_requests,
            debug_compare_sessions,
            list_sessions,
            stop_session,
            remove_session,
            focus_session,
            close_session,
            minimize_session,
            open_directory_dialog,
            open_files_dialog,
            sync_vscode_projects,
            sync_jetbrains_projects,
            get_usage_stats,
            analytics::get_cached_usage_streak,
            analytics::get_tray_usage_stats,
            get_usage_history,
            get_usage_model_breakdown,
            get_continuous_usage_days,
            check_ccem_installed,
            check_claude_installed,
            get_claude_runtime_status,
            set_claude_runtime_source,
            set_claude_runtime_registry,
            install_claude_runtime,
            cancel_claude_runtime_install,
            check_codex_installed,
            check_opencode_installed,
            check_agy_installed,
            get_agy_runtime_status,
            set_agy_custom_path,
            list_agy_models,
            check_tmux_installed,
            get_platform_capabilities,
            load_from_remote,
            arrange_sessions,
            check_arrange_support,
            get_conversation_detail,
            get_conversation_history,
            get_workspace_overview_snapshot,
            opencode::refresh_workspace_opencode,
            get_conversation_messages,
            get_conversation_segments,
            get_session_subagents,
            search_conversation_history,
            get_archived_sessions,
            title_overrides::set_session_title,
            session_titles::generate_workspace_session_title,
            session_annotations::set_session_annotation,
            session_annotations::clear_session_annotation,
            session_annotations::set_sessions_archived,
            session_annotations::get_session_archive_overlay,
            session_lineage::record_session_parent,
            session_lineage::list_session_parents,
            lead::lead_overview,
            lead::lead_create,
            lead::lead_update,
            lead::lead_remove,
            lead::lead_codex_models,
            lead::lead_start,
            lead::lead_save_settings,
            lead::lead_answer_ask,
            lead::lead_dismiss_ask,
            team::team_overview,
            team::team_close,
            team::team_resume,
            team::team_forget,
            session_next_steps::suggest_workspace_next_steps,
            slash_commands::list_workspace_commands,
            skills::search_skills_stream,
            skills::list_installed_skills,
            skills::list_workspace_skills,
            skills::read_skill_files,
            skills::get_ccem_agent_skill_status,
            skills::install_ccem_agent_skill,
            skills::get_curated_skills,
            skills::install_skill,
            skills::uninstall_skill,
            search_workspace_files,
            list_workspace_dir,
            get_workspace_recent_files,
            cron::list_cron_tasks,
            cron::add_cron_task,
            cron::update_cron_task,
            cron::delete_cron_task,
            cron::toggle_cron_task,
            cron::get_cron_task_runs,
            cron::retry_cron_task,
            cron::get_cron_run_detail,
            cron::list_cron_templates,
            cron::get_cron_next_runs,
            cron::generate_cron_task_stream,
            get_default_working_dir,
            set_default_working_dir,
            get_settings,
            save_settings,
            save_language,
            save_enabled_environments,
            send_test_notification,
            get_telegram_settings,
            get_wecom_settings,
            get_wecom_task_binding_defaults,
            get_wecom_task_binding_options,
            get_weixin_settings,
            save_telegram_settings,
            save_wecom_settings,
            save_weixin_settings,
            get_telegram_bridge_status,
            get_wecom_bridge_status,
            get_weixin_bridge_status,
            start_telegram_bridge,
            start_wecom_bridge,
            start_weixin_bridge,
            stop_telegram_bridge,
            stop_wecom_bridge,
            stop_weixin_bridge,
            start_weixin_login,
            poll_weixin_login,
            get_telegram_forum_topics,
            bind_telegram_topic,
            get_router_settings,
            update_router_settings,
            router_status,
            get_session_router,
            update_session_router,
            get_proxy_debug_state,
            set_proxy_debug_enabled,
            update_proxy_debug_config,
            list_proxy_traffic,
            get_proxy_traffic_detail,
            clear_proxy_traffic,
            get_workspace_git_snapshot,
            get_workspace_file_diff,
            workspace_file_preview::get_workspace_file_preview,
            get_workspace_media_preview,
            open_file_in_workspace,
            list_workspace_open_apps,
            open_text_in_vscode,
            save_file_dialog,
            save_image_dialog,
            copy_image_to_clipboard,
            window_control,
            side_panel_window::set_side_panel_window,
            quit_app
        ])
        .on_window_event(|window, event| {
            if window.label() == TRAY_COCKPIT_LABEL {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        tray_window::close(window.app_handle());
                    }
                    WindowEvent::Focused(false) => {
                        tray_window::close_on_blur(window.app_handle());
                    }
                    _ => {}
                }
                return;
            }

            if window.label() == pet_window::PET_WINDOW_LABEL {
                pet_window::handle_pet_window_event(window, event);
                return;
            }

            if window.label() != "main" {
                return;
            }

            match event {
                WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. } => {
                    pet_window::handle_main_window_moved(window.app_handle());
                }
                WindowEvent::CloseRequested { api, .. }
                    // Only intercept the main window, and never when force-quit is requested
                    if !FORCE_QUIT.load(Ordering::SeqCst) => {
                        let close_to_tray = config::read_settings()
                            .map(|s| s.close_to_tray)
                            .unwrap_or(true);
                        if close_to_tray {
                            api.prevent_close();
                            let _ = window.hide();
                        } else {
                            let app = window.app_handle();
                            let has_active_background_tasks = app
                                .try_state::<Arc<NativeRuntimeManager>>()
                                .is_some_and(|manager| {
                                    manager.prepare_app_termination(false).is_err()
                                });
                            if has_active_background_tasks {
                                api.prevent_close();
                                let _ = app.emit("native-background-task-app-action", "quit");
                            }
                        }
                    }
                _ => {}
            }
        })
        .setup(move |app| {
            terminal::prewarm_login_shell_paths();
            tauri::async_runtime::spawn_blocking(|| {
                if let Err(error) = agent_home::ensure_agent_homes() {
                    eprintln!("CCEM agent profile preparation failed: {error}");
                }
            });
            webcontent_recovery::initialize(app.handle());
            app.state::<Arc<NativeRuntimeManager>>()
                .set_app_handle(app.handle().clone());
            // Load desktop settings once for startup logic
            let startup_settings = config::read_settings().unwrap_or_default();

            // macOS titlebar and traffic-light position are configured in tauri.conf.json.
            // Keep decorum's macOS delegate out of the process so resize does not repaint controls.
            #[cfg(target_os = "macos")]
            {
                wheel_phase::install();
                let main_window = app.get_webview_window("main").unwrap();
                if let Err(error) = sync_macos_window_appearance(&main_window, &startup_settings) {
                    eprintln!("Window appearance warning: {}", error);
                }

                // Explicit development/runtime gate. Normal app startup remains Wry-only;
                // production Mode 2 initializes lazily when its embedded surface opens.
                #[cfg(debug_assertions)]
                if std::env::var("CCEM_CEF_INIT_SMOKE").as_deref() == Ok("1") {
                    match cef_host_controller_for_setup.ensure_ready(app.handle()) {
                        Ok(layout) => eprintln!(
                            "CEF initialization smoke ready bundled={} framework={}",
                            layout.bundled,
                            layout.framework_path.display()
                        ),
                        Err(error) => eprintln!("CEF initialization smoke failed: {error}"),
                    }
                }
            }

            // startMinimized: hide window immediately after setup (platform-independent)
            if startup_settings.start_minimized {
                if let Some(w) = app.get_window("main") {
                    let _ = w.hide();
                }
            }

            // The setting is shared with the installed app; a dev run can show the
            // cat without touching it.
            let pet_enabled = startup_settings.desktop_pet_enabled
                || (cfg!(debug_assertions) && std::env::var_os("CCEM_DESKTOP_DEV_PET").is_some());
            if pet_enabled {
                let app_handle = app.handle().clone();
                if let Err(error) = set_desktop_pet_enabled(&app_handle, pet_enabled) {
                    eprintln!("Desktop pet startup warning: {}", error);
                }
            }

            let _ = create_tray(app.handle())?;

            // Commands always need the managed scheduler state, even when its
            // automatic background loop is disabled for a named dev instance.
            let cron_scheduler = Arc::new(CronScheduler::default());
            app.manage(cron_scheduler.clone());

            let startup_app = app.handle().clone();
            let startup_state = app.state::<Arc<startup::StartupState>>().inner().clone();
            startup::start(startup_state, move |progress| {
                // A named, service-isolated dev instance can exercise the real
                // startup UI without running recovery against shared user data.
                #[cfg(debug_assertions)]
                if !automatic_background_services_enabled {
                    if let Ok(delay) = std::env::var("CCEM_DESKTOP_STARTUP_TEST_DELAY_MS") {
                        let delay = delay.parse::<u64>().unwrap_or(0).min(60_000);
                        let until = std::time::Instant::now() + std::time::Duration::from_millis(delay);
                        while std::time::Instant::now() < until {
                            progress.checkpoint(startup::StartupPhase::RestoringSessions)?;
                            std::thread::sleep(std::time::Duration::from_millis(50));
                        }
                    }
                }
                progress.checkpoint(startup::StartupPhase::CheckingSessions)?;
                if automatic_background_services_enabled {
                    if let Err(error) = cleanup_orphaned_runtime_processes() {
                        eprintln!("Runtime orphan cleanup warning: {}", error);
                    }

                    // Clean up stale exit files not belonging to any persisted session
                    cleanup_stale_exit_files_except(&session_manager_for_setup);

                    // Validate persisted sessions against actual terminal state
                    session_manager_for_setup.validate_and_reconcile();
                    progress.checkpoint(startup::StartupPhase::RestoringSessions)?;
                    match native_runtime_manager.reconcile_stale_records() {
                        Ok(count) if count > 0 => {
                            eprintln!("Reconciled {} stale native runtime record(s)", count);
                        }
                        Ok(_) => {}
                        Err(error) => eprintln!("Native runtime reconcile warning: {}", error),
                    }
                    if let Err(error) = interactive_manager_for_setup
                        .rehydrate_existing(startup_app.clone(), session_manager_for_setup.clone())
                    {
                        eprintln!("Interactive tmux rehydrate warning: {}", error);
                    }
                    match interactive_manager_for_setup.cleanup_orphaned_tmux_sessions() {
                        Ok(cleaned) if !cleaned.is_empty() => {
                            eprintln!(
                                "Cleaned {} orphaned CCEM tmux target(s): {}",
                                cleaned.len(),
                                cleaned.join(", ")
                            );
                        }
                        Ok(_) => {}
                        Err(error) => eprintln!("Interactive tmux orphan cleanup warning: {}", error),
                    }
                }

                progress.checkpoint(startup::StartupPhase::StartingServices)?;
                proxy_manager_for_setup.set_app_handle(startup_app.clone());
                if automatic_background_services_enabled {
                    tauri::async_runtime::block_on(proxy_manager_for_setup.maybe_start_on_boot());
                } else {
                    eprintln!(
                        "CCEM named dev instance: automatic shared background services are disabled; \
                         set CCEM_DESKTOP_DEV_BACKGROUND_SERVICES=1 for a targeted self-test"
                    );
                }
                // Named dev instances share teams.json with the release app, whose
                // swarms may be running right now.
                if automatic_background_services_enabled || std::env::var_os("CCEM_TEAMS_FILE").is_some() {
                    team::reconcile_after_restart();
                }
                // Debug control servers already use private random endpoints and do
                // not publish the shared descriptor unless explicitly requested.
                if let Err(error) = external_control_manager_for_setup.start(startup_app.clone()) {
                    eprintln!("External control startup warning: {}", error);
                }
                startup_app.state::<Arc<hermes_bridge::HermesBridgeManager>>()
                    .activate(&startup_app, automatic_background_services_enabled);
                // Relay host: only when this instance has its own enabled relay
                // config (named dev instances need CCEM_RELAY_HOST_DIR).
                relay_host_manager_for_setup.start_if_enabled(startup_app.clone());

                // Sync autostart state from settings only for a single-owner run.
                if automatic_background_services_enabled {
                    use tauri_plugin_autostart::ManagerExt;
                    let autostart = startup_app.autolaunch();
                    if startup_settings.auto_start {
                        let _ = autostart.enable();
                    } else {
                        let _ = autostart.disable();
                    }
                }

                if automatic_background_services_enabled {
                    shared_memory::maintenance::start();
                    start_session_monitor(startup_app.clone(), session_manager_for_setup.clone());

                    let cron_app = startup_app.clone();
                    start_cron_scheduler(cron_app, cron_scheduler, unified_session_manager.clone());
                    bot_binding_manager_for_setup.start_request_watcher(
                        startup_app.clone(),
                        unified_session_manager.clone(),
                        native_runtime_manager.clone(),
                        {
                            let bot_binding_manager = bot_binding_manager_for_setup.clone();
                            let wecom_manager = wecom_manager_for_setup.clone();
                            move |infos| {
                                for info in infos {
                                    if info.send_task_card {
                                        let _ = deliver_bot_binding_task_card(
                                            &bot_binding_manager,
                                            &wecom_manager,
                                            &info,
                                        );
                                    }
                                }
                            }
                        },
                    );
                }

                if let Ok(settings) = telegram::read_telegram_settings() {
                    telegram_manager_for_setup.sync_settings(&settings);
                    if automatic_background_services_enabled
                        && settings.enabled
                        && settings
                            .bot_token
                            .as_ref()
                            .is_some_and(|value| !value.trim().is_empty())
                    {
                        if let Err(error) = telegram_manager_for_setup.clone().start(
                            startup_app.clone(),
                            headless_runtime_manager.clone(),
                            interactive_runtime_manager.clone(),
                        ) {
                            eprintln!("Telegram bridge auto-start warning: {}", error);
                        }
                    }
                }

                if let Ok(settings) = weixin::read_weixin_settings() {
                    weixin_manager_for_setup.sync_settings(&settings);
                    if automatic_background_services_enabled
                        && settings.enabled
                        && settings
                            .bot_token
                            .as_ref()
                            .is_some_and(|value| !value.trim().is_empty())
                    {
                        if let Err(error) = weixin_manager_for_setup
                            .clone()
                            .start(startup_app.clone(), headless_runtime_manager.clone())
                        {
                            eprintln!("Weixin bridge auto-start warning: {}", error);
                        }
                    }
                }

                if let Ok(settings) = wecom::read_wecom_settings() {
                    wecom_manager_for_setup.sync_settings(&settings);
                    if automatic_background_services_enabled
                        && settings.enabled
                        && settings.bots.iter().any(|bot| {
                            bot.enabled
                                && !bot.bot_id.trim().is_empty()
                                && bot
                                    .secret
                                    .as_ref()
                                    .is_some_and(|value| !value.trim().is_empty())
                        })
                    {
                        if let Err(error) = wecom_manager_for_setup
                            .clone()
                            .start(startup_app.clone(), headless_runtime_manager.clone())
                        {
                            eprintln!("WeCom bridge auto-start warning: {}", error);
                        }
                    }
                }

                Ok(())
            });
            Ok(())
        })
        .build(desktop_context())
        .expect("error while building tauri application");

    let exit_code = app.run_return(move |app_handle, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = &event {
            // macOS Dock icon click should reopen/show the main window.
            if let Some(window) = app_handle.get_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            return;
        }

        if let RunEvent::ExitRequested { code, api, .. } = &event {
            let restarting = *code == Some(tauri::RESTART_EXIT_CODE);
            let startup_state = app_handle.state::<Arc<startup::StartupState>>().inner().clone();
            if !restarting && !startup_state.is_finished() {
                api.prevent_exit();
                startup::finish_before_exit(startup_state, app_handle.clone(), code.unwrap_or(0));
                return;
            }
            if restarting {
                #[cfg(any(target_os = "macos", windows))]
                {
                    // `restart_app` performs the asynchronous session drain before it requests this
                    // non-preventable Tauri restart event. Keep a synchronous fallback for any future
                    // restart source, but never start worker cleanup after the event loop is committed
                    // to exiting.
                    if !cef_exit_prepare_attempted_for_run.swap(true, Ordering::SeqCst) {
                        if let Err(error) =
                            cef_host_controller_for_exit_prepare.prepare_shutdown_current_thread()
                        {
                            eprintln!("CEF restart preparation warning: {error}");
                        }
                    }
                }
                return;
            }

            let has_active_background_tasks = !FORCE_QUIT.load(Ordering::SeqCst)
                && app_handle
                    .try_state::<Arc<NativeRuntimeManager>>()
                    .is_some_and(|manager| manager.prepare_app_termination(false).is_err());
            if has_active_background_tasks {
                api.prevent_exit();
                if let Some(window) = app_handle.get_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
                let _ = app_handle.emit("native-background-task-app-action", "quit");
                return;
            }

            #[cfg(any(target_os = "macos", windows))]
            {
                if cef_exit_prepare_attempted_for_run.swap(true, Ordering::SeqCst) {
                    return;
                }

                // The native event loop must remain alive while semantic owners ask the UI thread to close
                // exact CEF child surfaces. Prevent this first quit request, drain on a worker, then
                // prepare global CEF shutdown and issue one final quit request.
                api.prevent_exit();
                if let Err(error) = login_browser_surface_manager_for_exit.begin_shutdown() {
                    eprintln!("Login Browser surface shutdown gate warning: {error}");
                }
                let shutdown_app = app_handle.clone();
                let shutdown_sessions = login_browser_session_manager_for_exit.clone();
                let shutdown_cef = cef_host_controller_for_exit_prepare.clone();
                let requested_code = code.unwrap_or(0);
                let spawn_result = std::thread::Builder::new()
                    .name("ccem-login-browser-exit".to_string())
                    .spawn(move || {
                        match shutdown_sessions.shutdown_all() {
                            Ok(report) if !report.failures.is_empty() => eprintln!(
                                "Login Browser exit drain retained {} cleanup-required session(s)",
                                report.failures.len()
                            ),
                            Ok(_) => {}
                            Err(error) => eprintln!("Login Browser exit drain warning: {error}"),
                        }
                        if let Err(error) = shutdown_cef.prepare_shutdown(&shutdown_app) {
                            eprintln!("CEF shutdown preparation warning: {error}");
                        }
                        // A global close may have supplied the missing native terminal callback for a
                        // failed owner. Retry only the retained cleanup records before leaving.
                        if let Ok(report) = shutdown_sessions.shutdown_all() {
                            if !report.failures.is_empty() {
                                eprintln!(
                                    "Login Browser exit left {} profile(s) cleanup-required",
                                    report.failures.len()
                                );
                            }
                        }
                        shutdown_app.exit(requested_code);
                    });
                if let Err(error) = spawn_result {
                    eprintln!("spawn Login Browser exit drain: {error}");
                    // Keep the terminal flag set. Retrying the same worker spawn on the
                    // next ExitRequested event can trap the app in an infinite prevent/exit loop
                    // under thread-resource exhaustion; process exit remains the cleanup fallback.
                    app_handle.exit(requested_code);
                }
                return;
            }
        }

        if let RunEvent::Exit = event {
            telegram_manager_for_run.stop();
            wecom_manager_for_run.stop();
            weixin_manager_for_run.stop();
            interactive_manager_for_run.shutdown_all();
            headless_manager_for_run.shutdown_all();
            let proxy_for_shutdown = proxy_manager_for_run.clone();
            tauri::async_runtime::block_on(async move {
                proxy_for_shutdown.shutdown().await;
            });
            external_control_manager_for_run.shutdown();
            relay_host_manager_for_run.shutdown();
            hermes_bridge_manager_for_run.shutdown();
        }
    });

    #[cfg(any(target_os = "macos", windows))]
    if let Err(error) = cef_host_controller_for_run.finish_shutdown_current_thread() {
        eprintln!("CEF shutdown finalization warning: {error}");
    }
    exit_code
}

#[cfg(test)]
mod tests {
    use super::{
        build_remote_load_args, build_remote_load_stdin_payload,
        collect_environment_router_references, media_kind_for_extension, merge_git_numstat,
        get_workspace_file_diff, native_create_rejection, parse_git_status,
        prepare_workspace_initial_prompt, validate_native_working_dir,
        RemoteEnvConfig, WorkspaceDiffLineKind, WorkspaceGitChangedFile,
    };
    use crate::router::{
        rename_router_config_environment, router_config_environment_references, RouterConfig,
        RouterProfile,
    };
    use crate::user_prompt_display::{
        normalize_user_visible_prompt, WORKSPACE_FILE_PREVIEW_SYSTEM_TIP,
        WRITE_TOOL_LIMIT_SYSTEM_TIP,
    };
    use std::collections::HashMap;

    fn run_test_git(dir: &std::path::Path, args: &[&str]) {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "CCEM Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "CCEM Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[cfg(unix)]
    #[test]
    fn workspace_git_commands_skip_a_hung_fsmonitor() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("create temp repo");
        let hooks = tempfile::tempdir().expect("create hook dir");
        run_test_git(dir.path(), &["init", "-q"]);
        // A fsmonitor that never answers, like the stuck macOS daemon.
        let hook = hooks.path().join("hung-fsmonitor");
        std::fs::write(&hook, "#!/bin/sh\nsleep 60\n").expect("write hook");
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("chmod hook");
        run_test_git(dir.path(), &["config", "core.fsmonitor", hook.to_str().unwrap()]);

        let started = std::time::Instant::now();
        let status = super::run_git_command(dir.path().to_str().unwrap(), &["status", "--porcelain"]);
        assert!(status.is_ok(), "{status:?}");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "git status waited on fsmonitor for {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn workspace_file_diff_can_read_the_latest_commit_after_the_tree_is_clean() {
        let dir = tempfile::tempdir().expect("create temp repo");
        run_test_git(dir.path(), &["init", "-q"]);
        std::fs::write(dir.path().join("sample.txt"), "before\n").expect("write base file");
        run_test_git(dir.path(), &["add", "sample.txt"]);
        run_test_git(dir.path(), &["commit", "-q", "-m", "initial"]);
        std::fs::write(dir.path().join("sample.txt"), "before\nafter\n").expect("write changed file");
        run_test_git(dir.path(), &["add", "sample.txt"]);
        run_test_git(dir.path(), &["commit", "-q", "-m", "update"]);

        let working_dir = dir.path().to_string_lossy().into_owned();
        let working = get_workspace_file_diff(working_dir.clone(), "sample.txt".into(), None)
            .expect("read working diff");
        assert!(working.lines.is_empty(), "the working tree is clean after the commit");
        assert!(working.commit.is_none());

        let committed =
            get_workspace_file_diff(working_dir, "sample.txt".into(), Some(true))
                .expect("read committed diff");
        assert!(committed.commit.is_some(), "the fallback should name the commit");
        assert!(
            committed.lines.iter().any(|line| {
                matches!(line.kind, WorkspaceDiffLineKind::Addition)
                    && line.text.contains("after")
            }),
            "the latest commit diff should contain the committed edit"
        );
    }

    #[test]
    fn test_set_current_env_validates_existence() {
        // 这个测试需要临时配置文件，暂时跳过
        // 实际测试应该在集成测试中进行
    }

    #[test]
    fn test_launch_claude_code_validates_env() {
        // 这个测试需要完整的 Tauri 上下文，暂时跳过
        // 实际测试应该在集成测试中进行
    }

    #[test]
    fn environment_rename_cascades_router_config_references() {
        let mut router = RouterConfig {
            bindings: HashMap::from([("background".into(), "old env".into())]),
            default_allowed_envs: vec!["old env".into(), "new env".into()],
            profiles: vec![RouterProfile {
                id: "profile".into(),
                name: "Profile".into(),
                revision: 1,
                bindings: HashMap::from([("subagent:Explore".into(), "old env".into())]),
                allowed_envs: vec!["old env".into()],
            }],
            ..RouterConfig::default()
        };
        assert_eq!(
            router_config_environment_references(&router, "old env").len(),
            3
        );

        rename_router_config_environment(&mut router, "old env", "new env");

        assert!(router_config_environment_references(&router, "old env").is_empty());
        assert_eq!(
            router.bindings.get("background").map(String::as_str),
            Some("new env")
        );
        assert_eq!(router.default_allowed_envs, vec!["new env"]);
        assert_eq!(
            router.profiles[0]
                .bindings
                .get("subagent:Explore")
                .map(String::as_str),
            Some("new env")
        );
    }

    #[test]
    fn environment_router_references_merge_config_and_native_without_duplicates() {
        let router = RouterConfig {
            bindings: HashMap::from([("background".into(), "target".into())]),
            default_allowed_envs: vec!["target".into()],
            ..RouterConfig::default()
        };

        let references = collect_environment_router_references(
            &router,
            "target",
            vec![
                "native-session:zeta".into(),
                "router.bindings.background".into(),
                "native-session:alpha".into(),
            ],
        );

        assert_eq!(
            references,
            vec![
                "native-session:alpha",
                "native-session:zeta",
                "router.bindings.background",
                "router.defaultAllowedEnvs",
            ]
        );
    }

    #[test]
    fn native_create_rejection_preserves_the_reason_and_migration_retry_signal() {
        let missing_env = "Environment 'removed-env' does not exist";
        assert_eq!(
            native_create_rejection(missing_env.to_string()),
            format!("NATIVE_CREATE_REJECTED: {missing_env}")
        );
        assert_eq!(
            native_create_rejection(crate::codex_migration::PREFLIGHT_CHANGED_ERROR.to_string()),
            crate::codex_migration::PREFLIGHT_CHANGED_ERROR
        );
    }

    #[test]
    fn native_create_accepts_an_existing_directory() {
        let directory = tempfile::tempdir().expect("create working directory");
        assert_eq!(
            validate_native_working_dir(directory.path().to_str().unwrap()),
            Ok(())
        );
    }

    #[test]
    fn native_create_rejects_missing_or_non_directory_projects_before_launch() {
        let directory = tempfile::tempdir().expect("create fixture directory");
        let missing = directory.path().join("removed-project");
        let file = directory.path().join("regular-file");
        std::fs::write(&file, "fixture").expect("create regular file");
        for project in [missing, file] {
            let project = project.to_str().unwrap();
            let error = validate_native_working_dir(project)
                .map_err(native_create_rejection)
                .expect_err("invalid project must be rejected before runtime creation");
            assert!(error.starts_with("NATIVE_CREATE_REJECTED: "));
            assert!(error.contains(project), "include the project that needs correction");
        }
    }

    #[test]
    fn workspace_initial_prompt_includes_preview_guidance_and_optional_write_limit() {
        let prompt = "Update the configuration";
        for limit_write_tools in [false, true] {
            let prepared = prepare_workspace_initial_prompt(prompt, limit_write_tools, None);
            assert!(prepared.starts_with(&format!(
                "<system_tip>{WORKSPACE_FILE_PREVIEW_SYSTEM_TIP}</system_tip>\n\n"
            )));
            assert_eq!(prepared.contains(WRITE_TOOL_LIMIT_SYSTEM_TIP), limit_write_tools);
            assert!(prepared.ends_with(prompt));
            assert_eq!(
                normalize_user_visible_prompt(&prepared),
                Some(prompt.to_string())
            );
        }
    }

    #[test]
    fn workspace_initial_prompt_does_not_start_guidance_only_turns() {
        for prompt in ["", " \n\t"] {
            for limit_write_tools in [false, true] {
                for session_id in [None, Some("existing-session")] {
                    assert_eq!(
                        prepare_workspace_initial_prompt(prompt, limit_write_tools, session_id),
                        prompt
                    );
                }
            }
        }
    }

    #[test]
    fn workspace_initial_prompt_preserves_provider_commands_on_create_and_resume() {
        for prompt in [
            "/compact",
            "/compact retain implementation decisions",
            " \n/compact 保留当前任务状态  ",
            "/context",
            "/clear",
            "/plugin:command arguments",
        ] {
            for limit_write_tools in [false, true] {
                for session_id in [None, Some("existing-session")] {
                    assert_eq!(
                        prepare_workspace_initial_prompt(prompt, limit_write_tools, session_id),
                        prompt
                    );
                }
            }
        }
    }

    #[test]
    fn workspace_initial_prompt_does_not_repeat_preview_guidance_on_resume() {
        let prompt = "Continue the current task\nKeep this line too.";
        assert_eq!(
            prepare_workspace_initial_prompt(prompt, false, Some("existing-session")),
            prompt
        );
        // The environment's write-size advice remains independent of preview guidance.
        let prepared = prepare_workspace_initial_prompt(prompt, true, Some("existing-session"));
        assert!(!prepared.contains(WORKSPACE_FILE_PREVIEW_SYSTEM_TIP));
        assert_eq!(
            prepared,
            format!("<system_tip>{WRITE_TOOL_LIMIT_SYSTEM_TIP}</system_tip>\n\n{prompt}")
        );
        for session_id in [None, Some(""), Some(" \t")] {
            assert_eq!(
                prepare_workspace_initial_prompt(prompt, false, session_id),
                prepare_workspace_initial_prompt(prompt, false, None)
            );
        }
    }

    #[test]
    fn remote_write_tool_limit_defaults_to_disabled_and_reads_enabled_value() {
        let legacy: RemoteEnvConfig = serde_json::from_str("{}").expect("parse legacy remote env");
        assert!(!legacy.limit_write_tools);
        let enabled: RemoteEnvConfig = serde_json::from_str(r#"{"CCEM_LIMIT_WRITE_TOOLS":true}"#)
            .expect("parse enabled remote env");
        assert!(enabled.limit_write_tools);
    }

    // -----------------------------------------------------------------
    // Remote-load credential isolation: argv must never carry the
    // encryption secret or access key. They travel through a stdin
    // pipe instead, so process listings / crash dumps cannot capture them.
    // -----------------------------------------------------------------
    #[test]
    fn remote_load_args_never_carry_credentials() {
        let args = build_remote_load_args("https://example.com/config");

        // The server URL is fine — it is a public address, not a credential.
        assert!(args.contains(&"https://example.com/config".to_string()));

        // No credential flags may appear in argv.
        assert!(!args.iter().any(|a| a == "--secret"));
        assert!(!args.iter().any(|a| a == "--key"));

        // The stdin channel must be requested.
        assert!(args.contains(&"--credentials-stdin".to_string()));

        // JSON output mode stays on so the desktop can parse the result.
        assert!(args.contains(&"--json".to_string()));
    }

    #[test]
    fn remote_load_stdin_payload_carries_credentials_separately() {
        let payload = build_remote_load_stdin_payload("access-key-abc", "encryption-secret-xyz");
        let parsed: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(parsed["secret"], "encryption-secret-xyz");
        assert_eq!(parsed["key"], "access-key-abc");

        // Empty key is omitted — the CLI falls back to secret for auth.
        let payload_no_key = build_remote_load_stdin_payload("", "encryption-secret-xyz");
        let parsed_no_key: serde_json::Value = serde_json::from_str(&payload_no_key).unwrap();
        assert_eq!(parsed_no_key["secret"], "encryption-secret-xyz");
        assert!(parsed_no_key.get("key").is_none() || parsed_no_key["key"].is_null());
    }

    #[test]
    fn remote_load_args_and_stdin_keep_secret_out_of_argv() {
        // End-to-end contract: a real secret value must only appear in the
        // stdin payload, never in the argv vector built for the same call.
        let secret = "sk-ant-secret-DO-NOT-LEAK";
        let key = "access-key-DO-NOT-LEAK";
        let url = "https://example.com/config";

        let args = build_remote_load_args(url);
        let stdin = build_remote_load_stdin_payload(key, secret);

        assert!(!args.iter().any(|a| a.contains(secret)));
        assert!(!args.iter().any(|a| a.contains(key)));
        assert!(stdin.contains(secret));
        assert!(stdin.contains(key));
    }

    #[test]
    fn git_status_parser_keeps_paths_and_rename_destination() {
        assert_eq!(
            parse_git_status(" M alpha.txt\0R  new/报告.md\0old/path.txt\0?? outputs/my report.md\0"),
            vec![("alpha.txt".into(), "M".into()), ("new/报告.md".into(), "R".into()), ("outputs/my report.md".into(), "??".into())]
        );
    }

    #[test]
    fn git_numstat_merges_worktree_and_cached_counts_without_inventing_files() {
        let mut files = HashMap::from([("src/app.ts".to_string(), WorkspaceGitChangedFile {
            path: "src/app.ts".to_string(), status: "M".to_string(), additions: None, deletions: None,
        })]);
        merge_git_numstat(&mut files, "2\t1\tsrc/app.ts\0-\t-\t\0assets/old.png\0assets/logo.png\0");
        merge_git_numstat(&mut files, "3\t4\tsrc/app.ts\0");
        let app = files.get("src/app.ts").unwrap();
        assert_eq!(app.additions, Some(5));
        assert_eq!(app.deletions, Some(5));
        assert_eq!(files.len(), 1);
    }

    #[test]
    fn media_kind_resolver_maps_common_extensions() {
        assert_eq!(
            media_kind_for_extension("screenshot.png"),
            Some(("image", "image/png"))
        );
        assert_eq!(
            media_kind_for_extension("photo.JPG"),
            Some(("image", "image/jpeg"))
        );
        assert_eq!(
            media_kind_for_extension("assets/anim.gif"),
            Some(("image", "image/gif"))
        );
        assert_eq!(
            media_kind_for_extension("icon.svg"),
            Some(("image", "image/svg+xml"))
        );
        assert_eq!(
            media_kind_for_extension("clip.mp4"),
            Some(("video", "video/mp4"))
        );
        assert_eq!(
            media_kind_for_extension("voice.m4a"),
            Some(("audio", "audio/mp4"))
        );
    }

    #[test]
    fn media_kind_resolver_rejects_non_media_extensions() {
        assert_eq!(media_kind_for_extension("README.md"), None);
        assert_eq!(media_kind_for_extension("src/app.tsx"), None);
        assert_eq!(media_kind_for_extension("noext"), None);
        assert_eq!(media_kind_for_extension(""), None);
    }

    #[test]
    fn parse_native_provider_accepts_agy_and_rejects_unknown() {
        assert_eq!(
            super::parse_native_provider("agy").unwrap(),
            super::NativeProvider::Agy
        );
        assert_eq!(
            super::parse_native_provider(" AGY ").unwrap(),
            super::NativeProvider::Agy
        );
        assert!(super::parse_native_provider("unknown").is_err());
    }

    #[test]
    fn validate_agy_custom_path_checks_existing_file_and_allows_reset() {
        assert_eq!(super::validate_agy_custom_path(None).unwrap(), None);
        assert_eq!(
            super::validate_agy_custom_path(Some("   ".into())).unwrap(),
            None
        );

        let dir = std::env::temp_dir().join(format!(
            "ccem-agy-custom-path-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(super::validate_agy_custom_path(Some(dir.to_string_lossy().to_string())).is_err());
        assert!(super::validate_agy_custom_path(Some("/nonexistent/agy/bin".into())).is_err());

        let file = dir.join("agy");
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        let file_str = file.to_string_lossy().to_string();
        assert_eq!(
            super::validate_agy_custom_path(Some(format!("  {file_str}  "))).unwrap(),
            Some(file_str)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

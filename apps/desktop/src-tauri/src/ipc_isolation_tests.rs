use serde_json::json;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::webview::InvokeRequest;
use tauri::Manager;

struct MockChildWebview(tauri::Webview<tauri::test::MockRuntime>);

impl AsRef<tauri::Webview<tauri::test::MockRuntime>> for MockChildWebview {
    fn as_ref(&self) -> &tauri::Webview<tauri::test::MockRuntime> {
        &self.0
    }
}

fn request(command: &str, url: &str, body: serde_json::Value) -> InvokeRequest {
    InvokeRequest {
        cmd: command.to_string(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: url.parse().expect("valid request URL"),
        body: InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: tauri::test::INVOKE_KEY.to_string(),
    }
}

fn local_app_origin() -> &'static str {
    if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    }
}

#[test]
fn trusted_app_acl_manifest_includes_environment_router_references() {
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../gen/schemas/acl-manifests.json"))
            .expect("generated ACL manifest must be valid JSON");
    let allowed = manifest
        .pointer("/__app-acl__/permissions/trusted-app-commands/commands/allow")
        .and_then(serde_json::Value::as_array)
        .expect("trusted app command allowlist");

    assert!(allowed
        .iter()
        .any(|command| { command.as_str() == Some("get_environment_router_references") }));
    assert!(allowed
        .iter()
        .any(|command| { command.as_str() == Some("browser_surface_navigation_action") }));
    for command in [
        "hermes_status",
        "hermes_sessions",
        "hermes_chat_messages",
        "hermes_action",
        "hermes_notification_targets",
    ] {
        assert!(allowed.iter().any(|entry| entry.as_str() == Some(command)));
    }
    assert!(allowed.iter().any(|entry| entry.as_str() == Some("steer_native_session_input_queue")));
    for command in [
        "read_shared_memory",
        "save_shared_memory",
        "tidy_shared_memory",
        "lead_overview",
        "lead_create",
        "lead_update",
        "lead_remove",
        "lead_codex_models",
        "lead_start",
        "lead_save_settings",
        "lead_answer_ask",
        "lead_dismiss_ask",
        "team_overview",
        "team_close",
        "team_resume",
        "team_forget",
    ] {
        assert!(allowed.iter().any(|entry| entry.as_str() == Some(command)), "{command}");
    }
}

fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
    // Keep a single generate_context! expansion in the macOS test binary. Each expansion embeds
    // the same exported Info.plist symbol, so expanding it independently in every test prevents
    // the test harness from linking.
    tauri::test::mock_builder()
        .invoke_handler(tauri::generate_handler![
            super::greet,
            super::get_environment_router_references
        ])
        .build(tauri::generate_context!())
        .expect("build mock CCEM app")
}

#[test]
fn trusted_app_webviews_can_invoke_app_and_core_commands() {
    let app = mock_app();

    for label in ["main", "desktop-pet", "tray-cockpit"] {
        let webview = tauri::WebviewWindowBuilder::new(
            &app,
            label,
            tauri::WebviewUrl::App("index.html".into()),
        )
        .build()
        .unwrap_or_else(|error| panic!("build trusted {label} webview: {error}"));

        let greeting = tauri::test::get_ipc_response(
            &webview,
            request("greet", local_app_origin(), json!({ "name": "IPC test" })),
        )
        .unwrap_or_else(|error| panic!("trusted {label} app command denied: {error}"))
        .deserialize::<String>()
        .expect("deserialize greet response");
        assert_eq!(greeting, "Hello, IPC test! Welcome to CCEM Desktop.");

        tauri::test::get_ipc_response(
            &webview,
            request("plugin:app|version", local_app_origin(), json!({})),
        )
        .unwrap_or_else(|error| panic!("trusted {label} core command denied: {error}"));
    }
}

#[test]
fn remote_browser_child_webview_cannot_invoke_app_or_plugin_commands() {
    let app = mock_app();
    let _main =
        tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::App("index.html".into()))
            .build()
            .expect("build trusted main webview");
    let browser = MockChildWebview(
        app.get_window("main")
            .expect("main window should exist")
            .add_child(
                tauri::WebviewBuilder::new(
                    "browser-ipc-probe",
                    tauri::WebviewUrl::External(
                        "https://example.test".parse().expect("valid external URL"),
                    ),
                ),
                tauri::LogicalPosition::new(0.0, 0.0),
                tauri::LogicalSize::new(320.0, 240.0),
            )
            .expect("build untrusted browser child webview"),
    );

    for origin in ["https://example.test", local_app_origin()] {
        for command in [
            "greet",
            "get_environment_router_references",
            "steer_native_session_input_queue",
            "hermes_status",
            "hermes_sessions",
            "hermes_chat_messages",
            "hermes_notification_targets",
            "hermes_action",
            "plugin:app|version",
        ] {
            let response = tauri::test::get_ipc_response(
                &browser,
                request(command, origin, json!({ "name": "blocked" })),
            );
            let error = response.expect_err("browser IPC must be denied");
            assert!(
                error.to_string().contains("not allowed"),
                "unexpected ACL rejection for {command} from {origin}: {error}"
            );
        }
    }
}

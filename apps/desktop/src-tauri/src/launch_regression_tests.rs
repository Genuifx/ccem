//! The GUI may start with only a minimal PATH. Run each case in a fresh
//! process so HOME, key storage and OnceLock-based discovery stay isolated.
use crate::{config, terminal, tmux::TmuxManager};
use std::{env, fs, os::unix::fs::PermissionsExt, path::Path, process::Command, sync::Arc};
use tauri::Manager;

pub(super) const GUI_HOME: &str = "CCEM_GUI_FIXTURE_HOME";

fn in_gui_home(check: impl FnOnce(&Path)) {
    if let Some(home) = env::var_os(GUI_HOME) {
        let home = Path::new(&home);
        assert_eq!(config::get_ccem_dir(), home.join(".ccem"));
        check(home);
        fs::write(home.join("completed"), []).unwrap();
        return;
    }

    let home = tempfile::Builder::new()
        .prefix("ccem gui ")
        .tempdir()
        .unwrap();
    let output = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            std::thread::current().name().unwrap(),
            "--nocapture",
        ])
        .env_clear()
        .env(GUI_HOME, home.path())
        .env("HOME", home.path())
        .env("SHELL", "/bin/false")
        .env("PATH", home.path().join("bin"))
        .output()
        .unwrap();
    assert!(
        output.status.success() && home.path().join("completed").is_file(),
        "isolated launch fixture failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn script(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, format!("#!/bin/sh\nset -eu\n{body}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn gui_launch_discovers_tools_outside_inherited_path() {
    in_gui_home(|home| {
        let tools = home.join(".local/bin");
        script(&tools.join("ccem"), r#"echo 'ccem/v2.0.0-beta.2' >&2"#);
        script(
            &tools.join("tmux"),
            r#"
            case "$*" in
                *list-sessions*) echo "ccem-test" ;;
                *list-windows*) echo "2|shell|123|1" ;;
                *) exit 1 ;;
            esac
        "#,
        );
        assert!(terminal::is_ccem_launch_supported());
        let windows = TmuxManager::default()
            .list_sessions()
            .expect("a GUI launch must discover tmux outside the inherited PATH");
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].window_index, 2);
        assert_eq!(windows[0].session_attached_clients, 1);
    });
}

#[test]
fn gui_launch_prefers_the_newest_compatible_claude() {
    in_gui_home(|home| {
        let manifest: serde_json::Value =
            serde_json::from_str(include_str!("../resources/claude-runtime-manifest.json")).unwrap();
        let old = semver::Version::parse(manifest["minimumSystemVersion"].as_str().unwrap()).unwrap();
        let new = semver::Version::new(old.major, old.minor, old.patch + 1);
        let first = home.join(".local/bin/claude");
        let preferred = home.join("bin/claude");
        for (path, version) in [(&first, old), (&preferred, new)] {
            script(
                path,
                &format!(
                    r#"case "$1" in
                        --version) echo '{version} (Claude Code)' ;;
                        --help) echo '--input-format --output-format --permission-mode --resume' ;;
                        *) exit 1 ;;
                    esac"#
                ),
            );
        }
        let mut env = std::collections::HashMap::new();
        let path = terminal::prepare_claude_runtime_env(&mut env).unwrap();
        assert_eq!(Path::new(&path), preferred);
        assert_eq!(env.get("CCEM_CLAUDE_PATH"), Some(&path));
    });
}

#[test]
fn gui_launch_compares_codex_versions_across_install_locations() {
    in_gui_home(|home| {
        let preferred = home.join("bin/codex");
        script(&home.join(".local/bin/codex"), "echo 'codex-cli 1.2.0-beta.2'");
        script(&preferred, "echo 'codex-cli 1.2.0-beta.10'");
        assert_eq!(terminal::resolve_codex_path().as_deref(), preferred.to_str());
    });
}

#[test]
fn gui_launch_discovers_codex_in_the_user_applications_folder() {
    in_gui_home(|home| {
        let bundled = home.join("Applications/Codex.app/Contents/Resources/codex");
        script(&bundled, "echo 'codex-cli 1.2.0'");
        assert_eq!(terminal::resolve_codex_path().as_deref(), bundled.to_str());
    });
}

#[test]
fn iterm_arrangement_accepts_wire_layouts_and_sends_named_move_arguments() {
    in_gui_home(|home| {
        // Capture the AppleScript argument without contacting iTerm.
        script(&home.join("bin/osascript"), r#"printf '%s' "$2""#);
        let sessions = ["a", "b", "c", "d"].map(|id| terminal::ArrangeSessionInfo {
            window_id: id.into(),
            iterm_session_id: Some(id.into()),
        });
        for (layout, moves) in [
            ("horizontal2", 1),
            ("vertical2", 1),
            ("grid4", 3),
            ("left_main3", 2),
        ] {
            let layout = serde_json::from_value(serde_json::json!(layout)).unwrap();
            let script = terminal::arrange_iterm_sessions(&sessions, &layout).unwrap();
            let calls = script
                .lines()
                .filter(|line| line.contains("iterm2.move_session("))
                .collect::<Vec<_>>();
            assert_eq!(calls.len(), moves);
            for call in calls {
                assert!(
                    call.contains("session: ") && call.contains("destination: "),
                    "{call}"
                );
                assert!(
                    call.contains("vertical: true, before: false")
                        || call.contains("vertical: false, before: true"),
                    "{call}"
                );
            }
        }
    });
}

#[test]
fn gui_environment_selection_roundtrips_through_disk_and_child_launch() {
    in_gui_home(|home| {
        let sessions = Arc::new(crate::SessionManager::default());
        let router = Arc::new(crate::router::RouterManager::new(Default::default()));
        let proxy = crate::ProxyDebugManager::new(sessions.clone(), router).unwrap();
        let app = tauri::test::mock_builder()
            .manage(Arc::new(config::EnvironmentMutationCoordinator::default()))
            .manage(sessions)
            .manage(proxy)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();

        // Read a CLI-written configuration lacking optional desktop fields.
        fs::write(config::get_config_path(), r#"{"defaultMode":"readonly"}"#).unwrap();
        assert_eq!(crate::resolve_effective_perm_mode(None), "readonly");
        assert_eq!(
            crate::resolve_effective_perm_mode(Some("safe".into())),
            "safe"
        );
        let working_dir = home.join("project path");
        fs::create_dir(&working_dir).unwrap();
        crate::set_default_working_dir(Some(working_dir.to_str().unwrap().into())).unwrap();
        assert_eq!(
            Path::new(&crate::resolve_headless_working_dir(None)),
            working_dir
        );

        let token = "fixture-token";
        crate::add_environment(
            "test".into(),
            "https://example.invalid".into(),
            Some(token.into()),
            "model".into(),
            None,
            None,
            None,
            None,
            None,
            None,
            app.state(),
        )
        .unwrap();
        assert!(!fs::read_to_string(config::get_config_path())
            .unwrap()
            .contains(token));
        let envs = tauri::async_runtime::block_on(crate::get_environments(app.state())).unwrap();
        assert_eq!(envs["test"].auth_token.as_deref(), Some(token));
        crate::set_current_env("test".into(), app.state()).unwrap();
        assert!(crate::set_current_env("missing".into(), app.state()).is_err());
        assert_eq!(
            config::read_config().unwrap().current.as_deref(),
            Some("test")
        );

        let tool = home.join("bin/claude");
        script(&tool, r#"printf '%s' "${ANTHROPIC_AUTH_TOKEN:-}""#);
        let mut child = crate::skills::configured_skill_search_command(
            tool.to_str().unwrap(),
            &Default::default(),
            "/usr/bin:/bin",
            "find a skill",
        );
        assert_eq!(child.get_current_dir(), Some(working_dir.as_path()));
        assert_eq!(child.output().unwrap().stdout, token.as_bytes());

        let error = tauri::async_runtime::block_on(crate::launch_claude_code(
            app.state(),
            app.state(),
            "missing".into(),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        ))
        .unwrap_err();
        assert!(error.contains("missing"), "{error}");
    });
}

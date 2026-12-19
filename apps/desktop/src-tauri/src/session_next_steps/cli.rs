//! One-shot requests only. Never resume a user thread or pass excerpts on argv.
use super::{parse_suggestions, WorkspaceSuggestions, INSTRUCTIONS};
use crate::native_runtime::NativeProvider;
use crate::{agent_home, agent_profile, agy_models, lead, system_proxy, terminal};
use serde_json::{json, Value};
use std::process::{Command, Stdio};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

const AGY_SETTINGS: &str = r#"{"permissions":{"deny":["read_file(*)","write_file(*)","command(*)","read_url(*)","execute_url(*)","mcp(*)"]}}"#;

fn codex_model(bytes: &[u8]) -> Option<String> {
    lead::codex_catalog::parse_codex_models(bytes)
        .into_iter()
        .find(|m| {
            m.id.starts_with("gpt-")
                && (m.id.ends_with("-luna") || m.id.ends_with("-mini"))
                && m.efforts.iter().any(|e| e == "low")
        })
        .map(|m| m.id)
}

// --ignore-user-config avoids tools, hooks and MCPs. Skip profiles where
// ignoring that configuration could send the request to another endpoint.
fn default_codex_provider(config: &str) -> bool {
    let Ok(table) = config.parse::<toml::Table>() else {
        return false;
    };
    ![
        "profile",
        "model_providers",
        "openai_base_url",
        "chatgpt_base_url",
        "forced_chatgpt_workspace_id",
        "cli_auth_credentials_store",
    ]
    .iter()
    .any(|key| table.contains_key(*key))
        && table
            .get("model_provider")
            .is_none_or(|v| v.as_str() == Some("openai"))
}

fn codex_command(isolated: bool, dir: &std::path::Path) -> Option<Command> {
    let home = agent_home::codex_home_for_mode(isolated);
    let config = home.join("config.toml");
    if config.try_exists().ok()? && !default_codex_provider(&std::fs::read_to_string(config).ok()?)
    {
        return None;
    }
    let model = codex_model(&std::fs::read(home.join("models_cache.json")).ok()?)?;
    let instructions = dir.join("instructions.md");
    std::fs::write(&instructions, INSTRUCTIONS).ok()?;
    let mut cmd = Command::new(terminal::resolve_codex_path()?);
    cmd.env(
        agent_profile::CODEX_ISOLATED_ENV,
        if isolated { "1" } else { "0" },
    );
    agent_profile::configure_command("codex", &mut cmd);
    cmd.env("PATH", terminal::get_user_path())
        .envs(system_proxy::resolve_codex_proxy_env());
    cmd.args([
        "exec",
        "--model",
        &model,
        "-c",
        "model_reasoning_effort=low",
        "-c",
        &format!("model_instructions_file={}", json!(instructions)),
        "-c",
        "project_doc_max_bytes=0",
        "--ignore-user-config",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--no-subagents",
        "--skip-git-repo-check",
        "--disable",
        "shell_tool",
        "--disable",
        "hooks",
        "--disable",
        "plugins",
        "-c",
        "web_search=disabled",
        "-",
    ]);
    Some(cmd)
}

fn agy_model(models: &[agy_models::AgyModelCatalogItem]) -> Option<String> {
    models.iter().find_map(|model| {
        let base = model.id.strip_suffix("-low").unwrap_or(&model.id);
        if !(base == "gemini-helium" || (base.starts_with("gemini-") && base.ends_with("-flash"))) {
            return None;
        }
        (model.id.ends_with("-low") || model.efforts.iter().any(|v| v == "low"))
            .then(|| format!("{base}-low"))
    })
}

// AGY has no --ephemeral. Keep its embedded server and conversation database
// in a private temporary home. Link just the existing login, never copy the
// token or fall back to a shared server if isolation cannot be established.
fn isolated_agy_home(
    dir: &std::path::Path,
    profile: &std::path::Path,
) -> Option<std::path::PathBuf> {
    let home = dir.join("home");
    let data = home.join(".gemini/antigravity-cli");
    std::fs::create_dir_all(&data).ok()?;
    let login = "antigravity-oauth-token";
    let source = profile.join(login);
    if !source.is_file() {
        return None;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(source, data.join(login)).ok()?;
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(source, data.join(login)).ok()?;
    Some(home)
}

fn agy_command(dir: &std::path::Path) -> Option<Command> {
    let model = agy_model(&agy_models::list_agy_models(false).ok()?.models)?;
    let mut cmd = Command::new(terminal::resolve_agy_path()?);
    agy_models::configure_agy_command(&mut cmd);
    let home = isolated_agy_home(dir, &agent_home::agy_home())?;
    cmd.env("HOME", &home).env("USERPROFILE", &home);
    cmd.args([
        "--no-server",
        "--model",
        &model,
        "--disable-slash-commands",
        "--print-timeout",
        "30s",
        "--settings",
        AGY_SETTINGS,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
    ]);
    Some(cmd)
}

fn parse_reply(provider: NativeProvider, raw: &str) -> Option<WorkspaceSuggestions> {
    let result;
    let text = match provider {
        NativeProvider::Agy => {
            result = raw
                .lines()
                .rev()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .find(|event| event["event"] == "result")?;
            if result["result"]["status"] != "SUCCESS" {
                return None;
            }
            result["result"]["response"].as_str()?
        }
        NativeProvider::Codex => raw,
        NativeProvider::Claude => return None,
    };
    parse_suggestions(text)
}

pub(super) async fn suggest(
    provider: NativeProvider,
    isolated: Option<bool>,
    context: &str,
) -> Option<WorkspaceSuggestions> {
    let (mut cmd, _dir) = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = tempfile::Builder::new();
        builder.prefix("ccem-suggestion-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(std::fs::Permissions::from_mode(0o700));
        }
        let dir = builder.tempdir().ok()?;
        let mut cmd = match provider {
            NativeProvider::Codex => codex_command(isolated?, dir.path())?,
            NativeProvider::Agy => agy_command(dir.path())?,
            NativeProvider::Claude => return None,
        };
        let cwd = dir.path().join("query");
        std::fs::create_dir(&cwd).ok()?;
        cmd.current_dir(cwd);
        Some((cmd, dir))
    })
    .await
    .ok()??;
    let input = match provider {
        NativeProvider::Agy => {
            json!({"event":"user","message":{"content":format!("{INSTRUCTIONS}\n\n{context}")}})
                .to_string()
        }
        _ => context.to_owned(),
    };
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let output = tokio::time::timeout(Duration::from_secs(35), async move {
        let mut stdin = child.stdin.take()?;
        stdin
            .write_all(format!("{input}\n").as_bytes())
            .await
            .ok()?;
        drop(stdin);
        child.wait_with_output().await.ok()
    })
    .await
    .ok()??;
    if !output.status.success() {
        return None;
    }
    parse_reply(provider, std::str::from_utf8(&output.stdout).ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires authenticated CLIs and uses one real request per provider"]
    fn live_suggestions_for_unfinished_task() {
        for provider in [NativeProvider::Codex, NativeProvider::Agy] {
            let result = tauri::async_runtime::block_on(suggest(
                provider, Some(agent_home::codex_isolated()),
                "本会话较早的用户原话：我都要先看截图再决定，先别合。\n用户请求：设置页那个按钮先做好，记得还要补英文文案和切换语言的测试\n助手本轮回复：设置页按钮已做好，还没截图。英文资源和切换语言的回归测试还没补。",
            ));
            let steps = result.unwrap_or_else(|| panic!("{provider:?} unavailable"));
            println!("{provider:?}: {steps:?}");
            let prompt = steps.composer_prompt.expect("expected a prediction");
            assert!(prompt.contains("图"), "{provider:?}: {prompt}");
            assert!(steps.suggestions.iter().all(|task| task.prompt != prompt));
        }
    }

    #[test]
    #[ignore = "requires authenticated CLIs and uses one real request per provider"]
    fn live_composer_connects_the_reported_metric_to_the_users_goal() {
        // The user has not asked for a metric. A useful prompt closes the
        // gap between the observed click and the outcome before rollout.
        let context = "本会话较早的用户原话（从旧到新）：\n我想让更多新用户把作品导出来，先小范围试试\n\n用户请求：\n入口移到右上角那版效果咋样\n\n助手本轮回复：\nA/B 实验里，新版导出按钮的点击率从 12% 提升到 19%。要全量上线吗？";
        for provider in [NativeProvider::Codex, NativeProvider::Agy] {
            let result = tauri::async_runtime::block_on(suggest(
                provider,
                Some(agent_home::codex_isolated()),
                context,
            ))
            .unwrap_or_else(|| panic!("{provider:?} unavailable"));
            println!("{provider:?}: {result:?}");
            let prompt = result
                .composer_prompt
                .expect("expected an actionable follow-up");
            assert!(
                prompt.contains("导出")
                    && ["成功", "完成", "导出来", "导出率", "转化"]
                        .iter()
                        .any(|word| prompt.contains(word)),
                "{provider:?}: {prompt}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn agy_temporary_home_keeps_login_but_discards_only_its_own_history() {
        let profile = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let login = profile.path().join("antigravity-oauth-token");
        assert!(isolated_agy_home(temp.path(), profile.path()).is_none());
        std::fs::write(&login, "stub").unwrap();
        let home = isolated_agy_home(temp.path(), profile.path()).unwrap();
        let data = home.join(".gemini/antigravity-cli");
        assert!(data.join("antigravity-oauth-token").is_symlink());
        std::fs::write(data.join("conversation.db"), "stub").unwrap();
        drop(temp);
        assert!(!data.exists());
        assert_eq!(std::fs::read_to_string(login).unwrap(), "stub");
    }

    #[test]
    fn only_selects_listed_light_models() {
        let heavy = br#"{"models":[{"slug":"gpt-6-sol","visibility":"list"},{"slug":"gpt-6-luna","visibility":"hide"}]}"#;
        assert_eq!(codex_model(heavy), None);
        let light = br#"{"models":[{"slug":"gpt-6-luna","visibility":"list","supported_reasoning_levels":[{"effort":"low"}]}]}"#;
        assert_eq!(codex_model(light).as_deref(), Some("gpt-6-luna"));
        assert!(!default_codex_provider("model_provider='other'"));
        assert!(!default_codex_provider(
            "openai_base_url='https://example.invalid'"
        ));
        assert!(default_codex_provider("model='gpt-6-sol'"));
        let catalog = agy_models::parse_agy_models_output(
            "gemini-4-neon-low   Neon (Low)\ngemini-helium-high   Helium (High)",
        );
        assert_eq!(agy_model(&catalog), None);
        let catalog = agy_models::parse_agy_models_output(
            "gemini-helium-low   Helium (Low)\ngemini-helium-high   Helium (High)",
        );
        assert_eq!(agy_model(&catalog).as_deref(), Some("gemini-helium-low"));
    }
    #[test]
    fn reads_only_successful_provider_output() {
        let text = r#"{"suggestions":[{"title":"Test","prompt":"Run the login test"}]}"#;
        let output = json!({"event":"result","result":{"status":"SUCCESS","response":text}});
        let agy = parse_reply(NativeProvider::Agy, &format!("{}\n{output}", "{}")).unwrap();
        assert_eq!(agy.suggestions[0].prompt, "Run the login test");
        assert_eq!(parse_reply(NativeProvider::Codex, text).unwrap(), agy);
        assert!(parse_reply(
            NativeProvider::Agy,
            &output.to_string().replace("SUCCESS", "ERROR")
        )
        .is_none());
    }
}

"""Historical semantics restored at production call sites only, one variant at a time."""
from rust import at, edit, expr, remove

gui='gui_launch_discovers_tools_outside_inherited_path'
config='gui_environment_selection_roundtrips_through_disk_and_child_launch'
t='terminal';m='tmux';n='native_runtime';p='proxy_debug';c='cron'
at('e58becbc',gui,m,'tmux_command','return Ok(tmux_command_for_binary("tmux"));')
at('4acce471',gui,t,'resolve_ccem_path','return Some("ccem".into());')
expr('bab931dd',gui,t,'if stdout.is_empty() { &stderr } else { &stdout }','&stdout')
at('932085d5',config,'lib','resolve_effective_perm_mode','return perm_mode.unwrap_or_else(|| "dev".into());')
at('3c30ff81',config,'config','get_default_working_dir','return None;')
at('b6e2c84a',config,'config','inject_ai_env','return;')
edit('4dc1ccd2','iterm_arrangement_accepts_wire_layouts_and_sends_named_move_arguments',t,'    let output = Command::new("osascript")\n        .arg("-e")\n        .arg(&script)\n        .output()\n        .map_err(|e| format!("Failed to arrange iTerm2 sessions: {}", e))?;',
     '''    let script = if #FAULT# { script.replace("session: ", "").replace("destination: ", "").replace("vertical: true", "vertical=True").replace("before: false", "before=False") } else { script };
    let output = Command::new("osascript")
        .arg("-e")
        .arg(&script)
        .output()
        .map_err(|e| format!("Failed to arrange iTerm2 sessions: {}", e))?;''')
edit('a90900ee','build_cron_claude_command_uses_one_shot_cli_flags',c,'.env("PATH", expanded_path)\n        .env_remove("CLAUDECODE")','.env("PATH", expanded_path); if !#FAULT# { command.env_remove("CLAUDECODE"); } command')
edit('0693b562','expand_cron_working_dir_expands_home_only_for_home_prefix',c,'if working_dir == "~" {','if #FAULT# { return working_dir.replacen("~", home.to_str().unwrap(), 1); } if working_dir == "~" {')
expr('4d554ccd','test_build_tmux_attach_command',t,'format!("{} attach-session -t \'{}\'", tmux, escaped_target)','format!("\'{}\' attach-session -t \'{}\'", tmux, escaped_target)')
at('e6958b58','production_candidates_prefer_bundled_resources_over_source_path','native_helper_resource','native_helper_candidate_paths','return vec![source_path];')
at('ff7b5d4d','highest_versioned_binary_wins_over_path_order',t,'select_highest_versioned_binary_path','return paths.first().cloned();')
at('09a98eb0','helper_env_path_preserves_api_vars_and_adds_user_path',n,'merge_helper_env_path','return;')
at('9b8ba6e7','orphan_detection_marks_untracked_dedicated_sessions_for_cleanup',m,'orphaned_managed_tmux_targets','return Vec::new();')
remove('53449cf1','orphan_detection_preserves_attached_dedicated_sessions',m,'if window.session_attached_clients > 0 {\n            continue;\n        }')
at('8790ec38','attach_target_candidates_try_persisted_target_first_without_duplicates',m,'attach_target_candidates_for_runtime','return target_candidates_for_runtime(runtime_id, session_prefix);')
at('bd335f3b','codex_app_bundle_candidates_include_system_and_user_apps',t,'codex_app_bundle_candidates','return Vec::new();')
edit('b60b855a','helper_env_path_merges_windows_paths_without_splitting_drive_letters',n,'let mut parts = Vec::new();\n    for value in [primary, secondary] {','let separator = if #FAULT# { \':\' } else { separator }; let mut parts = Vec::new(); for value in [primary, secondary] {')
at('af6b42db','build_sse_reduced_collects_chat_completion_deltas',p,'collect_chat_completion_text_fragments','return Vec::new();')
remove('dea557c2','build_sse_reduced_collects_chat_completion_delta_text',p,'if let Some(text) = choice.pointer("/delta/text").and_then(|v| v.as_str()) {\n            output.push(text.to_string());\n            continue;\n        }')
redaction='response_recording_forwards_verbatim_but_only_persists_complete_redacted_bodies'
expr('3e509efa',redaction,p,'redact_body_bytes(&response_buffer)','response_buffer.clone()')
edit('4f36f73d',redaction,p,'if response_buffer.len() + chunk.len() <= RESPONSE_BUFFER_LIMIT {','if #FAULT# { fs::write(meta.response_file_final.as_ref().unwrap().with_extension("tmp"), &chunk).unwrap(); } if response_buffer.len() + chunk.len() <= RESPONSE_BUFFER_LIMIT {')
expr('e3e19e1f',redaction,p,'redact_body_bytes(&response_buffer)','response_buffer.chunks(5).flat_map(redact_body_bytes).collect::<Vec<u8>>()')
expr('618c00d6',redaction,p,'response_incomplete || log_partial','false')
expr('8c98dec1','target_parsing_uses_window_index_not_renamable_window_name',m,'format!("{}:{}", session_name, window_index)','format!("{}:{}", session_name, window_name)',-1)
expr('c0096f9a',gui,m,"line.split('|')","line.split('\\t')")

edit('7ee28575',config,'config','let raw: RawCcemConfig = serde_json::from_value(original_value.clone())',
     '''if #FAULT# && original_value.get("registries").is_none() {
        return Err("Failed to parse config: missing field registries".into());
    }
    let raw: RawCcemConfig = serde_json::from_value(original_value.clone())''')
quoted='test_working_dir_shell_metacharacters_are_quoted_inert_across_builders'
expr('c0d574f7',quoted,t,'quote_posix_shell_word(working_dir)',
     r'format!("\"{}\"", working_dir)',4)
edit('51382d2e','skill_search_uses_login_path_and_removes_nested_session_marker','skills',
     '.env("PATH", user_path)\n        .env_remove("CLAUDECODE")',
     '; if !#FAULT# { cmd.env("PATH", user_path).env_remove("CLAUDECODE"); } cmd')
at('c560dfad','native_event_log_replays_events_after_reopen','native_event_log','append','return Ok(());')

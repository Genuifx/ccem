"""Historical semantics restored at production call sites only, one variant at a time."""
from evidence import CASES, git
from rust import SOURCE, at, edit, expr, remove, texts

gui = 'gui_launch_discovers_tools_outside_inherited_path'
config = 'gui_environment_selection_roundtrips_through_disk_and_child_launch'

at('e58becbc', gui, 'tmux',
     'tmux_command','return Ok(tmux_command_for_binary("tmux"));')
at('4acce471', gui, 'terminal',
     'resolve_ccem_path','return Some("ccem".into());')
expr('bab931dd', gui, 'terminal',
     'if stdout.is_empty() { &stderr } else { &stdout }','&stdout')
at('932085d5', config,'lib','resolve_effective_perm_mode','return perm_mode.unwrap_or_else(|| "dev".into());')
at('3c30ff81', config,'config','get_default_working_dir','return None;')
remove('b6e2c84a', config,'skills','config::inject_ai_env(&mut cmd);')
edit('4dc1ccd2', 'iterm_arrangement_accepts_wire_layouts_and_sends_named_move_arguments', 'terminal',
     '    let output = Command::new("osascript")\n        .arg("-e")\n        .arg(&script)\n        .output()\n        .map_err(|e| format!("Failed to arrange iTerm2 sessions: {}", e))?;',
     '''    let script = if #FAULT# { script.replace("session: ", "").replace("destination: ", "").replace("vertical: true", "vertical=True").replace("before: false", "before=False") } else { script };
    let output = Command::new("osascript")
        .arg("-e")
        .arg(&script)
        .output()
        .map_err(|e| format!("Failed to arrange iTerm2 sessions: {}", e))?;''')
edit('a90900ee', 'build_cron_claude_command_uses_one_shot_cli_flags', 'cron',
     '.env("PATH", expanded_path)\n        .env_remove("CLAUDECODE")','.env("PATH", expanded_path); if !#FAULT# { command.env_remove("CLAUDECODE"); } command')
edit('0693b562', 'expand_cron_working_dir_expands_home_only_for_home_prefix', 'cron',
     'if working_dir == "~" {','if #FAULT# { return working_dir.replacen("~", home.to_str().unwrap(), 1); } if working_dir == "~" {')
expr('4d554ccd', 'test_build_tmux_attach_command', 'terminal',
     'format!("{} attach-session -t \'{}\'", tmux, escaped_target)','format!("\'{}\' attach-session -t \'{}\'", tmux, escaped_target)')
at('e6958b58', 'production_candidates_prefer_bundled_resources_over_source_path','native_helper_resource','native_helper_candidate_paths','return vec![source_path];')
# The Claude launcher now has its own resolver. Restore first-found selection
# in the live probe loop, not in the old generic version helper.
edit('ff7b5d4d', 'gui_launch_prefers_the_newest_compatible_claude', 'claude_runtime',
     'for candidate in probed {', 'for candidate in probed { if #FAULT# { best = candidate; break; }')
at('09a98eb0', 'helper_env_path_preserves_api_vars_and_adds_user_path', 'native_runtime',
     'merge_helper_env_path','return;')
at('9b8ba6e7', 'orphan_detection_marks_untracked_dedicated_sessions_for_cleanup', 'tmux',
     'orphaned_managed_tmux_targets','return Vec::new();')
remove('53449cf1', 'orphan_detection_preserves_attached_dedicated_sessions', 'tmux',
     'if window.session_attached_clients > 0 {\n            continue;\n        }')
at('8790ec38', 'attach_target_candidates_try_persisted_target_first_without_duplicates', 'tmux',
     'attach_target_candidates_for_runtime','return target_candidates_for_runtime(runtime_id, session_prefix);')
remove('bd335f3b', 'gui_launch_discovers_codex_in_the_user_applications_folder', 'terminal',
       'candidates.extend(codex_app_bundle_candidates(&home));')
edit('b60b855a', 'helper_env_path_merges_windows_paths_without_splitting_drive_letters', 'native_runtime',
     'let mut parts = Vec::new();\n    for value in [primary, secondary] {','let separator = if #FAULT# { \':\' } else { separator }; let mut parts = Vec::new(); for value in [primary, secondary] {')
at('af6b42db', 'build_sse_reduced_collects_chat_completion_deltas', 'proxy_debug',
     'collect_chat_completion_text_fragments','return Vec::new();')
remove('dea557c2', 'build_sse_reduced_collects_chat_completion_delta_text', 'proxy_debug',
     'if let Some(text) = choice.pointer("/delta/text").and_then(|v| v.as_str()) {\n            output.push(text.to_string());\n            continue;\n        }')
redaction = 'response_recording_forwards_verbatim_but_only_persists_complete_redacted_bodies'
expr('3e509efa', redaction, 'proxy_debug',
     'redact_body_bytes(&response_buffer)','response_buffer.clone()')
# Success-only cleanup left an unredacted temp file on disconnect (#208).
edit('4f36f73d', redaction, 'proxy_debug',
     'let body_unsafe = response_incomplete || log_partial;',
     '''if #FAULT# && response_incomplete {
        fs::write(meta.response_file_final.as_ref().unwrap().with_extension("tmp"), &response_buffer).unwrap();
     }
     let body_unsafe = response_incomplete || log_partial;''')
# Replay the two successive spool policies. Even a pre-redacted chunk can
# contain a fragment of a secret when JSON crosses a stream boundary.
for commit, data in [('1ed74501', 'chunk.to_vec()'), ('e3e19e1f', 'redact_body_bytes(&chunk)')]:
    before = 'if response_buffer.len() + chunk.len() <= RESPONSE_BUFFER_LIMIT {'
    edit(commit, redaction, 'proxy_debug',
         before,
         'if #FAULT# { fs::write(meta.response_file_final.as_ref().unwrap().with_extension("tmp"), '
         + data + ').unwrap(); } ' + before)
expr('618c00d6', redaction, 'proxy_debug',
     'response_incomplete || log_partial','false')
expr('8c98dec1', 'target_parsing_uses_window_index_not_renamable_window_name', 'tmux',
     'format!("{}:{}", session_name, window_index)', 'format!("{}:{}", session_name, window_name)', 2)
expr('c0096f9a', gui, 'tmux',
     "line.split('|')","line.split('\\t')")

edit('7ee28575', config,'config','let raw: RawCcemConfig = serde_json::from_value(original_value.clone())',
     '''if #FAULT# {
        #[derive(serde::Deserialize)]
        struct RequiredRegistries {
            #[serde(rename = "registries")]
            _registries: HashMap<String, RawEnvConfig>,
        }
        serde_json::from_value::<RequiredRegistries>(original_value.clone())
            .map_err(|error| error.to_string())?;
    }
    let raw: RawCcemConfig = serde_json::from_value(original_value.clone())''')
quoted = 'test_working_dir_shell_metacharacters_are_quoted_inert_across_builders'
expr('c0d574f7', quoted, 'terminal',
     'quote_posix_shell_word(working_dir)',
     r'format!("\"{}\"", working_dir)',4)
edit('51382d2e', 'skill_search_uses_login_path_and_removes_nested_session_marker','skills',
     '.env("PATH", user_path)\n        .env_remove("CLAUDECODE")',
     '; if !#FAULT# { cmd.env("PATH", user_path).env_remove("CLAUDECODE"); } cmd')
at('c560dfad', 'native_event_log_replays_events_after_reopen','native_event_log','append','return Ok(());')

# Bind later examples directly to the index. No lookups by line number.


def case(i, file=None, test=None):
    row = CASES[i]
    path = file or row["path"].split("src-tauri/src/")[-1].removesuffix(".rs")
    name = test or row["check_or_reason"].split(" [jobs ")[0].split("::")[-1]
    return row["commit"][:8], name, path


# Hourly totals used to include all providers. The old week buckets began on Sunday.
remove(*case(45), '''if source_filter.is_some_and(|filter| bucket.source != filter) {
            continue;
        }''', 2)
expr(*case(122), 'jan1.weekday().num_days_from_monday()', 'jan1.weekday().num_days_from_sunday()')
remove(*case(59), r'owned_steps.push(("\t".to_string(), Duration::from_millis(120)));')
edit(*case(63), 'if record.status == "error" && !is_native_terminal_status(&next_status) {',
     'if !#FAULT# && record.status == "error" && !is_native_terminal_status(&next_status) {')
expr(*case(65, test='project_index_uses_the_first_request_in_both_sdk_and_cli_transcripts'),
     'content.as_str().filter(|text| !text.trim().is_empty())', 'None')

expr(*case(68), 'dedupe_provenance_alias_history_sessions(sessions, records)', 'sessions')
edit(*case(69), 'fn helper_output_reports_initialization_failure(line: &str) -> bool {',
     '''fn skip_initial_images(images: &Option<&[PromptImage]>) -> bool {
        #FAULT# || images.is_none()
    }
    fn helper_output_reports_initialization_failure(line: &str) -> bool {''')
edit(*case(69), '''#[serde(skip_serializing_if = "Option::is_none")]
        initial_images: Option<&'a [PromptImage]>,''',
     '''#[serde(skip_serializing_if = "skip_initial_images")]
        initial_images: Option<&'a [PromptImage]>,''')
edit(*case(77, 'jsonl_watcher', 'assistant_jsonl_line_accepts_sdk_string_content'),
     'Some(Value::String(text)) => {', 'Some(Value::String(text)) if !#FAULT# => {')
at(*case(79), 'append_interactive_prompt_response_event', 'return Ok(());')
at(*case(110), 'is_context_usage_probe_error', 'return false;')
edit(*case(116), 'if !is_current {\n            if errors.is_empty() {',
     'if !#FAULT# && !is_current {\n            if errors.is_empty() {')
at(*case(118), 'is_recoverable_native_helper_error', 'return false;')
at(*case(139), 'should_skip_claude_conversation_message', 'return false;')

# Native launch, handoff and history. Use the surviving path, including fake terminal captures.
edit(*case(150, test="pending_handoff_gates_query_mutations_until_session_meta_completes_it"),
     'if record.provider_session_id.is_some() {\n            drop(_reconnect_guard);',
     '''if #FAULT# && record.provider_session_id.is_none() {
         return Err("Session id is not ready for terminal handoff yet".into());
     }
     if record.provider_session_id.is_some() {
            drop(_reconnect_guard);''')
at(*case(151), 'enrich_subagent_records', 'return;')
edit(*case(152), 'format!(\n        r#"你是企业微信机器人普通用户准入审核器',
     'let policy = if #FAULT# { "" } else { policy }; format!(\n        r#"你是企业微信机器人普通用户准入审核器')
edit(*case(155), 'if pending_handoff_terminal.is_some()\n                    && self.current_record',
     'if !#FAULT# && pending_handoff_terminal.is_some()\n                    && self.current_record')
expr(*case(159, test="gui_launch_compares_codex_versions_across_install_locations"),
     'select_highest_versioned_binary(collect_binary_candidates("codex", &candidates))',
     'resolve_binary_path("codex", &candidates).map(|path| VersionedBinarySelection { path, version: None })')
at(*case(168, test="launch_healthcheck_captures_exited_pane_and_cleans_session"),
   'verify_target_survived_launch', 'return self.inspect_target(target);')
# The original scanner had neither a visited-directory nor a file identity check.
expr(*case(185), 'normalized_existing_or_raw(dir)', 'dir.to_path_buf()')
expr(*case(185), 'normalized_existing_or_raw(&skill_file)', 'skill_file')
at(*case(186), 'resolve_cron_env_name', 'return config::read_config().ok().and_then(|cfg| cfg.current);')
at(*case(196, 'bot_binding'), 'claim_native_relay', 'return true;')
at(*case(203), 'resolve_workspace_path', 'return Ok(std::path::Path::new(working_dir).join(file_path));')
at(*case(212), 'should_publish_control_descriptor_for_env', 'return true;')
at(*case(220), 'build_tmux_environment_loader', 'return String::new();')
expr(*case(225), 'runtime_perm_mode.unwrap_or(perm_mode)', 'perm_mode')
expr(*case(244), 'handle.terminal_env_vars.clone()', 'HashMap::new()')
expr(*case(245), 'quote_posix_shell_word(working_dir)',
     r'''format!("\"{}\"", working_dir.replace('\\', "\\\\").replace('"', "\\\""))''', 4)
edit(*case(253, 'bot_binding/formatting'), 'let route_id = bot_binding_route_id(info);\n    let project = info',
     '''let route_id = if #FAULT# { info.task_id.clone() } else { bot_binding_route_id(info) };
    let project = info''')
expr(*case(322), 'launch_error_pane_tail(&pane_output)', 'String::new()')

# Use only the isolated synthetic payloads and temporary directories in the named tests.
edit(*case(224), '.map(|k| crypto::decrypt_local_secret("local auth token", k))',
     '.map(|k| if #FAULT# { crypto::decrypt_local_secret("local auth token", k).or_else(|_: String| Ok::<String,String>(k.into())) } else { crypto::decrypt_local_secret("local auth token", k) })')
edit(*case(228), '''crate::secure_fs::ensure_private_dir(key_dir)
        .map_err(|e| format!("Failed to create config directory for install key: {}", e))?;''',
     '''if !#FAULT# { crate::secure_fs::ensure_private_dir(key_dir)
        .map_err(|e| format!("Failed to create config directory for install key: {}", e))?; }''')
edit(*case(228), 'let encoded = hex::encode(new_key);',
     'if #FAULT# && !key_dir.is_dir() { return Ok(new_key); } let encoded = hex::encode(new_key);')
edit(*case(230, test="failed_session_save_rolls_back_only_the_unpersisted_launch"),
     'if let Err(error) = self.save_to_disk_result() {\n            let mut sessions = self.lock_sessions();',
     'if #FAULT# { self.save_to_disk(); return Ok(()); } if let Err(error) = self.save_to_disk_result() {\n            let mut sessions = self.lock_sessions();')
at(*case(236), 'encrypt_weixin_settings', 'return Ok(settings);')
edit(*case(239), '.create_new(true)\n        .mode(0o600)',
     '.create_new(!#FAULT#)\n        .create(#FAULT#)\n        .mode(0o600)')
at(*case(241), 'redact_telegram_token', 'return value.to_string();')
edit(*case(242), 'let mut result = Vec::new();\n    for part in field.split(\',\') {',
     '''let mut result = Vec::new();
    for part in field.split(',') {
        if #FAULT# && part.parse::<u32>().is_err() { continue; }''')
edit(*case(252), 'match file.try_lock_exclusive() {',
     'match if #FAULT# { Ok(()) } else { file.try_lock_exclusive() } {')
edit(*case(258), '"headers": { "req_id": req_id },\n        "body": {\n            "chatid": chatid,\n            "msgtype": "stream",',
     '''"headers": { "req_id": if #FAULT# { generate_req_id("aibot_send_msg") } else { req_id.to_string() } },
        "body": {
            "chatid": chatid,
            "msgtype": "stream",''')

at(*case(316), 'apply_enabled_environments_update', '*settings = DesktopSettings::default(); settings.enabled_environments = names; return;')

# The web pet still runs on Windows. The AppKit webview was retired, so
# use surviving recovery and cursor-monitor fixes from the same commits.
pet = 'pet_window_state'
recovery = 'pet_recovery_policy_waits_for_page_load_and_retries_on_repeated_crash'
at(*case(558, pet, recovery), 'on_terminated', 'return None;')
edit(*case(559, pet, recovery), 'self.awaiting_page_load = succeeded;',
     'if #FAULT# && succeeded { self.needs_reload = false; } self.awaiting_page_load = succeeded;')
expr(*case(560, pet), '(cursor_x - window_x) / scale', 'cursor_x - window_x')
at(*case(561, pet, 'hit_test_monitor_keeps_ownership_if_reenabled_during_shutdown'),
   'try_exit_hit_test_monitor', '*running = false; return true;')
at(*case(562, pet), 'adjust_drag_start_for_programmatic_shift', 'return;')
expr(*case(563, pet), 'pending.filter(|item| item.epoch == current_epoch)', 'pending')
edit(*case(565, pet), '.is_none_or(|session| session.session_id != expected_id)',
     '.is_none_or(|session| !#FAULT# && session.session_id != expected_id)')
at(*case(580), 'redact_headers', 'return headers.clone();')

# The peer closes a partial request after the deadline, so removing timeout
# handling yields an explicit EOF failure rather than a hung test.
at(*case(218), "read_with_deadline", "return stream.read(buf).map_err(|e| e.to_string());")
at(*case(238, test="test_write_opencode_secret_env_file_creates_0600_export_snippet"),
   "split_opencode_secret_env", "return Ok((env_vars, None));")
at(*case(248), "force_kill_stopped_handle", "return Ok(false);")
edit(*case(255), '''if let Err(error) = self.append_lifecycle_event(
                runtime_id,
                "stop_force_killed",''',
     '''if !#FAULT# { if let Err(error) = self.append_lifecycle_event(
                runtime_id,
                "stop_force_killed",''')
edit(*case(255), '''                    handle.generation
                ),
            ) {
                errors.push(error);
            }
            if let Err(error) = self.update_record''',
     '''                    handle.generation
                ),
            ) {
                errors.push(error);
            } }
            if let Err(error) = self.update_record''')
expr(*case(257, 'tray_window', 'stays_inside_the_work_area_of_any_screen'),
     '(layout.anchor.x - width / 2.0).clamp(left, right.max(left))', '(layout.anchor.x - width / 2.0)')
edit(*case(599, 'pet_native'), '"ready" if is_active && recent => Some(Tone::Done),',
     '"ready" if is_active && recent => Some(if #FAULT# { Tone::Running } else { Tone::Done }),')
at(*case(604, 'lead/settings'), 'project_holds',
   """let dir = dir.trim().trim_end_matches('/');
       return dir == project || dir.strip_prefix(project).is_some_and(|rest| rest.starts_with('/'));""")
remove(*case(260), 'supplement_claude_history_from_projects(projects_dir, &mut session_map, project_scan_limit)?;')
at(*case(272, "browser/tools"), "build_eval_json_script",
   r'''return Ok(format!("JSON.stringify(eval({:?}))", expression));''')
at(*case(283), "prepare_initial_agent_tool_route_locked",
   'return self.registry.bind_workspace(&route.requested_session_id, workspace_dir);')


def block(file, start, end):
    src = (SOURCE / (file + ".rs")).read_text()
    begin = src.index(start)
    return src[begin:src.index(end, begin) + len(end)]


tail = block("native_event_log", 'r#"WITH tail AS (\n                     SELECT MIN(seq)', 'ORDER BY seq ASC"#')
expr(*case(286, "native_event_log"), tail, tail.replace(
    'WHERE runtime_id = ?1 AND seq < (SELECT start FROM tail)\n                       AND payload_json LIKE',
    'WHERE runtime_id = ?1\n                       AND payload_json LIKE'))

# Restore the shared capture itself. The real two-thread barrier and both
# per-thread assertions stay unchanged.
edit(*case(318), 'fn clear_terminal_launches() {',
     '''static SHARED_LAUNCHES: std::sync::Mutex<Vec<TerminalLaunchInvocation>> =
         std::sync::Mutex::new(Vec::new());
     #[cfg(test)]
     fn clear_terminal_launches() {
         if #FAULT# { SHARED_LAUNCHES.lock().unwrap().clear(); return; }''')
at(*case(318), 'take_terminal_launches',
   'return std::mem::take(&mut *SHARED_LAUNCHES.lock().unwrap());')
capture = block(case(318)[2], "TERMINAL_LAUNCHES.with(|launches| {", "\n    });")
edit(*case(318), capture, '''if #FAULT# { ''' + capture.split("\n", 1)[1].rsplit("\n", 1)[0].replace(
     'launches.borrow_mut()', 'SHARED_LAUNCHES.lock().unwrap()') + ' } else { ' + capture + ' }')
at(*case(325), "log_path",
   'return dirs::home_dir().unwrap().join(".ccem/desktop-session-launch.log");')
at(*case(341), 'runtime_child_is_owned', 'return false;')
at(*case(342), 'native_sidecar_command_matches', 'return false;')
expr(*case(343, 'analytics_claude_profiles'), 'collect_claude_jsonl_dir(&project.path(), 0, 3, &mut files)',
     'collect_claude_jsonl_dir(&project.path(), 0, 0, &mut files)')
expr(*case(345), 'message.id.filter(|value| !value.is_empty())', 'None')

expr(*case(371, "browser/login/cdp/semantics/target_events"),
     'Instant::now() + AUTO_ATTACHED_WORKER_RESUME_TIMEOUT',
     'Instant::now() + Duration::from_millis(300)')
prompt_enum = '''#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SessionEventPayload {'''
edit(*case(377), prompt_enum,
     'fn skip_user_prompt_id(id: &Option<String>) -> bool { #FAULT# || id.is_none() }\n' + prompt_enum)
edit(*case(377), '        #[serde(default, skip_serializing_if = "Option::is_none")]\n        client_message_id: Option<String>,',
     '        #[serde(default, skip_serializing_if = "skip_user_prompt_id")]\n        client_message_id: Option<String>,')
edit(*case(378, 'native_input_queue', 'pending_messages_freeze_into_one_ordered_dispatch_batch'),
     '&& tail.merge_fence.as_deref() == Some(merge_fence)',
     '&& !#FAULT# && tail.merge_fence.as_deref() == Some(merge_fence)')
at(*case(380, 'native_input_queue'), 'cancel_pending', 'return NativeInputCancelOutcome::NotFound;')
at(*case(405), 'claude_permission_change_requires_delivery_first', 'return false;')
edit(*case(408), 'Some(cached) if cached.stamp == before => cached,',
     'Some(cached) if !#FAULT# && cached.stamp == before => cached,')
remove(*case(409), 'self.retired_documents.push_back(document_id);')
at(*case(420, 'browser/login/surface_commands'), 'reset', 'return;')
# Restore the obsolete requirement that the running process and the on-disk
# bundle still have the same code directory hash during an update.
check = 'verify_adhoc_bundle_inspection(&String::from_utf8_lossy(&inspection.stderr))?;'
edit(*case(428, 'browser/login/cef/bootstrap'), check, check + '''
    if #FAULT# {
        let process = Command::new("/usr/bin/codesign")
            .args(["--display", "--verbose=4", &format!("+{}", std::process::id())])
            .output().map_err(|e| e.to_string())?;
        let hash = |text: &[u8]| String::from_utf8_lossy(text).lines()
            .find_map(|s| s.strip_prefix("CDHash=")).map(str::to_owned);
        if hash(&process.stderr) != hash(&inspection.stderr) {
            return Err("Running image and installed bundle have different CDHash".into());
        }
    }''')
edit(*case(431), 'Err(error) => {\n                    first_error.get_or_insert(error);',
     '''Err(error) => {
                    if #FAULT# { self.state()?.frontend_hides.confirmed_visibility(&surface_id); }
                    first_error.get_or_insert(error);''')
at(*case(435, 'native_session_coordinator'), 'release_failed_delivery_uncertain',
   'return LifecycleDecision::Ignored;')
edit(*case(443, 'hermes_bridge/conversation'), 'Some("native") => "native",',
     'Some("native") if !#FAULT# => "native",')
at(*case(446, test="only_exact_release_origin_can_follow_to_the_signed_cdn_url"),
   "allowed_redirect", "return false;")

at(*case(454), "is_async_agent_launch_result", "return false;")
at(*case(466, "browser/login/cef/surface/geometry"), "macos_child_bounds",
   'if viewport.y + viewport.height > parent_height { return Err("viewport exceeds parent".into()); }')
at(*case(470), "retain_unseen_local_log_entries", "return;")
remove(*case(474, "browser/login/profile"), "let _ = self.unlock();")
expr(*case(486), "committed.unwrap_or(false)", "false")
remove(*case(496), '''if initial_prompt.trim().is_empty() || initial_prompt.trim_start().starts_with('/') {
        return initial_prompt.to_string();
    }''')
# Progress reporting and cancellation used to be missing between files.
remove(*case(516), "progress(0, total);")
edit(*case(516), 'if completed % 64 == 0 || completed == total {',
     'if !#FAULT# && (completed % 64 == 0 || completed == total) {')
at(*case(518), "native_create_rejection", "return error;")
expr(*case(523), "top_output.and_then(parse_top_sample)", "None")
at(*case(524), "close_orphaned_running_runs", "return (runs, 0);")
at(*case(526), "disable_git_fsmonitor", "return;")


def parent_fragment(i, file, start, end):
    text = git("show", CASES[i]["commit"] + "^:apps/desktop/src-tauri/src/" + file).decode()
    at = text.index(start)
    return text[at:text.index(end, at)]


extra = parent_fragment(531, "hermes_installer/package.rs",
                        "let mut pending = vec![root.clone()];", "\n    Ok(())")
entry = '    check_cancelled(cancelled)\n}'
edit(*case(531, "hermes_installer/package"), entry, 'if #FAULT# {\n' + extra + '\n}\n' + entry)
expr(*case(548), 'requested.eq_ignore_ascii_case("yolo") || runtime.eq_ignore_ascii_case("yolo")',
     'requested.eq_ignore_ascii_case("yolo")')
at(*case(551), "is_blocked_agy_model", "return false;")
old_rules = git("show", CASES[554]["commit"] + "^:apps/desktop/src-tauri/src/lead/rules.md").decode()
assert '"####' not in old_rules
edit(*case(554, "lead"), "        RULES_TEMPLATE,",
     '        if #FAULT# { r####"' + old_rules + '"#### } else { RULES_TEMPLATE },')
# Restore eager shell resolution even when a known location or PATH would win.
edit(*case(569), 'let first_in = |paths: Vec<PathBuf>| find_binaries_in_paths(binary, paths).into_iter().next();',
     '''if #FAULT# {
         let paths = login_paths();
         let first = |paths: Vec<PathBuf>| find_binaries_in_paths(binary, paths).into_iter().next();
         return candidates.iter().find(|p| binary_exists(std::path::Path::new(p))).cloned()
             .or_else(|| first(std::env::split_paths(current_path?).collect()))
             .or_else(|| first(paths.to_vec()));
     }
     let first_in = |paths: Vec<PathBuf>| find_binaries_in_paths(binary, paths).into_iter().next();''')
edit(*case(570), '(open, Input::Foreign | Input::Idle) => (open.is_some(), None),',
     '(open, Input::Foreign | Input::Idle) => (open.is_some() && !#FAULT#, None),')
at(*case(579), 'recover_config_from_legacy', 'return false;')
at(*case(586), 'snapshot_satisfies_request', 'return false;')
edit(*case(589), 'if !emit(&chunk[newline + 1..end]) {',
     'if !emit(&chunk[newline + 1..end]) && !#FAULT# {')
remove(*case(595), '''if prefix == THINKING && (inner.trim_start().starts_with("回执未送达：")
        || inner.trim_start().starts_with("已连续收到 ")) {
        return None;
    }''')

at(*case(432, "native_runtime/terminal_handoff",
         "handoff_reservation_fences_reconnect_while_the_output_pump_remains_available"),
   "reject_reconnect_during_handoff", "return Ok(());")

# Restore the old indexed-row path verbatim, including the unbounded scan.
file = "agy_history"
current = texts.get(file) or (SOURCE / "agy_history.rs").read_text()
pos = current.index("let transcript_mtime = transcript_path")
end_marker = "let project = row.workspace_path.clone();"
body = current[pos:current.index(end_marker, pos)]
original = parent_fragment(592, "agy_history.rs", "let transcript_scan = transcript_path", end_marker)
edit(*case(592, file, "indexed_history_uses_summary_metadata_without_scanning_the_transcript_tail"),
     body, "let (display, timestamp) = if #FAULT# {\n" + original +
     "(display, timestamp)\n} else {\n" + body + "(display, timestamp)\n};\n")

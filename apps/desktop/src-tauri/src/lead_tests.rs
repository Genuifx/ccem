use super::*;
use serde_json::json;

fn session(id: &str, report_to: Option<&str>, active: bool, updated_at: &str) -> NativeSessionSummary {
    serde_json::from_value(json!({
        "runtime_id": id,
        "provider": "agy",
        "transport": "native_sdk",
        "project_dir": "/repo/app",
        "env_name": "Antigravity",
        "perm_mode": "yolo",
        "status": if active { "processing" } else { "idle" },
        "created_at": "2026-12-12T00:00:00Z",
        "updated_at": updated_at,
        "is_active": active,
        "can_handoff_to_terminal": false,
        "model": "gemini-4-neon",
        "effort": "high",
        "display_title": format!("Task {id}"),
        "report_to": report_to,
    }))
    .unwrap()
}

fn ask(id: &str, runtime_id: &str, status: AskStatus) -> LeadAsk {
    LeadAsk {
        id: id.into(),
        lead_id: FIRST_LEAD_ID.into(),
        runtime_id: runtime_id.into(),
        title: format!("Question {id}"),
        body: String::new(),
        options: Vec::new(),
        created_at: Utc::now(),
        status,
        answer: None,
        closed_at: None,
    }
}

fn lead(id: &str, current: Option<&str>, retired: &[&str]) -> LeadProfile {
    LeadProfile {
        id: id.into(),
        avatar: DEFAULT_AVATAR.into(),
        dir: format!("/nb/{id}"),
        current: current.map(str::to_string),
        retired: retired.iter().map(|id| id.to_string()).collect(),
        ..LeadProfile::default()
    }
}

fn receipt(source: &str, target: &str, seq: u64, outcome: &str) -> ReceiptEntry {
    ReceiptEntry {
        at: Utc::now(),
        source: source.into(),
        target: target.into(),
        seq,
        outcome: outcome.into(),
        headline: format!("{source} round {seq}"),
    }
}

#[test]
fn state_lives_next_to_the_notebook() {
    assert_eq!(
        state_path_for(Path::new("/home/u/.ccem/lead")),
        PathBuf::from("/home/u/.ccem/lead.json")
    );
    assert_eq!(
        state_path_for(Path::new("/tmp/e2e.v2/notebook")),
        PathBuf::from("/tmp/e2e.v2/notebook.json")
    );
}

#[test]
fn rules_name_the_notebook_and_the_chosen_worker_models() {
    let mut settings = LeadSettings::default();
    settings.implementers.push(AgentChoice {
        provider: "codex".into(),
        model: None,
        effort: Some("high".into()),
        env_name: None,
    });
    settings.reviewers = vec![
        AgentChoice {
            provider: "claude".into(),
            model: None,
            effort: Some("medium".into()),
            env_name: Some("My Env {{PROJECTS}}".into()),
        },
        AgentChoice::agy("gemini-4-carbon", "medium"),
    ];
    let rules = render_rules(Path::new("/tmp/notebook"), &settings, "ccem");
    assert!(rules.starts_with(RULES_MARKER));
    assert!(rules.contains("`/tmp/notebook`"));
    assert!(rules.contains(
        "- 实现模型：\n  - `--provider agy --model gemini-4-neon --effort high`\n  - `--provider codex --effort high`\n\
         - 审查模型：\n  - `--provider claude --env 'My Env {{PROJECTS}}' --effort medium`\n  - `--provider agy --model gemini-4-carbon --effort medium`\n\n| 做什么"
    ), "every worker model, in order, right before the table");
    assert!(rules.contains("`ccem desktop create 〔实现模型参数〕 --cwd"));
    assert!(rules.contains("`ccem desktop create 〔审查模型参数〕 --cwd"));
    assert!(rules.contains("交叉审查"));
    assert_eq!(rules.matches("{{").count(), 1, "an environment name is copied as it is, never filled in");
    assert!(rules.contains("ccem desktop ask"));
    assert!(rules.contains("--report-to self"));

    let plain = render_rules(Path::new("/tmp/notebook"), &LeadSettings::default(), "ccem");
    assert!(!plain.contains("{{"), "every placeholder is filled");
}

#[test]
fn rules_give_no_stock_phrase_for_the_lead_to_parrot() {
    let rules = render_rules(Path::new("/nb"), &LeadSettings::default(), "ccem");
    assert!(!rules.contains("不用你动"), "a quoted opener becomes the lead's catchphrase");
    assert!(rules.contains("不用固定的开场白"));
}

#[test]
fn rules_list_the_focus_projects_only_when_there_are_some() {
    let plain = render_rules(Path::new("/nb"), &LeadSettings::default(), "ccem");
    assert!(!plain.contains("重点关注"));
    assert!(plain.contains("做完就回到主理人位。“赶紧”"));
    assert!(plain.contains("自己动手。\n\n## 每一轮只做五步"), "no gap where the section would be");

    let mut settings = LeadSettings::default();
    settings.projects = vec!["/work/shop".into(), "/work/{{CCEM}} odd".into()];
    let rules = render_rules(Path::new("/nb"), &settings, "'/opt/my ccem'");
    assert!(rules.contains("## 你重点关注的项目\n\n用户让你重点照看这些项目：\n\n- `/work/shop`\n- `/work/{{CCEM}} odd`\n\n"));
    assert!(rules.contains("`'/opt/my ccem' desktop sessions --cwd 〔项目路径〕 --json`"));
    assert!(rules.contains("照常办；拿不准该在哪个仓库做，就问用户。\n\n## 每一轮只做五步"));
    assert_eq!(rules.matches("{{").count(), 1, "a path is copied as it is, never filled in");
}

#[test]
fn rules_can_name_a_specific_cli() {
    // cli_command() hands render_rules an already shell-quoted command.
    let quoted = shell_quote("/tmp/trial bin/ccem");
    assert_eq!(quoted, "'/tmp/trial bin/ccem'");
    let rules = render_rules(Path::new("/nb"), &LeadSettings::default(), &quoted);
    assert!(rules.contains(&format!("`{quoted} desktop create 〔实现模型参数〕")));
    assert!(rules.contains(&format!("`{quoted} desktop ask --title")));
    assert!(!rules.contains("`ccem desktop"), "every CLI mention uses the given command");
    assert!(!rules.contains("{{"));
}

#[test]
fn rule_files_are_rewritten_but_foreign_files_are_kept_aside() {
    let dir = tempfile::tempdir().unwrap();
    let notebook = dir.path().join("lead");
    fs::create_dir_all(&notebook).unwrap();
    fs::write(notebook.join("CLAUDE.md"), "my own notes").unwrap();
    fs::write(notebook.join("在办.md"), "- 任务｜native-1").unwrap();

    let first = render_rules(&notebook, &LeadSettings::default(), "ccem");
    write_rules_at(&notebook, &first).unwrap();
    assert_eq!(fs::read_to_string(notebook.join("CLAUDE.md")).unwrap(), first);
    assert_eq!(fs::read_to_string(notebook.join("GEMINI.md")).unwrap(), first);
    let kept: Vec<String> = fs::read_dir(&notebook)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with("CLAUDE.before-ccem-"))
        .collect();
    assert_eq!(kept.len(), 1, "the user's file is renamed, not lost");
    assert_eq!(fs::read_to_string(notebook.join(&kept[0])).unwrap(), "my own notes");

    // CCEM's own file is simply replaced; notes are never touched.
    let mut settings = LeadSettings::default();
    settings.implementers[0].effort = Some("xhigh".into());
    let second = render_rules(&notebook, &settings, "ccem");
    write_rules_at(&notebook, &second).unwrap();
    assert_eq!(fs::read_to_string(notebook.join("CLAUDE.md")).unwrap(), second);
    let backups = fs::read_dir(&notebook)
        .unwrap()
        .filter(|entry| {
            entry.as_ref().unwrap().file_name().to_string_lossy().contains("before-ccem")
        })
        .count();
    assert_eq!(backups, 1);
    assert_eq!(fs::read_to_string(notebook.join("在办.md")).unwrap(), "- 任务｜native-1");
}

#[test]
fn settings_are_normalized_then_validated() {
    let claude = AgentChoice {
        provider: " Claude ".into(),
        model: Some("ignored".into()),
        effort: Some(" LOW ".into()),
        env_name: Some(" work ".into()),
    }
    .normalized();
    assert_eq!(claude.provider, "claude");
    assert_eq!(claude.model, None, "Claude picks an environment, not a task model");
    assert_eq!(claude.env_name.as_deref(), Some("work"));
    assert_eq!(claude.effort.as_deref(), Some("low"));
    assert!(claude.validate("lead", false).is_ok());

    let mut settings = LeadSettings::default();
    assert!(settings.validate().is_ok());
    settings.lead = AgentChoice::agy("gpt-6", "low");
    settings.lead.provider = "codex".into();
    let error = settings.validate().unwrap_err();
    assert!(error.contains("lead"), "{error}");

    let mut settings = LeadSettings::default();
    settings.implementers[0].provider = "codex".into();
    assert!(settings.validate().is_ok(), "workers may be Codex sessions");
    settings.reviewers[0].effort = Some("turbo".into());
    assert!(settings.validate().unwrap_err().contains("effort"));
    settings.reviewers = vec![AgentChoice::agy("bad model", "low")];
    assert!(settings.validate().unwrap_err().contains("MODEL_INVALID"));
}

#[test]
fn projects_are_tidied_then_checked() {
    let mut settings = LeadSettings::default();
    settings.projects = vec![
        " /work/shop/ ".into(),
        "/work/blog".into(),
        "/work/shop".into(),
        "".into(),
        "/".into(),
    ];
    let tidy = settings.normalized();
    assert_eq!(tidy.projects, vec!["/work/shop", "/work/blog", "/"]);

    // An absolute path needs a drive on Windows.
    let absolute = if cfg!(windows) { "C:/work/shop" } else { "/work/shop" };
    let mut settings = LeadSettings::default();
    settings.projects = vec![absolute.into()];
    assert!(settings.normalized().validate().is_ok());

    for bad in ["work/shop", "~/shop", &format!("{absolute}/a\u{7}b")] {
        let mut settings = LeadSettings::default();
        settings.projects = vec![bad.into()];
        let error = settings.normalized().validate().unwrap_err();
        assert!(error.starts_with("LEAD_SETTINGS_INVALID"), "{bad}: {error}");
    }
    let mut settings = LeadSettings::default();
    settings.projects = (0..=MAX_PROJECTS).map(|n| format!("/work/p{n}")).collect();
    assert!(settings.validate().unwrap_err().contains("projects"));
}

#[test]
fn windows_projects_are_tidied_by_windows_rules() {
    let projects: Vec<String> =
        [r" C:\work\shop\ ", "c:/Work/shop/", r"C:\", "C:/", r"D:\\", r"\\nas\team\", r"\\nas\team"]
            .map(String::from)
            .to_vec();
    assert_eq!(
        settings::normalized_projects(&projects, true),
        [r"C:\work\shop", r"C:\", r"D:\", r"\\nas\team"],
        "one folder once, as first spelled; a drive root stays absolute"
    );

    let names = [r"/work/a\".to_string(), "/work/a".into(), "/work/A".into()];
    assert_eq!(settings::normalized_projects(&names, false), names, "three folders elsewhere");
}

#[test]
fn a_project_holds_its_subfolders_on_windows_too() {
    let holds = |project: &str, dir: &str| project_holds(project, dir, true);
    let shop = r"C:\work\shop";
    for dir in [shop, r"C:\work\shop\", r"C:\work\shop\src", r"c:\Work\Shop\src", "C:/work/shop/src"] {
        assert!(holds(shop, dir), "{dir}");
    }
    for dir in [r"C:\work\shopping", r"C:\work", r"D:\work\shop", ""] {
        assert!(!holds(shop, dir), "{dir}");
    }
    assert!(holds(r"C:\", r"C:\"));
    assert!(holds(r"C:\", r"c:\work"), "a drive root holds the whole drive");
    assert!(!holds(r"C:\", r"D:\work"));
    assert!(holds(r"\\nas\team", r"\\NAS\team\shop"));

    assert!(!project_holds("/work/shop", r"/work/shop\src", false), "a file name character elsewhere");
    assert!(!project_holds("/work/shop", "/work/Shop/src", false), "case counts elsewhere");
}

#[test]
fn a_running_lead_is_told_what_changed_in_one_note() {
    let before = LeadSettings::default();
    let mut lead_only = before.clone();
    lead_only.lead.effort = Some("high".into());
    assert_eq!(lead_only.change_note(&before), None, "its own model applies at the next start");

    let mut workers = before.clone();
    workers.reviewers[0].effort = Some("high".into());
    let note = workers.change_note(&before).unwrap();
    assert_eq!(
        note,
        "[CCEM] 用户调整了设置：审查模型改成 `--provider agy --model gemini-4-carbon --effort high`。以后按这个来，用户点名的仍然优先。"
    );
    workers.reviewers.push(AgentChoice { provider: "codex".into(), ..AgentChoice::default() });
    workers.implementers.push(AgentChoice::agy("claude-sonnet-5-5", "high"));
    let note = workers.change_note(&before).unwrap();
    assert!(note.starts_with("[CCEM] 用户调整了设置：实现模型改成 `--provider agy --model gemini-4-neon --effort high`、`--provider agy --model claude-sonnet-5-5 --effort high`；"), "{note}");
    assert!(note.contains("审查模型改成 `--provider agy --model gemini-4-carbon --effort high`、`--provider codex`，每轮审查各审一遍"), "{note}");
    assert!(!note.contains("项目"), "{note}");

    let mut both = workers.clone();
    both.projects = vec!["/work/shop".into(), "/work/blog".into()];
    let note = both.change_note(&before).unwrap();
    assert!(note.contains("；你重点关注的项目改成 `/work/shop`、`/work/blog`。以后按这个来"), "{note}");

    let note = before.change_note(&both).unwrap();
    assert!(note.contains("不再给你指定重点项目"), "{note}");
    assert_eq!(both.change_note(&both), None);
}

#[test]
fn roles_hold_several_models_and_older_files_still_load() {
    let older: LeadSettings = serde_json::from_value(json!({
        "implementer": { "provider": "agy", "model": "gemini-4-neon", "effort": "high" },
        "reviewer": { "provider": "codex", "effort": "high" },
    }))
    .unwrap();
    assert_eq!(older.implementers, vec![AgentChoice::agy("gemini-4-neon", "high")]);
    assert_eq!(older.reviewers.len(), 1);
    assert_eq!(older.reviewers[0].provider, "codex");

    let listed: LeadSettings = serde_json::from_value(json!({
        "reviewers": [
            { "provider": "codex", "effort": "high" },
            { "provider": " CODEX ", "effort": " High " },
            { "provider": "claude", "envName": "work" },
        ],
    }))
    .unwrap();
    let tidy = listed.normalized();
    assert_eq!(tidy.reviewers.len(), 2, "the same model twice counts once");
    assert!(tidy.validate().is_ok());
    let saved = serde_json::to_value(&tidy).unwrap();
    assert!(saved.get("reviewer").is_none() && saved["reviewers"].is_array(), "written in the list form");

    let mut settings = LeadSettings::default();
    settings.reviewers.clear();
    assert!(settings.validate().unwrap_err().contains("at least one reviewer"));
    settings.reviewers = (0..=settings::MAX_ROLE_MODELS)
        .map(|n| AgentChoice::agy(&format!("model-{n}"), "low"))
        .collect();
    assert!(settings.validate().unwrap_err().contains("at most"));
}

#[test]
fn codex_models_come_from_the_list_codex_caches() {
    let cache = json!({
        "fetched_at": "2026-12-13T00:00:00Z",
        "models": [
            {
                "slug": "gpt-6-astra", "display_name": "GPT-6-Astra", "visibility": "list",
                "default_reasoning_level": "medium",
                "supported_reasoning_levels": [
                    { "effort": "low", "description": "x" }, { "effort": "medium" }, { "effort": "high" },
                    { "effort": "xhigh" }, { "effort": "max" }, { "effort": "ultra" }
                ],
                "context_window": 400000
            },
            { "slug": "codex-auto-review", "display_name": "Codex Auto Review", "visibility": "hide" },
            { "slug": "bad model", "display_name": "Bad", "visibility": "list" },
            { "slug": "gpt-6-luna", "visibility": "list", "default_reasoning_level": "max",
              "supported_reasoning_levels": [{ "effort": "low" }, { "effort": "max" }] }
        ]
    });
    let models = codex_catalog::parse_codex_models(cache.to_string().as_bytes());
    assert_eq!(
        models,
        vec![
            codex_catalog::CodexModel {
                id: "gpt-6-astra".into(),
                name: "GPT-6-Astra".into(),
                efforts: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
                default_effort: Some("medium".into()),
            },
            codex_catalog::CodexModel {
                id: "gpt-6-luna".into(),
                name: "gpt-6-luna".into(),
                efforts: vec!["low".into()],
                default_effort: None,
            },
        ],
        "listed models only, with the efforts CCEM can pass"
    );
    assert!(codex_catalog::parse_codex_models(b"not json").is_empty());
    assert!(codex_catalog::parse_codex_models(b"{}").is_empty());
}

#[test]
fn asks_are_trimmed_and_bounded_by_shape() {
    let now = Utc::now();
    let made = asks::new_ask(
        AskRequest {
            runtime_id: "native-b".into(),
            title: "  批准\n设计卡 v2  ".into(),
            body: Some("  D1 选 A\n".into()),
            options: vec!["批准 v2".into(), " 批准 v2 ".into(), "".into(), "先不做".into()],
        },
        now,
    )
    .unwrap();
    assert_eq!(made.title, "批准 设计卡 v2");
    assert_eq!(made.body, "D1 选 A");
    assert_eq!(made.options, ["批准 v2", "先不做"]);
    assert_eq!(made.status, AskStatus::Open);
    assert!(made.id.starts_with("ask-"));

    let request = |title: &str, options: Vec<&str>| AskRequest {
        runtime_id: "native-b".into(),
        title: title.into(),
        body: None,
        options: options.into_iter().map(str::to_string).collect(),
    };
    assert!(asks::new_ask(request(" ", vec![]), now).unwrap_err().contains("title"));
    assert!(asks::new_ask(request(&"长".repeat(121), vec![]), now).is_err());
    assert!(asks::new_ask(request("ok", vec!["a", "b", "c", "d", "e"]), now)
        .unwrap_err()
        .contains("at most"));
    assert!(asks::new_ask(request("ok", vec![&"x".repeat(41)]), now).is_err());
}

#[test]
fn bounds_keep_every_open_ask_and_drop_the_oldest_history() {
    let mut state = LeadState::default();
    state.asks.push(ask("old-open", "b", AskStatus::Open));
    for index in 0..MAX_ASKS + 5 {
        state.asks.push(ask(&format!("closed-{index}"), "b", AskStatus::Answered));
    }
    for seq in 0..(MAX_RECEIPTS as u64 + 3) {
        state.receipts.push(receipt("w", "b", seq, "completed"));
    }
    let retired: Vec<String> = (0..MAX_RETIRED + 2).map(|i| format!("lead-{i}")).collect();
    state.leads.push(LeadProfile { retired, ..lead("default", None, &[]) });
    state.bound();
    assert_eq!(state.asks.len(), MAX_ASKS);
    assert_eq!(state.asks[0].id, "old-open");
    assert_eq!(state.asks[1].id, "closed-6", "the oldest closed asks went first");
    assert_eq!(state.receipts.len(), MAX_RECEIPTS);
    assert_eq!(state.receipts[0].seq, 3);
    assert_eq!(state.leads[0].retired.len(), MAX_RETIRED);
    assert_eq!(state.leads[0].retired[0], "lead-2");
}

#[test]
fn overview_shows_each_lead_with_its_own_open_asks() {
    let mut fox_ask = ask("a4", "worker-2", AskStatus::Open);
    fox_ask.lead_id = "fox".into();
    let mut orphan = ask("a5", "worker-3", AskStatus::Open);
    orphan.lead_id = "removed-lead".into();
    let state = LeadState {
        leads: vec![
            lead("default", Some("lead-new"), &["lead-old"]),
            LeadProfile { name: "狐狸".into(), avatar: "fox".into(), ..lead("fox", None, &[]) },
        ],
        asks: vec![
            ask("a1", "lead-new", AskStatus::Answered),
            ask("a2", "worker-1", AskStatus::Open),
            ask("a3", "lead-new", AskStatus::Open),
            fox_ask,
            orphan,
        ],
        ..LeadState::default()
    };
    let sessions = vec![
        session("lead-new", None, true, "2026-12-12T08:00:00Z"),
        session("worker-1", Some("lead-new"), false, "2026-12-12T09:00:00Z"),
        session("worker-2", Some("fox-runtime"), true, "2026-12-12T07:00:00Z"),
    ];
    let overview = build_overview(&state, &sessions);
    let ids: Vec<&str> = overview.leads.iter().map(|view| view.id.as_str()).collect();
    assert_eq!(ids, ["default", "fox"], "in the order they were added");

    let first = &overview.leads[0];
    assert_eq!(first.notebook_dir, "/nb/default");
    assert_eq!(first.avatar, DEFAULT_AVATAR);
    let session = first.lead.as_ref().expect("the current lead session is shown");
    assert_eq!(session.runtime_id, "lead-new");
    assert!(session.link.starts_with("ccem://workspace/session?"));
    let asks: Vec<&str> = first.asks.iter().map(|view| view.ask.id.as_str()).collect();
    assert_eq!(asks, ["a5", "a3", "a2"], "open only, newest first; a removed lead's ask lands here");
    assert!(first.asks[1].from_lead);
    assert!(!first.asks[2].from_lead);
    assert_eq!(first.asks[2].source.as_ref().unwrap().runtime_id, "worker-1");

    let fox = &overview.leads[1];
    assert_eq!((fox.name.as_str(), fox.avatar.as_str()), ("狐狸", "fox"));
    assert!(fox.lead.is_none(), "not started yet");
    assert_eq!(fox.asks.len(), 1);
    assert_eq!(fox.asks[0].ask.id, "a4");
}

#[test]
fn asks_go_to_the_lead_that_asked_or_dispatched_the_session() {
    let state = LeadState {
        leads: vec![
            lead("default", Some("lead-a"), &[]),
            lead("fox", Some("lead-b2"), &["lead-b1"]),
        ],
        ..LeadState::default()
    };
    let owner = |runtime: &str, report_to: Option<&str>| {
        asks::ask_owner(&state, runtime, report_to, "/repo/app").map(|lead| lead.id.clone())
    };
    assert_eq!(owner("lead-b2", None).as_deref(), Some("fox"), "a lead asking for itself");
    assert_eq!(owner("lead-b1", None).as_deref(), Some("fox"), "even a retired one");
    assert_eq!(owner("worker", Some("lead-b2")).as_deref(), Some("fox"), "the lead that dispatched it");
    assert_eq!(owner("worker", Some("stranger")).as_deref(), Some("default"));
    assert_eq!(owner("worker", None).as_deref(), Some("default"), "anyone else: the first lead");
}

#[test]
fn asks_from_a_focus_project_go_to_the_lead_looking_after_it() {
    let mut state = LeadState {
        leads: vec![
            lead("default", Some("lead-a"), &[]),
            lead("fox", Some("lead-b"), &[]),
            lead("panda", None, &[]),
        ],
        ..LeadState::default()
    };
    state.leads[1].settings.projects = vec!["/work/shop".into(), "/work/blog".into()];
    state.leads[2].settings.projects = vec!["/work/shop/admin".into()];
    let owner = |report_to: Option<&str>, dir: &str| {
        asks::ask_owner(&state, "worker", report_to, dir).map(|lead| lead.id.clone())
    };
    assert_eq!(owner(None, "/work/blog").as_deref(), Some("fox"));
    assert_eq!(owner(None, "/work/shop/src/").as_deref(), Some("fox"), "anywhere inside it");
    assert_eq!(owner(None, "/work/shop/admin/ui").as_deref(), Some("panda"), "the most specific project wins");
    assert_eq!(owner(None, "/work/shopping").as_deref(), Some("default"), "a sibling folder is not inside");
    assert_eq!(owner(Some("lead-a"), "/work/blog").as_deref(), Some("default"), "the dispatching lead comes first");

    state.leads[0].settings.projects = vec!["/work/blog".into()];
    let owner = asks::ask_owner(&state, "worker", None, "/work/blog").map(|lead| lead.id.clone());
    assert_eq!(owner.as_deref(), Some("default"), "two leads on one project: the one added first");
}

#[cfg(windows)]
#[test]
fn asks_from_a_windows_subfolder_go_to_the_lead_looking_after_it() {
    let mut state = LeadState {
        leads: vec![lead("default", Some("lead-a"), &[]), lead("fox", None, &[]), lead("panda", None, &[])],
        ..LeadState::default()
    };
    state.leads[1].settings.projects = vec![r"C:\work\shop".into()];
    state.leads[2].settings.projects = vec![r"C:\work\shop\admin".into()];
    let owner = |dir: &str| asks::ask_owner(&state, "worker", None, dir).map(|lead| lead.id.clone());
    assert_eq!(owner(r"C:\work\shop\src").as_deref(), Some("fox"));
    assert_eq!(owner("c:/work/shop/admin/ui").as_deref(), Some("panda"));
    assert_eq!(owner(r"C:\work\shopping").as_deref(), Some("default"));
}

#[test]
fn leads_are_added_and_removed_but_never_all_of_them() {
    let mut state = LeadState::default();
    state.settle(Path::new("/home/u/.ccem/lead"));
    state.leads[0].settings.lead.effort = Some("high".into());
    assert_eq!(leads_root(Path::new("/home/u/.ccem/lead")), PathBuf::from("/home/u/.ccem/leads"));

    state.leads[0].settings.projects = vec!["/work/shop".into()];
    let root = Path::new("/home/u/.ccem/leads");
    let id = roster::add_lead(&mut state, root, "狐狸".into(), "fox".into()).unwrap();
    let added = state.find(&id).unwrap();
    assert_eq!(added.dir, root.join(&id).display().to_string());
    assert_eq!(
        added.settings,
        LeadSettings { projects: Vec::new(), ..state.leads[0].settings.clone() },
        "starts from the first lead's models, not its projects"
    );
    assert!(added.current.is_none());

    let mut open = ask("a1", "worker", AskStatus::Open);
    open.lead_id = id.clone();
    let mut answered = ask("a2", "worker", AskStatus::Answered);
    answered.lead_id = id.clone();
    state.asks = vec![open, answered];
    assert!(roster::drop_lead(&mut state, "missing").unwrap_err().starts_with("LEAD_NOT_FOUND"));
    roster::drop_lead(&mut state, FIRST_LEAD_ID).unwrap();
    assert_eq!(state.leads.len(), 1);
    assert_eq!(state.asks[0].lead_id, id, "already this lead's");
    assert!(roster::drop_lead(&mut state, &id).unwrap_err().starts_with("LEAD_LAST"));

    let second = roster::add_lead(&mut state, root, String::new(), "owl".into()).unwrap();
    roster::drop_lead(&mut state, &id).unwrap();
    assert_eq!(state.asks[0].lead_id, second, "open asks move to the first remaining lead");
    assert_eq!(state.asks[1].lead_id, id, "closed ones stay as they were");

    for _ in state.leads.len()..MAX_LEADS {
        roster::add_lead(&mut state, root, String::new(), "owl".into()).unwrap();
    }
    assert!(roster::add_lead(&mut state, root, String::new(), "owl".into())
        .unwrap_err()
        .starts_with("LEAD_LIMIT"));
}

#[test]
fn names_and_avatars_are_checked() {
    assert_eq!(roster::clean_name("  小狐\n狸 ").unwrap(), "小狐 狸");
    assert_eq!(roster::clean_name("").unwrap(), "", "empty: named after the avatar");
    assert!(roster::clean_name(&"长".repeat(MAX_NAME_CHARS + 1)).is_err());
    assert!(roster::clean_name("a\u{7}b").is_err());
    assert_eq!(roster::clean_avatar(" fox ").unwrap(), "fox");
    for bad in ["", "Fox", "../x", "fox cat", &"a".repeat(33)] {
        assert!(roster::clean_avatar(bad).is_err(), "{bad}");
    }
}

#[test]
fn handover_lists_moved_sessions_and_unanswered_asks() {
    let previous = session("lead-old", None, false, "2026-12-12T08:00:00Z");
    let worker = session("worker-1", Some("lead-old"), true, "2026-12-12T09:00:00Z");
    let mut pending = ask("a1", "lead-old", AskStatus::Open);
    pending.body = "D1：选 A 还是 B\n推荐 A".into();
    let text = handover_text("lead-old", Some(&previous), &[&worker], &[&pending]);
    assert!(text.starts_with("[CCEM 交接] 你接替上一任主理人（Antigravity / gemini-4-neon / high，lead-old）"));
    assert!(text.contains("1 个会话的回执改投给你"));
    assert!(text.contains("- Task worker-1｜worker-1｜Antigravity / gemini-4-neon / high｜processing｜/repo/app"));
    assert!(text.contains("- Question a1：D1：选 A 还是 B 推荐 A"));
    assert!(text.ends_with("然后向用户报到。"));

    let empty = handover_text("lead-gone", None, &[], &[]);
    assert!(empty.contains("（lead-gone）"));
    assert!(empty.contains("它名下没有在办会话"));

    assert_eq!(compose_initial_prompt(None, None), BOOT_PROMPT);
    assert_eq!(compose_initial_prompt(None, Some("先修登录")), "先修登录");
    assert_eq!(compose_initial_prompt(Some(&empty), None), empty);
    assert!(compose_initial_prompt(Some(&empty), Some("先修登录")).ends_with("\n\n用户的话：先修登录"));
}

#[test]
fn receipts_are_recorded_only_for_leads() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lead.json");
    let home = dir.path().join("lead");
    // No lead session yet: nothing is written, not even an empty state file.
    assert!(!asks::record_receipt_at(&path, &home, receipt("w", "anyone", 1, "completed")).unwrap());
    assert!(!path.exists());

    let state = LeadState {
        leads: vec![lead("default", Some("lead-new"), &["lead-old"]), lead("fox", Some("fox-1"), &[])],
        ..LeadState::default()
    };
    save_at(&path, &state).unwrap();
    assert!(asks::record_receipt_at(&path, &home, receipt("w1", "lead-new", 2, "completed")).unwrap());
    assert!(asks::record_receipt_at(&path, &home, receipt("w2", "lead-old", 3, "failed")).unwrap());
    assert!(asks::record_receipt_at(&path, &home, receipt("w4", "fox-1", 5, "completed")).unwrap());
    assert!(!asks::record_receipt_at(&path, &home, receipt("w3", "stranger", 4, "completed")).unwrap());
    let saved = load_at(&path, &home).unwrap();
    let sources: Vec<&str> = saved.receipts.iter().map(|r| r.source.as_str()).collect();
    assert_eq!(sources, ["w1", "w2", "w4"]);
    assert_eq!(saved.leads[0].current.as_deref(), Some("lead-new"));
}

#[test]
fn a_single_lead_state_file_becomes_the_first_lead() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lead.json");
    let home = dir.path().join("lead");
    let legacy = json!({
        "current": "lead-1",
        "retired": ["lead-0"],
        "settings": { "lead": { "provider": "claude", "envName": "work" } },
        "asks": [{
            "id": "a1", "runtimeId": "worker", "title": "Q", "createdAt": "2026-12-12T00:00:00Z",
            "status": "open"
        }],
    });
    fs::write(&path, legacy.to_string()).unwrap();
    let state = load_at(&path, &home).unwrap();
    assert_eq!(state.leads.len(), 1);
    let first = &state.leads[0];
    assert_eq!(first.id, FIRST_LEAD_ID);
    assert_eq!(first.dir, home.display().to_string(), "keeps its notebook");
    assert_eq!(first.avatar, DEFAULT_AVATAR);
    assert_eq!(first.name, "");
    assert_eq!(first.current.as_deref(), Some("lead-1"));
    assert_eq!(first.retired, ["lead-0"]);
    assert_eq!(first.settings.lead.env_name.as_deref(), Some("work"));
    assert_eq!(first.settings.implementers, LeadSettings::default().implementers, "missing roles keep their defaults");
    assert_eq!(state.asks[0].lead_id, FIRST_LEAD_ID);

    save_at(&path, &state).unwrap();
    let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert!(written.get("current").is_none(), "the old fields are not written back");
    assert_eq!(written["leads"][0]["current"], "lead-1");
    assert_eq!(load_at(&path, &home).unwrap(), state, "reloads the same");

    fs::write(&path, "not json").unwrap();
    assert!(load_at(&path, &home).unwrap_err().starts_with("LEAD_STATE_INVALID"));
    let fresh = load_at(&dir.path().join("missing.json"), &home).unwrap();
    assert_eq!(fresh.leads.len(), 1, "there is always a first lead");
    assert_eq!(fresh.leads[0].settings, LeadSettings::default());
}

#[test]
fn replying_in_the_asking_session_settles_only_its_open_asks() {
    let mut state = LeadState {
        asks: vec![
            ask("a1", "worker", AskStatus::Open),
            ask("a2", "worker", AskStatus::Dismissed),
            ask("a3", "other", AskStatus::Open),
        ],
        ..LeadState::default()
    };
    let now = Utc::now();
    assert!(asks::settle_asks_replied_in(&mut state, "worker", "  直接合入 main ", now));
    assert_eq!(state.asks[0].status, AskStatus::Answered);
    assert_eq!(state.asks[0].answer.as_deref(), Some("直接合入 main"));
    assert_eq!(state.asks[0].closed_at, Some(now));
    assert_eq!(state.asks[1].status, AskStatus::Dismissed);
    assert_eq!(state.asks[1].answer, None);
    assert_eq!(state.asks[2].status, AskStatus::Open);
    // Nothing left open in that session: a second reply changes nothing.
    assert!(!asks::settle_asks_replied_in(&mut state, "worker", "again", now));
}

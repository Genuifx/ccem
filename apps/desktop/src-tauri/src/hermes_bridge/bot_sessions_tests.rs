use super::super::store::{Source, Store};
use super::*;
use std::fs;

const SCHEMA: &str = "CREATE TABLE sessions(id TEXT PRIMARY KEY, source TEXT, title TEXT, model TEXT,
        parent_session_id TEXT, started_at REAL, end_reason TEXT, hidden INTEGER DEFAULT 0);
    CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
        tool_call_id TEXT, tool_calls TEXT, timestamp REAL, reasoning_content TEXT,
        _compressed_summary INTEGER DEFAULT 0, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0);";

fn paired(root: &Path) -> (Store, Route) {
    let mut store = Store::open(root).unwrap();
    let account = store
        .save_connection(None, "wecom", None, "cipher", &[], true)
        .unwrap()
        .account_ref;
    let route = store
        .approve_route(
            Source {
                account_ref: account.clone(),
                platform: "wecom".into(),
                profile: account.clone(),
                transport_profile: account,
                user_id: "user".into(),
                chat_id: "chat".into(),
                thread_id: None,
                chat_type: "dm".into(),
            },
            vec![],
            false,
            false,
        )
        .unwrap();
    (store, route)
}

fn chat_database(root: &Path, route: &Route) -> Connection {
    let home = root
        .join("profiles")
        .join(&route.source.account_ref)
        .join("conversations")
        .join(scope(route));
    fs::create_dir_all(&home).unwrap();
    let db = Connection::open(home.join("state.db")).unwrap();
    db.execute_batch(SCHEMA).unwrap();
    db
}

#[test]
fn lists_and_reads_a_chat_with_tools_quotes_and_compaction() {
    let root = tempfile::tempdir().unwrap();
    let (_store, route) = paired(root.path());
    let db = chat_database(root.path(), &route);
    db.execute_batch(
        r#"INSERT INTO sessions VALUES('old','wecom',NULL,'m',NULL,1.0,'compression',0);
        INSERT INTO sessions VALUES('new','wecom',NULL,'m','old',5.0,NULL,0);
        INSERT INTO sessions VALUES('sub','subagent',NULL,'m',NULL,6.0,NULL,0);
        INSERT INTO messages(session_id,role,content,timestamp) VALUES('old','session_meta','{}',1.0);
        INSERT INTO messages(session_id,role,content,timestamp) VALUES('old','user','hello',1.0);
        INSERT INTO messages(session_id,role,content,timestamp,active) VALUES('old','user','rewound',1.5,0);
        INSERT INTO messages(session_id,role,content,timestamp,active,compacted) VALUES('old','assistant','folded',2.0,0,1);
        INSERT INTO messages(session_id,role,content,timestamp,_compressed_summary) VALUES('new','user','SUMMARY',5.0,1);
        INSERT INTO messages(session_id,role,content,timestamp) VALUES('new','user','[Replying to: "a
b"]'||char(10,10)||'go on',6.0);
        INSERT INTO messages(session_id,role,content,tool_calls,timestamp) VALUES('new','assistant','',
            '[{"id":"c1","function":{"name":"terminal","arguments":"{\"cmd\":\"ls\"}"}}]',7.0);
        INSERT INTO messages(session_id,role,content,tool_call_id,timestamp) VALUES('new','tool','out','c1',8.0);
        INSERT INTO messages(session_id,role,content,timestamp) VALUES('new','assistant','## **done** `ls`',9.0);"#,
    )
    .unwrap();

    let databases = chat_databases(root.path(), &route);
    assert_eq!(databases.len(), 1);
    let chats = list_chats(&databases[0].1, &route, 1).unwrap();
    assert_eq!(
        chats.len(),
        1,
        "continued and sub-agent rows stay out of the list"
    );
    assert_eq!(chats[0]["id"], "new");
    assert_eq!(chats[0]["preview"], "done ls", "rows show plain text");
    assert_eq!(chats[0]["updatedAt"], 9000);

    let messages = read_messages(&databases[0].1, "wecom", "new").unwrap();
    let texts: Vec<_> = messages
        .iter()
        .filter_map(|m| m["content"][0]["text"].as_str())
        .collect();
    assert_eq!(
        texts,
        ["hello", "folded", "> a b\n\ngo on", "## **done** `ls`"]
    );
    let call = messages
        .iter()
        .find(|m| m["content"][0]["type"] == "tool_use")
        .unwrap();
    assert_eq!(call["content"][0]["input"]["cmd"], "ls");
    assert!(messages
        .iter()
        .any(|m| m["content"][0]["tool_use_id"] == "c1" && m["msgType"] == "user"));
    assert_eq!(
        read_messages(&databases[0].1, "wecom", "sub").unwrap_err(),
        "session_not_found"
    );
}

#[test]
fn past_generations_stay_readable_and_other_routes_never_match() {
    let root = tempfile::tempdir().unwrap();
    let (_store, route) = paired(root.path());
    chat_database(root.path(), &route);
    let revoked = Route {
        generation: route.generation + 1,
        enabled: false,
        ..route.clone()
    };
    assert_eq!(
        chat_databases(root.path(), &revoked)
            .iter()
            .map(|(generation, _)| *generation)
            .collect::<Vec<_>>(),
        [route.generation]
    );
    let stranger = Route {
        id: "another-route".into(),
        ..route
    };
    assert!(chat_databases(root.path(), &stranger).is_empty());
}

#[test]
fn custom_avatar_wins_over_the_platform_and_clears_back_to_it() {
    let root = tempfile::tempdir().unwrap();
    let (mut store, route) = paired(root.path());
    let account = route.source.account_ref;
    let platform = "data:image/png;base64,AAAAAAAAAAAAAAAAAAAA";
    let custom = "data:image/webp;base64,BBBBBBBBBBBBBBBBBBBB";
    let live = json!({"botProfile":{"avatarDataUrl":platform}});
    let record = store.connection(&account).unwrap();
    let avatar = |store: &mut Store| {
        super::super::resolve_bot_profile_in_store(store, &record, Some(&live)).avatar_data_url
    };
    assert_eq!(avatar(&mut store).as_deref(), Some(platform));
    store.save_custom_avatar(&account, Some(custom)).unwrap();
    assert_eq!(avatar(&mut store).as_deref(), Some(custom));
    for invalid in [
        "https://example.com/a.png",
        "data:text/html;base64,AAAAAAAAAAAAAAAAAAAA",
    ] {
        assert!(store.save_custom_avatar(&account, Some(invalid)).is_err());
    }
    store.save_custom_avatar(&account, None).unwrap();
    assert_eq!(avatar(&mut store).as_deref(), Some(platform));
    store.save_custom_avatar(&account, Some(custom)).unwrap();
    store.remove_connection(&account).unwrap();
    assert!(store
        .setting(&format!("botAvatar:{account}"))
        .unwrap()
        .is_none());
}

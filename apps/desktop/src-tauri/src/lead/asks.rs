//! Asks ("找你") that sessions raise for the user, and the ledger of receipts
//! delivered to leads.

use super::*;

const MAX_TITLE_CHARS: usize = 120;
const MAX_BODY_CHARS: usize = 4_000;
const MAX_OPTIONS: usize = 4;
const MAX_OPTION_CHARS: usize = 40;
const MAX_ANSWER_CHARS: usize = 8_000;

pub(crate) struct AskRequest {
    pub runtime_id: String,
    pub title: String,
    pub body: Option<String>,
    pub options: Vec<String>,
}

/// The ask's lead is filled in by `raise_ask`.
pub(super) fn new_ask(request: AskRequest, now: DateTime<Utc>) -> Result<LeadAsk, String> {
    let title = one_line(&request.title);
    if title.is_empty() {
        return Err("ASK_INVALID: a title is required".into());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("ASK_INVALID: keep the title within {MAX_TITLE_CHARS} characters"));
    }
    let body = request.body.unwrap_or_default().trim().to_string();
    if body.chars().count() > MAX_BODY_CHARS {
        return Err(format!("ASK_INVALID: keep the body within {MAX_BODY_CHARS} characters"));
    }
    let mut options: Vec<String> = Vec::new();
    for option in request.options {
        let option = one_line(&option);
        if option.is_empty() || options.contains(&option) {
            continue;
        }
        if option.chars().count() > MAX_OPTION_CHARS {
            return Err(format!("ASK_INVALID: keep each option within {MAX_OPTION_CHARS} characters"));
        }
        options.push(option);
    }
    if options.len() > MAX_OPTIONS {
        return Err(format!("ASK_INVALID: at most {MAX_OPTIONS} options"));
    }
    Ok(LeadAsk {
        id: format!("ask-{}-{:08x}", now.timestamp_millis(), rand::random::<u32>()),
        lead_id: String::new(),
        runtime_id: request.runtime_id,
        title,
        body,
        options,
        created_at: now,
        status: AskStatus::Open,
        answer: None,
        closed_at: None,
    })
}

/// Whose row shows an ask: the lead that asked, else the lead the asking
/// session reports to, else the lead focused on its project, else the first.
pub(super) fn ask_owner<'a>(
    state: &'a LeadState,
    runtime_id: &str,
    report_to: Option<&str>,
    project_dir: &str,
) -> Option<&'a LeadProfile> {
    state
        .lead_of(runtime_id)
        .or_else(|| report_to.and_then(|target| state.lead_of(target)))
        .or_else(|| state.lead_for_project(project_dir))
        .or_else(|| state.leads.first())
}

pub(crate) fn raise_ask(
    app: &AppHandle,
    native: &NativeRuntimeManager,
    request: AskRequest,
) -> Result<LeadAsk, String> {
    let mut source = native
        .get_session_summary(&request.runtime_id)?
        .ok_or_else(|| format!("ASK_SOURCE_NOT_FOUND: session {} does not exist", request.runtime_id))?;
    crate::title_overrides::TitleOverrides::load().apply_native_session_title(&mut source);
    let mut ask = new_ask(request, Utc::now())?;
    // Some(name) when a lead asked; its name may be empty (named after its avatar).
    let lead_name = update_state(|state| {
        let owner = ask_owner(state, &ask.runtime_id, source.report_to.as_deref(), &source.project_dir);
        let lead_name = owner
            .filter(|lead| lead.owns(&ask.runtime_id))
            .map(|lead| lead.name.clone());
        ask.lead_id = owner.map(|lead| lead.id.clone()).unwrap_or_default();
        state.asks.push(ask.clone());
        Ok(lead_name)
    })?;
    let source_label = match lead_name {
        Some(name) => (!name.is_empty()).then_some(name),
        None => source
            .display_title
            .as_deref()
            .map(|title| truncate_chars(&one_line(title), 40)),
    };
    crate::notifications::maybe_notify_ask(app, source_label.as_deref(), &ask.title);
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(ask)
}

pub(crate) fn answer_ask(
    app: &AppHandle,
    native: &Arc<NativeRuntimeManager>,
    mutations: &EnvironmentMutationCoordinator,
    id: &str,
    text: &str,
) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("ASK_ANSWER_EMPTY: write a reply first".into());
    }
    if text.chars().count() > MAX_ANSWER_CHARS {
        return Err(format!("ASK_ANSWER_TOO_LONG: keep the reply within {MAX_ANSWER_CHARS} characters"));
    }
    let ask = read_state()?
        .asks
        .into_iter()
        .find(|ask| ask.id == id)
        .ok_or("ASK_NOT_FOUND: this question no longer exists")?;
    if ask.status != AskStatus::Open {
        return Err("ASK_CLOSED: this question was already handled".into());
    }
    let message = format!("回复「{}」：\n{text}", ask.title);
    {
        let _mutation = mutations.lock()?;
        native.send_user_message(
            app,
            &ask.runtime_id,
            &message,
            None,
            None,
            None,
            Some(&format!("{ASK_CLIENT_PREFIX}{}", ask.id)),
        )?;
    }
    update_state(|state| {
        if let Some(ask) = state.asks.iter_mut().find(|ask| ask.id == id) {
            ask.status = AskStatus::Answered;
            ask.answer = Some(truncate_chars(text, 500));
            ask.closed_at = Some(Utc::now());
        }
        Ok(())
    })?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

pub(crate) fn dismiss_ask(app: &AppHandle, id: &str) -> Result<(), String> {
    update_state(|state| {
        let ask = state
            .asks
            .iter_mut()
            .find(|ask| ask.id == id)
            .ok_or("ASK_NOT_FOUND: this question no longer exists")?;
        if ask.status == AskStatus::Open {
            ask.status = AskStatus::Dismissed;
            ask.closed_at = Some(Utc::now());
        }
        Ok(())
    })?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

/// The user wrote to the asking session itself (its composer, not an ask card):
/// they have settled whatever it asked, so its open asks close as answered.
/// Returns whether any closed.
pub(super) fn settle_asks_replied_in(state: &mut LeadState, runtime_id: &str, text: &str, now: DateTime<Utc>) -> bool {
    let mut closed = false;
    for ask in state
        .asks
        .iter_mut()
        .filter(|ask| ask.status == AskStatus::Open && ask.runtime_id == runtime_id)
    {
        ask.status = AskStatus::Answered;
        ask.answer = Some(truncate_chars(text.trim(), 500));
        ask.closed_at = Some(now);
        closed = true;
    }
    closed
}

/// Called after the user's own message reached a native session.
pub(crate) fn settle_asks_on_user_reply(app: &AppHandle, runtime_id: &str, text: &str) {
    // Read first: most sessions never asked, and they should not write the state file.
    let has_open = read_state()
        .map(|state| state.asks.iter().any(|ask| ask.status == AskStatus::Open && ask.runtime_id == runtime_id))
        .unwrap_or(false);
    if !has_open {
        return;
    }
    match update_state(|state| Ok(settle_asks_replied_in(state, runtime_id, text, Utc::now()))) {
        Ok(true) => {
            let _ = app.emit(CHANGED_EVENT, ());
        }
        Ok(false) => {}
        Err(error) => eprintln!("Lead asks from {runtime_id} stayed open after a reply: {error}"),
    }
}

// ---------------------------------------------------------------- receipts

/// Returns whether the receipt went to a lead and was recorded. Other
/// report-back targets leave no trace here (and create no state file).
pub(super) fn record_receipt_at(path: &Path, home: &Path, entry: ReceiptEntry) -> Result<bool, String> {
    let _guard = lock_state();
    let mut state = load_at(path, home)?;
    if !state.is_lead(&entry.target) {
        return Ok(false);
    }
    state.receipts.push(entry);
    state.bound();
    save_at(path, &state)?;
    Ok(true)
}

/// Called by report-back after a receipt reached its target.
pub(crate) fn record_receipt(
    app: &AppHandle,
    source: &str,
    target: &str,
    seq: u64,
    outcome: &str,
    headline: &str,
) {
    let entry = ReceiptEntry {
        at: Utc::now(),
        source: source.to_string(),
        target: target.to_string(),
        seq,
        outcome: outcome.to_string(),
        headline: truncate_chars(&one_line(headline), 240),
    };
    let recorded = lead_dir().and_then(|home| record_receipt_at(&state_path_for(&home), &home, entry));
    match recorded {
        Ok(true) => {
            let _ = app.emit(CHANGED_EVENT, ());
        }
        Ok(false) => {}
        Err(error) => eprintln!("Lead ledger missed a receipt from {source}: {error}"),
    }
}

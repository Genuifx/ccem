//! The lead roster: adding, renaming and removing leads.

use super::*;

pub(super) fn clean_name(name: &str) -> Result<String, String> {
    let name = one_line(name);
    if name.chars().count() > MAX_NAME_CHARS || name.chars().any(char::is_control) {
        return Err(format!(
            "LEAD_NAME_INVALID: keep the name within {MAX_NAME_CHARS} characters"
        ));
    }
    Ok(name)
}

pub(super) fn clean_avatar(avatar: &str) -> Result<String, String> {
    let avatar = avatar.trim();
    let valid = !avatar.is_empty()
        && avatar.len() <= 32
        && avatar
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !valid {
        return Err("LEAD_AVATAR_INVALID: unknown avatar".into());
    }
    Ok(avatar.to_string())
}

/// A new lead starts from the first lead's models but none of its projects;
/// it has no session until the user starts it.
pub(super) fn add_lead(state: &mut LeadState, root: &Path, name: String, avatar: String) -> Result<String, String> {
    if state.leads.len() >= MAX_LEADS {
        return Err(format!("LEAD_LIMIT: at most {MAX_LEADS} leads"));
    }
    let id = loop {
        let id = format!("{:08x}", rand::random::<u32>());
        if state.find(&id).is_none() {
            break id;
        }
    };
    let settings = state
        .leads
        .first()
        .map(|lead| LeadSettings {
            projects: Vec::new(),
            ..lead.settings.clone()
        })
        .unwrap_or_default();
    state.leads.push(LeadProfile {
        dir: root.join(&id).display().to_string(),
        id: id.clone(),
        name,
        avatar,
        settings,
        ..LeadProfile::default()
    });
    Ok(id)
}

/// Stops treating a lead as one. Its sessions keep running and its notebook
/// stays; its open asks move to the first remaining lead.
pub(super) fn drop_lead(state: &mut LeadState, id: &str) -> Result<(), String> {
    let index = state
        .leads
        .iter()
        .position(|lead| lead.id == id)
        .ok_or_else(|| not_found(id))?;
    if state.leads.len() == 1 {
        return Err("LEAD_LAST: keep at least one lead".into());
    }
    state.leads.remove(index);
    let heir = state.leads[0].id.clone();
    for ask in state
        .asks
        .iter_mut()
        .filter(|ask| ask.lead_id == id && ask.status == AskStatus::Open)
    {
        ask.lead_id = heir.clone();
    }
    Ok(())
}

pub(crate) fn create_lead(app: &AppHandle, name: &str, avatar: &str) -> Result<String, String> {
    let name = clean_name(name)?;
    let avatar = clean_avatar(avatar)?;
    let root = leads_root(&lead_dir()?);
    let id = update_state(|state| add_lead(state, &root, name, avatar))?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(id)
}

pub(crate) fn update_lead(
    app: &AppHandle,
    id: &str,
    name: Option<String>,
    avatar: Option<String>,
) -> Result<(), String> {
    let name = name.as_deref().map(clean_name).transpose()?;
    let avatar = avatar.as_deref().map(clean_avatar).transpose()?;
    update_state(|state| {
        let lead = state.find_mut(id)?;
        if let Some(name) = name {
            lead.name = name;
        }
        if let Some(avatar) = avatar {
            lead.avatar = avatar;
        }
        Ok(())
    })?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

pub(crate) fn remove_lead(app: &AppHandle, id: &str) -> Result<(), String> {
    update_state(|state| drop_lead(state, id))?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

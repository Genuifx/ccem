//! The Codex models a worker role can pick: the list Codex itself caches for
//! the signed-in account (`models_cache.json` in the Codex home CCEM sessions
//! use). Codex owns that file's format, so anything unreadable just means no
//! list; the role picker still offers Codex's own default model.

use super::*;

/// The reasoning efforts CCEM passes to Codex (`modelReasoningEffort`).
const CODEX_EFFORTS: [&str; 5] = ["minimal", "low", "medium", "high", "xhigh"];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexModel {
    pub id: String,
    pub name: String,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
}

#[derive(Deserialize)]
struct Cache {
    #[serde(default)]
    models: Vec<CachedModel>,
}

#[derive(Deserialize)]
struct CachedModel {
    slug: String,
    display_name: Option<String>,
    visibility: Option<String>,
    default_reasoning_level: Option<String>,
    #[serde(default)]
    supported_reasoning_levels: Vec<CachedLevel>,
}

#[derive(Deserialize)]
struct CachedLevel {
    effort: String,
}

/// The models Codex lists for picking, in its own order.
pub(super) fn parse_codex_models(bytes: &[u8]) -> Vec<CodexModel> {
    let Ok(cache) = serde_json::from_slice::<Cache>(bytes) else {
        return Vec::new();
    };
    cache
        .models
        .into_iter()
        .filter(|model| {
            model.visibility.as_deref() == Some("list")
                && validate_task_model(NativeProvider::Codex, Some(&model.slug)).is_ok()
        })
        .map(|model| {
            let efforts: Vec<String> = model
                .supported_reasoning_levels
                .into_iter()
                .map(|level| level.effort)
                .filter(|effort| CODEX_EFFORTS.contains(&effort.as_str()))
                .collect();
            let default_effort = model.default_reasoning_level.filter(|effort| efforts.contains(effort));
            let name = model
                .display_name
                .map(|name| one_line(&name))
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| model.slug.clone());
            CodexModel {
                id: model.slug,
                name,
                efforts,
                default_effort,
            }
        })
        .collect()
}

pub(crate) fn codex_models() -> Vec<CodexModel> {
    let path = crate::agent_home::codex_home().join("models_cache.json");
    fs::read(path)
        .map(|bytes| parse_codex_models(&bytes))
        .unwrap_or_default()
}

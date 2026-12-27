//! What a lead works with: the model for each role and the projects it
//! focuses on. Saved per lead in lead.json and rendered into its rules.

use super::*;

/// One role's model choice. Agy and Codex pick a task model; Claude picks a
/// CCEM environment.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct AgentChoice {
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env_name: Option<String>,
}

impl AgentChoice {
    pub(super) fn agy(model: &str, effort: &str) -> Self {
        Self {
            provider: "agy".into(),
            model: Some(model.into()),
            effort: Some(effort.into()),
            env_name: None,
        }
    }

    pub(crate) fn normalized(&self) -> Self {
        let clean = |value: &Option<String>| {
            value
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        };
        let provider = self.provider.trim().to_ascii_lowercase();
        let is_claude = provider == "claude";
        Self {
            model: if is_claude { None } else { clean(&self.model) },
            env_name: if is_claude { clean(&self.env_name) } else { None },
            effort: clean(&self.effort).map(|value| value.to_ascii_lowercase()),
            provider,
        }
    }

    pub(crate) fn validate(&self, role: &str, allow_codex: bool) -> Result<(), String> {
        let provider = match self.provider.as_str() {
            "agy" => NativeProvider::Agy,
            "claude" => NativeProvider::Claude,
            "codex" if allow_codex => NativeProvider::Codex,
            _ => {
                return Err(format!(
                    "LEAD_SETTINGS_INVALID: the {role} must be an Antigravity or Claude session"
                ))
            }
        };
        validate_task_model(provider, self.model.as_deref())
            .map_err(|error| format!("LEAD_SETTINGS_INVALID: {role}: {error}"))?;
        if let Some(effort) = self.effort.as_deref() {
            if !EFFORTS.contains(&effort) {
                return Err(format!(
                    "LEAD_SETTINGS_INVALID: {role}: unknown effort '{effort}'"
                ));
            }
        }
        if let Some(env) = self.env_name.as_deref() {
            if env.chars().count() > 200 || env.chars().any(char::is_control) {
                return Err(format!(
                    "LEAD_SETTINGS_INVALID: {role}: invalid environment name"
                ));
            }
        }
        Ok(())
    }

    /// The matching `ccem desktop create` flags, as written into the rules.
    pub(super) fn cli_flags(&self) -> String {
        let mut flags = format!("--provider {}", self.provider);
        if let Some(env) = self.env_name.as_deref() {
            flags.push_str(&format!(" --env {}", shell_quote(env)));
        }
        if let Some(model) = self.model.as_deref() {
            flags.push_str(&format!(" --model {model}"));
        }
        if let Some(effort) = self.effort.as_deref() {
            flags.push_str(&format!(" --effort {effort}"));
        }
        flags
    }
}

/// Most models one role may list; each review round opens one session per reviewer.
pub(super) const MAX_ROLE_MODELS: usize = 4;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct LeadSettings {
    pub lead: AgentChoice,
    /// The lead starts with the first and may pick another for a task.
    #[serde(alias = "implementer", deserialize_with = "one_or_many")]
    pub implementers: Vec<AgentChoice>,
    /// Cross-review: every review round goes to each of them.
    #[serde(alias = "reviewer", deserialize_with = "one_or_many")]
    pub reviewers: Vec<AgentChoice>,
    /// The projects the user asked this lead to focus on: absolute folders,
    /// in the user's order. Named in its rules; asks from sessions in them
    /// land on its row. Not a fence: the lead still works anywhere asked.
    pub projects: Vec<String>,
}

/// Files written before a role could list several models hold one choice.
fn one_or_many<'de, D>(deserializer: D) -> Result<Vec<AgentChoice>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        Many(Vec<AgentChoice>),
        One(AgentChoice),
    }
    Ok(match OneOrMany::deserialize(deserializer)? {
        OneOrMany::Many(choices) => choices,
        OneOrMany::One(choice) => vec![choice],
    })
}

impl Default for LeadSettings {
    /// Recommendations only: every role is switchable in the lead settings popover.
    fn default() -> Self {
        Self {
            lead: AgentChoice::agy("gemini-4-neon", "low"),
            implementers: vec![AgentChoice::agy("gemini-4-neon", "high")],
            reviewers: vec![AgentChoice::agy("gemini-4-carbon", "medium")],
            projects: Vec::new(),
        }
    }
}

/// Trim trailing separators while keeping a root absolute, including C:\.
fn project_path(path: &str) -> &str {
    let path = path.trim();
    let trimmed = path.trim_end_matches(std::path::is_separator);
    if Path::new(path).has_root() && !Path::new(trimmed).has_root() {
        &path[..trimmed.len() + 1]
    } else {
        trimmed
    }
}

/// `dir` is the project folder or somewhere inside it.
pub(super) fn project_holds(project: &str, dir: &str) -> bool {
    !project.is_empty() && Path::new(dir.trim()).starts_with(project)
}

/// Each choice once, in the user's order.
fn normalized_choices(choices: &[AgentChoice]) -> Vec<AgentChoice> {
    let mut out: Vec<AgentChoice> = Vec::new();
    for choice in choices.iter().map(AgentChoice::normalized) {
        if !out.contains(&choice) {
            out.push(choice);
        }
    }
    out
}

fn validate_choices(role: &str, choices: &[AgentChoice]) -> Result<(), String> {
    if choices.is_empty() {
        return Err(format!("LEAD_SETTINGS_INVALID: pick at least one {role} model"));
    }
    if choices.len() > MAX_ROLE_MODELS {
        return Err(format!("LEAD_SETTINGS_INVALID: at most {MAX_ROLE_MODELS} {role} models"));
    }
    // Workers report back to the lead, so any provider can be one.
    choices.iter().try_for_each(|choice| choice.validate(role, true))
}

/// `a`、`b` as the lead is told about a role's models.
fn flags_list(choices: &[AgentChoice]) -> String {
    let flags: Vec<String> = choices.iter().map(|choice| format!("`{}`", choice.cli_flags())).collect();
    flags.join("、")
}

impl LeadSettings {
    pub(super) fn normalized(&self) -> Self {
        let mut projects: Vec<String> = Vec::new();
        for project in &self.projects {
            let project = project_path(project);
            if !project.is_empty() && !projects.iter().any(|seen| seen == project) {
                projects.push(project.to_string());
            }
        }
        Self {
            lead: self.lead.normalized(),
            implementers: normalized_choices(&self.implementers),
            reviewers: normalized_choices(&self.reviewers),
            projects,
        }
    }

    pub(super) fn validate(&self) -> Result<(), String> {
        // Only Claude and Antigravity sessions have the input queue receipts need.
        self.lead.validate("lead", false)?;
        validate_choices("implementer", &self.implementers)?;
        validate_choices("reviewer", &self.reviewers)?;
        if self.projects.len() > MAX_PROJECTS {
            return Err(format!("LEAD_SETTINGS_INVALID: at most {MAX_PROJECTS} projects"));
        }
        for project in &self.projects {
            let valid = Path::new(project).is_absolute()
                && project.chars().count() <= MAX_PROJECT_CHARS
                && !project.chars().any(char::is_control);
            if !valid {
                return Err(format!(
                    "LEAD_SETTINGS_INVALID: a project must be an absolute folder path: {}",
                    truncate_chars(&one_line(project), 120)
                ));
            }
        }
        Ok(())
    }

    /// What a running lead is told after a save, which it cannot reread from
    /// its rules file; None when nothing it acts on changed. Its own model
    /// takes effect on the next start.
    pub(super) fn change_note(&self, previous: &LeadSettings) -> Option<String> {
        let mut changes = Vec::new();
        if previous.implementers != self.implementers {
            changes.push(format!("实现模型改成 {}", flags_list(&self.implementers)));
        }
        if previous.reviewers != self.reviewers {
            changes.push(if self.reviewers.len() > 1 {
                format!("审查模型改成 {}，每轮审查各审一遍", flags_list(&self.reviewers))
            } else {
                format!("审查模型改成 {}", flags_list(&self.reviewers))
            });
        }
        if previous.projects != self.projects {
            changes.push(if self.projects.is_empty() {
                "不再给你指定重点项目".to_string()
            } else {
                let projects: Vec<String> = self.projects.iter().map(|path| format!("`{path}`")).collect();
                format!("你重点关注的项目改成 {}", projects.join("、"))
            });
        }
        (!changes.is_empty()).then(|| {
            format!(
                "[CCEM] 用户调整了设置：{}。以后按这个来，用户点名的仍然优先。",
                changes.join("；")
            )
        })
    }
}

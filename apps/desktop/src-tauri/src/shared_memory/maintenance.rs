//! Offline housekeeping only touches standalone list items. Condensing prose
//! belongs to the current agent, with the user's existing model and permissions.
use super::{check_path, write_private_atomic, Document, Paths, Scope};
use chrono::{Local, NaiveDate};
use serde::Serialize;
use std::{collections::HashSet, fs, io, path::Path, time::Duration};

#[derive(Default, Serialize)]
pub struct Report {
    pub(super) duplicates: usize,
    pub(super) expired: usize,
}

#[derive(Serialize)]
pub struct Outcome {
    file: Document,
    report: Report,
}

fn expired(item: &str, today: NaiveDate) -> bool {
    if item.ends_with(" <!-- obsolete -->") {
        return true;
    }
    let Some((_, raw)) = item
        .strip_suffix(" -->")
        .and_then(|s| s.rsplit_once(" <!-- expires: "))
    else {
        return false;
    };
    raw.len() == 10 && NaiveDate::parse_from_str(raw, "%Y-%m-%d").is_ok_and(|date| date < today)
}

fn bullet(line: &str) -> Option<&str> {
    let item = line
        .strip_prefix("- ")
        .or_else(|| line.strip_prefix("* "))?
        .trim();
    (!item.is_empty() && !item.starts_with('[')).then_some(item)
}

fn compact(text: &str, today: NaiveDate) -> (String, Report) {
    let mut report = Report::default();
    let mut seen = HashSet::new();
    let mut result = String::with_capacity(text.len());
    let mut fence = None;
    let mut comment = false;
    let mut front_matter = false;
    let mut preformatted = false;
    let lines: Vec<_> = text.split_inclusive('\n').collect();
    for (index, raw) in lines.iter().copied().enumerate() {
        let line = raw.trim_end();
        let trimmed = line.trim_start();
        if index == 0 && line == "---" {
            front_matter = true;
        } else if front_matter {
            front_matter = !matches!(line, "---" | "...");
        } else if preformatted {
            preformatted = !trimmed.to_ascii_lowercase().contains("</pre>");
        } else if let Some((ch, size)) = fence {
            if trimmed.len() >= size && trimmed.chars().all(|c| c == ch) {
                fence = None;
            }
        } else if comment {
            comment = !line.contains("-->");
        } else if trimmed
            .get(..4)
            .is_some_and(|start| start.eq_ignore_ascii_case("<pre"))
            && trimmed[4..].starts_with([' ', '>'])
        {
            preformatted = !trimmed.to_ascii_lowercase().contains("</pre>");
            seen.clear();
        } else if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let ch = trimmed.chars().next().unwrap();
            fence = Some((ch, trimmed.chars().take_while(|c| *c == ch).count()));
            seen.clear();
        } else if line.contains("<!--") && !line.contains("-->") {
            comment = true;
            seen.clear();
        } else if let Some(item) = bullet(line) {
            // Preserve multi-line entries (including nested lists and lazy continuation).
            let mut following = lines[index + 1..].iter().map(|line| line.trim_end());
            let standalone = match following.next() {
                None => true,
                Some("") => following
                    .find(|line| !line.is_empty())
                    .is_none_or(|line| !line.starts_with(char::is_whitespace)),
                Some(next) => {
                    next.starts_with("- ")
                        || next.starts_with("* ")
                        || next.trim_start_matches('#').starts_with(' ') && next.starts_with('#')
                }
            };
            if !standalone {
                seen.clear();
            } else if expired(item, today) {
                report.expired += 1;
                continue;
            } else if !seen.insert(item) {
                report.duplicates += 1;
                continue;
            }
        } else if !line.is_empty() {
            seen.clear();
        }
        result.push_str(raw);
    }
    (result, report)
}

fn snapshot(file: &Document, name: &str) -> io::Result<()> {
    let path = file.path.with_file_name(name);
    check_path(&path, false)?;
    write_private_atomic(&path, file.text.as_bytes())
}

impl Paths {
    // The editor and sweeps share a lock. External file tools do not, so
    // compare against a fresh read again immediately before replacement.
    fn clean(&self, scope: Scope, file: &mut Document, today: NaiveDate) -> Result<Report, String> {
        let (new_text, report) = compact(&file.text, today);
        if new_text != file.text {
            let _lock = self.lock()?;
            self.verify_current(scope, file)?;
            snapshot(file, "MEMORY.before-cleanup.md").map_err(|e| e.to_string())?;
            self.replace(scope, &file.text, &new_text)?;
            file.text = new_text;
        }
        Ok(report)
    }

    fn verify_current(&self, scope: Scope, file: &Document) -> Result<(), String> {
        if self.document(scope, false).map_err(|e| e.to_string())?.text != file.text {
            return Err("STALE_MEMORY".into());
        }
        Ok(())
    }

    // A request is not proof that the agent complied. Limit requests, not
    // successful edits, to one per nonempty document per seven days.
    fn request_review(
        &self,
        scope: Scope,
        file: &Document,
        today: NaiveDate,
    ) -> Result<bool, String> {
        if file.text.trim().is_empty() {
            return Ok(false);
        }
        let _lock = self.lock()?;
        let stamp = file.path.with_file_name(".review-requested");
        check_path(&stamp, false).map_err(|e| e.to_string())?;
        if stamp.try_exists().map_err(|e| e.to_string())? {
            let previous = fs::read_to_string(&stamp).map_err(|e| e.to_string())?;
            if let Ok(day) = previous.parse::<NaiveDate>() {
                if (0..7).contains(&(today - day).num_days()) {
                    return Ok(false);
                }
            }
        }
        self.verify_current(scope, file)?;
        snapshot(file, "MEMORY.before-review.md").map_err(|e| e.to_string())?;
        write_private_atomic(&stamp, today.to_string().as_bytes()).map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub(super) fn maintain(
        &self,
        scope: Scope,
        file: &mut Document,
        today: NaiveDate,
    ) -> Result<bool, String> {
        match self
            .clean(scope, file, today)
            .and_then(|_| self.request_review(scope, file, today))
        {
            Ok(due) => Ok(due),
            Err(e) => {
                eprintln!("Memory maintenance deferred: {e}");
                *file = self.document(scope, false).map_err(|e| e.to_string())?;
                Ok(false)
            }
        }
    }
}

#[tauri::command]
pub async fn tidy_shared_memory(
    working_dir: String,
    scope: Scope,
    original: String,
) -> Result<Outcome, String> {
    let paths = Paths::for_workspace(&working_dir)?;
    let mut file = paths.document(scope, false).map_err(|e| e.to_string())?;
    if file.text != original {
        return Err("STALE_MEMORY".into());
    }
    let report = paths.clean(scope, &mut file, Local::now().date_naive())?;
    Ok(Outcome { file, report })
}

fn sweep(root: &Path, today: NaiveDate) -> io::Result<()> {
    if !root.try_exists()? {
        return Ok(());
    }
    check_path(root, true)?;
    let projects = root.join("projects");
    let mut paths = Paths {
        root: root.to_owned(),
        project: projects.clone(),
    };
    let visit = |paths: &Paths, scope| {
        let result = paths
            .document(scope, false)
            .map_err(|e| e.to_string())
            .and_then(|mut file| paths.clean(scope, &mut file, today));
        if let Err(e) = result {
            eprintln!("Memory cleanup deferred: {e}");
        }
    };
    visit(&paths, Scope::Global);
    if !projects.try_exists()? {
        return Ok(());
    }
    check_path(&projects, true)?;
    for entry in fs::read_dir(projects)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        paths.project = entry.path();
        visit(&paths, Scope::Project);
    }
    Ok(())
}

// Only the owner of automatic desktop services starts this task. Check the
// local date again after sleep/wake rather than requiring a midnight timer.
pub(crate) fn start() {
    tauri::async_runtime::spawn(async {
        let mut last = None;
        loop {
            let today = Local::now().date_naive();
            if last != Some(today) {
                let run = tauri::async_runtime::spawn_blocking(move || {
                    sweep(&crate::config::get_ccem_dir().join("memory"), today)
                })
                .await;
                match run {
                    Ok(Ok(())) => last = Some(today),
                    Ok(Err(e)) => eprintln!("Memory sweep deferred: {e}"),
                    Err(e) => eprintln!("Memory sweep interrupted: {e}"),
                }
            }
            tokio::time::sleep(Duration::from_secs(30 * 60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::{attach, REVIEW};
    use super::*;

    fn day(n: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, n).unwrap()
    }

    fn workspace(temp: &Path) -> Paths {
        Paths::new(temp.join("memory"), temp.to_str().unwrap()).unwrap()
    }

    #[test]
    fn only_standalone_bullets_in_the_same_group_are_collapsed() {
        let input = "# one\r\n- A\r\n* A\r\n- A (except CI)\r\n- old <!-- expires: 2026-12-09 -->\r\n- retired <!-- obsolete -->\r\n## two\r\n- A\r\n- today <!-- expires: 2026-12-10 -->\r\n- bad <!-- expires: 2026-02-30 -->";
        let (text, report) = compact(input, day(10));
        assert_eq!((report.duplicates, report.expired), (1, 2));
        assert_eq!(text,"# one\r\n- A\r\n- A (except CI)\r\n## two\r\n- A\r\n- today <!-- expires: 2026-12-10 -->\r\n- bad <!-- expires: 2026-02-30 -->");
        assert_eq!(compact(&text, day(10)).0, text);
    }

    #[test]
    fn preserve_examples_tasks_and_multiline_items() {
        let input = "---\nitems:\n- a\n- a\n---\n<pre>\n- example <!-- obsolete -->\n</pre>\n```md\n- example <!-- obsolete -->\n```\n~~~\n- foo\n- foo\n~~~\n<!--\n- note\n- note\n-->\n- [ ] task\n- [ ] task\n- parent <!-- obsolete -->\n  - child\n- paragraph <!-- obsolete -->\n\n    code\n- lazy <!-- obsolete -->\ncontinued\n";
        assert_eq!(compact(input, day(10)).0, input);
    }

    #[test]
    fn daily_sweep_backs_up_changes_only_and_skips_redirects() {
        let temp = tempfile::tempdir().unwrap();
        let paths = workspace(temp.path());
        let global = paths.save(Scope::Global, "", "- a\n- a\n".into()).unwrap();
        let project = paths
            .save(
                Scope::Project,
                "",
                "- b <!-- expires: 2026-12-10 -->".into(),
            )
            .unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(temp.path(), paths.root.join("projects/alias")).unwrap();
        let outside = temp.path().join("MEMORY.md");
        fs::write(&outside, "- outside <!-- obsolete -->").unwrap();
        sweep(&paths.root, day(10)).unwrap();
        assert_eq!(paths.load(false).unwrap().global.text, "- a\n");
        assert!(!paths.project.join("MEMORY.before-cleanup.md").exists());
        sweep(&paths.root, day(11)).unwrap();
        assert_eq!(paths.load(false).unwrap().project.text, "");
        for doc in [global, project] {
            assert_eq!(
                fs::read_to_string(doc.path.with_file_name("MEMORY.before-cleanup.md")).unwrap(),
                doc.text
            );
        }
        assert_eq!(
            fs::read_to_string(outside).unwrap(),
            "- outside <!-- obsolete -->"
        );
    }

    #[test]
    fn reviews_follow_each_nonempty_documents_own_calendar() {
        let temp = tempfile::tempdir().unwrap();
        let paths = workspace(temp.path());
        let file = paths
            .save(
                Scope::Project,
                "",
                "- A\n- A\n- retired <!-- obsolete -->".into(),
            )
            .unwrap();
        assert!(!attach("read", &paths, false).unwrap().contains(REVIEW));
        assert!(!paths.project.join(".review-requested").exists());
        assert_eq!(paths.load(false).unwrap().project.text, file.text);
        let prompt = attach("write", &paths, true).unwrap();
        assert!(prompt.contains(REVIEW) && prompt.contains("Documents due for review: project."));
        let data: serde_json::Value = serde_json::from_str(prompt.lines().nth(2).unwrap()).unwrap();
        assert_eq!(data["project"]["text"], "- A\n");
        assert!(!paths.root.join(".review-requested").exists());
        assert_eq!(
            fs::read_to_string(paths.project.join("MEMORY.before-review.md")).unwrap(),
            "- A\n"
        );
        assert!(!attach("again", &paths, true).unwrap().contains(REVIEW));
        let global = paths.save(Scope::Global, "", "long-term".into()).unwrap();
        for (n, expected) in [(1, true), (7, false), (8, true)] {
            assert_eq!(
                paths
                    .request_review(Scope::Global, &global, day(n))
                    .unwrap(),
                expected
            );
        }
    }

    #[test]
    fn stale_cleanup_preserves_new_edits_and_previous_snapshot() {
        let temp = tempfile::tempdir().unwrap();
        let paths = workspace(temp.path());
        let mut file = paths.save(Scope::Global, "", "- A\n- A".into()).unwrap();
        fs::write(&file.path, "new").unwrap();
        assert!(matches!(paths.clean(Scope::Global,&mut file,day(10)),Err(e) if e=="STALE_MEMORY"));
        assert!(!paths.root.join("MEMORY.before-cleanup.md").exists());
        assert!(!paths.maintain(Scope::Global, &mut file, day(10)).unwrap());
        assert_eq!(file.text, "new");
    }
}

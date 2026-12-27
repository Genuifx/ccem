"""Revert individual surviving hunks or reviewed behavioral changes in an ephemeral checkout."""
import json
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile
from evidence import BROWSER_CONTROLS, CASES, HERE, LANE, ROOT, SHA, digest, git, record
from pairs import materialize
from sandbox import compare, production, tap, tree

BROWSER = LANE.startswith("browser-")
SELECTED = {int(s) for s in os.environ.get("CASE_IDS", "").split(",") if s}


def reverse(commit):
    """Only reverse hunks whose entire postimage including local context matches exactly once."""
    delta = git("diff", "--no-renames", "--no-ext-diff", "--no-textconv", "-U2",
                commit + "^", commit, "--", "apps", "packages", "server", "src/ui.ts").decode(errors="replace")
    changes = []
    for block in delta.split("\ndiff --git "):
        match = re.search(r"(?m)^\+\+\+ b/([\w./-]+)$", block)
        if not match or "--- /dev/null" in block:
            continue
        path = match[1]
        if path == "src/ui.ts":  # The CLI moved into the monorepo after the redraw fix.
            path = "apps/cli/src/ui.ts"
        if not (production(path) and (ROOT / path).is_file() and
                path.endswith((".ts", ".tsx", ".mjs", ".css", ".js", ".cjs"))):
            continue
        if BROWSER and not (path.startswith("apps/desktop/src/") and path.endswith((".ts", ".tsx", ".css"))):
            continue
        source = (ROOT / path).read_text()
        for hunk in re.split(r"(?m)^@@ .+? @@[^\n]*\n", block)[1:]:
            lines = hunk.splitlines()
            after = "\n".join(x[1:] for x in lines if x.startswith((" ", "+")))
            before = "\n".join(x[1:] for x in lines if x.startswith((" ", "-")))
            if len(after.strip()) > 18 and after != before and source.count(after) == 1:
                changes.append([path, after, before])
    return changes


def modify(dest, changes):
    for path, after, before, *counts in changes:
        assert production(path) and after and after != before
        target = dest / path
        src = target.read_text()
        expected = counts[0] if counts else 1
        if src.count(after) != expected:
            raise ValueError(f"Anchor drift in {path}: expected {expected}, got {src.count(after)}")
        target.write_text(src.replace(after, before))
    return dest


def browser(file, title):
    args = ["node", "--test", "--test-reporter=tap", "--test-timeout=45000",
            "--test-name-pattern=^" + re.escape(title) + "$", file]
    try:
        result = sp.run(args, cwd=ROOT / "apps/desktop", capture_output=True, timeout=90, text=True)
    except sp.TimeoutExpired:
        return 124, "timeout", None
    value = tap(result.stdout, re.escape(title)).get(title, "not executed")
    location = re.search(re.escape(file) + r":(\d+):\d+\)?$", result.stdout, re.M)
    error = re.search(r"(?m)^\s+error: (?:\|[-+]?\n\s*)?(.*)", result.stdout)
    if error:
        print("Browser diagnostic:", error[1][:100])
    return result.returncode, value, int(location[1]) if location else None


def run_browser(i, file, title, changes, method, controls):
    paths = {path: (ROOT / path).read_bytes() for path, *_ in changes}
    test_path = ROOT / file
    test_digest = digest(test_path.read_bytes())
    rel = str(Path(file).relative_to("apps/desktop"))
    required = BROWSER_CONTROLS.get(i, 1)
    key = file, title, required
    if key not in controls:
        # These popup interactions have previously failed intermittently.
        # Use fresh Chromium processes. Stop on the first failure, never retry it.
        for sample in range(1, required + 1):
            ok, check, control_line = browser(rel, title)
            if ok or check != "pass":
                break
        controls[key] = ok, check, control_line, sample
    ok, check, control_line, sample = controls[key]
    try:
        modify(ROOT, changes)
        assert digest(test_path.read_bytes()) == test_digest
        bad, diagnostic, line = browser(rel, title)
    finally:
        for path, content in paths.items():
            (ROOT / path).write_bytes(content)
    matched = check == "pass" and diagnostic.startswith("assert:")
    return ok, bad, matched, dict(test_sha256=test_digest, positive=check, control_line=control_line,
                                  control_runs=sample, diagnostic=diagnostic, line=line)


def run():
    current = None if BROWSER else tree(SHA)
    controls = {}
    manual = json.loads((HERE / ("browser.json" if BROWSER else "node.json")).read_text())
    for i in sorted(SELECTED or map(int, manual)):
        row = CASES[i]
        config = manual.get(str(i), {})
        file = config.get("file", row["path"])
        title = config.get("title", row["check_or_reason"].split(" [jobs ")[0])
        changes = config.get("edits") or reverse(row["commit"])
        if not changes:
            record(i, "no-matching-hunks", title, None, None, False)
            continue
        method = ("browser-" if BROWSER else "node-") + ("fault" if "edits" in config else "reverse")
        print("Case", i, method, flush=True)
        try:
            if BROWSER:
                ok, bad, hit, details = run_browser(i, file, title, changes, method, controls)
            else:
                with tempfile.TemporaryDirectory() as tmp:
                    src = materialize(Path(tmp) / "control", current)
                    ok, bad, hit, details = compare(src, file, title,
                        lambda: modify(materialize(Path(tmp) / "fault", current), changes))
        except ValueError as exc:
            if not str(exc).startswith("Anchor drift"):
                raise
            record(i, method, title, None, None, False, diagnostic=str(exc))
            continue
        record(i, method, title, ok, bad, hit, path=file, patch=digest(json.dumps(changes).encode()),
               paths=sorted(set(change[0] for change in changes)), reason=config.get("reason"), **details)

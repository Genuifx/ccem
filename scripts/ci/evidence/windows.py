"""Small platform regressions on Windows, with the runner's real path and prefix semantics."""
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
from evidence import CASES, ROOT, digest, git, record
from sandbox import tap

assert os.name == "nt"
PREFIX = "apps/desktop/src-tauri/src/"
SELECT = {int(s) for s in os.environ.get("CASE_IDS", "").split(",") if s}


def source(i, path, parent=False):
    spec = CASES[i]["commit"] + ("^:" if parent else ":")
    return git("show", spec + path).decode()


def get(text, regex):
    return re.search(regex, text, re.M | re.S)[0]


def function(text, name):
    return get(text, r"^fn " + name + r"\(.*?^\}")


def case(text, name):
    return get(text, r"^    fn " + name + r"\(\) \{.*?^    \}")


def run(i, file, name, sample, method="windows-test-revision"):
    if SELECT and i not in SELECT:
        return
    path = PREFIX + file + ".rs"
    statuses, hashes, signals = [], [], []
    with tempfile.TemporaryDirectory() as tmp:
        for parent in (False, True):
            rs = Path(tmp) / ("parent.rs" if parent else "fixed.rs")
            rs.write_text(sample(source(i, path, parent)), encoding="utf8")
            hashes.append(digest(rs.read_bytes()))
            exe = rs.with_suffix(".exe")
            compile_result = sp.run(["rustc", "--test", "--edition=2021", "--crate-name", "platform_fixture",
                                     "-Awarnings", rs, "-o", exe], cwd=tmp, timeout=60, capture_output=True)
            if compile_result.returncode:
                print("Failed to compile", i, compile_result.stderr.decode(errors="replace")[:380])
                record(i, method, name, None, None, False, diagnostic="fixture build failed")
                return
            test = sp.run([exe, "--exact", name, "--nocapture"], cwd=tmp, capture_output=True, timeout=10)
            output = (test.stdout + test.stderr).decode(errors="replace")
            statuses.append(test.returncode)
            if not parent:
                signals.append(f"test {name} ... ok" in output and "1 passed;" in output)
            else:
                signals.append("1 failed;" in output and "panicked at" in output and
                               ("assertion " in output or "assertion failed:" in output))
    record(i, method, name, *statuses, all(signals) and hashes[0] != hashes[1],
           path=path, body=hashes, tested=signals[0], assertion=signals[1])


def launcher(i):
    # These two commits specifically corrected the tests, so run the reviewed
    # historical assertions against the same launcher's read-only --describe.
    if SELECT and i not in SELECT:
        return
    path = CASES[i]["path"]
    name = CASES[i]["check_or_reason"].split(" [jobs ")[0]
    heading = """import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
const desktopDir = path.resolve('apps/desktop');
const launcherPath = path.join(desktopDir, 'scripts', 'tauri-dev.mjs');
"""
    statuses, hashes, diagnostics = [], [], []
    for parent in (False, True):
        body = get(source(i, path, parent), "^test\\('" + re.escape(name) + r"'.*?^\}\);")
        assert "'--describe', '--worktree-root'" in body
        hashes.append(digest(body.encode()))
        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp) / "namespace.mjs"
            script.write_text(heading + body, encoding="utf8")
            result = sp.run(["node", "--test", "--test-reporter=tap", script], cwd=ROOT,
                            timeout=60, capture_output=True)
            status = tap(result.stdout.decode(errors="replace").replace("\r\n", "\n"),
                         re.escape(name)).get(name, "not run")
            diagnostics.append(status)
            statuses.append(result.returncode)
    record(i, "windows-test-revision", name, *statuses, hashes[0] != hashes[1] and
           diagnostics[0] == "pass" and diagnostics[1].startswith("assert:"), body=hashes,
           path=path, positive=diagnostics[0], diagnostic=diagnostics[1])


launcher(358)
launcher(458)


def topic(s):
    check = next(line for line in s.splitlines() if "parsed.project_dir" in line and "ends_with" in line)
    return """use std::path::{Path,PathBuf};
mod dirs { pub fn home_dir()->Option<std::path::PathBuf>{std::env::current_dir().ok()} }
struct Topic { project_dir:String }
""" + function(s, "expand_home_dir") + """
#[test] fn topic_directory() {
    let parsed = Topic { project_dir: expand_home_dir("~/Github/home") };
""" + check + "\n}"


run(146, "telegram/mod", "topic_directory", topic)
name = "helper_env_path_prepends_user_path_to_existing_path"
run(179, "native_runtime", name, lambda s:
    "use std::collections::HashMap;\n" +
    "\n".join(function(s, f) for f in ("env_path_separator", "merge_path_values_with_separator",
                                      "merge_path_values", "merge_helper_env_path")) + "\n#[test]\n" + case(s, name))
name = "test_resolve_working_dir_absolute_accepted"
run(329, "external_control", name, lambda s: """
mod config {pub fn get_default_working_dir()->Option<String>{None}}
mod dirs {pub fn home_dir()->Option<std::path::PathBuf>{None}}
""" + function(s, "resolve_working_dir") + "\n#[test]\n" + case(s, name))


def handoff(s):
    term = source(359, PREFIX + "terminal.rs")
    supported = get(term, r"^pub fn external_terminal_launch_supported\(\).*?^\}")
    guard = get(s, r"^        if !terminal::external_terminal_launch_supported\(\).*?^        \}")
    test = ("terminal_handoff_rejects_an_unsupported_platform"
            if "fn terminal_handoff_rejects_an_unsupported_platform" in s else
            "terminal_handoff_rejects_a_processing_foreground_without_a_live_helper_ack")
    assertion = get(case(s, test), r"assert!\(error\.contains\(.*?\);")
    return "mod terminal {\n" + supported + "\n}\nfn handoff()->Result<(),String>{\n" + guard + """
    Ok(())
}
#[test] fn handoff_error() {
    let error = handoff().unwrap_err();
""" + assertion + "\n}"


run(359, "native_runtime", "handoff_error", handoff)

prelude = "use std::{fs,io,path::{Component,Path,PathBuf}};\n"


def root_check(s):
    return prelude + function(s, "validate_no_symlinks") + r"""
#[test] fn check_drive_prefix() {
    let dir = std::env::current_dir().unwrap();
    for root in [dir.clone(),fs::canonicalize(&dir).unwrap()] {
        let result = validate_no_symlinks(&root.join("new-profile").join("profiles.json"));
        assert_eq!(result, Ok(()));
        assert!(validate_no_symlinks(&root.join("invalid\0component")).is_err());
    }
}"""


run(477, "agent_home", "check_drive_prefix", root_check, "windows-parent")


def traversal(s):
    agent = source(478, PREFIX + "agent_home.rs")
    setup = get(s, r"^    let mut traversal = home\.as_os_str.*?let traversal = PathBuf::from\(traversal\);") if "let mut traversal = home.as_os_str" in s else ""
    invalid = 'home.join("../escape")' if 'home.join("../escape")' in s else "traversal"
    return prelude + "\n".join(function(agent, f) for f in
         ("validate_agent_base", "validate_no_symlinks", "resolve_existing_parent")) + """
#[test] fn reject_parent_component() {
    let home = fs::canonicalize(std::env::current_dir().unwrap()).unwrap();
""" + setup + "\n    let invalid = " + invalid + ";\n    assert!(validate_agent_base(&home, &invalid).is_err());\n}"


run(478, "agent_home_tests", "reject_parent_component", traversal)
name = "link_target_spelling_handles_verbatim_paths_without_resolving_missing_code"
run(491, "agent_plugin_links", name, lambda s: prelude + (
    function(s, "same_link_target") if "fn same_link_target(" in s else
    "fn same_link_target(left:&Path, right:&Path)->bool { left == right }") +
    "\n#[test]\n" + function(source(491, PREFIX + "agent_plugin_links_tests.rs"), name),
    "windows-fault")


def agent_fixture(i, title):
    if SELECT and i not in SELECT:
        return
    path = CASES[i]["path"]
    codes, statuses, hashes = [], [], []
    for parent in (False, True):
        body = source(i, path, parent)
        if i == 475:
            # Keep the current child-close listener. The older teardown could
            # wait forever when the helper had already exited on a bad path.
            base = (ROOT / path).read_text(encoding="utf8")
            if parent:
                for bound, old in (("officialHome", "'/official/custom-codex'"),
                                   ("officialSqlite", "'/official/custom-sqlite'")):
                    assert old in body and bound not in body
                    base = re.sub(r"^    const " + bound + r" = .*?;\n", "", base, flags=re.M)
                    base = base.replace(bound, old)
            body = base
        hashes.append(digest(body.encode()))
        script = (ROOT / path).with_name("evidence.mjs")
        assert not script.exists()
        try:
            script.write_text(body, encoding="utf8")
            test = sp.run(["node", "--test", "--test-reporter=tap", "--test-name-pattern=^" +
                           re.escape(title) + "$", script], cwd=script.parent.parent,
                          capture_output=True, timeout=50)
        finally:
            script.unlink(missing_ok=True)
        result = test.stdout.decode(errors="replace").replace("\r\n", "\n")
        status = tap(result, re.escape(title)).get(title, "absent")
        if status.startswith("assert:") and "Codex child did not start" in result:
            status = "initialization failure"
        statuses.append(status)
        codes.append(test.returncode)
    record(i, "windows-test-revision", title, *codes,
           hashes[0] != hashes[1] and statuses[0] == "pass" and statuses[1].startswith("assert:"),
           path=path, body=hashes, positive=statuses[0], diagnostic=statuses[1])


agent_fixture(475, "Codex helper pins shared mode before preferences change")
agent_fixture(476, "builds a non-interactive Claude query environment for desktop sessions")


def harness_manifest():
    """Feed the actual linker directives to rustc, without executing historical build scripts."""
    path = "apps/desktop/src-tauri/build.rs"
    statuses, bodies, signals = [], [], []
    for parent in (False, True):
        build = source(393, path, parent)
        flags = []
        with tempfile.TemporaryDirectory() as tmp:
            name = "windows-app-manifest.xml"
            content = ""
            if 'println!("cargo:rustc-link-arg=/MANIFEST:EMBED");' in build:
                flags.extend(["-C", "link-arg=/MANIFEST:EMBED"])
            if 'println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());' in build:
                content = source(393, "apps/desktop/src-tauri/" + name, parent)
                (Path(tmp) / name).write_text(content, encoding="utf8")
                flags.extend(["-C", "link-arg=/MANIFESTINPUT:" + str(Path(tmp) / name)])
            bodies.append(digest((build + content).encode()))
            stub = Path(tmp) / "harness.rs"
            exe = stub.with_suffix(".exe")
            stub.write_text("#[test] fn loads() {}\n")
            sp.run(["rustc", "--test", "--edition=2021", stub, "-o", exe, *flags],
                   cwd=tmp, timeout=60, check=True)
            sp.run([exe, "--exact", "loads"], cwd=tmp, check=True, timeout=15)
            result = sp.run([sys.executable, "-B", ROOT / "scripts/ci/check-windows-harness.py", exe],
                            capture_output=True, cwd=tmp, timeout=60)
            statuses.append(result.returncode)
            message = result.stdout + result.stderr
            signals.append((b"MSVC test harness lacks its Common-Controls" if parent else
                            b"Verified Common-Controls v6") in message)
            if not signals[-1]:
                print(message.decode(errors="replace")[:500])
    record(393, "windows-parent", "Common-Controls v6 in the MSVC library test executable",
           *statuses, all(signals) and bodies[0] != bodies[1], path=path, body=bodies,
           tested=signals[0], assertion=signals[1])


if not SELECT or 393 in SELECT:
    harness_manifest()

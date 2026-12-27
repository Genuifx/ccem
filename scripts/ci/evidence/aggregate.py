"""Count only complete, distinct comparisons from one immutable ledger and one Actions attempt."""
from collections import Counter
import csv
import json
import os
from pathlib import Path
import re
import advisories
from evidence import ATTEMPT, BROWSER_CONTROLS, CASES, FOLLOWUP, HERE, OUT, REPAIRS, RUN, SHA, digest, git

LEDGER_BLOB = "2e164980bf14534a83fe4687c2fc3cee5e355d10"
FOLLOWUP_BLOB = "7310820c19ef6cd1438b44c2f30a317d22cca13a"
MINIMUM = (len(CASES) * 9 + 9) // 10
FIXTURES = "Historical test revisions and test-only fixtures (supplemental)"
GROUPS = {
    "Production files from the fixing commit and its parent": {"parent"},
    "Original parent files applied to the current tree": {"parent-transplant"},
    "Reversed surviving production hunks": {"browser-reverse", "node-reverse", "release-reverse"},
    "Historical excerpts, manifests, lockfiles and release inputs": {
        "tool-parent", "rust-excerpt", "windows-parent", "sqlite-parent",
        "release-input", "git-index", "locked-versions", "dependency-audit",
    },
    FIXTURES: {
        "windows-test-revision", "node-test-revision", "rust-test-revision", "shell-test-revision",
    },
    "Reintroduced faults in the current implementation": {
        "tool-fault", "rust-fault", "node-fault", "browser-fault", "windows-fault", "workflow-fault", "swift-fault",
    },
}
GROUP = {method: category for category, methods in GROUPS.items() for method in methods}
RUNNERS = {"rust": "macos-latest", "mac-release": "macos-latest", "windows": "windows-latest"}
METHODS = {
    "pair": {"parent", "parent-transplant"},
    "node": {"node-fault", "node-reverse"},
    "browser": {"browser-fault", "browser-reverse"},
    "node-fixtures": {"node-test-revision"},
    "tooling": {"tool-fault", "tool-parent", "sqlite-parent"},
    "windows": {"windows-test-revision", "windows-parent", "windows-fault"},
    "clippy": {"rust-excerpt", "shell-test-revision"},
    "rust": {"rust-fault", "rust-test-revision", "rust-excerpt"},
    "audit": {"dependency-audit"},
    "release": {"release-input", "workflow-fault", "git-index", "locked-versions"},
    "mac-release": {"release-reverse", "swift-fault"},
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def schedule():
    require(git("rev-parse", "HEAD:docs/ci-regressions.tsv").decode().strip() == LEDGER_BLOB,
            "The reference population changed. Start a separate historical evaluation.")
    require(git("rev-parse", "HEAD:docs/ci-regressions-followup.tsv").decode().strip() == FOLLOWUP_BLOB,
            "The supplemental history changed. Start a separate historical evaluation.")
    jobs = json.loads((HERE / "plan.json").read_text())
    owners = {}
    lanes = set()
    for job in jobs:
        lane = job["lane"]
        require(lane not in lanes and re.sub(r"-\d+$", "", lane) in METHODS, f"Invalid lane {lane}")
        lanes.add(lane)
        require(job.get("os", "ubuntu-24.04") == RUNNERS.get(lane, "ubuntu-24.04"),
                f"Unexpected platform for {lane}")
        for token in job["ids"].split(","):
            i = int(token)
            require(i in CASES and i not in owners, f"Excluded, unknown or duplicate case {i}")
            owners[i] = lane
    require(len(owners) >= MINIMUM, "Not enough comparisons scheduled")
    return jobs, owners


def hashed(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[0-9a-f]{64}", value))


def same_test(row):
    positive, negative = row.get("positive"), row.get("diagnostic")
    if isinstance(positive, dict) and isinstance(negative, dict):
        return positive.keys() == negative.keys() and any(
            positive[name] == "pass" and reason.startswith("assert:") for name, reason in negative.items())
    return positive == "pass" and isinstance(negative, str) and negative.startswith("assert:")


def test_frame(row):
    # Require a failure stack in the selected test file. Its location is
    # evidence from this attempt, never a fixed line number to maintain.
    lines = [row.get("line")] if row["method"] in METHODS["browser"] else row.get("stack_lines", [])
    return bool(row.get("path") and lines) and all(type(n) is int and n > 0 for n in lines)


def detected(row):
    """Never count a failure bit by itself. Check the evidence appropriate to the tool."""
    kind = row["method"]
    if (row.get("caught") is not True or type(row["control"]) is not int or row["control"] != 0
            or type(row["negative"]) is not int or row["negative"] not in (1, 2, 101)):
        return False
    if kind == "dependency-audit":
        return (row["base"] == advisories.control_revision(row["id"]) and
                advisories.matched(row["id"], row["fixed"], row["parent_audit"]))
    if kind in METHODS["release"] | METHODS["mac-release"]:
        tests = row.get("tests", [])
        matched = (len(tests) == 2 and bool(tests[0]) and tests[0] == tests[1]
                   if row["path"].endswith(".test.mjs") else not tests)
        return (matched and hashed(row["test_sha256"]) and row["expected"]
                and row["diagnostic"] == ["pass", "expected rejection"])
    if kind in METHODS["pair"]:
        base = row["commit"] if kind == "parent" else SHA
        return (row["base"] == base and row["paths"] and hashed(row["test_sha256"]) and same_test(row)
                and test_frame(row)
                and row["head_control"] == 0 and hashed(row["head_test_sha256"])
                and (row.get("detector") == "head-call" or
                     (row.get("detector") == "head-file" and row["test_sha256"] == row["head_test_sha256"]))
                and any(value.startswith("assert:") and row["head_tests"].get(name) == "pass"
                        for name, value in row["diagnostic"].items()))
    if kind in METHODS["node"] | METHODS["browser"]:
        if kind in METHODS["browser"] and row.get("control_runs") != BROWSER_CONTROLS.get(row["id"], 1):
            return False
        return (hashed(row["patch"]) and hashed(row["test_sha256"]) and bool(row["paths"])
                and same_test(row) and test_frame(row))
    if kind == "rust-fault":
        return (row["negative"] == 101 and row["passed"] is True and row["active"] is True
                and hashed(row["patch"]) and row.get("assertion_site") is not None
                and row["assertion_site"] in row["failures"])
    pair = row.get("body", [])
    if len(pair) != 2 or pair[0] == pair[1] or not all(map(hashed, pair)):
        return False
    if kind == "rust-excerpt":
        control, negative = row["diagnostics"]
        return control == [] and row["check"] in negative
    if kind == "sqlite-parent":
        control, negative = row["sqlite_steps"]
        return 0 < control < 256 <= negative
    if kind in METHODS["tooling"]:
        if row["id"] == 7:
            return row["missing_node_types"]
        return bool(row["matched"]) and (row["positive"] is None or same_test(row))
    if kind in METHODS["windows"] | {"node-test-revision", "rust-test-revision", "shell-test-revision"}:
        return (row.get("tested") and row.get("assertion")) or same_test(row)
    return False


def distinct_faults(rows):
    # Two different tests failing on an identical injected change are only
    # one reproduction. Preserve repeated bugs at distinct historical sites.
    seen = {}
    for i, row in rows.items():
        if not row["method"].endswith("-fault") or not row["caught"]:
            continue
        if "patch" in row:
            key = row["patch"]
            require(hashed(key), f"Invalid change digest for {i}")
        else:
            key = tuple(row["body"])
            require(len(key) == 2 and key[0] != key[1] and all(map(hashed, key)), f"Invalid input pair for {i}")
        require(key not in seen, f"Repeated fault for {seen.get(key)} and {i}")
        seen[key] = i


def collect(folder, owners):
    results = {}
    paths = list(folder.glob("*.jsonl"))
    require({f.stem for f in paths} == set(owners.values()), "Missing or unexpected artifacts")
    parents = dict(line.split()[:2] for line in git("rev-list", "--parents", SHA).decode().splitlines()
                   if " " in line)
    for file in paths:
        for line in file.read_text(encoding="utf8").splitlines():
            row = json.loads(line)
            i = row["id"]
            require(type(i) is int and i in owners and i not in results, f"Unexpected or repeated {i}")
            require(row["lane"] == owners[i] == file.stem, f"Misassigned case {i}")
            require((row["head"], row["run"], row["attempt"]) == (SHA, RUN, ATTEMPT), f"Stale result {i}")
            require(row["commit"] == CASES[i]["commit"] and row["parent"] == parents[row["commit"]],
                    f"Wrong revisions for {i}")
            require(row["check"] and row["method"] in METHODS[re.sub(r"-\d+$", "", file.stem)],
                    f"Unexpected method {i}")
            results[i] = row
    require(set(results) == set(owners), f"Missing results {sorted(owners.keys() - results.keys())}")
    distinct_faults(results)
    return results


def category(row):
    # Terminal command capture and the launch log location only change
    # under cfg(test). Keep them separate even though the assertion is fixed.
    return FIXTURES if row["id"] in {318, 325} else GROUP[row["method"]]


def credited(row):
    return category(row) != FIXTURES and detected(row)


def trace_fault(row):
    """Compare each injected production site with the original repair's file list."""
    if not row["method"].endswith("-fault") or category(row) == FIXTURES:
        return
    sites = row.get("paths") or [row["path"]]
    if row["method"] == "rust-fault":
        sites = ["apps/desktop/src-tauri/src/" + path for path in sites]
    changed = git("diff", "--no-renames", "--name-only", "-z", row["parent"], row["commit"])
    files = set(changed.decode().split("\0")) - {""}
    original = sorted(files.intersection(sites))
    if not original:
        print("RELOCATED " + json.dumps([row["id"], sites, sorted(files)]))
    row.update(injected_files=sites, original_files=original)


def enforce(caught, missed):
    require(10 * len(REPAIRS.intersection(caught)) >= 9 * len(REPAIRS), "Original benchmark below 90%")
    require(len(caught) >= MINIMUM and not missed, "Historical regression check failed")


def signal(row):
    """Short diagnostic for the downloadable index. The raw receipt remains authoritative."""
    if row.get("assertion_site"):
        return ":".join(map(str, row["assertion_site"]))
    if row.get("sqlite_steps"):
        return "SQLite steps " + " -> ".join(map(str, row["sqlite_steps"]))
    if row.get("diagnostics"):
        return ", ".join(row["diagnostics"][1])
    if row.get("parent_audit"):
        return ", ".join(sorted(advisories.FINDINGS[row["id"]].values()))
    if row.get("missing_node_types"):
        return "missing Node declarations"
    if row.get("matched"):
        return row["matched"]
    if row.get("expected"):
        return "matched " + row["expected"]
    if row.get("assertion"):
        return "assertion failed"
    diagnostic = row.get("diagnostic", "")
    if isinstance(diagnostic, dict):
        result = ", ".join(sorted({d for d in diagnostic.values() if d.startswith("assert:")}))
        if row.get("stack_lines"):
            result += f" at {row['path']}:" + ",".join(map(str, row["stack_lines"]))
        return result
    if row.get("line"):
        return f"{diagnostic} at {row['path']}:{row['line']}"
    return diagnostic


def report(rows):
    observed = {i: row for i, row in rows.items() if detected(row)}
    caught = {i: row for i, row in observed.items() if credited(row)}
    for row in caught.values():
        trace_fault(row)
    missed = sorted(rows.keys() - observed.keys())
    counts = Counter(category(r) for r in observed.values())
    original = len(REPAIRS.intersection(caught))
    summary = [
        "## Historical regression comparisons", "",
        f"**{len(caught)} / {len(CASES)} ({len(caught) / len(CASES):.2%})** on \x60{SHA}\x60. "
        f"Minimum {MINIMUM}. Results from run {RUN}, attempt {ATTEMPT}.", "",
        f"Original repairs: {original}/{len(REPAIRS)} ({original / len(REPAIRS):.2%}). "
        f"Later commits: {len(caught) - original}/{len(FOLLOWUP)}. This larger denominator includes "
        "every non-merge commit through 57831896, even feature-only changes.", "",
        "Each repair contributes at most once. Only a fixed detector on both sides earns credit. "
        "Test revisions and test-only fixtures stay in the denominator but earn no credit.", "",
        "| Evidence | Observed |", "| --- | ---: |",
        *(f"| {category} | {counts[category]} |" for category in GROUPS),
        f"| No confirmed rejection | {len(CASES) - len(observed)} |", "",
        f"Observed {len(observed)} paired rejections, including {counts[FIXTURES]} supplemental cases. "
        "Fault reinjection measures sensitivity to a reproduced behavior. It cannot establish that "
        "the whole original checkout would have failed.", "",
    ]
    if missed:
        summary.append("Scheduled cases without a valid rejection: " + ", ".join(map(str, missed)))
    with (OUT / "measurements.tsv").open("w", encoding="utf8", newline="") as f:
        write = csv.writer(f, delimiter="\t", lineterminator="\n").writerow
        write(["id", "repair", "result", "lane", "method", "control", "fault", "check", "signal", "details",
               "injected_files", "original_files", "subject"])
        for i, case in sorted(CASES.items()):
            row = rows.get(i, {})
            status = ("caught" if i in caught else "supplemental" if i in observed
                      else "miss" if i in rows else "unverified")
            details = row.get("reason") or row.get("detector", "")
            if row.get("method") == "dependency-audit":
                details = "fixed tree " + row["base"]
            write([i, case["commit"], status, *(row.get(k, "") for k in
                  ("lane", "method", "control", "negative", "check")), signal(row), details,
                   ", ".join(row.get("injected_files", [])), ", ".join(row.get("original_files", [])),
                   case["subject"]])
    with (OUT / "comparisons.jsonl").open("w", encoding="utf8") as f:
        for _, row in sorted(rows.items()):
            print(json.dumps(dict(row, credited=credited(row)), ensure_ascii=False, separators=(",", ":")), file=f)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as f:
        print("\n".join(summary), file=f)
    print("\n".join(summary))
    data = (OUT / "measurements.tsv").read_bytes()
    print("Measurements SHA-256:", digest(data))
    for line in data.decode().split("\n")[:-1]:
        print("MEASUREMENT " + json.dumps(line, ensure_ascii=False).replace(": error TS", r": \u0065rror TS"))
    # Enforce both the absolute floor and retention of every listed comparison.
    enforce(caught, missed)


if __name__ == "__main__":
    _, scheduled = schedule()
    report(collect(Path("runner-receipts"), scheduled))

"""Receipts for hosted comparisons. Never import a candidate's Python code."""
import csv
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
    sys.exit("Historical comparisons require an isolated GitHub-hosted runner.")

ROOT = Path.cwd()
HERE = Path(__file__).resolve().parent
OUT = ROOT / "evidence-output"
OUT.mkdir(exist_ok=True)
LANE = os.environ["LANE"]
RUN = os.environ["GITHUB_RUN_ID"]
SHA = os.environ["GITHUB_SHA"]
ATTEMPT = os.environ["GITHUB_RUN_ATTEMPT"]
BROWSER_CONTROLS = {201: 5, 338: 5}
with open("docs/ci-regressions.tsv", encoding="utf8") as src:
    LEDGER = {int(r["id"]): r for r in csv.DictReader(src, delimiter="\t")}
CASES = {i: row for i, row in LEDGER.items() if row["evidence"] != "excluded"}
REPAIRS = frozenset(CASES)
# Keep the original benchmark intact. Include every additional non-merge
# commit through the current upstream snapshot in a second, stricter score.
with open("docs/ci-regressions-followup.tsv", encoding="utf8") as src:
    FOLLOWUP = {int(r["id"]): r for r in csv.DictReader(src, delimiter="\t")}
CASES.update(FOLLOWUP)
BY_HASH = {row["commit"][:8]: i for i, row in CASES.items()}
assert len(LEDGER) == 595 and len(REPAIRS) == 566 and len(FOLLOWUP) == 10
assert len(CASES) == len(BY_HASH) == 576
seen = set()


def git(*args):
    return subprocess.check_output(["git", "--no-pager", *args], cwd=ROOT, timeout=90)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def record(i, method, test, ok, fault, detected, **details):
    """Only publish curated metadata. Keep user data and raw subprocess output out of logs."""
    assert i in CASES and i not in seen, i
    seen.add(i)
    sha = CASES[i]["commit"]
    passed = bool(detected and ok == 0 and fault in (1, 2, 101))
    result = dict(id=i, commit=sha, parent=git("rev-parse", sha + "^").decode().strip(),
                  head=SHA, run=RUN, attempt=ATTEMPT, lane=LANE, method=method,
                  check=test, control=ok, negative=fault, caught=passed, **details)
    data = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    with (OUT / (LANE + ".jsonl")).open("a", encoding="utf8") as file:
        print(data, file=file)
    # Prevent the Actions TypeScript problem matcher from annotating the
    # clean checkout with the intentionally failing variant's diagnostic.
    print("COMPARISON " + data.replace(": error TS", r": \u0065rror TS"), flush=True)


def finish():
    assert seen, "empty evidence lane"
    with (OUT / (LANE + ".jsonl")).open(encoding="utf8") as file:
        rows = [json.loads(line) for line in file]
    hits = sum(r["caught"] for r in rows)
    print(f"{LANE} — {hits}/{len(rows)} matched negative comparisons")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as out:
        print(f"### {LANE}\n\n{hits}/{len(rows)} observed rejections with a passing control.", file=out)
    expected = set(map(int, os.environ["CASE_IDS"].split(",")))
    if seen != expected or hits != len(rows):
        raise ValueError(f"{LANE}: missing or unexpected {sorted(seen ^ expected)}, "
                         f"not caught {sorted(r['id'] for r in rows if not r['caught'])}")

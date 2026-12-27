"""Audit dependency versions from historical manifests without installing them."""
import json
from pathlib import Path
import subprocess as sp
import tempfile
from evidence import CASES, SHA, HERE, git, record

# One or more findings associated with each repair. Later advisories against
# the same package (e.g. the finding for #542 on #500) earn no credit.
FINDINGS = {
    305: {"fast-uri": "GHSA-V2HH-GCRM-F6HX"},
    331: {"ip-address": "GHSA-MWP4-54F8-5FHR", "fast-uri": "GHSA-5JGF-P345-68V8"},
    416: {"@xmldom/xmldom": "GHSA-27P8-2357-5QQV"},
    452: {"proxy-addr": "GHSA-JQCG-44MW-7W3H"},
    505: {"body-parser": "GHSA-27R3-JXMH-P828", "zod": "GHSA-MRHX-C7XC-M3W5"},
    525: {"decode-uri-component": "GHSA-QR28-FPJM-WQ7F"},
    542: {"cross-spawn": "GHSA-GHV9-86VM-4V8M", "dompurify": "GHSA-HRXW-JJJ6-2G2J", "ws": "GHSA-37G9-W4HG-H9QR"},
    567: {"parse5": "GHSA-WP8C-JM64-5G84"},
    568: {"es-toolkit": "GHSA-MC5P-3GJ7-H877"},
}


def control_revision(i):
    # Newer fast-uri advisories affect these original fixes. Select an
    # updated lockfile up front, never after a failed control.
    return SHA if i in {305, 331} else CASES[i]["commit"]


def matched(i, fixed, parent):
    return not fixed.get("blocked") and all(
        [package, code] in parent.get("blocked", [])
        and fixed["versions"][package] != parent["versions"][package]
        for package, code in FINDINGS[i].items()
    )


def audit(rev, packages):
    with tempfile.TemporaryDirectory() as tmp:
        for path in git("ls-tree", "-r", "--name-only", rev).decode().splitlines():
            if path in {"package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"} or path.endswith("/package.json"):
                target = Path(tmp) / path
                target.parent.mkdir(exist_ok=True, parents=True)
                data = git("show", rev + ":" + path)
                if path.endswith("package.json"):
                    spec = json.loads(data)
                    for field in ("packageManager", "scripts"):
                        spec.pop(field, None)
                    data = json.dumps(spec).encode()
                target.write_bytes(data)
        result = sp.run(["node", HERE / "advisories.mjs", tmp, *packages], capture_output=True,
                        timeout=260, text=True)
        if not result.stdout.startswith("{"):
            print("No audit report for", rev, result.stderr[:500])
            return None, {}
        return result.returncode, json.loads(result.stdout)


def run():
    for i, names in FINDINGS.items():
        rev = CASES[i]["commit"]
        base = control_revision(i)
        ok, fixed = audit(base, names)
        bad, parent = audit(rev + "^", names)
        record(i, "dependency-audit", "production high/critical: " + ", ".join(names),
               ok, bad, ok == 0 and matched(i, fixed, parent), base=base, fixed=fixed, parent_audit=parent)

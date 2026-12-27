"""Audit dependency versions from historical manifests without installing them."""
import json
from pathlib import Path
import subprocess as sp
import tempfile
from evidence import CASES, SHA, HERE, git, record

PACKAGES = {
    305: ["fast-uri"], 331: ["ip-address", "fast-uri"], 416: ["@xmldom/xmldom"],
    452: ["proxy-addr"], 500: ["dompurify"], 505: ["body-parser", "zod"], 525: ["decode-uri-component"],
    542: ["cross-spawn", "dompurify", "ws"], 567: ["hast-util-from-html", "hast-util-raw"],
    568: ["es-toolkit"],
}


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
    for i, names in PACKAGES.items():
        rev = CASES[i]["commit"]
        base = rev
        ok, fixed = audit(rev, names)
        if ok != 0:
            # A later advisory may also apply to the historical fix.
            base = SHA
            ok, fixed = audit(SHA, names)
        bad, parent = audit(rev + "^", names)
        affected = [name for name, advisory in parent.get("blocked", [])
                    if name in names and parent["versions"][name] != fixed.get("versions", {}).get(name)]
        record(i, "dependency-audit", "production high/critical: " + ", ".join(names),
               ok, bad, bool(affected) and not fixed.get("blocked"), base=base, fixed=fixed, parent_audit=parent)

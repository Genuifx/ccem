"""A fixed test on a post-fix tree and on the same tree with production blobs from the parent."""
from pathlib import Path
import os
import tempfile
from evidence import CASES, LANE, SHA, git, record
from sandbox import DEPS, tree, export, production, compare


# Several runtime fixes also repaired cache / transcript bugs. Use those
# deterministic checks instead of trying to force a particular thread schedule.
ALTERNATES = {
    543: ("workspace-event-subset-fold",
          "subset fold rebuilds todos when mergeWorkspaceReplayEvents replaces same-count events from sqlite"),
    544: ("workspace-event-subset-fold",
          "subset fold appends in O(appended) without rescanning 5000 historical events"),
    545: ("workspace-event-subset-fold",
          "prefix pruning via pruneRawEventTail preserves completed background tasks across fold and subsequent appends"),
    546: ("workspace-split-skill-caches",
          "late context-A active skills result arriving after focus moves to context B never overwrites pane B cache"),
}


def materialize(root, files):
    export(files, root)
    for dep in DEPS:
        (root / dep).mkdir(parents=True, exist_ok=True)
    return root


def run():
    current = tree(SHA)
    selected = {int(s) for s in os.environ.get("CASE_IDS", "").split(",") if s}
    for i, case in CASES.items():
        file = case["path"]
        title = case["check_or_reason"].split(" [jobs ")[0]
        if i == 304:
            # Compare the wrapping bug without relying on a process timeout.
            title = "wraps a wider-than-terminal rule without losing the end of the command"
        if i in ALTERNATES:
            stem, title = ALTERNATES[i]
            file = "apps/desktop/test/" + stem + ".test.mjs"
        if ((i not in selected if selected else i % 4 != int(LANE[-1])) or not file.endswith((".test.ts", ".test.mjs"))
                or not file.startswith(("apps/", "packages/", "server/"))
                or i in {384, 387, 397, 459, 471, 530, 534}):
            continue
        rev = case["commit"]
        fixed, parent = tree(rev), tree(rev + "^")
        changed = sorted(path for path in fixed.keys() | parent.keys()
                         if production(path) and fixed.get(path) != parent.get(path))
        if not changed or file not in current:
            record(i, "missing-source", title, None, None, False)
            continue
        candidates = [(SHA, current, "parent-transplant")]
        if file in fixed and title[:24] in git("show", rev + ":" + file).decode():
            candidates.insert(0, (rev, fixed, "parent"))
        if selected and file in fixed:
            candidates.append((rev, fixed, "parent-files"))
        for base, sources, method in candidates:
            broken = sources.copy()
            paths = [p for p in changed if method != "parent-files" or (p in fixed and p in parent)]
            if not paths:
                continue
            for path in paths:
                if path in parent:
                    broken[path] = parent[path]
                else:
                    broken.pop(path, None)
            with tempfile.TemporaryDirectory() as tmp:
                src = materialize(Path(tmp) / "fixed", sources)
                good, bad, hit, details = compare(src, file, title,
                    lambda: materialize(Path(tmp) / "parent", broken))
            if method != "parent-files" or hit:
                receipt = (method, base, paths, good, bad, hit, details)
            if hit:
                break
        method, base, paths, good, bad, hit, details = receipt
        record(i, method, title, good, bad, hit, base=base, path=file, paths=paths, **details)

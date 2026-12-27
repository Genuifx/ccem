"""A fixed test on a post-fix tree and on the same tree with production blobs from the parent."""
from pathlib import Path
import os
import subprocess
import tempfile
from evidence import CASES, HERE, ROOT, SHA, digest, record
from sandbox import DEPS, tree, export, production, compare, evaluate


# The fixing revision predates the current harness or production API (for
# example translated refresh labels, global navigation or post-pruning backfill).
# Do not switch baselines in response to a failure.
TRANSPLANTS = {80, 97, 121, 199, 296, 304, 340, 349, 406, 430, 436, 444, 485, 489, 502, 545}

# The stale PID assertion gained a descriptor writer in the same file.
# Both revisions must load that setup too.
CURRENT_HARNESS = {213}

# Several runtime fixes also repaired cache / transcript bugs. Use those
# deterministic checks instead of trying to force a particular thread schedule.
ALTERNATES = {
    # The slash-alias policy changed later. The skill body must still be omitted.
    132: ("composer-skills", "selected skill references expand into lightweight prompt block"),
    335: ("workspace-usage", "turn_total cost is session-cumulative: latest event wins instead of summing"),
    # The parent had no launcher to import. Inspect the actual pnpm entry point.
    353: ("dev-host-config", "desktop exposes the worktree-aware Tauri dev launcher as its canonical command"),
    # Exercise duplicate content blocks without depending on a newer date API.
    413: (None, "reparses an appended file without recounting the original response"),
    492: ("workspace-annotations", "annotation rects can clip to the content box so offscreen lines keep their highlight"),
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


def install_detector(src, file, title, i):
    head = (ROOT / file).read_bytes()
    target = src / file
    if i in CURRENT_HARNESS:
        target.write_bytes(head)
    elif target.read_bytes() != head:
        candidate = subprocess.check_output([
            "node", "--max-old-space-size=256", HERE / "current-test.mjs", ROOT / file, target, title
        ], timeout=20)
        target.write_bytes(candidate)
    return target.read_bytes(), digest(head)


def run():
    current = tree(SHA)
    for i in sorted(map(int, os.environ["CASE_IDS"].split(","))):
        case = CASES[i]
        file = case["path"]
        title = case["check_or_reason"].split(" [jobs ")[0]
        if i == 304:
            # Compare the wrapping bug without relying on a process timeout.
            title = "wraps a wider-than-terminal rule without losing the end of the command"
        if i in ALTERNATES:
            stem, title = ALTERNATES[i]
            if stem:
                file = "apps/desktop/test/" + stem + ".test.mjs"
        rev = case["commit"]
        fixed, parent = tree(rev), tree(rev + "^")
        changed = sorted(path for path in fixed.keys() | parent.keys()
                         if production(path) and fixed.get(path) != parent.get(path))
        base, sources, method = ((SHA, current, "parent-transplant") if i in TRANSPLANTS
                                 else (rev, fixed, "parent"))
        if not changed or file not in sources:
            raise ValueError(f"{i}: no production change or missing test in {base}")
        broken = sources.copy()
        for path in changed:
            if path in parent:
                broken[path] = parent[path]
            else:
                broken.pop(path, None)
        with tempfile.TemporaryDirectory() as tmp:
            src = materialize(Path(tmp) / "fixed", sources)
            detector, checksum = install_detector(src, file, title, i)

            def negative():
                dest = materialize(Path(tmp) / "parent", broken)
                (dest / file).write_bytes(detector)
                return dest

            good, bad, hit, details = compare(src, file, title, negative)
            # The same assertion must also run successfully on this head.
            if base == SHA:
                code, live = good, details["positive"]
            else:
                head = materialize(Path(tmp) / "head", current)
                code, live, _ = evaluate(head, file, title)
            hit = hit and code == 0 and any(
                value.startswith("assert:") and live.get(name) == "pass"
                for name, value in details["diagnostic"].items())
            details.update(head_control=code, head_test_sha256=checksum, head_tests=live,
                           detector="head-file" if checksum == digest(detector) else "head-call")
        record(i, method, title, good, bad, hit, base=base, path=file, paths=changed, **details)

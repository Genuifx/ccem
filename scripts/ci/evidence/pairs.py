"""A fixed test on a post-fix tree and on the same tree with production blobs from the parent."""
from pathlib import Path
import tempfile
from evidence import CASES, LANE, SHA, git, record
from sandbox import DEPS, tree, export, production, compare


def materialize(root, files):
    export(files, root)
    for dep in DEPS:
        (root / dep).mkdir(parents=True, exist_ok=True)
    return root


def run():
    current = tree(SHA)
    for i, case in CASES.items():
        file = case["path"]
        if (i % 4 != int(LANE[-1]) or not file.endswith((".test.ts", ".test.mjs"))
                or not file.startswith(("apps/", "packages/", "server/"))
                or i in {384, 387, 397, 459, 471, 530, 534}):
            continue
        title = case["check_or_reason"].split(" [jobs ")[0]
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
        for base, sources, method in candidates:
            broken = sources.copy()
            for path in changed:
                if path in parent:
                    broken[path] = parent[path]
                else:
                    broken.pop(path, None)
            with tempfile.TemporaryDirectory() as tmp:
                src = materialize(Path(tmp) / "fixed", sources)
                good, bad, hit, details = compare(src, file, title,
                    lambda: materialize(Path(tmp) / "parent", broken))
            if hit:
                break
        record(i, method, title, good, bad, hit, base=base, paths=changed, **details)

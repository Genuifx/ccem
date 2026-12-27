"""Export regular source blobs only. Run each revision in a fresh resource-limited container."""
import json
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile
from evidence import ROOT, git, digest

PACKAGES = ("apps/desktop", "apps/cli", "apps/mobile-web", "packages/core",
            "packages/native-runtime-helper", "packages/relay-protocol", "server")
TOP = ("package.json", "pnpm-workspace.yaml", ".gitattributes")
DEPS = ["node_modules", *(pkg + "/node_modules" for pkg in PACKAGES), "packages/core/dist"]


def included(path):
    if path in TOP:
        return True
    if not path.startswith(tuple(p + "/" for p in (*PACKAGES, "scripts/ci", ".github/workflows"))):
        return False
    if set(Path(path).parts) & {"dist", ".git", "node_modules", "resources", "coverage", "target",
                                "keys.json", "environments.json", "secrets.json", "..", ".env"}:
        return False
    return path.endswith((".ts", ".tsx", ".mts", ".jsx", ".js", ".mjs", ".cjs", ".css", ".toml",
                          ".json", ".md", ".mdx", ".svg", ".sh", ".ps1", ".yaml", ".yml", ".html",
                          ".bat", ".txt", ".jsonl", ".rs", ".webp", ".png", ".jpg", ".jpeg",
                          ".woff", ".woff2", ".ttf"))


def production(path):
    return included(path) and not (set(Path(path).parts) & {"test", "tests", "__tests__", "fixtures"}
                                   or ".test." in path or "vitest.config." in path)


def tree(rev):
    files = {}
    for row in git("ls-tree", "-rz", rev, "--", *TOP, *PACKAGES, "scripts/ci", ".github/workflows").split(b"\0"):
        if not row:
            continue
        info, path = row.decode().split("\t", 1)
        mode, kind, sha = info.split()
        if mode in ("100644", "100755") and included(path):
            files[path] = (sha, mode)
    return files


def export(files, root):
    with sp.Popen(["git", "cat-file", "--batch"], stdin=sp.PIPE, stdout=sp.PIPE) as proc:
        for path, (sha, mode) in files.items():
            proc.stdin.write(sha.encode() + b"\n")
            proc.stdin.flush()
            oid, kind, length = proc.stdout.readline().decode().split()
            assert (oid, kind) == (sha, "blob") and 0 <= int(length) < 30_000_000
            dest = root / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(proc.stdout.read(int(length)))
            if mode == "100755":
                dest.chmod(0o755)
            assert proc.stdout.read(1) == b"\n"
        proc.stdin.close()
        assert proc.wait(timeout=15) == 0


def failure_type(output):
    for pattern in (r"Cannot find (?:module|package) '([\w@./+-]+)'", r'Could not resolve "([\w@./+-]+)"',
                    r'No matching export .*? for import "([\w@./+-]+)"',
                    r"([A-Za-z]+Error: [\w.$]+ is not a function)", r"(ENOENT|EROFS|EACCES)[^\n]*?(/repo/[\w@./+-]+)"):
        detail = re.search(pattern, output)
        if detail:
            return "missing/incompatible: " + detail[detail.lastindex][:120]
    for word in ("ERR_MODULE_NOT_FOUND", "ERR_TEST_FAILURE", "SyntaxError", "ReferenceError",
                 "TypeError", "ENOENT", "AssertionError", "Error:", "failed to load", "SKIP",
                 "timeout", "ERR_ASSERTION", "FATAL ERROR"):
        if word in output:
            return word
    return "no matching test"


def tap(output, pattern):
    result = {}
    # TAP writes a suite's children before its own result. Never associate
    # an assertion from a different suite or a cleanup hook with this case.
    child_assertions = set()
    blocks = re.split(r"(?m)(?=^[ \t]*(?:not )?ok \d+ - )", output)
    for block in blocks:
        match = re.match(r"([ \t]*)(not )?ok \d+ - ([^\n]+)", block)
        if not match:
            continue
        indent, failed, name = match.groups()
        nested = any(depth > len(indent) for depth in child_assertions)
        child_assertions = {depth for depth in child_assertions if depth <= len(indent)}
        if re.search(r"\s+# (?:SKIP|TODO)\b", name, re.I):
            continue
        failure = re.search(r"(?m)^\s+failureType: ['\"](\w+)", block)
        if not failed:
            outcome = "pass"
        elif failure and failure[1] == "subtestsFailed" and nested:
            outcome = "assert:subtest"
        elif not failure or failure[1] != "testCodeFailure":
            outcome = "harness failure"
        elif re.search(r"(?m)^\s+code: ['\"]ERR_ASSERTION['\"]", block):
            kind = re.search(r"(?m)^\s+operator: '(\w+)'", block)
            outcome = "assert:" + (kind[1] if kind else "ERR_ASSERTION")
        else:
            outcome = failure_type(block)
        if outcome.startswith("assert:") and indent:
            child_assertions.add(len(indent))
        if re.fullmatch(pattern, name):
            result[name] = outcome
    return result


def release_test(output, pattern, expected):
    """Release gates may deliberately throw. Match only the selected test's diagnostic."""
    matches = []
    for found in re.finditer(r"^(not )?ok \d+ - ([^\n]+)\n((?:[ \t].*\n)*)", output + "\n", re.M):
        failed, title, detail = found.groups()
        if not re.search(pattern, title) or re.search(r"\s+# (?:SKIP|TODO)\b", title, re.I):
            continue
        if not failed:
            matches.append((title, "pass"))
        elif (re.search(r"(?m)^\s+failureType: ['\"]testCodeFailure['\"]", detail)
              and re.search(expected, detail, re.I)):
            matches.append((title, "expected rejection"))
        else:
            matches.append((title, "wrong failure"))
    return matches[0] if len(matches) == 1 else (None, "no unique runnable test")


def vitest(output, pattern):
    results = {}
    for line in output.splitlines():
        if not line.startswith('{"numTotalTestSuites"'):
            continue
        for suite in json.loads(line)["testResults"]:
            for row in suite["assertionResults"]:
                name = row["title"]
                if not re.fullmatch(pattern, name):
                    continue
                if row["status"] == "passed":
                    results[name] = "pass"
                elif row["status"] == "failed":
                    msg = "\n".join(row["failureMessages"])
                    results[name] = ("assert:AssertionError" if "AssertionError:" in msg
                                     or re.match(r"^(expected|Expected) ", msg)
                                     or re.search(r"promise resolved .*instead of rejecting", msg, re.S)
                                     else failure_type(msg))
    return results


def evaluate(src, file, title, report_title=None, trace=None):
    pkg = "." if file.startswith("scripts/ci/") else next(p for p in PACKAGES if file.startswith(p + "/"))
    rel = file if pkg == "." else file[len(pkg) + 1:]
    pattern = "^" + ".+?".join(map(re.escape, re.split(r"\$\{[^}]*\}", title))) + "$"
    # Do not invoke scripts or install dependencies from the historical checkout.
    setup = 'set -eu; mkdir -p "$HOME"; cd "/repo/$1"; shift; '
    if pkg == "packages/native-runtime-helper":
        setup += ('node_modules/.bin/esbuild src/index.ts --bundle --platform=node --format=esm '
                  '--target=node20 --outfile=dist/native-runtime-helper.mjs; ')
    if file.endswith(".ts"):
        args = ["node", "node_modules/vitest/vitest.mjs", "run", rel, "--maxWorkers=1",
                "--configLoader=" + ("bundle" if pkg == "apps/mobile-web" else "runner"), "--no-cache",
                "--reporter=json", "-t", pattern[1:]]
    else:
        args = ["node", "--test", "--test-reporter=tap", "--test-concurrency=1",
                "--test-timeout=20000", "--test-name-pattern=" + pattern, rel]
    zone = "Asia/Shanghai" if "local midnight" in title else "UTC"
    status, output = isolated(src, args, pkg, setup, zone)
    if report_title:
        pattern = re.escape(report_title)
    scores = (vitest if file.endswith(".ts") else tap)(output, pattern)
    if trace is not None and status:
        # Capture the failure stack in the measured harness. Never publish
        # raw exception messages, fixture contents or paths outside the repo.
        frames = re.findall(r"(?:at |❯ |file:///repo/)[^\n]{0,300}?" + re.escape(rel) + r":(\d+):\d+", output)
        trace.extend(dict.fromkeys(int(line) for line in frames[:5]))
    if status and "ERR_TEST_FAILURE" in scores.values():
        print("INCOMPATIBLE", file, failure_type(output))
    return status, scores, failure_type(output) if not scores else "matched"


def isolated(src, args, pkg=".", setup='set -eu; mkdir -p "$HOME"; cd "/repo/$1"; shift; ', zone="UTC"):
    name = "evidence-" + os.urandom(10).hex()
    mounts = [part for dep in DEPS if (ROOT / dep).is_dir()
              for part in ("-v", f"{ROOT / dep}:/repo/{dep}:ro")]
    flags = ["--memory=2304m", "--memory-swap=2304m", "--cpus=2", "--pids-limit=140",
             "--network=none", "--read-only", "--init", "--cap-drop=ALL",
             "--security-opt=no-new-privileges", "--user", f"{os.getuid()}:{os.getgid()}",
             "--tmpfs", "/tmp:rw,exec,size=256m,mode=1777", "--ulimit", "fsize=67108864:67108864",
             "-e", "HOME=/tmp/home", "-e", "CI=true", "-e", "TZ=" + zone,
             "-e", "NODE_OPTIONS=--max-old-space-size=640"]
    if pkg == "apps/mobile-web":
        temp = pkg + "/node_modules/.vite-temp"
        (ROOT / temp).mkdir(exist_ok=True)
        flags.extend(["--tmpfs", f"/repo/{temp}:rw,size=4m,mode=1777"])
    cmd = ["docker", "run", "--rm", "--name", name, *flags, "-v", f"{src}:/repo:rw", *mounts,
           "node:22-bookworm", "sh", "-c", setup + 'exec "$@"', "test", pkg, *args]
    with tempfile.TemporaryFile() as fp:
        try:
            status = sp.run(cmd, timeout=45, stdout=fp, stderr=sp.STDOUT).returncode
        except sp.TimeoutExpired:
            sp.run(["docker", "rm", "-f", name], capture_output=True, timeout=15)
            return 124, "timeout"
        fp.seek(0)
        output = fp.read(2_000_000).decode(errors="replace")
    if status == 125:
        raise RuntimeError(output[:300])
    return status, output


def compare(src, file, title, damage):
    check = digest((src / file).read_bytes())
    good, control, message = evaluate(src, file, title)
    details = dict(test_sha256=check, positive=control or message)
    if good != 0 or "pass" not in control.values():
        return good, None, False, details
    broken = damage()
    assert digest((broken / file).read_bytes()) == check
    trace = []
    bad, fault, message = evaluate(broken, file, title, trace=trace)
    if trace:
        details["stack_lines"] = trace
    details["diagnostic"] = fault or message
    caught = any(reason.startswith("assert:") and control.get(name) == "pass"
                 for name, reason in fault.items())
    return good, bad, caught, details

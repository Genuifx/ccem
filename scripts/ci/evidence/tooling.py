"""Use the installed toolchain on historical inputs or one reviewed change at a time."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess as sp
import tempfile
from evidence import CASES, ROOT, digest, git, record
from sandbox import tap

SELECT = {int(s) for s in os.environ.get("CASE_IDS", "").split(",") if s}


def historical(i, path, bad):
    return git("show", CASES[i]["commit"] + ("^:" if bad else ":") + path)


def command(*args, cwd=ROOT, stdin=None):
    env = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "PNPM_HOME") if k in os.environ}
    proc = sp.run(args, cwd=cwd, input=stdin, capture_output=True, timeout=180,
                  env=dict(env, CI="true", NO_COLOR="1", NODE_OPTIONS="--max-old-space-size=4096"))
    return proc.returncode, (proc.stdout + proc.stderr).decode(errors="replace")


@contextmanager
def replace(path, data):
    file = ROOT / path
    original = file.read_bytes() if file.exists() else None
    file.parent.mkdir(parents=True, exist_ok=True)
    try:
        file.write_bytes(data)
        yield
    finally:
        if original is None:
            file.unlink()
        else:
            file.write_bytes(original)


def check(i, path, args, pattern, *, fault=None, test=None, title=None, cwd=ROOT, build=False):
    if SELECT and i not in SELECT:
        return
    print("Case", i, path, flush=True)
    label = title or CASES[i]["check_or_reason"]
    if test:
        args = ["node", "--test", "--test-reporter=tap", "--test-name-pattern=^" + re.escape(label) + "$", test]
    records = []
    for bad in (False, True):
        if fault:
            content = (ROOT / path).read_text()
            data = (fault(content) if bad else content).encode()
        else:
            data = historical(i, path, bad)
        with replace(path, data):
            if build:
                code, _ = command("pnpm", "--filter", "ccem", "build")
                assert code == 0, f"bundle build failed for {i}"
            code, out = command(*args, cwd=cwd)
        signal = re.search(pattern, out)
        state = tap(out, re.escape(label)).get(label, "absent") if test else None
        if not test and path.endswith(".py"):
            state = ("pass" if "Ran 1 test" in out and "\nOK" in out else
                     "assert:AssertionError" if "Ran 1 test" in out and "AssertionError:" in out else "absent")
        records.append((code, digest(data), signal[0] if signal else None, state))
        if (code == 0) == bad or (bad and not signal):
            print("Unmatched", i, code, re.findall(
                r'TS\d+|(?:eslint|react)\([a-z-]+\)|CssSyntaxError|(?:\w+Error):|ERR_[A-Z_]+', out)[:10])
    (ok, src, before, passed), (err, changed, after, diagnostic) = records
    hit = (src != changed and not before and after and
           (passed is None or (passed == "pass" and diagnostic.startswith("assert:"))))
    record(i, "tool-fault" if fault else "tool-parent", label, ok, err, hit, path=path,
           body=[src, changed], positive=passed, diagnostic=diagnostic, matched=after)


def one(content, before, after):
    assert content.count(before) == 1, before
    return content.replace(before, after)


def core_types():
    # No ambient @types from the checker's own workspace. Use only the
    # declarations actually declared by that revision of @ccem/core.
    results = []
    for bad in (False, True):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp)
            manifest = historical(7, "packages/core/package.json", bad)
            for file in ("tsconfig.json", "src/browser.ts", "src/index.ts", "src/presets.ts",
                         "src/types.ts", "src/utils.ts"):
                (src / file).parent.mkdir(exist_ok=True)
                (src / file).write_bytes(historical(7, "packages/core/" + file, bad))
            if "@types/node" in json.loads(manifest)["devDependencies"]:
                types = src / "node_modules/@types"
                types.mkdir(parents=True)
                (types / "node").symlink_to(ROOT / "packages/core/node_modules/@types/node")
            status, out = command("node", "node_modules/typescript/bin/tsc", "-p", tmp, "--noEmit", "--pretty", "false")
            results.append((status, digest(manifest), bool(re.search(
                r"utils.ts\([0-9,]+\): error TS(?:2307: Cannot find module '(?:node:)?(?:crypto|fs|os|path)'|2580: Cannot find name 'Buffer')", out))))
    (ok, left, _), (bad, right, matched) = results
    record(7, "tool-parent", CASES[7]["check_or_reason"], ok, bad, matched,
           path="packages/core/package.json", body=[left, right], missing_node_types=matched)


def sql_bounds():
    # Match the CI Rust regression's schema, data and VM instruction budget.
    file = CASES[594]["path"]
    counts, queries, results = [], [], []
    for bad in (False, True):
        source = historical(594, file, bad).decode()
        pattern = (r'"(SELECT MIN\(seq\), MAX\(seq\)\s+FROM native_session_events\s+WHERE runtime_id = \?1)"'
                   if bad else r'const EVENT_SEQ_BOUNDS_SQL: &str = "([^"]+)"')
        sql = re.search(pattern, source)[1]
        queries.append(digest(sql.encode()))
        db = sqlite3.connect(":memory:")
        db.execute(re.search(r"CREATE TABLE IF NOT EXISTS native_session_events \([^;]*;", source)[0])
        db.executemany("INSERT INTO native_session_events VALUES ('large', ?, '', '{}', '')", [(i,) for i in range(1, 4097)])
        steps = [0]

        def tick():
            steps[0] += 1
            return 0

        db.set_progress_handler(tick, 1)
        result = db.execute(sql, ("large",)).fetchall()
        assert result == [(1, 4096)], result
        counts.append(steps[0])
        results.append(int(not 1 <= steps[0] < 256))
        db.close()
    record(594, "sqlite-parent", CASES[594]["check_or_reason"], *results,
           counts[1] >= 256 and queries[0] != queries[1], body=queries, path=file, sqlite_steps=counts)


if not SELECT or 7 in SELECT:
    core_types()
if not SELECT or 594 in SELECT:
    sql_bounds()

desktop = "apps/desktop/src/"
check(333, desktop + "index.css", [], "use the ::selection longhand",
      title="annotation highlights suppress native selection using a supported paint property",
      test="apps/desktop/test/workspace-annotations.test.mjs")
check(105, "apps/desktop/src-tauri/capabilities/default.json", [], "the pet needs an explicit drag capability",
      title="the desktop pet has permission to initiate a native drag",
      test="scripts/ci/static-contracts.test.mjs")
check(94, "apps/desktop/src-tauri/src/app_updates.rs", [], "must use the signed manifest",
      title="the desktop updater has no rate-limited GitHub API endpoint",
      test="scripts/ci/release-workspace.test.mjs")
lint = ["node_modules/.bin/oxlint", "--deny-warnings"]
check(5, desktop + "App.tsx", lint + [desktop + "App.tsx"], r"no-restricted-imports|Use @ccem/core/browser")
analytics = desktop + "pages/Analytics.tsx"
check(14, analytics, lint + [analytics], r"rules-of-hooks|called conditionally")
check(28, desktop + "index.css", ["node", "--input-type=module", "-e",
      "import postcss from 'postcss'; import fs from 'node:fs'; postcss.parse(fs.readFileSync('src/index.css'))"],
      r"CssSyntaxError: [^:\n]+:\d+:\d+: [\w -]+", cwd=ROOT / "apps/desktop")
# Select the compiler's unused-parameter rule on both exact historic files.
# Other diagnostics about retired imports are never accepted as detections.
check(12, desktop + "components/dashboard/SessionsCard.tsx", ["node", "--input-type=module", "-e", """
    import ts from 'typescript';
    const file = 'apps/desktop/src/components/dashboard/SessionsCard.tsx';
    const config = ts.getParsedCommandLineOfConfigFile('apps/desktop/tsconfig.json', {}, ts.sys);
    const program = ts.createProgram([file], {...config.options, noResolve: true});
    const errors = program.getSemanticDiagnostics(program.getSourceFile(file)).filter(d => d.code === 6133);
    for (const d of errors) console.log('TS6133', d.messageText);
    process.exitCode = Number(errors.length > 0);
"""], r"TS6133 'onStop' is declared but its value is never read")

ipc = ["node", "scripts/ci/check-tauri-invocations.mjs"]
hook = desktop + "hooks/useTauriCommands.ts"
check(31, hook, ipc, r'add_environment has no parameter "base_url"',
      fault=lambda s: one(s, "invoke('add_environment', {\n        name: env.name,\n        baseUrl:",
                            "invoke('add_environment', {\n        name: env.name,\n        base_url:"))
check(33, hook, ipc, r'add_cron_task has no parameter "task"',
      fault=lambda s: re.sub(r"(invoke<CronTask>\('add_cron_task', )\{.*?\n    \}\);", r"\1{ task: data });", s, count=1, flags=re.S))
compiler = ["node", "node_modules/typescript/bin/tsc", "-p", "apps/desktop", "--noEmit", "--pretty", "false"]
check(103, desktop + "lib/petNotifications.ts", compiler, r"petNotifications.ts\([\d,]+\): error TS2322: [^\n]*undefined[^\n]*",
      fault=lambda s: one(s, "session.provider_session_id ?? null", "session.provider_session_id"))
check(300, desktop + "components/workspace/WorkspaceMessageBubble.tsx", compiler,
      r"WorkspaceMessageBubble.tsx\([\d,]+\): error TS2322:[^\n]*",
      fault=lambda s: s.replace("params?: Record<string, string | number>", "params?: Record<string, unknown>"))

for i, name, change in [
    (440, "host", lambda s: one(s, 'challenge = "".join(wrapped.split())', "challenge = wrapped")),
    (442, "conversation", lambda s: one(s, "def conversation_help(native):\n    if native:",
                                         "def conversation_help(native):\n    if True:")),
]:
    check(i, "scripts/hermes/ccem_gateway_" + name + ".py",
          ["python3", "-B", "scripts/hermes/test-gateway-host.py", "GatewayHostTest." + CASES[i]["check_or_reason"]],
          r"AssertionError:", fault=change)

bundle = "scripts/ci/cli-bundle.test.mjs"
if not SELECT or SELECT & {2, 3, 54, 147, 284}:
    assert command("pnpm", "--filter", "ccem", "build")[0] == 0
check(3, "apps/cli/package.json", [], r"Cannot use import statement outside a module|require is not defined|Unexpected token 'export'",
      fault=lambda s: one(s, '"type": "module"', '"type": "commonjs"'), test=bundle)
check(284, "packages/agent-skills/ccem/SKILL.md", [], "unknown cron command in SKILL.md: runs",
      fault=lambda _: historical(284, "packages/agent-skills/ccem/SKILL.md", True).decode(), test=bundle)
check(2, "apps/cli/src/index.ts", [], r"1\.1\.0",
      fault=lambda s: one(s, ".version(pkg.version)", ".version('1.1.0')"), test=bundle, build=True)
check(54, "apps/cli/src/launcher.ts", [], r"(?:claude-code|ENOENT)",
      fault=lambda s: one(s, "if (err.code === 'ENOENT')", "if (false)"), test=bundle, build=True)
check(147, "apps/cli/src/cron-skill.ts", [], r"Python open\(\) cannot expand a literal \$HOME",
      fault=lambda _: "export const CCEM_CRON_SKILL_CONTENT = " +
      json.dumps(historical(147, "apps/cli/src/assets/ccem-cron.md", True).decode()) + ";\n",
      test=bundle, build=True)

"""Compare historical release inputs using the current gates; no publication or builds of old releases."""
from pathlib import Path
import io
import json
import os
import re
import subprocess as sp
import tarfile
import tempfile
from evidence import ROOT as root, BY_HASH, CASES, git, record, digest
from pairs import install_detector
from sandbox import isolated, DEPS, failure_type, release_test

objects = (root / git("rev-parse", "--git-common-dir").decode().strip() / "objects").resolve()


def place(dest, data):
    dest.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, bytes):
        dest.write_bytes(data)
    else:
        dest.write_text(data)


def history(dest, rev, *files):
    for name in files:
        place(dest / name, git("show", rev + ":" + name))


def archive(dest, rev, *paths):
    stream = io.BytesIO(git("archive", rev, "--", *paths))
    with tarfile.open(fileobj=stream) as tar:
        for member in tar:
            if member.isfile() and ".." not in member.name.split("/") and not member.name.startswith("/"):
                place(dest / member.name, tar.extractfile(member).read())


def current(dest, *files):
    for name in files:
        place(dest / name, (root / name).read_bytes())


def tar_git(dest, rev):
    # Only a temporary fixture repository can change.
    sp.run(["git", "init", "--quiet", "-b", "fixture"], cwd=dest, check=True)
    sp.run(["git", "config", "core.fsmonitor", "false"], cwd=dest, check=True)
    env = {"GIT_ALTERNATE_OBJECT_DIRECTORIES": str(objects)}
    for args in (["update-ref", "HEAD", git("rev-parse", rev).decode().strip()], ["read-tree", "HEAD"]):
        sp.run(["git", *args], cwd=dest, env={**os.environ, **env}, check=True)
    return env


def replay(commit, reason, callback, error, kind="release-input"):
    i = BY_HASH[commit]
    if (i in (115, 384)) != (os.environ['LANE'] == 'mac-release'):
        return
    if os.getenv("CASE_IDS") and str(i) not in os.environ["CASE_IDS"].split(","):
        return
    rev = CASES[i]["commit"]
    statuses, hashes, notes, titles, inputs = [], [], [], [], []
    paths = []
    if kind == "swift-fault":
        paths = [PET_BEHAVIOR]
    elif kind == "workflow-fault":
        paths = [".github/workflows/release-cli.yml" if i == 366 else ".github/workflows/release-desktop.yml"]
    for ref in (rev, rev + "^"):
        with tempfile.TemporaryDirectory(dir=root / "apps/desktop" if i == 384 else root) as work:
            dest = Path(work)
            cmd, env = callback(dest, ref)
            probe = dest / (cmd[-1] if "--test" in cmd else cmd[1])
            hashes.append(digest(probe.read_bytes()))
            if paths:
                inputs.append(digest((dest / paths[0]).read_bytes()))
            if commit in {"0f890376", "a20e78e9", "1f15cacc", "a3475d97", "268b5f05"}:
                for dep in DEPS:
                    (dest / dep).mkdir(parents=True, exist_ok=True)
                status, log = isolated(dest, cmd)
            else:
                clean = {k: os.environ[k] for k in ("PATH", "LANG", "HOME") if k in os.environ}
                result = sp.run(cmd, cwd=dest, env={**clean, **env}, stdout=sp.PIPE,
                                stderr=sp.STDOUT, timeout=90, text=True)
                status, log = result.returncode, result.stdout
            statuses.append(status)
            if "--test" in cmd:
                pattern, = (s.split("=", 1)[1] for s in cmd if s.startswith("--test-name-pattern="))
                title, outcome = release_test(log, pattern, error)
                titles.append(title)
                notes.append(outcome)
            elif ref == rev:
                notes.append("pass" if not status else failure_type(log))
            else:
                notes.append("expected rejection" if re.search(error, log, re.I) else failure_type(log))
    hit = (hashes[0] == hashes[1] and notes == ["pass", "expected rejection"]
           and (not titles or (titles[0] and titles[0] == titles[1])))
    source = probe.relative_to(dest if probe.is_relative_to(dest) else root)
    record(i, kind, reason, *statuses, hit, test_sha256=hashes[0], expected=error,
           diagnostic=notes, tests=titles, body=inputs, path=str(source), paths=paths)


def setup(dest, rev, script, files, command=None):
    history(dest, rev, *files)
    current(dest, script)
    return command or ["node", script], {}


def test(file, pattern):
    return ["node", "--test", "--test-reporter=tap", "--test-name-pattern=" + pattern, file]


def workspace(dest, rev, pattern):
    script = "scripts/ci/release-workspace.test.mjs"
    current(dest, script, "scripts/ci/prod-audit-workspaces.mjs", "scripts/sync-version.js",
            "scripts/ci/check-release-version.mjs")
    history(dest, rev, "pnpm-workspace.yaml", "pnpm-lock.yaml", ".changeset/config.json",
            "apps/desktop/src-tauri/Cargo.toml", "apps/desktop/src-tauri/Cargo.lock",
            "apps/desktop/src-tauri/tauri.conf.json")
    for name in git("ls-tree", "-r", "--name-only", rev).decode().splitlines():
        if name == "package.json" or name.endswith("/package.json"):
            history(dest, rev, name)
    archive(dest, rev, ".github/workflows")
    return test(script, pattern), {"npm_config_manage_package_manager_versions": "false"}


def tracked_files(dest, rev):
    # read-tree populates only the temporary index. No historical credential
    # blob is read or written to the checkout, logs or receipts.
    script = "server/validate-config.test.mjs"
    current(dest, script)
    return test(script, "git does not track real"), tar_git(dest, rev)


replay("f1609efa", "Prevent tracking remote configuration credentials", tracked_files,
       "must not be tracked by git", "git-index")
replay("21313ca2", "Include the remote config server in recursive CI",
       lambda d, r: workspace(d, r, "remote config server participates"), "remote config server missing")
replay("ea8d7c10", "Check the remote server during a clean CLI minor bump",
       lambda d, r: workspace(d, r, "minor bump"), r"ccem-server.*skipped")
replay("7755ed8b", "Keep a single pnpm version in packageManager",
       lambda d, r: workspace(d, r, "pnpm setup"), "must inherit pnpm")
replay("89774239", "Build core before the scoped CLI publication tests",
       lambda d, r: workspace(d, r, "CLI publication builds"), "prior core build")


def check_version(dest, rev):
    return setup(dest, rev, "scripts/ci/check-release-version.mjs", [
        "apps/cli/package.json", "apps/desktop/package.json", "apps/desktop/src-tauri/Cargo.toml",
        "apps/desktop/src-tauri/Cargo.lock", "apps/desktop/src-tauri/tauri.conf.json",
    ])


replay("91801282", "Reject stale Tauri and Cargo release versions", check_version, "Release version mismatch")
metadata = "scripts/ci/check-npm-publish-metadata.mjs"
replay("37e0071a", "Validate the npm trusted publishing repository",
       lambda d, r: setup(d, r, metadata, ["apps/cli/package.json"], ["node", metadata, "Genuifx/ccem"]),
       "npm trusted publishing identity mismatch")
yaml = "scripts/ci/check-yaml-duplicate-keys.rb"
cli_workflow = ".github/workflows/release-cli.yml"
replay("ffb2f6d0", "Reject duplicate case-insensitive NPM_CONFIG_REGISTRY keys",
       lambda d, r: setup(d, r, yaml, [cli_workflow], ["ruby", yaml, cli_workflow]),
       "duplicate GitHub Actions env key")
pretag = "scripts/ci/check-pretag-readiness-runs.test.mjs"
replay("0f890376", "Accept exact-SHA main dispatch in the readiness check",
       lambda d, r: setup(d, r, pretag, ["scripts/ci/check-pretag-readiness-runs.mjs"],
                          test(pretag, "accepts exact-SHA")), "no successful main-push run")


def tauri(dest, rev):
    history(dest, rev, "apps/desktop/src-tauri/Cargo.lock")
    lock = git("show", rev + ":pnpm-lock.yaml").decode()
    version = re.search(r"^  '@tauri-apps/api@(\d+\.\d+\.\d+)':", lock, re.M)[1]
    place(dest / "apps/desktop/node_modules/@tauri-apps/api/package.json", json.dumps({"version": version}))
    return ["node", str(root / "scripts/ci/check-tauri-versions.mjs"), str(dest)], {}


replay("54bd9e0e", "Compare Tauri 2.11.5 with JS API 2.9.1 using the locked versions",
       tauri, "major/minor releases must match", "locked-versions")


def paths(dest, rev, file):
    script = "scripts/ci/node-portability.test.mjs"
    current(dest, script, "scripts/ci/dom-assertions.mjs")
    history(dest, rev, file)
    return test(script, "portable ESM paths"), tar_git(dest, rev)


replay("90ae1c8e", "Use a filesystem path as the native helper esbuild entry point",
       lambda d, r: paths(d, r, "packages/native-runtime-helper/test/turn-metrics.test.mjs"),
       r"turn-metrics.test.mjs.*fileURLToPath")
replay('3c43708b', 'Keep Tauri builds out of the Node test phase', lambda d, r:
       paths(d, r, 'apps/desktop/test/desktop-external-control.test.mjs'),
       r'desktop-external-control.test.mjs.*Run cargo test in the Rust job')


def desktop_test_command(dest, rev):
    cmd, env = workspace(dest, 'HEAD', 'desktop tests on a fresh checkout')
    history(dest, rev, 'apps/desktop/package.json')
    return cmd, env


replay('c5129e93', 'Build core for desktop tests on clean runners', desktop_test_command,
       'build @ccem/core before the desktop Node tests')


def optional_playwright(dest, rev):
    script = 'apps/desktop/test/composer-file-drop-entry.test.mjs'
    current(dest, script, 'apps/desktop/package.json')
    history(dest, rev, 'apps/desktop/test/composer-file-drop.e2e.mjs')
    return test(script, 'the optional file-drop smoke'), {}


replay('268b5f05', 'Clean exit without an optional Playwright install', optional_playwright,
       r"Cannot find module .*__missing_playwright__")
replay("bf81cbc6", "Use a file URL with dynamic import in the streak harness",
       lambda d, r: paths(d, r, "apps/desktop/test/streak.test.mjs"), r"streak.test.mjs.*pathToFileURL")


def bytes_case(dest, rev, pattern, files):
    script = "apps/desktop/test/browser-runtime-manifest-checkout-bytes.test.mjs"
    current(dest, script)
    archive(dest, rev, ".gitattributes", *files)
    return test(script, pattern), tar_git(dest, rev)


resources = ["pnpm-lock.yaml", "apps/desktop/src-tauri/resources"]
for commit, pattern, files, error, why in [
    ("b99a0f1d", "signed browser", ["apps/desktop/src-tauri/runtime-manifests"],
     r"runtime-manifests.*must not change", "signed browser assets"),
    ("fb6d2a42", "signed Hermes", ["apps/desktop/src-tauri/src/hermes_installer/fixtures"],
     r"hermes_installer/fixtures.*must not change", "Hermes fixture assets"),
    ("9d465ec8", "lockfile used for SDK", resources, r"pnpm-lock.yaml must not change", "pnpm lockfile"),
    ("5c517325", "desktop launch resources", resources, r"claude-permission-args.json must not change",
     "Claude permission arguments"),
    ("bd8b9d25", "embedded lead rules", ["apps/desktop/src-tauri/src/lead/rules.md"],
     r"lead/rules.md must not change", "embedded lead rules"),
]:
    replay(commit, "Ensure core.autocrlf=true preserves " + why,
           lambda d, r: bytes_case(d, r, pattern, files), error)


def acl(dest, rev):
    script = "apps/desktop/test/tauri-ipc-isolation.test.mjs"
    current(dest, script)
    archive(dest, rev, "apps/desktop/src-tauri/src/lib.rs", "apps/desktop/src-tauri/permissions",
            "apps/desktop/src-tauri/gen/schemas")
    return test(script, "trusted command ACLs"), {}


replay("a63b329a", "Include all three browser_overlay commands in the generated ACL",
       acl, "generated application ACL is stale")


def desktop_script(dest, rev, script, pattern):
    testfile = "apps/desktop/test/" + script + ".test.mjs"
    archive(dest, rev, "apps/desktop/scripts", "apps/desktop/package.json",
            "apps/desktop/src-tauri/tauri.conf.json", "apps/desktop/third-party/cef")
    history(dest, rev.rstrip("^"), testfile)
    # Retain the historical setup, but run today's test body on both inputs.
    title, = (s for s in re.findall(r"^test\('([^']+)'", (root / testfile).read_text(), re.M)
              if pattern in s)
    install_detector(dest, testfile, title, BY_HASH[rev[:8]])
    return test(testfile, pattern), {}


for commit, script, pattern, error, why in [
    ("a20e78e9", "cef-macos-bundle-staging", "both Cargo build-dir",
     r"expected exactly one valid CEF [\s\S]{1,320}found 0", "Handle nested Cargo OUT_DIR in release staging"),
    ("1f15cacc", "dev-host-config", "supports Cargo 1.100",
     "cef-dll-sys OUT_DIR is outside the expected Cargo profile layout", "Handle nested Cargo OUT_DIR in dev"),
    ("a3475d97", "updater-replacement-smoke-platform-runner", "canonicalizes the exact",
     "not protected", "Allow ACL owner and SYSTEM SIDs in either order"),
]:
    replay(commit, why, lambda d, r: desktop_script(d, r, script, pattern), error)


def updater_lifetime(dest, rev):
    """Use the current deterministic lifetime assertion and both original return statements."""
    file = "apps/desktop/scripts/verify-legacy-release-inventory.mjs"
    check = "apps/desktop/test/legacy-unsigned-release-inventory.test.mjs"
    archive(dest, "HEAD", "apps/desktop/scripts", "apps/desktop/package.json",
            "apps/desktop/src-tauri/tauri.conf.json", "apps/desktop/third-party/cef", check)
    if rev.endswith("^"):
        diff = git("diff", "-U0", rev, rev[:-1], "--", file).decode().splitlines()
        old, new = ([line[1:] for line in diff if line.startswith(sign + " ")] for sign in "-+")
        assert old == ["    return inspectLegacyMacApp("] * 2
        assert new == ["    return await inspectLegacyMacApp("] * 2
        source = (dest / file).read_text()
        assert source.count(new[0]) == 2
        place(dest / file, source.replace(new[0], old[0]))
    return test(check, "native Tauri updater before cleanup"), {}


replay("1b3c3b3f", "Inspect the native macOS updater before cleanup", updater_lifetime,
       "updater cleanup started before signature verification", "release-reverse")


PET_BEHAVIOR = "apps/desktop/src-tauri/native/pet/WindowBehavior.swift"


def pet_window(dest, rev):
    script = "apps/desktop/test/pet-window-behavior.test.mjs"
    current(dest, script, PET_BEHAVIOR)
    if rev.endswith("^"):
        path = dest / PET_BEHAVIOR
        code = path.read_text()
        assert code.count("return behavior") == 1
        path.write_text(code.replace("return behavior", "return behavior.union(.moveToActiveSpace)"))
    return test(script, "the desktop pet joins Spaces"), {}


replay("d1615133", "Reject the conflicting move-to-active-space flag in the Swift panel",
       pet_window, "pet panel retained an incompatible AppKit flag", "swift-fault")


def schemas(dest, rev):
    script = "apps/desktop/test/tauri-ipc-isolation.test.mjs"
    current(dest, script)
    archive(dest, rev, "apps/desktop/src-tauri/gen/schemas")
    return test(script, "schemas contain valid JSON"), {}


replay("56762b10", "Reject invalid JSON in generated permissions", schemas, "invalid generated Tauri schema")
replay("080e5647", "Check generated permissions against registered commands", acl, "generated application ACL is stale")


def release_variant(dest, rev, file, old, new, pattern):
    if pattern == "Desktop release resolves":
        script = "scripts/ci/release-workflow-behavior.test.mjs"
        current(dest, script, "apps/cli/package.json", file)
        cmd, env = test(script, pattern), {}
    else:
        cmd, env = workspace(dest, "HEAD", pattern)
    if rev.endswith("^"):
        target = dest / file
        content = target.read_text()
        assert content.count(old) == 1
        target.write_text(content.replace(old, new))
    return cmd, env


desktop = ".github/workflows/release-desktop.yml"
replay("b44b68f5", "Respect manual draft mode and publish normal tags", lambda d, r:
       release_variant(d, r, desktop, "github.event_name == 'workflow_dispatch' && inputs.draft || 'false'",
                       "inputs.draft || 'true'", "manual desktop releases"),
       "draft mode must preserve the explicit dispatch choice", "workflow-fault")
replay("f45536a0", "Use matching delimiters for multiline outputs", lambda d, r:
       release_variant(d, r, desktop, 'echo "release_body<<${delimiter}"',
                       """echo "release_body<<'${delimiter}'" """.strip(), "Desktop release resolves"),
       "must end with its exact GitHub output delimiter", "workflow-fault")
replay("361268ff", "Keep unrelated workspaces out of CLI publication tests", lambda d, r:
       release_variant(d, r, ".github/workflows/release-cli.yml", "pnpm --filter ccem... test:run",
                       "pnpm -r test:run", "CLI publication builds"), "unexpected CLI test scope", "workflow-fault")

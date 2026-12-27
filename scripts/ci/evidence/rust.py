"""Compile once on the hosted runner. Every test gets a fresh process with one selected fault."""
import json
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile
import rust_test_pairs
from evidence import BY_HASH, CASES, ROOT, digest, git, record

CRATE = ROOT / "apps/desktop/src-tauri"
SOURCE = CRATE / "src"
texts, variants = {}, {}
OBSERVER_PROBE = 1000  # Outside the frozen ledger. Never counted.
BRIDGE = "browser/login/cef/devtools_bridge.rs"


def edit(commit, test, file, old, new, count=1):
    i = BY_HASH[commit]
    assert ("#FAULT#" in new or i in variants) and old and new != old
    assert not file.endswith(("_tests", "/tests"))
    if file not in texts:
        texts[file] = (SOURCE / (file + ".rs")).read_text()
    # Inline tests can contain the same expression as the production code.
    # Never change those expected values or take the first N of N+1 matches.
    source, marker, tests = texts[file].partition("\n#[cfg(test)]\nmod tests {")
    total = source.count(old)
    if total != count:
        raise ValueError(f"{i}: expected {count} anchors in {file}, got {total}: {old[:90]}")
    name, patches = variants.setdefault(i, (test, []))
    assert test == name
    patches.append([file, old, new, count])
    branch = new.replace("#FAULT#", f"crate::evidence_variant({i})")
    texts[file] = source.replace(old, branch) + marker + tests


def expr(commit, test, file, old, new, count=1):
    edit(commit, test, file, old, "(if #FAULT# { " + new + " } else { " + old + " })", count)


def remove(commit, test, file, old, count=1):
    edit(commit, test, file, old, "if !#FAULT# { " + old + " }", count)


def at(commit, test, file, function, code):
    src = texts.get(file) or (SOURCE / (file + ".rs")).read_text()
    start = src.index("fn " + function + "(")
    signature = src[start:src.index("{", start) + 1]
    edit(commit, test, file, signature, signature + "\n if #FAULT# { " + code + " }\n")


def check_macos_builder():
    """Compile both original window constructors against the project's actual Tauri features."""
    path = "apps/desktop/src-tauri/src/pet_window.rs"
    # Let Cargo resolve all transitive dependencies and plugin search paths.
    # Compile only after the instrumented test binary is no longer in use.
    source = SOURCE / "lib.rs"
    saved = source.read_bytes()
    codes, diagnostics, bodies = [], [], []
    for suffix in ("", "^"):
        original = git("show", CASES[104]["commit"] + suffix + ":" + path).decode()
        start = original.index("fn build_pet_window(")
        body = original[:original.index("pub fn sync_pet_window_visibility(")] + original[
            start:original.index("fn configure_pet_window(", start)]
        bodies.append(digest(body.encode()))
        try:
            source.write_text(body)
            check = sp.run(["cargo", "test", "--locked", "--lib", "--no-run", "--message-format=json"],
                           cwd=CRATE, stdout=sp.PIPE, text=True, timeout=300)
        finally:
            source.write_bytes(saved)
        errors = [item["message"] for item in map(json.loads, check.stdout.splitlines())
                  if item["reason"] == "compiler-message" and item["message"]["level"] == "error"]
        for error in errors:
            print("Window constructor:", error["message"][:240])
        codes.append(check.returncode)
        diagnostics.append([(e.get("code") or {}).get("code") for e in errors
                            if e.get("level") == "error" and e.get("code")])
    matched = any((e.get("code") or {}).get("code") == "E0599" and "transparent" in e["message"]
                  for e in errors)
    record(104, "rust-excerpt", "E0599", *codes, matched and diagnostics == [[], ["E0599"]],
           path=path, target="macOS", diagnostics=diagnostics, body=bodies,
           reason="WebviewWindowBuilder::transparent unavailable without the private API feature")


def build(root):
    import rust_cases  # register the reviewed changes
    for file, src in texts.items():
        (SOURCE / (file + ".rs")).write_text(src)
    rust_test_pairs.prepare(SOURCE)
    bridge = SOURCE / BRIDGE
    close = "self.closed.store(true, Ordering::Release);"
    src = bridge.read_text()
    assert src.count(close) == 1
    bridge.write_text(src.replace(close, f"if !crate::evidence_variant({OBSERVER_PROBE}) {{ {close} }}"))
    # The fixture which launches a child with env_clear() must see the same switch.
    # No test source is changed, even for tests that spawn the same test binary.
    with open(SOURCE / "lib.rs", "a") as lib:
        lib.write(r'''
#[cfg(test)]
fn evidence_variant(id: u32) -> bool {
    static ID: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    let selected = ID.get_or_init(|| std::fs::read_to_string("ROOT/selected").unwrap().parse().unwrap());
    if *selected != id { return false; }
    static REACHED: std::sync::Once = std::sync::Once::new();
    REACHED.call_once(|| std::fs::write("ROOT/reached", id.to_string()).unwrap());
    true
}
'''.replace("ROOT", str(root)))
    print(f"Registered {len(variants)} variants", flush=True)
    args = ["cargo", "test", "--locked", "--lib", "--no-run", "--message-format=json-render-diagnostics"]
    result = sp.run(args, cwd=CRATE, stdout=sp.PIPE, text=True, check=True, timeout=3000)
    artifacts = [m for m in map(json.loads, result.stdout.splitlines()) if m["reason"] == "compiler-artifact"]
    binaries = [m["executable"] for m in artifacts if m["executable"] and m["profile"]["test"]]
    assert len(binaries) == 1
    return binaries[0]


def exercise(exe, test, root, selected, extra_env=None):
    (root / "selected").write_text(str(selected))
    signal = root / "reached"
    signal.unlink(missing_ok=True)
    with tempfile.TemporaryDirectory() as home:
        env = {k: os.environ[k] for k in ("PATH", "LANG", "TMPDIR", "TZ", "USER") if k in os.environ}
        env.update(HOME=home, CCEM_REQUIRE_TMUX_TESTS="1", SHELL="/bin/sh")
        env.update(extra_env or {})
        try:
            result = sp.run([exe, "--exact", test, "--nocapture"], cwd=CRATE, env=env,
                            stdout=sp.PIPE, stderr=sp.STDOUT, timeout=35, text=True, errors="replace")
        except sp.TimeoutExpired:
            return 124, False, []
    log = result.stdout
    locations = []
    for file, line in re.findall(r"panicked at (src/[\w./-]+\.rs):(\d+):\d+", log):
        source = (CRATE / file).read_text().splitlines()[int(line) - 1].strip()
        kind = re.search(r"\b(assert(?:_eq|_ne)?!|expect(?:_err)?\(|unwrap(?:_err)?\(|panic!)", source)
        locations.append([file, int(line), kind[1] if kind else "custom"])
    reached = signal.is_file() and signal.read_text() == str(selected)
    clean = "test result: ok. 1 passed;" in log and test + " ... ok" in log
    return result.returncode, reached if selected else (clean and not signal.exists()), locations


def run():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        binary = build(root)
        names = [r[:-6] for r in sp.check_output([binary, "--list"], cwd=CRATE, text=True).splitlines()
                 if r.endswith(": test")]
        rust_test_pairs.run(binary, names, root, SOURCE, exercise)
        observer, = [name for name in names if name.endswith(
            "::closing_an_observer_unblocks_its_exact_reader_while_the_sender_is_retained")]
        for _ in range(12):
            assert exercise(binary, observer, root, 0)[:2] == (0, True)
        status, active, failures = exercise(binary, observer, root, OBSERVER_PROBE)
        assert status == 101 and active and any(
            file == "src/" + BRIDGE and "must wake its retained reader" in
            (CRATE / file).read_text().splitlines()[line - 1] for file, line, _ in failures)
        print("CEF close passed 12 controls and rejected the missing close signal (outside ledger).", flush=True)
        for i, (short, patches) in sorted(variants.items()):
            matches = [n for n in names if n == short or n.endswith("::" + short)]
            if len(matches) != 1:
                record(i, "rust-fault", short, None, None, False, matches=matches)
                continue
            test = matches[0]
            good, passed, _ = exercise(binary, test, root, 0)
            bad, active, locations = exercise(binary, test, root, i)
            # Rust tests also use Result::expect_err to assert rejection. Only
            # accept an expected success at a specifically reviewed call site.
            def assertion(loc):
                file, line, kind = loc
                source = (CRATE / file).read_text().splitlines()
                # Do not count a parent test's generic child-process failure.
                # Its captured stderr must also contain the actual failed assertion.
                if any("output.status.success()" in s for s in source[line - 1:line + 1]):
                    return False
                if i == 432:
                    return "preparing to continue in Terminal" in "".join(source[line - 1:line + 1])
                if kind.startswith("assert") or kind == "expect_err(":
                    return True
                expected = {
                    47: '.expect("a GUI launch must discover tmux outside the inherited PATH")',
                    150: '.expect("queue pending handoff")',
                    283: '.expect("prepare first native Agent browser tool")',
                    371: '.expect("worker resume must allow a bounded cold start")',
                    428: '.expect("a valid installed update must not block the still-running process")',
                    466: '.expect("subpixel roundoff is not overflow")',
                    474: '.expect("an inherited descriptor must not retain',
                    516: '.unwrap_err();',
                    531: 'verify_package(&launch, &manifest, &archive).unwrap();',
                }.get(i)
                return expected and expected in source[line - 1]
            site = next((loc for loc in locations if assertion(loc)), None)
            detected = passed and active and bad == 101 and site is not None
            record(i, "rust-fault", test, good, bad, detected, passed=passed, active=active,
                   failures=locations, assertion_site=site, patch=digest(json.dumps(patches).encode()),
                   paths=sorted(set(p[0] + ".rs" for p in patches)))
        check_macos_builder()

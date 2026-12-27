"""Test-only regressions: run both historical tests on the same production implementation."""
import re
from evidence import CASES, digest, git, record

SITES = {
    50: 'assert!(result.contains_key("2026-03-06T10"))',
    388: 'assert_eq!(stats.hourly_history["2026-03-06T10"].input_tokens, 150)',
    389: '.expect("write completes inside total deadline")',
    460: 'assert_eq!(reported, expected, "the gateway must use the selected Python")',
    528: 'assert!(started.elapsed() < Duration::from_secs(1))',
}
samples = {}


def prepare(source):
    # Only add test copies. Never replace the reference checks used for production faults.
    for i in SITES:
        case = CASES[i]
        path = case["path"]
        file = source / path.split("src-tauri/src/")[1]
        name = case["check_or_reason"].split(" [jobs ")[0]
        pattern = rf"^( *)fn {name}\(\) \{{.*?^\1\}}"
        text = file.read_text()
        end = re.search(pattern, text, re.M | re.S).end()
        copies = []
        for suffix, side in [("", "control"), ("^", "parent")]:
            previous = git("show", case["commit"] + suffix + ":" + path).decode()
            original = re.search(pattern, previous, re.M | re.S)[0]
            part = original.replace("fn " + name, f"fn evidence_{i}_{side}")
            if i == 460:
                # Hold the host, startup handshake and interpreter assertion
                # constant while varying only the old vs new launch argument.
                interpreter = re.search(r"GatewayProcess::spawn\(\s*([^,]+),\s*&host", original)[1]
                assert interpreter in ('Path::new("/usr/bin/python3")', 'python')
                part = re.search(pattern, text, re.M | re.S)[0].replace("fn " + name, f"fn evidence_{i}_{side}")
                part = part.replace("GatewayProcess::spawn(python,", "GatewayProcess::spawn(" + interpreter + ",")
                # macOS can initialize the Xcode Python shim on a cold runner.
                # Only startup gets more time. Keep the actual request, snapshot,
                # shutdown budgets and the interpreter assertion unchanged.
                startup = "let deadline = Instant::now() + Duration::from_secs(3);"
                assert part.index(startup) < part.index('"host must start"')
                part = part.replace(startup, startup.replace("secs(3)", "secs(15)"), 1)
            elif i == 50:
                # CacheEntry gained environment, aggregate_model_breakdown gained prices,
                # and the dedicated hour arm now calls extract_hour directly.
                part = part.replace("CacheEntry {", "CacheEntry { environment: None,")
                part = part.replace("fixed_now(),", "fixed_now(), &default_prices(),")
                part = re.sub(r'extract_model_breakdown_bucket\(\s*("[^"]+"),\s*ModelBreakdownGranularity::Hour,\s*\)',
                              r'extract_hour(\1)', part)
            elif i == 388:
                part = part.replace('persisted_shape["version"], 7', 'persisted_shape["version"], 8')
            elif i == 389:
                # Same slow worker startup on both sides. Only the fixed test
                # synchronizes before starting its write + acknowledgement budget.
                marker = "let release = std::thread::spawn(move || {"
                assert part.count(marker) == 1
                part = part.replace(marker, marker + "\nstd::thread::sleep(Duration::from_millis(180));")
            copies.append((digest(original.encode()), "\n#[test]\n" + part + "\n"))
        assert copies[0][0] != copies[1][0] and SITES[i] in copies[1][1]
        file.write_text(text[:end] + "".join(copy[1] for copy in copies) + text[end:])
        samples[i] = [copy[0] for copy in copies]


def run(binary, names, root, source, exercise):
    shell = root / "slow-login-shell"
    shell.write_text('#!/bin/sh\nsleep 1.4\nexec /bin/sh "$@"\n')
    shell.chmod(0o700)
    for i, hashes in samples.items():
        env = {"TZ": "UTC"}
        if i == 528:
            env["SHELL"] = str(shell)

        def run_one(side):
            test, = [s for s in names if s.endswith(f"::evidence_{i}_{side}")]
            return exercise(binary, test, root, 0, env)

        good, passed, _ = run_one("control")
        bad, _, locations = run_one("parent")
        path = CASES[i]["path"]
        rejected = any(file == path.split("src-tauri/")[1]
                       and SITES[i] in (source.parent / file).read_text().splitlines()[line - 1]
                       for file, line, _ in locations)
        record(i, "rust-test-revision", CASES[i]["check_or_reason"], good, bad,
               passed and bad == 101 and rejected, tested=passed, assertion=rejected,
               path=path, body=hashes, failures=locations)

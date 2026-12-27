"""Check the manifest of the actual MSVC library test executable, including its resource ID."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET


def cargo_harness():
    # Ask Cargo for the existing harness. A glob could pick up a stale or
    # unrelated executable left in target/debug/deps.
    output = subprocess.check_output(
        ["cargo", "test", "--lib", "--locked", "--no-run", "--message-format=json"],
        cwd=Path(__file__).resolve().parents[2] / "apps/desktop/src-tauri", text=True,
    )
    exe, = [r["executable"] for r in map(json.loads, output.splitlines())
            if r["reason"] == "compiler-artifact" and r["profile"]["test"] and r["executable"]]
    return Path(exe)


def check(exe):
    kits = Path(os.environ["ProgramFiles(x86)"]) / "Windows Kits/10/bin"
    mt = max(kits.glob("10.*/x64/mt.exe"))
    with tempfile.TemporaryDirectory() as tmp:
        manifest = Path(tmp) / "harness.xml"
        extraction = subprocess.run(
            [mt, "-nologo", f"-inputresource:{exe};#1", f"-out:{manifest}"],
            capture_output=True, text=True, timeout=30,
        )
        if extraction.returncode:
            message = extraction.stdout + extraction.stderr
            if "c101008c" in message.lower() and exe.is_file():
                sys.exit("MSVC test harness lacks its Common-Controls manifest resource")
            raise RuntimeError(message)
        entries = ET.parse(manifest).findall(".//{*}dependentAssembly/{*}assemblyIdentity")
        if not any(e.get("name") == "Microsoft.Windows.Common-Controls" and e.get("version") == "6.0.0.0"
                   for e in entries):
            sys.exit("MSVC test harness lacks its Common-Controls version 6 dependency")
    print("Verified Common-Controls v6 in the MSVC test harness")


if __name__ == "__main__":
    check(Path(sys.argv[1]) if len(sys.argv) > 1 else cargo_harness())

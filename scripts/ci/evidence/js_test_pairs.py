"""A few regressions were in test synchronization. Compare test revisions explicitly."""
import re
import tempfile
from pathlib import Path
from evidence import CASES, SHA, digest, git, record
from pairs import materialize
from sandbox import tree, evaluate


def swap(src, path, parent):
    old = git("show", parent + ":" + path).decode()
    target = src / path
    original = target.read_text()
    # Keep the same 80 ms delayed FileReader on both sides. Only the test
    # helper's wait strategy comes from the parent.
    pattern = r"async pasteImage\(name\) \{.*?\n            \},"
    previous = re.search(pattern, old, re.S)[0]
    new, count = re.subn(pattern, lambda _: previous, original, flags=re.S)
    assert count == 1 and previous != re.search(pattern, original, re.S)[0]
    target.write_text(new)


def split_stream(src):
    test = src / CASES[481]["path"]
    start_command = "send(session, { type: 'prompt', text: 'first race', command_id: 'race-one' });"
    end_command = "send(session, { type: 'prompt', text: 'second race', command_id: 'race-two' });"
    original = test.read_text()
    assert original.count(start_command) == original.count(end_command) == 1
    test.write_text(original.replace(start_command, "session.helper.stdin.cork(); " + start_command)
                    .replace(end_command, end_command + " session.helper.stdin.uncork();"))
    path = src / "packages/native-runtime-helper/test/claude-command-lifecycle-harness.mjs"
    code = path.read_text()
    # A read boundary after rejection, with no reordering, loss or synthesis
    # of helper frames. The admitted owner arrives in the next read.
    start = "let stdoutBuffer = '';"
    push = "if (line) outputs.push(JSON.parse(line));"
    assert code.count(push) == code.count(start) == 1
    path.write_text(code.replace(start, start + "\n  let deferred = null;").replace(push, """
      if (line) {
        const frame = JSON.parse(line);
        if (deferred) deferred.push(frame);
        else {
          outputs.push(frame);
          if (isLifecycle(frame, 'command_rejected')) {
            deferred = [];
            setTimeout(() => { outputs.push(...deferred); deferred = null; }, 120);
          }
        }
      }"""))


def exercise(i):
    case = CASES[i]
    rev, file = case["commit"], case["path"]
    title = case["check_or_reason"].split(" [jobs ")[0]
    bodies, statuses, verdicts = [], [], []
    for parent in (False, True):
        ref = rev + ("^" if parent else "")
        with tempfile.TemporaryDirectory() as tmp:
            root = materialize(Path(tmp), tree(SHA if i == 403 else ref))
            test = title
            if i == 368 and parent:
                test = "forwards SIGTERM to the child and the child exits 143"
            if i == 403 and parent:
                swap(root, file, ref)
            if i == 481:
                split_stream(root)
                test = "concurrent stamped admissions cannot overwrite foreground ownership"
            bodies.append(digest((root / file).read_bytes()))
            status, outcomes, message = evaluate(root, file, test, title if i == 481 else None)
            statuses.append(status)
            if i == 481:
                test = "two prompt commands in one tick"
            verdicts.append(outcomes.get(test, message))
    record(i, "node-test-revision", title, *statuses, bodies[0] != bodies[1] and
           verdicts[0] == "pass" and verdicts[1].startswith("assert:"),
           path=file, body=bodies, positive=verdicts[0], diagnostic=verdicts[1])


for i in (368, 403, 481):
    exercise(i)

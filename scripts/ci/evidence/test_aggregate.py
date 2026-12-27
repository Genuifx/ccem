"""Exercise the rejection rules independently. These cases never emit evidence."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from aggregate import ATTEMPT, CASES, MINIMUM, RUN, SHA, collect, credited, detected, enforce, schedule, signal
from aggregate import distinct_faults
from sandbox import release_test, tap

SAMPLE = dict(id=55, commit=CASES[55]["commit"], parent="b" * 40, lane="pair-0",
              head=SHA, run=RUN, attempt=ATTEMPT, method="parent", check="behavior",
              control=0, negative=1, caught=True, base=CASES[55]["commit"], paths=["impl.ts"],
              path="behavior.test.mjs", stack_lines=[42],
              head_control=0, head_tests={"behavior": "pass"}, head_test_sha256="d" * 64, detector="head-call",
              test_sha256="c" * 64, positive={"behavior": "pass"}, diagnostic={"behavior": "assert:ok"})


class HistoricalRateTests(unittest.TestCase):
    def test_frozen_denominator_and_no_backsliding(self):
        _, owners = schedule()
        self.assertEqual((len(CASES), MINIMUM), (576, 519))
        from evidence import FOLLOWUP, REPAIRS
        original = sorted(REPAIRS)
        self.assertTrue(REPAIRS.isdisjoint(FOLLOWUP))
        with self.assertRaises(ValueError):
            enforce(original[:509] + list(FOLLOWUP), [])
        with self.assertRaises(ValueError):
            enforce(original[:518], [])
        with self.assertRaises(ValueError):
            enforce(owners, [123])
        enforce(owners, [])
        enforce(original[:519], [])

    def test_no_credit_for_other_failures(self):
        self.assertTrue(detected(SAMPLE))
        self.assertTrue(credited(SAMPLE))
        self.assertEqual(signal(SAMPLE), "assert:ok at behavior.test.mjs:42")
        self.assertEqual(signal(dict(SAMPLE, path="guard.mjs", stack_lines=[12, 73])), "assert:ok at guard.mjs:12,73")
        self.assertEqual(signal({}), "")
        revision = dict(SAMPLE, method="node-test-revision", body=["a" * 64, "b" * 64])
        self.assertTrue(detected(revision))
        self.assertFalse(credited(revision))
        for change in (dict(control=1), dict(control=False), dict(negative=124), dict(negative=-9),
                       dict(positive={"behavior": "SKIP"}), dict(diagnostic={"behavior": "TypeError"}),
                       dict(diagnostic={"other": "assert:ok"}), dict(paths=[]), dict(test_sha256=""),
                       dict(base=SAMPLE["parent"]), dict(caught=False), dict(head_control=1),
                       dict(stack_lines=[]), dict(stack_lines=[0]), dict(path=""),
                       dict(detector=None), dict(detector="head-file"),
                       dict(head_tests={}), dict(head_tests={"other": "pass"})):
            with self.subTest(change=change):
                self.assertFalse(detected({**SAMPLE, **change}))

    def test_browser_requires_a_frame_and_assertion(self):
        row = dict(SAMPLE, method="browser-fault", patch="a" * 64, line=12, control_runs=1,
                   positive="pass", diagnostic="assert:ok")
        self.assertTrue(detected(row))
        self.assertFalse(detected(dict(row, id=338)))
        self.assertTrue(detected(dict(row, id=338, control_runs=5)))
        self.assertFalse(detected(dict(row, line=None)))
        self.assertFalse(detected(dict(row, diagnostic="timeout")))

    def test_fault_must_execute_and_assert(self):
        site = ["src/file.rs", 42, "assert_eq!"]
        rust = dict(SAMPLE, method="rust-fault", negative=101, passed=True, active=True,
                    failures=[site], assertion_site=site, patch="d" * 64)
        self.assertTrue(detected(rust))
        self.assertEqual(signal(rust), "src/file.rs:42:assert_eq!")
        self.assertTrue(credited(rust))
        self.assertFalse(credited(dict(rust, id=318)))
        for change in (dict(active=False), dict(passed=False), dict(assertion_site=None), dict(failures=[])):
            self.assertFalse(detected({**rust, **change}))
        excerpt = dict(SAMPLE, method="rust-excerpt", body=["e" * 64, "f" * 64], diagnostics=[[], ["behavior"]])
        self.assertTrue(detected(excerpt))
        self.assertFalse(detected(dict(excerpt, diagnostics=[[], ["unrelated"]])))
        self.assertFalse(detected(dict(excerpt, body=["e" * 64] * 2)))

    def test_an_unrelated_advisory_in_the_same_package_is_not_the_historical_failure(self):
        old = dict(versions={"fast-uri": ["3.1.2"]}, blocked=[["fast-uri", "GHSA-V2HH-GCRM-F6HX"]])
        new = dict(versions={"fast-uri": ["3.1.7"]}, blocked=[])
        row = dict(SAMPLE, id=305, method="dependency-audit", base=SHA, fixed=new, parent_audit=old)
        self.assertTrue(detected(row))
        old["blocked"] = [["fast-uri", "GHSA-5JGF-P345-68V8"]]
        self.assertFalse(detected(row))

    def test_tap_excludes_skips_and_assertions_from_failing_hooks(self):
        self.assertEqual(tap("ok 1 - example # SKIP unavailable", "example.*"), {})
        self.assertEqual(tap("not ok 1 - example # TODO", "example.*"), {})
        failure = "not ok 1 - example\n  failureType: '{}'\n  code: 'ERR_ASSERTION'\n"
        self.assertEqual(tap(failure.format("testCodeFailure"), "example")["example"], "assert:ERR_ASSERTION")
        for kind in ("hookFailed", "testTimeoutFailure", "cancelledByParent", "uncaughtException"):
            self.assertEqual(tap(failure.format(kind), "example")["example"], "harness failure")

    def test_nested_failure_belongs_to_its_parent(self):
        child = "    not ok 1 - child\n      failureType: '{}'\n      code: 'ERR_ASSERTION'\n"
        suite = "not ok 1 - suite\n  failureType: 'subtestsFailed'\n"
        self.assertEqual(tap(child.format("testCodeFailure") + suite, "suite"), {"suite": "assert:subtest"})
        self.assertEqual(tap(child.format("hookFailed") + suite, "suite"), {"suite": "harness failure"})
        unrelated = child.format("testCodeFailure") + suite.replace("suite", "other")
        self.assertEqual(tap(unrelated + suite, "suite"), {"suite": "harness failure"})

    def test_release_rejection_cannot_match_the_title_or_another_case(self):
        case = "not ok 1 - check OUT_DIR\n  failureType: 'testCodeFailure'\n  error: 'other'\n"
        failure = case.replace("other", "invalid OUT_DIR")
        self.assertEqual(release_test(failure, "check", "OUT_DIR"), ("check OUT_DIR", "expected rejection"))
        self.assertEqual(release_test(case, "check", "OUT_DIR")[1], "wrong failure")
        self.assertEqual(release_test(case + failure, "check", "OUT_DIR")[0], None)
        self.assertEqual(release_test(failure.replace("testCodeFailure", "hookFailed"),
                                     "check", "OUT_DIR")[1], "wrong failure")
        row = dict(SAMPLE, method="release-input", path="gate.test.mjs", expected="OUT_DIR",
                   diagnostic=["pass", "expected rejection"], tests=["build", "build"])
        self.assertTrue(detected(row))
        self.assertFalse(detected(dict(row, tests=["build", "other"])))
        self.assertFalse(detected(dict(row, tests=[])))

    def test_two_checks_of_the_same_injected_fault_count_only_once(self):
        patch = dict(method="node-fault", caught=True, patch="a" * 64)
        inputs = dict(method="workflow-fault", caught=True, body=["b" * 64, "c" * 64])
        distinct_faults({1: patch, 2: inputs})
        for fault in (patch, inputs):
            with self.assertRaises(ValueError):
                distinct_faults({1: fault, 2: dict(fault, check="a different test")})

    def test_require_one_result_from_this_attempt_per_case(self):
        history = (SAMPLE["commit"] + " " + SAMPLE["parent"]).encode()
        with TemporaryDirectory() as tmp, patch("aggregate.git", return_value=history):
            folder = Path(tmp)
            owners = {55: "pair-0"}
            with self.assertRaises(ValueError):
                collect(folder, owners)
            path = folder / "pair-0.jsonl"
            path.write_text(json.dumps(SAMPLE))
            self.assertEqual(collect(folder, owners), {55: SAMPLE})
            for rows in ([], [SAMPLE, SAMPLE], [dict(SAMPLE, head="stale")], [dict(SAMPLE, run="stale")],
                         [dict(SAMPLE, attempt="other")], [dict(SAMPLE, lane="other")], [dict(SAMPLE, id=42)],
                         [dict(SAMPLE, method="node-fault")], [dict(SAMPLE, parent="unrelated")]):
                path.write_text("\n".join(map(json.dumps, rows)))
                with self.assertRaises(ValueError):
                    collect(folder, owners)


if __name__ == "__main__":
    unittest.main()

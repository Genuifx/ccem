# Regression checks

[CI](../.github/workflows/ci.yml) runs on pull requests to main and pushes to main, refactor and `codex/**`. Browser checks use Chromium, actual desktop components, the production CSS pipeline and simulated IPC. Only the platform jobs build native code. The bundle jobs exercise the packaged DSH helper on Apple Silicon, Intel macOS and Windows.

## Which check to use

| Change | First check | What it catches |
| --- | --- | --- |
| TypeScript | `pnpm check:lint` and `pnpm check:types` after building core | Invalid hooks, Node imports in the renderer, costly icon barrels, missing returns, accidental overrides and SDK type drift. Desktop and mobile also type-check in the platform jobs. |
| Desktop IPC | `pnpm check:ipc` | A literal command absent from the generated ACL, a missing Rust signature, or a mismatch in top-level keys. The checker reads the TS program and the Rust syntax tree. Plugin commands, dynamic strings, open-ended bags and nested Serde payloads need other checks. |
| Locale changes | `pnpm check:i18n` | Duplicate or missing entries, invalid text, placeholder drift and incorrect literal translation calls. Exercise dynamic keys through components. |
| CLI, release or gateway | `pnpm check:regressions` and `pnpm test:gateway` | Built CLI behavior using temporary homes, release metadata and workflow contracts, helper fixtures and offline gateway behavior. No publishing, real sign-in or messaging is needed. |
| Rendering or input | `pnpm test:browser` with Playwright Chromium installed in the desktop workspace | Real typing, pointer gestures, scrolling, wrong focus, clipped actions and state after navigation. External resource requests are blocked. |
| Native behavior | Platform jobs | Locked Rust builds and tests, Clippy with warnings denied, isolated runtime fixtures, macOS tmux and Windows-specific paths. |

Root `pnpm test` runs once, one workspace at a time. Package-level Vitest commands still support watch mode. `pnpm verify` also runs builds, the dependency audit and Rust checks. Hosted CI adds the browser run, clean regeneration of the checked-in helper files and platform bundle smoke tests. Use the hosted jobs for full verification.

The [Node test runner](../scripts/ci/run-node-tests.mjs) runs desktop, helper, browser and CI test files serially with a 640 MiB V8 old-space limit, a 90-second test timeout and a 20-minute driver deadline. On macOS and Linux it samples the owned process group every 250 ms, stops the group above 2 GiB RSS and cleans up surviving group members. Windows uses tree termination on timeout. Sampling can miss spikes, V8 has other memory pools, and detached processes can leave the group. These controls do not impose a machine-wide memory limit.

Compare DOM identity using `assert.ok(actual === expected)`. Failed object comparisons can format a large graph of React and jsdom objects. The portability lint covers direct DOM queries and common saved references. Keep failure messages small and print scalar fields when diagnostics matter.

## Historical audit

[The ledger](ci-regressions.tsv) records one primary check or an explicit reason for every candidate at [the v2.135.0 main snapshot](https://github.com/Genuifx/ccem/commit/e946a3b6c88742bf95e7d47c8d6fd90c99bbfad1). It is a dated review, so a later rename should not require keeping an obsolete filename or test title alive.

**542 of 566 repair commits have an identified guard (95.8% estimated).** Of those, 173 have a failing comparison and 369 are mapped by the behavior a check enforces. The result is a retrospective estimate. The comparison subset is selected by availability and cannot establish a 90% measured detection rate.

| First applicable layer | Additional repairs | Cumulative | Estimated share |
| --- | ---: | ---: | ---: |
| Existing platform tests, build, Clippy and audit | 410 | 410 | 72.4% |
| Static rules and metadata validation | 13 | 423 | 74.7% |
| Activated CI, release, built CLI and gateway contracts | 17 | 440 | 77.7% |
| Added or strengthened targeted tests | 29 | 469 | 82.9% |
| Hosted browser interactions | 73 | 542 | 95.8% |

These are cumulative assignments on one fixed sample. A check can cover several repairs. A repair with several checks contributes at most one count. The baseline includes applicable checks even when an unrelated failure stopped an earlier job. It does not represent the CI configuration on the date of each bug.

### How records were selected

* Screened the 1,425 non-merge subjects among 1,685 reachable commits. The case-insensitive expression `\bfix(?:es)?\b|\b(?:revert|regress|bugfix)|修复|回归` selected 538. Review of descriptions, diffs, tests and issue history added 39 embedded repairs. A second pass over failure descriptions and performance changes added 18 more. The ledger preserves all three sources.
* Cross-checked [tmux discovery](https://github.com/Genuifx/ccem/issues/4), [GUI launch](https://github.com/Genuifx/ccem/issues/5) and [usage deduplication](https://github.com/Genuifx/ccem/issues/12) against the corresponding changes. A report and its fix share one count. Merge commits are excluded to avoid counting integrated branches twice. Examples of integration behavior checked separately include startup recovery and retained draft attachments (`aa433829`), queue mutation (`bc19f619`), background task ownership (`448ef6f6`) and hover close timers (`8a9b0078`).
* Kept 595 candidates visible, excluding 28 changes without an identified failure and one duplicate patch (`084a4098` and `d6d037fb`). Keeping all candidates in the denominator gives 542/595 (91.1%). Retired behavior and hard-to-automate failures remain in the repair denominator.
* One repair commit is a proxy for a breakage. For mixed commits, at least one repaired failure must trigger a check to block that change. This does not measure every symptom, unpublished failures or bugs with no discoverable evidence. Dependency audits require a published advisory. A failure in CI only prevents integration when the repository requires that job to pass.

### Evidence levels

| Ledger value | Count | Interpretation |
| --- | ---: | --- |
| `pair` | 115 | 88 named assertion failures with the same tests on repaired and pre-fix sources, 17 comparisons of affected files or configuration, and 10 matched historical Actions job failures and successes. Job IDs are in the ledger. |
| `mutant` | 58 | 25 Rust test failures under a targeted fault, 29 compiler or Clippy rejections of affected excerpts, and 4 smaller negative fixtures. A fault model is weaker evidence than the original faulty revision. |
| `contract` | 369 | Reviewed a surviving check against the repaired behavior. No observed negative comparison is claimed. |
| `gap` | 24 | No sufficiently close check. |
| `excluded` | 29 | Reason recorded for each candidate. |

Source comparisons kept the test fixed and exchanged the relevant production files, reusing available dependencies. Missing dependencies, timeouts, unsuccessful controls and file-presence checks alone did not qualify as observed failures. Earlier comparison logs informed this audit. Normal CI only runs the current checkout. Do not execute old revisions or parallel historical replays on a developer machine.

The main gaps are native window activation, compositing and pointer delivery, retired screens and charts, terminal redraw, responsive layout on less-used pages, and transcript I/O. Filter the ledger on `gap` for specific cases. Chromium can verify the web controls and their relation to the configured titlebar coordinates. Actual native positioning, WebKit behavior and OS-managed windows need separate platform acceptance.

### Recount without executing any project code

From the repository root, this reads only the TSV.

```sh
python3 - <<'PY'
import csv
from collections import Counter
with open('docs/ci-regressions.tsv', encoding='utf-8') as source:
    rows = list(csv.DictReader(source, delimiter='\t'))
assert len({r['commit'] for r in rows}) == len(rows)
evidence = Counter(r['evidence'] for r in rows)
covered = sum(evidence[k] for k in ('pair', 'mutant', 'contract'))
print(evidence, Counter(r['stage'] for r in rows))
print(covered, '/', covered + evidence['gap'])
print('With a negative comparison', evidence['pair'] + evidence['mutant'])
PY
```

For the next regression, start with a compiler or lint rule that rejects a small faulty example while accepting its correction. If only behavior distinguishes the cases, exercise the production function or component. For gestures, check reachability, the resulting state and an action that must remain possible afterward. Keep historical counts separate from the running checks.

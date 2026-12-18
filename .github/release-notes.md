**A failed command chain can still change branches.** LoopNotch 0.4.2 clears stale branch and commit information in more Git workflows, so a later passing test on an unknown branch leaves the original failure open.

### Try it

1. Download [LoopNotch.html](https://github.com/LoopNotch/loopnotch/releases/download/v0.4.2/LoopNotch.html) and open it locally in a desktop browser.
2. Import the [seven-line synthetic Codex example](https://loopnotch.github.io/branch-switch/). No account or real project logs are required.
3. Compare the two test runs. The first failed on `feat/auth-refresh`. The second passed after a possible branch switch. Its branch is unknown, so one check remains unresolved.

### What changed

- Handle compound commands such as `git switch -q main && pytest -q` even if the final program fails, and switches before a semicolon such as `git switch -q main; echo ready`.
- Distinguish `git checkout main --` from file restores such as `git checkout -- file`.
- Recognize a single literal shell wrapper such as `bash -lc "git switch -q main"`.
- Keep late results from earlier commands from restoring outdated Git context.

### Limits

A chain’s final exit code may hide the result of an earlier command. LoopNotch can mark the branch unknown even if that switch failed. Complex scripts, pipelines, `||`, dynamic substitutions and nested shells are outside the supported grammar. Check the actual branch and commit before relying on such logs.

The ZIP includes the standalone HTML, sample logs, documentation and engine checks. Verify downloads against `SHA256SUMS.txt`.

[Source](https://github.com/LoopNotch/loopnotch/tree/v0.4.2) · [MPL 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.4.2/LICENSE) · [Share feedback](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

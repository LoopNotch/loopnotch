**Which check should you rerun first?** Open [LoopNotch.html](https://github.com/LoopNotch/loopnotch/releases/download/v0.5.0/LoopNotch.html) in a desktop browser and try the built-in Atlas example. Follow the evidence from the recommended check to the runs on the timeline.

### What's new

- Each finding shows the rule it matched, the runs behind it and any missing evidence. Optional ccusage data can break ties between equally urgent checks.
- A passing run on a different or unknown branch leaves the original failure open. Handoffs distinguish completed runs from suggested next steps, even when only an intermediate run lacks branch information.
- Claude Code requests for `mcp__pilot__run` appear separately. A queued or accepted request has no confirmed test result.
- Import order no longer decides between otherwise tied runs. The repeat filter points to **All commands** for single-run open checks.

### Files and limits

Download the HTML alone, or choose the ZIP for the guide and sample logs. Verify downloads against `SHA256SUMS.txt`. Analysis runs locally, including offline. Review any handoff you edit before sharing it. Please keep private logs out of public issues.

LoopNotch reads selected logs only. It cannot inspect your working tree or reliably infer Git changes inside arbitrary shell scripts. External request detection is limited to the tool named above. Pro is a proposal, with no paid features in this release.

[Guide](https://loopnotch.github.io/guide.html) · [MPL 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.5.0/LICENSE) · [Feedback](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

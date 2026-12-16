**Which check should you revisit first?** LoopNotch 0.4.0 can now match an optional [ccusage](https://ccusage.com/guide/session-reports) session report to your Claude Code and Codex logs. Sort open checks by the tokens used in their sessions. The evidence about the test and Git branch stays the same.

### Try it offline

1. Download **LoopNotch.html** below and open it in a desktop browser.
2. Select **Priority tutorial**. Compare **Default order** with **Open-check sessions first**. Both tasks are fictional.
3. For your own project, import the logs. If you already have ccusage installed, run the command below in a folder where the output filename is unused. Add the JSON alongside your logs.

```sh
ccusage session --offline --json > ccusage-session.json
```

The import is optional. LoopNotch still analyzes OpenCode logs and experimental Antigravity transcripts without linking usage. File processing stays in your browser tab.

### How to read the numbers

- LoopNotch matches explicit session IDs. It leaves ambiguous rows unmatched and counts shared sessions once in the total.
- Token counts and USD estimates describe the sessions covered by your report. A session can contain several tasks. The figures cannot tell you the cost of one test or how much you saved.
- Tested with synthetic data and ccusage 20.1.3. Please keep private logs and exports out of public issues.

The **bundle ZIP** includes four sample logs, offline documentation and optional engine tests. **SHA256SUMS.txt** contains the checksums for both downloads.

[Source](https://github.com/LoopNotch/loopnotch/tree/v0.4.0) · [MPL 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.4.0/LICENSE) · [Share feedback](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

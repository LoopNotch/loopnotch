# <img src="https://loopnotch.github.io/brand/favicon.svg" width="36" height="36" alt="" align="absmiddle"> LoopNotch

**The test passed. Was it on the branch that failed?**

LoopNotch compares shell commands across AI coding sessions. It groups matching failures, flags checks that passed on a different branch and prepares a short handoff for your next agent.

[Website](https://loopnotch.github.io/) · [Download LoopNotch.html](https://github.com/LoopNotch/loopnotch/releases/download/v0.3.1/LoopNotch.html) · [Release files and checksums](https://github.com/LoopNotch/loopnotch/releases/tag/v0.3.1) · [Русский](README.ru.md)

Open the HTML file in a desktop browser. The demo works offline without an account, API key or installation.

![Atlas demo showing three failed test runs on a feature branch and a passing run on main](docs/images/branches-en.png)

## Try the branch example

1. In the built-in **Atlas** demo, select `pytest tests/test_auth.py -q`.
2. Expand the first and last runs. Three agents hit the same missing fixture on `feat/auth-refresh`. The fourth passed on `main`.
3. Open the handoff below the timeline. Check the summary before pasting it into a new session.

> **What I’d tell the next agent**
>
> Three attempts failed on the feature branch. The only pass was on main. Check the target branch and the missing fixture before running the auth test again.

## Use your own logs

Select **Import logs** and choose two sessions from one project. Check import diagnostics for skipped records before drawing conclusions.

| Tool | Input |
| --- | --- |
| Codex | Session JSONL |
| Claude Code | Project JSONL |
| OpenCode | Session JSON export |
| Antigravity · experimental | One transcript JSONL per session |

[Find your logs by operating system](docs/formats.md) · [Try four synthetic logs](examples/)

**What counts as evidence?** A repeated command may be a deliberate retest. Branch and commit information comes from the files you select. LoopNotch cannot see your current working tree or changes outside those logs. A missing result stays unknown.

## Privacy

The standalone file processes selected logs in the tab. It uses no external APIs or telemetry. Its [build policy](vite.config.ts) blocks network connections and pins the inline script and style hashes. Review anything you add to a summary before sharing. Secret detection can miss sensitive text.

[Report a bug](https://github.com/LoopNotch/loopnotch/issues/new?template=bug_report.yml) · [What did you do differently after reading the report?](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

Use synthetic examples in public issues. Keep private logs, paths, branch names and screenshots off GitHub.

## Build and verify

Use Node.js 24, npm and Python 3 (for ZIP packaging). Run these commands in the repository root.

```sh
npm ci
npm run typecheck
npm run build
npm test
node Tests.cjs
```

Open `LoopNotch.html` in the project root. Compare its SHA-256 digest with the HTML entry in the release’s `SHA256SUMS.txt` when checking a downloaded file.

[Log adapters](src/adapters/) · [Analysis](src/core/) · [Handoff templates](src/handoff/) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

## License

LoopNotch is licensed under the [Mozilla Public License 2.0](LICENSE). [Source for v0.3.1](https://github.com/LoopNotch/loopnotch/tree/v0.3.1) includes the build scripts, tests and synthetic examples. Preact is distributed under its [own MIT license](THIRD_PARTY_NOTICES.txt).

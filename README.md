# <img src="https://loopnotch.github.io/brand/favicon.svg" width="36" height="36" alt="" align="absmiddle"> LoopNotch

**The test passed. Was it on the branch that failed?**

Compare shell commands across AI coding sessions, spot repeated failures and see which branch passed. Prepare a handoff for your next agent or add a ccusage report to decide which session to review first.

[Download LoopNotch.html](https://github.com/LoopNotch/loopnotch/releases/download/v0.4.1/LoopNotch.html) · [Release v0.4.1](https://github.com/LoopNotch/loopnotch/releases/tag/v0.4.1) · [Website](https://loopnotch.github.io/) · [Русский](README.ru.md)

**Local candidate 0.4.2 (unpublished).** Public download links above point to published `v0.4.1`. Local candidate `0.4.2` extends silent branch/commit invalidation to semicolon chains (`git switch -q main; echo ready`), compound chains with non-zero later commands (`git switch -q main && false`, `git switch -q main && pytest -q`), trailing `--` (`git checkout main --`), depth-1 literal shell wrappers (`bash -lc "git switch -q main"`), and late-completing pre-switch event protection, while keeping standalone failed switches, `git checkout -- file`, `echo 'git switch ...'`, and `-C /other` isolated.

**New in 0.4.1 (published).** Silent Git branch switches (`git switch -q main`, `git checkout -q ...`, `--detach`) clear stale branch/commit metadata until fresh Git state is recorded so a passing test on another branch never silently closes a failing check, `Last successful check` clearly marks `Branch unknown — relevance unconfirmed`, and OpenCode V2 session exports (`opencode session export`) are now parsed alongside V1. [Try the branch-switch walkthrough](https://loopnotch.github.io/branch-switch/) or [the ccusage example](https://loopnotch.github.io/ccusage/).

Open `LoopNotch.html` in a desktop browser via `file://`. Both built-in demos work offline without an account, API key, or installation.

![Atlas demo showing three failed test runs on a feature branch and a passing run on main](docs/images/branches-en.png)

## Try the branch example (Atlas demo)

1. In the built-in **Atlas** demo (fictional data), select `pytest tests/test_auth.py -q`.
2. Expand the first and last runs. Three agents hit the same missing fixture on `feat/auth-refresh`. The fourth passed on `main`.
3. Open the handoff below the timeline. Check the summary before pasting it into a new session.

> **What I’d tell the next agent**
>
> Three attempts failed on the feature branch. The only pass was on main. Check the target branch and the missing fixture before running the auth test again.

## Use your own logs

Select **Import logs** (or open the compact **Where to find logs?** helper for default Codex and Claude Code paths) and choose two or more sessions from one project. LoopNotch never scans your home directory automatically. Check import diagnostics for skipped records before drawing conclusions.

| Tool | Input | Regular log analysis | Optional `ccusage` spend link |
| --- | --- | --- | --- |
| Codex | Session JSONL (`rollout-*.jsonl`) | Yes | Yes (exact explicit UUID / rollout path) |
| Claude Code | Project JSONL | Yes | Yes (exact explicit `sessionId`) |
| OpenCode | Session JSON export (v1 / v2) | Yes | No (regular analysis unaffected) |
| Antigravity · experimental | One transcript JSONL per session | Yes | No (regular analysis unaffected) |

[Find your logs & `ccusage` format details](docs/formats.md) · [Try four synthetic logs](examples/)

**What counts as evidence?** A repeated command may be a deliberate retest. Branch and commit information comes only from the files you select. LoopNotch cannot see your current working tree or uncommitted changes outside those logs. A missing result stays unknown.

## Optional spend import from `ccusage` (free & open)

LoopNotch works identically without `ccusage`—no extra required steps and no separate spend dashboard. If you already use **`ccusage`** (verified against **`ccusage 20.1.3`**; newer versions are not claimed verified until separately tested), you can attach one unified session export to answer: *“Which of my higher-token sessions still have unconfirmed checks, and what should I inspect first?”*

Run one of these commands in a directory where the target filename is **free** (`>` creates or overwrites that file):

```sh
# Unified session export with tokens and USD estimates
ccusage session --offline --json > ccusage-session.json

# Token-only export without USD estimates
ccusage session --offline --json --no-cost > ccusage-tokens.json
```

Then attach the JSON via **Add ccusage spend** (or drag and drop logs and JSON together in either order):

- **Supported format only:** Unified `session[]` JSON from `ccusage session --offline --json`. Focused `sessions[]`, `--id` detail (`entries[]` / flat Codex detail), and time-bucketed (`daily[]`, `weekly[]`, `monthly[]`, `blocks[]`) reports are rejected with a command hint and are never routed to the OpenCode parser.
- **Exact ID matching only:** Claude Code requires an exact match between explicit `sessionId` and `period`; Codex requires an exact standalone full UUID or strict `rollout-YYYY-MM-DDTHH-MM-SS-<uuid>` path suffix. LoopNotch never guesses matches from fallback file hashes, `callId`, sequence numbers, renamed filenames, or timestamps. Conflicting distinct logs sharing an explicit ID and duplicate export rows are left unlinked.
- **Per-session shared totals:** Duplicate copies of the same log file never double-count spend. One session that runs multiple commands, cases, or branches is counted **once** in the selected-sessions subtotal and marked as shared—never split per test/command, never summed across cards, and never replaced by the file’s global `totals`.
- **Honest pricing & scope:** Token totals (`totalTokens`) come from validated rows. USD estimates are shown separately, distinguishing omitted cost (`--no-cost`), explicit `$0` with non-zero tokens (for example Codex in `--mode display`), `missingPricing` / `unpricedModels` (partial USD coverage is never shown as a full total), `estimatedPricing`, `storedCost`, and fallback models, without rounding small positive amounts to `$0`. Figures are labeled **per loaded report**—never full history, subscription billing charges, remaining plan limits, per-test cost, or proven savings.
- **Zero effect on verdicts or safe handoffs:** Spend never alters error classification, Git branch freshness, or verification recommendations. By default, spend, session IDs, raw commands, paths, and private project names stay out of copied handoffs. Removing the `ccusage` JSON immediately restores the original log-only analysis; **Clear** wipes logs, spend data, and match state from tab RAM.

## Two concrete examples (fictional data)

### Example 1: Priority comparison before & after adding `ccusage` (**Priority tutorial**)

In the built-in fictional 2-task **Priority tutorial** (`/demo/atlas-sprint`, 4 Claude Code & Codex sessions):

| Check (fictional) | Status & Git branch | Default order (no `ccusage`) | Linked session spend | Order with **Open-check sessions first** + `ccusage` |
| --- | --- | --- | --- | --- |
| `pytest tests/test_csv_export.py -q` | 3 identical errors on `feat/csv-export` (open) | **#1** | 5,500 tokens · $0.0135 (Claude 2,400 + Codex 3,100) | **#2** |
| `pytest tests/test_checkout_auth.py -q` | 2 errors on `feat/checkout-v2`, 1 pass on `main` (open, cross-branch unconfirmed) | **#2** | 69,800 tokens · $0.1614 (Claude 28,600 + Codex 41,200) | **#1** |
| `npm run typecheck` | Passed on `main` (closed; shares the 41,200-token Codex session) | #3 | 41,200 tokens · $0.0672 *(shared)* | #3 *(stays below open checks)* |

- **Unique selected subtotal:** 4/4 matched sessions · **75,300 tokens** · **$0.1749** per loaded report.
- **No double-counting & no global override:** The 41,200-token Codex session is counted once even though it ran both `test_checkout_auth.py` and `npm run typecheck`. An unrelated `opencode` row (4,200 tokens) in the fictional JSON is counted as ignored rather than substituting the file’s global `totals` (79,500 tokens / $0.1844).
- Toggle or remove the fictional `ccusage` JSON at any time to compare log-only order against spend-assisted order without reclassifying errors.

### Example 2: Same `ccusage` spend across different Git branches & shared commands (Atlas controls)

In the fictional Atlas control suite, four Claude Code and Codex sessions run `pytest tests/test_auth.py -q` (three failures on `feat/auth-refresh`, followed by a 4th Codex session of 17,000 tokens / $0.02775) linked to a 6-row `ccusage 20.1.3` export (`42,730` global tokens; 2 other-source rows ignored). Across all four variants, the `ccusage` JSON is **byte-for-byte identical** (**4/4 matched sessions, 40,540 tokens, $0.089985 per loaded report**), yet LoopNotch distinguishes each verification state:

1. **Pass on `main`:** flagged as **different branch** — the fix is not confirmed on `feat/auth-refresh`.
2. **Pass on `feat/auth-refresh`:** **same branch** recovery observed (still subject to the uncommitted-changes caveat).
3. **Branch metadata absent:** **unknown branch** — LoopNotch does not guess whether it matched.
4. **Multi-command session (`+ pytest tests/test_cart.py -q` in Codex session #4):** both commands reference the same **17,000 tokens / $0.02775** Codex session, marked **shared** and counted once (total stays **40,540 tokens**, never split per test or summed to 57,540).

## Optional Pro interest check (planned)

Only after showing a useful result, LoopNotch offers a collapsible, non-blocking **Interested in automatic review?** block to test demand for a **planned** separate local helper that (with explicit user permission) finds new sessions for a chosen project and summarizes what changed since your last review.

- **Status:** In planning only. Free functionality is not gated, there are no charges, and there are no payment forms.
- **Preliminary personal license target:** **1 490 ₽** in Russia or **$19** for available international markets (one-time; preliminary price; international payment processing is not yet confirmed; UI language never determines country).
- **Privacy:** Voluntary copy-only email text addressed to `ivangutenko.dev@gmail.com` for you to send manually if you choose—never auto-sent, and never includes logs, commands, paths, or session metadata.

## What is verified vs. what remains to verify

- **Verified on synthetic / fictional datasets (0.4.2 local candidate / 0.4.1):** Compound/semicolon/trailing-`--`/depth-1 literal shell-wrapper branch+commit invalidation (`git switch -q main && false`, `git switch -q main; echo ready`, `git checkout main --`, `bash -lc "git switch -q main"`), late-completing pre-switch event & `turn_context` protection, silent Git branch switch & detached HEAD reset (`git switch -q`, `git checkout -q`) with non-command/file-checkout/cross-repo/multi-project isolation, `Last successful check` (`Branch unknown — relevance unconfirmed`) UI & handoff qualification, OpenCode V1 & V2 (`opencode session export`) parsing, plus all 0.4.0 checks (`ccusage 20.1.3` unified `session[]` parsing, Claude Code & Codex exact-ID linking, `--no-cost`, `--mode calculate`, `--mode display` `$0` caveat, `missingPricing` / `unpricedModels` partial coverage, shared multi-command sessions, strict offline SHA-256 CSP, and zero network requests under `file://`).
- **Remaining shell-grammar limitations (0.4.2 local candidate):** Pipelines (`|`), OR-lists (`||`), subshells (`(...)`), multiline scripts, shell functions/aliases, variable or command substitutions (`$VAR`, `$(...)`, backticks), `eval`, and wrappers nested deeper than 1 level are not executed or guessed; if a ref switch happens inside an unsupported construct, branch/commit metadata from prior records stays unchanged until fresh Git output or metadata arrives.
- **Not yet verified on real user logs:** Real-world session ID match rate across diverse local Claude Code and Codex setups (renamed transcripts, custom `$CODEX_HOME`, archived sessions), compatibility with `ccusage` versions newer than `20.1.3`, whether spend changes real-world triage decisions, and repeat usage / Pro willingness to pay.

## Privacy

The standalone HTML processes selected logs and optional `ccusage` JSON strictly in browser tab RAM. It uses no external APIs, fonts, CDNs, storage (`localStorage`/`sessionStorage`/`IndexedDB`), or telemetry. Its [build policy](vite.config.ts) enforces `default-src 'none'`, `connect-src 'none'`, and SHA-256 hashes for inline script and style blocks. Imported strings are treated as untrusted text and never rendered as active HTML. Review anything you add to a handoff summary before sharing; heuristic secret detection can miss sensitive text.

[Report a bug](https://github.com/LoopNotch/loopnotch/issues/new?template=bug_report.yml) · [What did you do differently after reading the report?](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

Use synthetic examples in public issues. Keep private logs, raw `ccusage` JSON exports, paths, branch names, and screenshots off GitHub.

## Verify in 2 minutes

Requires Node.js 24+, npm, and Python 3 (for ZIP packaging). Run from the repository root:

```sh
npm ci
npm run typecheck
npm run build
npm test
node Tests.cjs
(cd dist && sha256sum -c SHA256SUMS.txt)
```

*(On macOS use `shasum -a 256 -c SHA256SUMS.txt`; on Windows compare `Get-FileHash dist\LoopNotch.html` and `Get-FileHash dist\LoopNotch-0.4.1-bundle.zip` against `dist\SHA256SUMS.txt`.)*

Then verify the standalone artifact offline:

1. Open `LoopNotch.html` (or unzip `dist/LoopNotch-0.4.1-bundle.zip` into a clean folder and open `LoopNotch.html`) via `file://` with network offline (or DevTools → Network → Offline).
2. Confirm zero network requests in DevTools.
3. Inspect the **Atlas** demo, switch to **Priority tutorial (fictional)**, toggle **Open-check sessions first**, remove the `ccusage` report to verify log-only recovery, and click **Clear** to verify full in-RAM reset.

[Log adapters](src/adapters/) · [Analysis](src/core/) · [ccusage import](src/ccusage/) · [Handoff templates](src/handoff/) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

## License

LoopNotch is licensed under the [Mozilla Public License 2.0](LICENSE). [Source for v0.4.1](https://github.com/LoopNotch/loopnotch/tree/v0.4.1). Preact is distributed under its [own MIT license](THIRD_PARTY_NOTICES.txt).

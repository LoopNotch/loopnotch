**LoopNotch 0.5.0 (local candidate, unpublished)** adds verifiable rule-based findings with evidence links and surfaces unconfirmed external run requests (`mcp__pilot__run`) separately from shell commands.

### What changed in 0.5.0 (local candidate)

- **Pure verifiable rule layer (`LN-R01`–`LN-R05`):** Each finding carries a stable `ruleId`, `ruleVersion` (`1.0.0`), local `caseId`, checked condition, status (`observed`, `not_found`, or `insufficient_data`), reason, missing-data note, evidence event references, and next step — without copying raw commands, paths, stderr, branches, commits, session IDs, or tokens.
- **Single top next action:** Shows one highest-priority check first (based on verification importance and evidence sufficiency; optional `ccusage` session spend breaks ties only within equal open priority tiers) with direct jump-to-evidence focus in the run timeline.
- **What is visible / What is unknown / What to check:** Case details group rule conclusions and clickable evidence references cleanly without stacking duplicate banners; raw commands and error output stay collapsed by default for imported logs.
- **Unconfirmed external execution visibility:** Recognizes observed Claude Code `mcp__pilot__run` requests with `queued` / accepted receipts separately from shell commands and skipped calls. A receipt or `is_error: false` never fabricates PASS/FAIL or guesses the background working directory.
- **Import-order invariance & filter scope clarity:** Timestamp tie-breaking uses content-derived keys before `fileSlot`, and repeat filters explicitly note that single-run open checks live under **All commands**.
- **Handoff & ProInterestPanel refinement:** Planned/recommended checks are explicitly marked as future (not yet run), unconfirmed external request counts are surfaced safely, and the voluntary `ProInterestPanel` clarifies the proposed delta-review workflow with an opt-in `mailto:` link.

### Preserved from 0.4.2

All 0.4.1/0.4.2 Git branch tracking and compound/semicolon/trailing-`--`/depth-1 literal shell-wrapper invalidation guarantees remain unchanged.

### Limits

- Only observed `mcp__pilot__run` dispatch requests are recognized; final completion status parsers are not invented without real completion log contracts.
- Shell-grammar limits from 0.4.2 (pipelines, `||`, subshells, multiline scripts, substitutions, wrappers deeper than 1 level) remain unchanged.
- All analysis runs offline in browser tab RAM with strict SHA-256 CSP (`connect-src 'none'`).

[Repository](https://github.com/LoopNotch/loopnotch) · [MPL 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.4.2/LICENSE) · [Share feedback](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

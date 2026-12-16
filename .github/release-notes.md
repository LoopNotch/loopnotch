**LoopNotch 0.4.0 (local release candidate — not yet tagged or published; latest published release is [v0.3.1](https://github.com/LoopNotch/loopnotch/releases/tag/v0.3.1)).**

**Try the built-in demos first.** Open the **Atlas** demo to see a test that failed three times on `feat/auth-refresh` and passed on `main`, or switch to the fictional **2-task ccusage priority tutorial** to see how optional session spend reorders two open checks without changing error classification.

### What’s new in 0.4.0 (local candidate)

- **Optional offline `ccusage` spend import (free & open):** Import a unified session export (`ccusage session --offline --json > ccusage-session.json` or `--no-cost`) verified against **ccusage 20.1.3**. Links **Claude Code** and **Codex** sessions by exact explicit session ID only (no file-hash, call-ID, or timestamp guessing). **OpenCode** and **Antigravity** continue regular log analysis without spend linking.
- **Open checks first & honest accounting:** Group open unconfirmed checks ahead of closed ones and sort within each group by session tokens. Shared multi-command sessions are counted once per selected set, never split per test or summed across cards, never replaced by global `totals`, and labeled **per loaded report** with explicit handling of `--no-cost`, `--mode display` (`$0` with tokens), partial/unpriced models, and malformed rows. Removing the `ccusage` JSON restores log-only analysis immediately.
- **Strict privacy & handoff isolation preserved:** Single-file `LoopNotch.html` enforces SHA-256 CSP (`connect-src 'none'`), keeps all logs and `ccusage` JSON in tab RAM only, escapes untrusted JSON text, and excludes spend, IDs, paths, and raw commands from safe handoffs by default.
- **Compact log-finder help & voluntary Pro interest check:** Quick default path examples for Codex and Claude Code (without requesting full home-folder access), plus an optional, collapsible Pro interest block for a planned local review helper (preliminary 1 490 ₽ in RF / $19 abroad one-time; no charges, no forms, voluntary email copy only).

### Artifacts

- **LoopNotch.html** opens locally in a desktop browser via `file://` without an account, installation, or network access.
- **LoopNotch-0.4.0-bundle.zip** adds four synthetic logs (`examples/`), a bilingual quick start (`START.txt`), offline documentation (`docs/index.html`), license notices, and optional engine checks (`Tests.cjs`).
- **SHA256SUMS.txt** contains the SHA-256 checksums for `LoopNotch.html` and the bundle ZIP.

### Scope & verification caveat

- All `ccusage 20.1.3` import, matching, and browser flows in this local candidate have been verified on **synthetic/fictional datasets**. Real-user session ID match rates, newer `ccusage` versions beyond `20.1.3`, and real-project priority impact remain to be verified with users.
- Branch and commit information comes only from imported logs. LoopNotch cannot inspect your current working tree. Antigravity support remains experimental.

Tell us which check you decided to run again, skip, or investigate. Never paste raw session logs, secrets, private paths, or raw `ccusage` JSON exports into public issues.

[Latest published release source (v0.3.1)](https://github.com/LoopNotch/loopnotch/tree/v0.3.1) · [Mozilla Public License 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.3.1/LICENSE)

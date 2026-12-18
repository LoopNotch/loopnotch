**A passing test after a branch switch may not verify the original failure.** LoopNotch 0.4.1 fixes a single-session Git tracking bug where a quiet branch switch inside a session could let a later pass inherit the original failing branch and falsely mark the check as resolved.

### Reproducible scenario

```text
Session starts on feat/auth-refresh
1. pytest -q              -> FAIL   (branch: feat/auth-refresh)
2. git switch -q main     -> exit 0 (no branch output printed)
3. pytest -q              -> PASS   (0.4.0 inherited feat/auth-refresh; 0.4.1 resets branch to unknown)
```

In 0.4.0, step 3 inherited `feat/auth-refresh` from the session header/prior state, closing the failure on `feat/auth-refresh`. In 0.4.1, a successful ref-switching `git switch` / `git checkout` or detached HEAD command without fresh Git metadata clears the tracked branch and commit until fresh Git state arrives—preserving the PASS result while keeping the original check open and marking its branch unknown.

### What changed in 0.4.1

- **Accurate branch tracking after silent switches:** Resets tracked branch and commit on ref-switching `git switch`, `git checkout`, and `--detach` commands (including `&&`-chained and harmlessly redirected invocations) until fresh Git output or per-record metadata (`gitBranch` / `session_meta`) arrives, without rewriting historical runs. Guards against file-only checkouts (`git checkout -- file`, `git checkout .`), failed switches, cross-repo flags (`-C`, `--git-dir`, `--work-tree`, `cd <other>`), and non-command mentions of `git switch`.
- **Clearer UI and handoff wording:** Replaced `Latest verified project check` with **Last successful check** and added an explicit warning indicator and badge (**Branch unknown — relevance unconfirmed**, plus corresponding cross-branch/commit states) in both the UI and handoff summaries when relevance cannot be confirmed.
- **OpenCode V2 session export support:** Added parsing for OpenCode V2 JSON exports (`opencode session export <sessionID> > session.json`) covering `info.location.directory`, `assistant` `content[]` tool parts (`shell`/`bash`), top-level `shell` messages, `location-switched`, `state.content[]`, canceled/interrupted runs, running background shells, and empty output handling alongside V1 exports.
- **Single source of version & 0.4.0 capabilities preserved:** Consolidated UI/metadata version strings in `src/version.ts` while keeping all existing local analysis, safe handoffs, and optional `ccusage 20.1.3` spend import unchanged.

### Acknowledgments & honest limitations

- Thanks to `@vshulcz` and `@kayahickindev` in [Déjà Vu discussion #6728](https://github.com/vshulcz/deja-vu/discussions/6728) for highlighting the single-session branch-switch case that surfaced this bug. *(This release does not claim an official or accepted Déjà Vu integration.)*
- LoopNotch analyzes shell command records from user-selected log files only; it cannot inspect your current working tree or uncommitted local changes outside those logs.
- All 0.4.1 behaviors were verified on synthetic and fictional datasets in Node.js and Chromium (`file://`).

### Try & verify offline

1. Download **LoopNotch.html** (or **LoopNotch-0.4.1-bundle.zip**, which includes sample logs, offline docs, and `Tests.cjs`) and verify checksums against **SHA256SUMS.txt**.
2. Open `LoopNotch.html` in a desktop browser via `file://` with network offline.

[Source](https://github.com/LoopNotch/loopnotch/tree/v0.4.1) · [MPL 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.4.1/LICENSE) · [Share feedback](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

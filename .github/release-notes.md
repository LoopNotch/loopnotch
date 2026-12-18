**LoopNotch 0.4.2 (local candidate) closes compound, semicolon-chained, trailing-`--`, and wrapped branch-switch gaps found in 0.4.1.** Even when a silent branch switch is followed by a failing check or non-zero command (`git switch -q main && false`, `git switch -q main && pytest -q`, `git switch -q main; false`), or appears before `;`, with trailing `--` (`git checkout main --`), or inside a literal shell wrapper (`bash -lc "git switch -q main"`), LoopNotch now clears both stale branch and stale commit SHA until fresh Git state is recorded.

### Reproducible scenario

```text
Session starts on feat/auth-refresh (with or without commit SHA)
1. pytest -q                         -> FAIL   (branch: feat/auth-refresh)
2. git switch -q main && false       -> exit 1 (branch switched before && false)
3. pytest -q                         -> PASS   (0.4.1 inherited feat/auth-refresh & SHA; 0.4.2 resets both to unknown)
```

### What changed in 0.4.2 (local candidate)

- **Ordered segment & compound non-zero handling:** Processes `;` and `&&` segments in execution order (removing the `lastSemicolonIdx` skip so `git switch -q main; echo ready` is tracked) while preserving per-segment `cd`/`pushd`/`popd` and `-C` repo isolation. When a ref-switch invocation is followed by another segment in a chain (`git switch -q main && false`, `git switch -q main && pytest -q`, `git switch -q main; false`), both branch and commit are invalidated even on non-zero exit, while standalone failed switches (`git switch -q missing-branch`) and `false && git switch -q main` stay conservative and stdout is never trusted on non-zero exit.
- **Accurate `checkout` `--` & `switch` target checks:** `git checkout -- file` and `git checkout HEAD -- file` remain file checkouts, while `git checkout main --` (zero pathspecs after `--`) invalidates branch/commit and `git checkout --` alone or `git switch -q` without a ref does not.
- **Single-level literal shell wrapper unwrapping:** Unwraps depth-1 `sh`/`bash`/`zsh` (optional `/bin/`/`/usr/bin/`, optional `env`/`command` prefix) with `-c`/`-lc`/`-cl`/`-ec`/`-ce` or `-l -c` and a literal command string (no dynamic `$`/`` ` ``/`$(` expansion) through the same segment/tokenizer pipeline.
- **Late-event & `turn_context` protection:** `applyGitStateTracking`, `resolveProjectGitState`, `isBranchInvalidatingEvent`, `isCommitInvalidatingEvent`, and Codex `updateGitFromMeta` ensure late-completing pre-switch events and stale `session_meta` / `commit_hash` never overwrite fresh post-switch state.
- **Remaining shell-grammar limitations:** Pipelines (`|`), OR-lists (`||`), subshells (`(...)`), multiline scripts, functions/aliases, variable or command substitution (`$VAR`, `$(...)`, backticks), `eval`, nested wrappers beyond depth 1, and cross-directory relative `-C` chains stay conservatively unparsed.

### Try & verify locally

1. Build locally with `npm run build` and verify checksums in `dist/SHA256SUMS.txt`.
2. Open `LoopNotch.html` (or `dist/LoopNotch-0.4.2-bundle.zip`) in a desktop browser via `file://` with network offline.

[Latest published release (v0.4.1)](https://github.com/LoopNotch/loopnotch/releases/tag/v0.4.1) · [MPL 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.4.1/LICENSE) · [Share feedback](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)

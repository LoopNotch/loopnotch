# Log locations and formats

## Where to Find Local Logs (Agent × OS)

LoopNotch never auto-scans your disk and never asks for access to your full home directory. Select log files manually from these default locations (paths can differ if you set custom environment variables such as `CODEX_HOME`, use archived Codex sessions, or move project directories):

| Agent | macOS | Linux | Windows |
| --- | --- | --- | --- |
| **Codex** | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (also `~/.codex/archived_sessions/` or `$CODEX_HOME/sessions`) | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (also `~/.codex/archived_sessions/` or `$CODEX_HOME/sessions`) | `%USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl` (also `%USERPROFILE%\.codex\archived_sessions\` or `%CODEX_HOME%\sessions`) |
| **Claude Code** | `~/.claude/projects/<project>/*.jsonl` | `~/.claude/projects/<project>/*.jsonl` | `%USERPROFILE%\.claude\projects\<project>\*.jsonl` |
| **OpenCode** | `opencode session export <sessionID> > session.json` (or v1 `opencode export <sessionID> > session.json`) | `opencode session export <sessionID> > session.json` (or v1 `opencode export <sessionID> > session.json`) | `opencode session export <sessionID> > session.json` (or v1 `opencode export <sessionID> > session.json`) |
| **Antigravity** *(Experimental)* | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (fallback: `transcript.jsonl`) | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (fallback: `transcript.jsonl`) | `%USERPROFILE%\.gemini\antigravity\brain\<conversation-id>\.system_generated\logs\transcript_full.jsonl` (fallback: `transcript.jsonl`) |

---

## Supported Log Formats

* **Codex** — Unpacked JSONL containing `session_meta` (including `git.branch`, `git.commit_hash`/`commit`, and `id` / `session_id`), `turn_context`, `world_state`, `response_item` `function_call` (`exec_command`, `shell_command`, `shell`, `functions.exec_command`, `container.exec`) paired with `function_call_output`, `local_shell_call` paired with `local_shell_call_output` / `function_call_output`, and `event_msg` `item_completed` (`CommandExecution`) deduplicated against `response_item` events. Explicit `session_meta` IDs are tracked separately from fallback file hashes.
* **Claude Code** — JSONL with `Bash` `tool_use` and `tool_result` pairs matched by `tool_use_id`, explicit `sessionId` provenance tracking, `gitBranch` tracking (`gitSource: 'record'`), metadata-only session records, and safe handling of `backgroundTaskId` and `interrupted` runs.
* **OpenCode** — JSON exports (`opencode session export <sessionID> > session.json` for v2 and `opencode export <sessionID> > session.json` for v1) with `info` (including optional `git` and `location.directory`/`directory`), v1 `messages[].parts`, and v2 `messages[]` (`assistant` `content[]` tool calls, `shell`, and `location-switched`). Raw SQLite databases and CLI streams are not supported. Regular log analysis works without `ccusage` spend linking.
* **Antigravity (Experimental)** — Single-session JSONL transcripts (`transcript_full.jsonl` preferred over `transcript.jsonl`). Supports both single-tool and multi-tool `PLANNER_RESPONSE` turns with strict consecutive step matching, `Created At` / `Completed At` timestamps, `truncated_fields` protection, `status: "CANCELED"`, `step_index` reuse after `/rewind`, and `RUNNING` background tasks completed via `SYSTEM_MESSAGE` by exact `task id`. Regular log analysis works without `ccusage` spend linking.

---

## Optional `ccusage` Spend Import (`ccusage 20.1.3` verified)

`ccusage` import is free, open, and completely optional—LoopNotch works identically without it. Compatibility has been verified against **`ccusage 20.1.3`** on synthetic datasets; newer `ccusage` versions are not claimed verified until separately tested.

### Export Commands

Run from a directory where the output filename is **free** (`>` creates or overwrites that file):

```sh
# Unified session report with tokens and USD estimates
ccusage session --offline --json > ccusage-session.json

# Token-only report without USD estimates
ccusage session --offline --json --no-cost > ccusage-tokens.json
```

### Supported & Rejected JSON Shapes

* **Accepted:** Unified session JSON containing a top-level `session[]` array (`agent`, `period`, `totalTokens`, optional `totalCost`, `metadata.lastActivity`, `modelBreakdowns`, and pricing flags such as `missingPricing`, `unpricedModels`, `estimatedPricing`, `estimatedModels`, `storedCost`, `isFallback`).
* **Rejected cleanly (never sent to the OpenCode parser):** Focused multi-session exports (`sessions[]`), single-session `--id` detail exports (`entries[]` or flat Codex detail objects), and time-bucketed exports (`daily[]`, `weekly[]`, `monthly[]`, `blocks[]`). LoopNotch shows the exact `ccusage session --offline --json` command hint instead.
* **Malformed & oversized files:** Enforces existing per-file limits (32 MiB/file) before expensive parsing. Empty files, UTF-8 BOM, invalid encoding, invalid JSON, negative/`NaN`/`Infinity`/unsafe token or cost values, and malformed individual rows are isolated without leaking raw JSON snippets into errors; valid rows still load with a partial-result notice.

### Exact Matching & Accounting Rules

* **Supported sources for spend linking:** `claude` (Claude Code) and `codex` (Codex). Other-source rows (such as `opencode` or `antigravity`) are counted as ignored rather than linked; OpenCode and Antigravity log analysis continues normally.
* **Claude Code ID rule:** Exact match between explicit log `sessionId` and `period`. Renamed Claude `.jsonl` files whose stem differs from `sessionId` do not match automatically.
* **Codex ID rule:** Exact standalone full UUID or strict known rollout path suffix (`rollout-YYYY-MM-DDTHH-MM-SS-<uuid>`, optional `YYYY/MM/DD/` or `archived_sessions/` prefix and `.jsonl`/`.jsonl.zst` suffix). Truncated UUIDs and arbitrary strings containing a UUID are rejected.
* **No guessing:** Fallback `fileHash`, `callId`, sequence numbers, timestamps, project names, or command text are never used to match spend. Conflicting distinct log files sharing one explicit session ID and duplicate export rows (`agent` + normalized ID) remain unlinked.
* **Unique per-session accounting:** Duplicate copies of the same log file never double-count spend. A session that spans multiple commands, check cards, or branches is marked **shared** and counted once in the selected-sessions subtotal—never split per command, never summed across cards, and never replaced by the file’s global `totals`.
* **Cost transparency & isolation:** Distinguishes omitted cost (`--no-cost`), explicit `$0` with non-zero tokens (e.g. Codex in `--mode display`), partial/missing pricing (`missingPricing` / `unpricedModels`), `estimatedPricing`, `storedCost`, and fallback models; small positive amounts never round to `$0`. Totals are labeled **per loaded report** and never claim full history, subscription billing, remaining limits, or proven savings. Spend never changes error classification, Git branch freshness, or safe handoff output by default.

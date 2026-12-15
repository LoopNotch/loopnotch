# Log locations and formats

## Where to Find Local Logs (Agent × OS)

LoopNotch never auto-scans your disk. Select log files manually from these default locations:

| Agent | macOS | Linux | Windows |
| --- | --- | --- | --- |
| **Codex** | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (or `$CODEX_HOME/sessions`) | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (or `$CODEX_HOME/sessions`) | `%USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl` (or `%CODEX_HOME%\sessions`) |
| **Claude Code** | `~/.claude/projects/<project>/*.jsonl` | `~/.claude/projects/<project>/*.jsonl` | `%USERPROFILE%\.claude\projects\<project>\*.jsonl` |
| **OpenCode** | `opencode export <sessionID> > session.json` | `opencode export <sessionID> > session.json` | `opencode export <sessionID> > session.json` |
| **Antigravity** *(Experimental)* | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (fallback: `transcript.jsonl`) | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (fallback: `transcript.jsonl`) | `%USERPROFILE%\.gemini\antigravity\brain\<conversation-id>\.system_generated\logs\transcript_full.jsonl` (fallback: `transcript.jsonl`) |

---

## Supported Log Formats

* **Codex** — Unpacked JSONL containing `session_meta` (including `git.branch`, `git.commit_hash`/`commit`, and `session_id` fallback), `turn_context`, `world_state`, `response_item` `function_call` (`exec_command`, `shell_command`, `shell`, `functions.exec_command`, `container.exec`) paired with `function_call_output`, `local_shell_call` paired with `local_shell_call_output` / `function_call_output`, and `event_msg` `item_completed` (`CommandExecution`) deduplicated against `response_item` events.
* **Claude Code** — JSONL with `Bash` `tool_use` and `tool_result` pairs matched by `tool_use_id`, `gitBranch` tracking (`gitSource: 'record'`), metadata-only session records, and safe handling of `backgroundTaskId` and `interrupted` runs.
* **OpenCode** — JSON exports (`opencode export <sessionID> > session.json`) with `info` (including optional `git`) and `messages[].parts` (`bash` / `shell` and `state`). Raw SQLite databases and CLI streams are not supported.
* **Antigravity (Experimental)** — Single-session JSONL transcripts (`transcript_full.jsonl` preferred over `transcript.jsonl`). Supports both single-tool and multi-tool `PLANNER_RESPONSE` turns with strict consecutive step matching, `Created At` / `Completed At` timestamps, `truncated_fields` protection, `status: "CANCELED"`, `step_index` reuse after `/rewind`, and `RUNNING` background tasks completed via `SYSTEM_MESSAGE` by exact `task id`.

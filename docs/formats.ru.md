# Журналы и форматы

## Где искать локальные журналы (Агент × ОС)

LoopNotch никогда не сканирует диск автоматически. Выберите файлы вручную из следующих путей по умолчанию:

| Агент | macOS | Linux | Windows |
| --- | --- | --- | --- |
| **Codex** | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (или `$CODEX_HOME/sessions`) | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (или `$CODEX_HOME/sessions`) | `%USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl` (или `%CODEX_HOME%\sessions`) |
| **Claude Code** | `~/.claude/projects/<project>/*.jsonl` | `~/.claude/projects/<project>/*.jsonl` | `%USERPROFILE%\.claude\projects\<project>\*.jsonl` |
| **OpenCode** | `opencode export <sessionID> > session.json` | `opencode export <sessionID> > session.json` | `opencode export <sessionID> > session.json` |
| **Antigravity** *(Экспериментально)* | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (запасной: `transcript.jsonl`) | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (запасной: `transcript.jsonl`) | `%USERPROFILE%\.gemini\antigravity\brain\<conversation-id>\.system_generated\logs\transcript_full.jsonl` (запасной: `transcript.jsonl`) |

---

## Поддержка форматов

* **Codex** — распакованные JSONL с `session_meta` (включая `git.branch`, `git.commit_hash`/`commit`, резервный `session_id`), `turn_context`, `world_state`, `response_item` `function_call` (`exec_command`, `shell_command`, `shell`, `functions.exec_command`, `container.exec`) и парным `function_call_output`, `local_shell_call` с `local_shell_call_output` / `function_call_output`, а также `event_msg` `item_completed` (`CommandExecution`) с дедупликацией против `response_item`.
* **Claude Code** — JSONL с парами `Bash` `tool_use` и `tool_result` по `tool_use_id`, отслеживанием `gitBranch` (`gitSource: 'record'`), распознаванием служебных записей метаданных и корректной обработкой `backgroundTaskId` и `interrupted`.
* **OpenCode** — JSON-экспорт (`opencode export <sessionID> > session.json`) с полями `info` (включая необязательный `git`) и `messages[].parts` (`bash` / `shell` и объектом `state`). Сырые базы SQLite и потоки CLI не поддерживаются.
* **Antigravity (экспериментально)** — JSONL-транскрипт одной сессии (`transcript_full.jsonl` предпочтительнее `transcript.jsonl`). Поддерживаются как одиночные, так и многокомандные шаги `PLANNER_RESPONSE` со строгим выравниванием последовательных ответов, разбор `Created At` / `Completed At`, учёт `truncated_fields`, `status: "CANCELED"`, повторное использование `step_index` после `/rewind` и фоновые задачи `RUNNING` с завершением в `SYSTEM_MESSAGE` по точному `task id`.

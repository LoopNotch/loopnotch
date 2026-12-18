# Журналы и форматы

## Где искать локальные журналы (Агент × ОС)

LoopNotch никогда не сканирует диск автоматически и не запрашивает доступ ко всей домашней папке. Выберите файлы вручную из следующих путей по умолчанию (пути могут отличаться при использовании нестандартных переменных среды вроде `CODEX_HOME`, архивных сессий Codex или перенесённых каталогов проектов):

| Агент | macOS | Linux | Windows |
| --- | --- | --- | --- |
| **Codex** | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (также `~/.codex/archived_sessions/` или `$CODEX_HOME/sessions`) | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (также `~/.codex/archived_sessions/` или `$CODEX_HOME/sessions`) | `%USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl` (также `%USERPROFILE%\.codex\archived_sessions\` или `%CODEX_HOME%\sessions`) |
| **Claude Code** | `~/.claude/projects/<project>/*.jsonl` | `~/.claude/projects/<project>/*.jsonl` | `%USERPROFILE%\.claude\projects\<project>\*.jsonl` |
| **OpenCode** | `opencode session export <sessionID> > session.json` (или v1 `opencode export <sessionID> > session.json`) | `opencode session export <sessionID> > session.json` (или v1 `opencode export <sessionID> > session.json`) | `opencode session export <sessionID> > session.json` (или v1 `opencode export <sessionID> > session.json`) |
| **Antigravity** *(Экспериментально)* | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (запасной: `transcript.jsonl`) | `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (запасной: `transcript.jsonl`) | `%USERPROFILE%\.gemini\antigravity\brain\<conversation-id>\.system_generated\logs\transcript_full.jsonl` (запасной: `transcript.jsonl`) |

---

## Поддержка форматов журналов

* **Codex** — распакованные JSONL с `session_meta` (включая `git.branch`, `git.commit_hash`/`commit`, `id` / `session_id`), `turn_context`, `world_state`, `response_item` `function_call` (`exec_command`, `shell_command`, `shell`, `functions.exec_command`, `container.exec`) и парным `function_call_output`, `local_shell_call` с `local_shell_call_output` / `function_call_output`, а также `event_msg` `item_completed` (`CommandExecution`) с дедупликацией против `response_item`. Явные идентификаторы из `session_meta` отслеживаются отдельно от запасного `fileHash`.
* **Claude Code** — JSONL с парами `Bash` `tool_use` и `tool_result` по `tool_use_id`, явным происхождением `sessionId`, отслеживанием `gitBranch` (`gitSource: 'record'`), распознаванием служебных записей метаданных и корректной обработкой `backgroundTaskId` и `interrupted`.
* **OpenCode** — JSON-экспорт (`opencode session export <sessionID> > session.json` для v2 и `opencode export <sessionID> > session.json` для v1) с полями `info` (включая необязательный `git` и `location.directory`/`directory`), `messages[].parts` (v1) и v2 `messages[]` (`assistant` `content[]`, `shell` и `location-switched`). Сырые базы SQLite и потоки CLI не поддерживаются. Обычный анализ журналов продолжает работать без привязки `ccusage`.
* **Antigravity (экспериментально)** — JSONL-транскрипт одной сессии (`transcript_full.jsonl` предпочтительнее `transcript.jsonl`). Поддерживаются как одиночные, так и многокомандные шаги `PLANNER_RESPONSE` со строгим выравниванием последовательных ответов, разбор `Created At` / `Completed At`, учёт `truncated_fields`, `status: "CANCELED"`, повторное использование `step_index` после `/rewind` и фоновые задачи `RUNNING` с завершением в `SYSTEM_MESSAGE` по точному `task id`. Обычный анализ журналов продолжает работать без привязки `ccusage`.

---

## Необязательный импорт расхода из `ccusage` (проверено на `ccusage 20.1.3`)

Импорт `ccusage` бесплатный, открытый и полностью необязательный — без него LoopNotch работает точно так же. Совместимость проверена на версии **`ccusage 20.1.3`** на синтетических данных; более свежие версии не заявляются проверенными без отдельного тестирования.

### Команды экспорта

Выполните в каталоге, где указанное имя файла **свободно** (оператор `>` создаёт новый файл или перезаписывает существующий):

```sh
# Единый отчёт по сессиям с токенами и оценкой в USD
ccusage session --offline --json > ccusage-session.json

# Вариант только с токенами, без денежных оценок
ccusage session --offline --json --no-cost > ccusage-tokens.json
```

### Поддерживаемые и отклоняемые форматы JSON

* **Принимается:** единый JSON-отчёт с верхнеуровневым массивом `session[]` (`agent`, `period`, `totalTokens`, опциональные `totalCost`, `metadata.lastActivity`, `modelBreakdowns` и признаки цены `missingPricing`, `unpricedModels`, `estimatedPricing`, `estimatedModels`, `storedCost`, `isFallback`).
* **Отклоняются корректно (не попадают в парсер OpenCode):** отдельные отчёты с `sessions[]`, детальные отчёты `--id` (`entries[]` или плоский объект Codex) и отчёты по периодам (`daily[]`, `weekly[]`, `monthly[]`, `blocks[]`). Вместо этого LoopNotch подсказывает точную команду `ccusage session --offline --json`.
* **Ошибочные и слишком большие файлы:** действуют существующие ограничения размера (до 32 МиБ на файл) до тяжёлого разбора. Пустой файл, UTF-8 BOM, неверная кодировка, повреждённый JSON, отрицательные/`NaN`/`Infinity`/небезопасные значения и некорректные отдельные строки изолируются без вывода фрагментов сырых данных в сообщениях об ошибках; корректные строки загружаются с пояснением частичного результата.

### Правила точного сопоставления и учёта

* **Поддерживаемые источники для привязки расхода:** `claude` (Claude Code) и `codex` (Codex). Строки других источников (например, `opencode` или `antigravity`) учитываются как проигнорированные; обычный анализ журналов OpenCode и Antigravity не затрагивается.
* **Правило ID для Claude Code:** точное совпадение явного `sessionId` из журнала и `period`. Переименованный файл `.jsonl`, чьё имя не совпадает с `sessionId`, не привязывается автоматически.
* **Правило ID для Codex:** точный отдельный полный UUID либо строго распознанный суффикс пути `rollout-YYYY-MM-DDTHH-MM-SS-<uuid>` (с опциональным префиксом `YYYY/MM/DD/` или `archived_sessions/` и расширением `.jsonl` / `.jsonl.zst`). Обрезанные UUID и произвольные строки с UUID отклоняются.
* **Никаких догадок:** запасной `fileHash`, `callId`, порядковые номера, время, имя проекта или текст команды не используются для сопоставления. Конфликтующие разные файлы журналов с одним явным ID и дубликаты строк экспорта (`agent` + нормализованный ID) остаются без привязки.
* **Уникальный учёт по сессиям:** копии одного и того же файла не удваивают расход. Сессия, участвующая в нескольких командах, карточках или ветках, помечается как **общая** и учитывается один раз в итоге выбранного множества — расход не делится между командами, не складывается по карточкам и не подменяется глобальным `totals`.
* **Прозрачность цен и изоляция:** различаются отсутствие цены (`--no-cost`), явный `$0` при ненулевых токенах (например, Codex в `--mode display`), частичная/отсутствующая цена (`missingPricing` / `unpricedModels`), `estimatedPricing`, `storedCost` и fallback-модели; малые ненулевые суммы не округляются до `$0`. Итоги подписываются **«по загруженному отчёту»** и не претендуют на всю историю, платёж по подписке, остаток лимита или доказанную экономию. Расход не меняет классификацию ошибок, актуальность веток Git и безопасную сводку по умолчанию.

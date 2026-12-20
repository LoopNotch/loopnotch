/* SPDX-License-Identifier: MPL-2.0 */
import { fnv1aHash, isRecord } from '../core/normalize';
import {
  LIMITS,
  type AgentName,
  type BatchInputFile,
  type ExternalRunCandidate,
  type FileDiagnostic,
  type FileDiagnosticStatus,
  type ParseBatchResult,
  type ParseFileResult,
  type RunEvent,
  type UnconfirmedCwdMismatchCall,
} from '../core/types';
import { createAntigravityParser } from './antigravity';
import { createClaudeParser } from './claude';
import { createCodexParser } from './codex';
import { isOpenCodeRoot, parseOpenCodeRoot } from './opencode';

export type AdapterLocale = 'ru' | 'en';

function getUnrecognizedFormatLabel(locale: AdapterLocale): string {
  return locale === 'en' ? 'Format not recognized' : 'Формат не распознан';
}

function pluralCallGenRu(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? 'вызова команды' : 'вызовов команд';
}

function buildReasons(params: {
  formats: AgentName[];
  eventCount: number;
  badLines: number;
  skippedCalls: number;
  cwdMismatchCalls: number;
  truncatedOutputs: number;
  unconfirmedExternalCalls: number;
  externalDispatchErrors: number;
  isEmpty: boolean;
  locale: AdapterLocale;
}): string[] {
  const {
    formats,
    eventCount,
    badLines,
    skippedCalls,
    cwdMismatchCalls,
    truncatedOutputs,
    unconfirmedExternalCalls,
    externalDispatchErrors,
    isEmpty,
    locale,
  } = params;
  const reasons: string[] = [];
  const otherSkipped = Math.max(0, skippedCalls - cwdMismatchCalls);
  let emittedEmptyCwdMismatch = false;

  if (isEmpty) {
    reasons.push(locale === 'en' ? 'File is empty.' : 'Файл пуст.');
    return reasons;
  }

  if (formats.length === 0) {
    reasons.push(
      locale === 'en'
        ? 'Log format not recognized (Codex, Claude Code, OpenCode, and Antigravity are supported).'
        : 'Формат журнала не распознан (поддерживаются Codex, Claude Code, OpenCode и Antigravity).'
    );
  } else if (eventCount === 0) {
    if (unconfirmedExternalCalls > 0) {
      if (externalDispatchErrors > 0) {
        const otherExternal = unconfirmedExternalCalls - externalDispatchErrors;
        if (otherExternal > 0) {
          reasons.push(
            locale === 'en'
              ? `Format recognized (${formats.join(', ')}): 0 supported shell commands found; detected ${externalDispatchErrors} dispatch error(s) and ${otherExternal} queued/unconfirmed external run request(s) (neither confirms test outcome or working directory).`
              : `Формат распознан (${formats.join(', ')}): поддерживаемых команд оболочки не найдено; ошибок отправки внешних запросов запуска: ${externalDispatchErrors}, в очереди/без подтверждённого результата: ${otherExternal} (ни то ни другое не подтверждает итог теста или рабочий каталог).`
          );
        } else {
          reasons.push(
            locale === 'en'
              ? `Format recognized (${formats.join(', ')}): 0 supported shell commands found; detected ${externalDispatchErrors} dispatch error(s) from external run request(s) (dispatch failure does not confirm test outcome or working directory).`
              : `Формат распознан (${formats.join(', ')}): поддерживаемых команд оболочки не найдено; ошибок отправки внешних запросов запуска: ${externalDispatchErrors} (ошибка отправки не подтверждает итог теста или рабочий каталог).`
          );
        }
      } else {
        reasons.push(
          locale === 'en'
            ? `Format recognized (${formats.join(', ')}): 0 supported shell commands found; detected ${unconfirmedExternalCalls} external run request(s) without confirmed results (queued receipt does not confirm test outcome or working directory).`
            : `Формат распознан (${formats.join(', ')}): поддерживаемых команд оболочки не найдено; внешних запросов запуска без подтверждённого результата: ${unconfirmedExternalCalls} (квитанция о постановке в очередь не доказывает итог теста или рабочий каталог).`
        );
      }
    } else if (cwdMismatchCalls > 0) {
      emittedEmptyCwdMismatch = true;
      reasons.push(
        locale === 'en'
          ? `Format recognized (${formats.join(', ')}): 0 confirmed shell commands paired — ${cwdMismatchCalls} command call(s) had differing working directories between request and result (not counted as confirmed runs).`
          : `Формат распознан (${formats.join(', ')}): не удалось сопоставить ни одного вызова команды оболочки — у ${cwdMismatchCalls} ${pluralCallGenRu(cwdMismatchCalls)} различается рабочая папка между запросом и результатом (не засчитаны в подтверждённые запуски).`
      );
    } else {
      reasons.push(
        locale === 'en'
          ? `Format recognized (${formats.join(', ')}): 0 supported shell commands and 0 external run requests found in the parsed records.`
          : `Формат распознан (${formats.join(', ')}): в разобранных записях найдено 0 поддерживаемых команд оболочки и 0 внешних запросов запуска.`
      );
    }
  } else if (unconfirmedExternalCalls > 0) {
    if (externalDispatchErrors > 0) {
      const otherExternal = unconfirmedExternalCalls - externalDispatchErrors;
      if (otherExternal > 0) {
        reasons.push(
          locale === 'en'
            ? `External run requests: ${externalDispatchErrors} dispatch error(s) and ${otherExternal} queued/unconfirmed request(s) (neither confirms completion, pass/fail, or working directory).`
            : `Внешние запросы запуска: ошибок отправки — ${externalDispatchErrors}, в очереди/без подтверждённого результата — ${otherExternal} (ни то ни другое не подтверждает завершение, PASS/FAIL или рабочий каталог).`
        );
      } else {
        reasons.push(
          locale === 'en'
            ? `External run requests: ${externalDispatchErrors} dispatch error(s) (dispatch failure does not confirm completion, pass/fail, or working directory).`
            : `Внешние запросы запуска: ошибок отправки — ${externalDispatchErrors} (ошибка отправки не подтверждает завершение, PASS/FAIL или рабочий каталог).`
        );
      }
    } else {
      reasons.push(
        locale === 'en'
          ? `External run requests without confirmed results: ${unconfirmedExternalCalls} (receipt or is_error:false confirms dispatch only, not completion, pass/fail, or working directory).`
          : `Внешних запросов запуска без подтверждённого результата: ${unconfirmedExternalCalls} (квитанция или is_error:false подтверждает только постановку задачи, а не завершение, PASS/FAIL или рабочий каталог).`
      );
    }
  }

  if (badLines > 0) {
    reasons.push(
      locale === 'en'
        ? `Malformed or unparsed JSON lines: ${badLines}.`
        : `Повреждённых или неразобранных строк JSON: ${badLines}.`
    );
  }

  if (emittedEmptyCwdMismatch) {
    if (otherSkipped > 0) {
      reasons.push(
        locale === 'en'
          ? `Other skipped or incomplete command calls: ${otherSkipped}.`
          : `Других пропущенных или незавершённых вызовов команд: ${otherSkipped}.`
      );
    }
  } else if (skippedCalls > 0) {
    if (cwdMismatchCalls > 0 && otherSkipped === 0) {
      reasons.push(
        locale === 'en'
          ? `Command calls unpaired due to differing working directory between request and result: ${cwdMismatchCalls} (not counted as confirmed runs).`
          : `Вызовов команд без сопоставления из-за разной рабочей папки у запроса и результата: ${cwdMismatchCalls} (не засчитаны в подтверждённые запуски).`
      );
    } else if (cwdMismatchCalls > 0 && otherSkipped > 0) {
      reasons.push(
        locale === 'en'
          ? `Skipped or incomplete command calls: ${skippedCalls}, including ${cwdMismatchCalls} unpaired due to differing working directory between request and result (not counted as confirmed runs).`
          : `Пропущенных или незавершённых вызовов команд: ${skippedCalls}, из них не сопоставлено из-за разной рабочей папки у запроса и результата: ${cwdMismatchCalls} (не засчитаны в подтверждённые запуски).`
      );
    } else {
      reasons.push(
        locale === 'en'
          ? `Skipped or incomplete command calls: ${skippedCalls}.`
          : `Пропущенных или незавершённых вызовов команд: ${skippedCalls}.`
      );
    }
  }

  if (truncatedOutputs > 0) {
    if (formats.includes('Antigravity')) {
      reasons.push(
        locale === 'en'
          ? `Truncated command outputs: ${truncatedOutputs} (Antigravity truncated content/error — choose transcript_full.jsonl if available).`
          : `Усечённых выводов команд: ${truncatedOutputs} (в Antigravity поле content/error обрезано — при наличии выберите transcript_full.jsonl).`
      );
    } else {
      reasons.push(
        locale === 'en'
          ? `Truncated command outputs: ${truncatedOutputs}.`
          : `Усечённых выводов команд: ${truncatedOutputs}.`
      );
    }
  }

  return reasons;
}

function classifyStatus(params: {
  formats: AgentName[];
  eventCount: number;
  badLines: number;
  skippedCalls: number;
  truncatedOutputs: number;
  isEmpty: boolean;
}): FileDiagnosticStatus {
  const {
    formats,
    eventCount,
    badLines,
    skippedCalls,
    truncatedOutputs,
    isEmpty,
  } = params;

  if (isEmpty || formats.length === 0) {
    return 'unreadable';
  }
  if (eventCount === 0) {
    return 'no_commands';
  }
  if (badLines > 0 || skippedCalls > 0 || truncatedOutputs > 0) {
    return 'partial';
  }
  return 'ok';
}

/** Parses a single log file's text into normalized RunEvents and structured FileDiagnostic. */
export function parseLogContent(
  raw: string,
  slot: number,
  fileName = '',
  sizeBytes = 0,
  locale: AdapterLocale = 'ru'
): ParseFileResult {
  const fileHash = fnv1aHash(raw);
  const resolvedSize = sizeBytes > 0 ? sizeBytes : raw.length;
  const unrecognizedLabel = getUnrecognizedFormatLabel(locale);

  if (sizeBytes > LIMITS.MAX_FILE_BYTES) {
    const diagnostic: FileDiagnostic = {
      slot,
      fileName,
      sizeBytes: resolvedSize,
      status: 'unreadable',
      formats: [],
      formatLabel: unrecognizedLabel,
      experimental: false,
      eventCount: 0,
      badLines: 0,
      skippedCalls: 0,
      cwdMismatchCalls: 0,
      truncatedOutputs: 0,
      unconfirmedExternalCalls: 0,
      externalDispatchErrors: 0,
      recognizedRecords: 0,
      duplicateFile: false,
      reasons: [
        locale === 'en'
          ? 'File exceeds the 32 MiB limit and was skipped.'
          : 'Файл превышает ограничение 32 МиБ и был пропущен.',
      ],
    };
    return {
      events: [],
      diagnostic,
      fileHash,
      bad: 0,
      skip: 0,
      cwdMismatchCalls: 0,
      cwdMismatchCandidates: [],
      unconfirmedExternalCalls: 0,
      externalCandidates: [],
      format: unrecognizedLabel,
    };
  }

  const cleanRaw = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const trimmedFull = cleanRaw.trim();

  if (!trimmedFull) {
    const diagnostic: FileDiagnostic = {
      slot,
      fileName,
      sizeBytes: resolvedSize,
      status: 'unreadable',
      formats: [],
      formatLabel: unrecognizedLabel,
      experimental: false,
      eventCount: 0,
      badLines: 0,
      skippedCalls: 0,
      cwdMismatchCalls: 0,
      truncatedOutputs: 0,
      unconfirmedExternalCalls: 0,
      externalDispatchErrors: 0,
      recognizedRecords: 0,
      duplicateFile: false,
      reasons: [locale === 'en' ? 'File is empty.' : 'Файл пуст.'],
    };
    return {
      events: [],
      diagnostic,
      fileHash,
      bad: 0,
      skip: 0,
      cwdMismatchCalls: 0,
      cwdMismatchCandidates: [],
      unconfirmedExternalCalls: 0,
      externalCandidates: [],
      format: unrecognizedLabel,
    };
  }

  let openCodeRoot: unknown = null;
  if (trimmedFull.startsWith('{') && trimmedFull.endsWith('}')) {
    try {
      openCodeRoot = JSON.parse(trimmedFull);
    } catch {
      openCodeRoot = null;
    }
  }

  const events: RunEvent[] = [];
  const externalCandidates: ExternalRunCandidate[] = [];
  const cwdMismatchCandidates: UnconfirmedCwdMismatchCall[] = [];
  const formats: AgentName[] = [];
  let badLines = 0;
  let skippedCalls = 0;
  let cwdMismatchCalls = 0;
  let truncatedOutputs = 0;
  let recognizedRecords = 0;
  let experimental = false;

  if (isOpenCodeRoot(openCodeRoot)) {
    const res = parseOpenCodeRoot(openCodeRoot, slot, fileName, fileHash);
    formats.push('OpenCode');
    events.push(...res.events);
    skippedCalls = res.skippedCalls;
    truncatedOutputs = res.truncatedOutputs;
    recognizedRecords = res.recognizedRecords ?? 0;
    if (res.externalCandidates) {
      externalCandidates.push(...res.externalCandidates);
    }
  } else {
    const codex = createCodexParser(slot, fileName, fileHash);
    const claude = createClaudeParser(slot, fileName, fileHash);
    const antigravity = createAntigravityParser(slot, fileName, fileHash);

    const lines = cleanRaw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = (lines[i] ?? '').trim();
      if (!line) {
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        badLines++;
        continue;
      }

      if (!isRecord(parsed)) {
        badLines++;
        continue;
      }

      const lineNumber = i + 1;
      codex.feed(parsed, lineNumber);
      claude.feed(parsed, lineNumber);
      antigravity.feed(parsed, lineNumber);
    }

    const results: Array<{ agent: AgentName; res: ReturnType<typeof codex.finish> }> = [
      { agent: 'Codex', res: codex.finish() },
      { agent: 'Claude Code', res: claude.finish() },
      { agent: 'Antigravity', res: antigravity.finish() },
    ];

    for (const { agent, res } of results) {
      if (res.detected) {
        formats.push(agent);
      }
      if (res.experimental) {
        experimental = true;
      }
      events.push(...res.events);
      skippedCalls += res.skippedCalls;
      cwdMismatchCalls += res.cwdMismatchCalls ?? 0;
      truncatedOutputs += res.truncatedOutputs;
      recognizedRecords += res.recognizedRecords ?? 0;
      if (res.externalCandidates) {
        externalCandidates.push(...res.externalCandidates);
      }
      if (res.cwdMismatchCandidates) {
        cwdMismatchCandidates.push(...res.cwdMismatchCandidates);
      }
    }
  }

  const unconfirmedExternalCalls = externalCandidates.length;
  const externalDispatchErrors = externalCandidates.filter(
    (c) => c.outcome === 'dispatch_error'
  ).length;
  const formatLabel =
    formats.length > 0 ? formats.join(', ') : unrecognizedLabel;
  const status = classifyStatus({
    formats,
    eventCount: events.length,
    badLines,
    skippedCalls,
    truncatedOutputs,
    isEmpty: false,
  });
  const reasons = buildReasons({
    formats,
    eventCount: events.length,
    badLines,
    skippedCalls,
    cwdMismatchCalls,
    truncatedOutputs,
    unconfirmedExternalCalls,
    externalDispatchErrors,
    isEmpty: false,
    locale,
  });

  const diagnostic: FileDiagnostic = {
    slot,
    fileName,
    sizeBytes: resolvedSize,
    status,
    formats,
    formatLabel,
    experimental,
    eventCount: events.length,
    badLines,
    skippedCalls,
    cwdMismatchCalls,
    truncatedOutputs,
    unconfirmedExternalCalls,
    externalDispatchErrors,
    recognizedRecords,
    duplicateFile: false,
    reasons,
  };

  return {
    events,
    diagnostic,
    fileHash,
    bad: badLines,
    skip: skippedCalls,
    cwdMismatchCalls,
    cwdMismatchCandidates,
    unconfirmedExternalCalls,
    externalCandidates,
    format: formatLabel,
  };
}

/** Parses a batch of log files, enforcing size/count limits and flagging duplicate files. */
export function parseBatch(
  files: BatchInputFile[],
  locale: AdapterLocale = 'ru'
): ParseBatchResult {
  if (files.length > LIMITS.MAX_FILES) {
    return {
      events: [],
      diagnostics: [],
      externalCandidates: [],
      cwdMismatchCandidates: [],
      rejectedReason:
        locale === 'en'
          ? `File limit exceeded: selected ${files.length}, maximum ${LIMITS.MAX_FILES} per import.`
          : `Превышен лимит файлов: выбрано ${files.length}, максимум ${LIMITS.MAX_FILES} за один импорт.`,
    };
  }

  const totalBytes = files.reduce(
    (sum, file) => sum + (Number.isFinite(file.size) && file.size >= 0 ? file.size : 0),
    0
  );
  if (totalBytes > LIMITS.MAX_TOTAL_BYTES) {
    return {
      events: [],
      diagnostics: [],
      externalCandidates: [],
      cwdMismatchCandidates: [],
      rejectedReason:
        locale === 'en'
          ? 'Total batch size limit exceeded: maximum 96 MiB per import.'
          : 'Превышен общий объём набора: максимум 96 МиБ за один импорт.',
    };
  }

  const allEvents: RunEvent[] = [];
  const allExternalCandidates: ExternalRunCandidate[] = [];
  const allCwdMismatchCandidates: UnconfirmedCwdMismatchCall[] = [];
  const diagnostics: FileDiagnostic[] = [];
  const seenHashes = new Set<string>();

  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const result = parseLogContent(file.text, i + 1, file.name, file.size, locale);

    if (file.size <= LIMITS.MAX_FILE_BYTES && result.diagnostic.status !== 'unreadable') {
      if (seenHashes.has(result.fileHash)) {
        result.diagnostic.duplicateFile = true;
        result.diagnostic.reasons.push(
          locale === 'en'
            ? 'Duplicate of an already added file (content hash matched).'
            : 'Дубликат уже добавленного файла (совпал хеш содержимого).'
        );
      } else {
        seenHashes.add(result.fileHash);
      }
    }

    allEvents.push(...result.events);
    allExternalCandidates.push(...result.externalCandidates);
    if (result.cwdMismatchCandidates) {
      allCwdMismatchCandidates.push(...result.cwdMismatchCandidates);
    }
    diagnostics.push(result.diagnostic);
  }

  return {
    events: allEvents,
    diagnostics,
    externalCandidates: allExternalCandidates,
    cwdMismatchCandidates: allCwdMismatchCandidates,
    rejectedReason: null,
  };
}

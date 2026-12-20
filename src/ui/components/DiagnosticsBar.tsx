/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  LIMITS,
  type AnalysisReport,
  type FileDiagnostic,
  type FileDiagnosticStatus,
} from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import { formatBytes } from '../utils';
import { DiagnosticStatusIcon, WarningIcon } from './Icons';

interface DiagnosticsBarProps {
  diagnostics: readonly FileDiagnostic[];
  rejectedReason: string | null;
  report: AnalysisReport;
  hasGroups: boolean;
  uniqueExternalCount?: number;
  uniqueCwdMismatchCount?: number;
  resetNonce: number;
  forceOpenNonce?: number;
  locale: Locale;
  dict: Dictionary;
}

const STATUS_ORDER: readonly FileDiagnosticStatus[] = [
  'ok',
  'partial',
  'no_commands',
  'unreadable',
] as const;

function getDiagnosticTone(status: FileDiagnosticStatus): string {
  switch (status) {
    case 'ok':
      return 'tone-success';
    case 'partial':
      return 'tone-warning';
    case 'unreadable':
      return 'tone-error';
    case 'no_commands':
      return 'tone-neutral';
  }
}

function pluralCallGenRu(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? 'вызова команды' : 'вызовов команд';
}

export function localizeDiagnosticReasons(
  d: FileDiagnostic,
  locale: Locale
): string[] {
  const reasons: string[] = [];
  const extUnconf = d.unconfirmedExternalCalls ?? 0;
  const extDispatchErr = d.externalDispatchErrors ?? 0;
  const otherExternal = Math.max(0, extUnconf - extDispatchErr);
  const cwdMismatch = d.cwdMismatchCalls ?? 0;
  const otherSkipped = Math.max(0, d.skippedCalls - cwdMismatch);
  let emittedEmptyCwdMismatch = false;
  const isTooLarge = d.sizeBytes > LIMITS.MAX_FILE_BYTES;
  const isEmpty =
    d.sizeBytes === 0 ||
    (d.status === 'unreadable' &&
      d.formats.length === 0 &&
      d.badLines === 0 &&
      d.reasons.some((r) => /empty|пуст/i.test(r)));

  if (isTooLarge) {
    reasons.push(
      locale === 'en'
        ? 'File exceeds the 32 MiB limit and was skipped.'
        : 'Файл превышает ограничение 32 МиБ и был пропущен.'
    );
    return reasons;
  }

  if (isEmpty) {
    reasons.push(locale === 'en' ? 'File is empty.' : 'Файл пуст.');
    return reasons;
  }

  if (d.formats.length === 0) {
    reasons.push(
      locale === 'en'
        ? 'Log format not recognized (Codex, Claude Code, OpenCode, and Antigravity are supported).'
        : 'Формат журнала не распознан (поддерживаются Codex, Claude Code, OpenCode и Antigravity).'
    );
  } else if (d.eventCount === 0) {
    if (otherExternal > 0 && extDispatchErr > 0) {
      reasons.push(
        locale === 'en'
          ? `Format recognized (${d.formats.join(', ')}): 0 supported shell commands found; ${extDispatchErr} external dispatch error(s) (not dispatched) and ${otherExternal} queued/unconfirmed external request(s) (queued receipt does not prove test outcome or working directory).`
          : `Формат распознан (${d.formats.join(', ')}): поддерживаемых команд оболочки не найдено; ошибок отправки внешних запросов: ${extDispatchErr} (не отправлены), внешних запросов без подтверждённого результата: ${otherExternal} (квитанция очереди не доказывает итог теста или рабочий каталог).`
      );
    } else if (extDispatchErr > 0) {
      reasons.push(
        locale === 'en'
          ? `Format recognized (${d.formats.join(', ')}): 0 supported shell commands found; ${extDispatchErr} external dispatch error(s) (not dispatched to runner).`
          : `Формат распознан (${d.formats.join(', ')}): поддерживаемых команд оболочки не найдено; ошибок отправки внешних запросов: ${extDispatchErr} (не отправлены во внешний инструмент).`
      );
    } else if (otherExternal > 0) {
      reasons.push(
        locale === 'en'
          ? `Format recognized (${d.formats.join(', ')}): 0 supported shell commands found; detected ${otherExternal} external run request(s) without confirmed results (queued receipt does not confirm test outcome or working directory).`
          : `Формат распознан (${d.formats.join(', ')}): поддерживаемых команд оболочки не найдено; внешних запросов запуска без подтверждённого результата: ${otherExternal} (квитанция о постановке в очередь не доказывает итог теста или рабочий каталог).`
      );
    } else if (cwdMismatch > 0) {
      emittedEmptyCwdMismatch = true;
      reasons.push(
        locale === 'en'
          ? `Format recognized (${d.formats.join(', ')}): 0 confirmed shell commands paired — ${cwdMismatch} command call(s) had differing working directories between request and result (not counted as confirmed runs).`
          : `Формат распознан (${d.formats.join(', ')}): не удалось сопоставить ни одного вызова команды оболочки — у ${cwdMismatch} ${pluralCallGenRu(cwdMismatch)} различается рабочая папка между запросом и результатом (не засчитаны в подтверждённые запуски).`
      );
    } else {
      reasons.push(
        locale === 'en'
          ? `Format recognized (${d.formats.join(', ')}): 0 supported shell commands and 0 external run requests found in the parsed records.`
          : `Формат распознан (${d.formats.join(', ')}): в разобранных записях найдено 0 поддерживаемых команд оболочки и 0 внешних запросов запуска.`
      );
    }
  } else {
    if (extDispatchErr > 0) {
      reasons.push(
        locale === 'en'
          ? `External dispatch error(s): ${extDispatchErr} (rejected before dispatch to runner).`
          : `Ошибок отправки внешних запросов: ${extDispatchErr} (отклонены до отправки во внешний инструмент).`
      );
    }
    if (otherExternal > 0) {
      reasons.push(
        locale === 'en'
          ? `External run requests without confirmed results: ${otherExternal} (receipt or is_error:false confirms dispatch only, not completion, pass/fail, or working directory).`
          : `Внешних запросов запуска без подтверждённого результата: ${otherExternal} (квитанция или is_error:false подтверждает только постановку задачи, а не завершение, PASS/FAIL или рабочий каталог).`
      );
    }
  }

  if (d.badLines > 0) {
    reasons.push(
      locale === 'en'
        ? `Malformed or unparsed JSON lines: ${d.badLines}.`
        : `Повреждённых или неразобранных строк JSON: ${d.badLines}.`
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
  } else if (d.skippedCalls > 0) {
    if (cwdMismatch > 0 && otherSkipped === 0) {
      reasons.push(
        locale === 'en'
          ? `Command calls unpaired due to differing working directory between request and result: ${cwdMismatch} (not counted as confirmed runs).`
          : `Вызовов команд без сопоставления из-за разной рабочей папки у запроса и результата: ${cwdMismatch} (не засчитаны в подтверждённые запуски).`
      );
    } else if (cwdMismatch > 0 && otherSkipped > 0) {
      reasons.push(
        locale === 'en'
          ? `Skipped or incomplete command calls: ${d.skippedCalls}, including ${cwdMismatch} unpaired due to differing working directory between request and result (not counted as confirmed runs).`
          : `Пропущенных или незавершённых вызовов команд: ${d.skippedCalls}, из них не сопоставлено из-за разной рабочей папки у запроса и результата: ${cwdMismatch} (не засчитаны в подтверждённые запуски).`
      );
    } else {
      reasons.push(
        locale === 'en'
          ? `Skipped or incomplete command calls: ${d.skippedCalls}.`
          : `Пропущенных или незавершённых вызовов команд: ${d.skippedCalls}.`
      );
    }
  }

  if (d.truncatedOutputs > 0) {
    if (d.formats.includes('Antigravity')) {
      reasons.push(
        locale === 'en'
          ? `Truncated command outputs: ${d.truncatedOutputs} (Antigravity truncated content/error — choose transcript_full.jsonl if available).`
          : `Усечённых выводов команд: ${d.truncatedOutputs} (в Antigravity поле content/error обрезано — при наличии выберите transcript_full.jsonl).`
      );
    } else {
      reasons.push(
        locale === 'en'
          ? `Truncated command outputs: ${d.truncatedOutputs}.`
          : `Усечённых выводов команд: ${d.truncatedOutputs}.`
      );
    }
  }

  if (d.duplicateFile) {
    reasons.push(
      locale === 'en'
        ? 'Duplicate of an already added file (content hash matched).'
        : 'Дубликат уже добавленного файла (совпал хеш содержимого).'
    );
  }

  return reasons.length > 0 ? reasons : d.reasons;
}

export function DiagnosticsBar({
  diagnostics,
  rejectedReason,
  report,
  hasGroups,
  uniqueExternalCount,
  uniqueCwdMismatchCount,
  resetNonce,
  forceOpenNonce = 0,
  locale,
  dict,
}: DiagnosticsBarProps) {
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const counts: Record<FileDiagnosticStatus, number> = {
    ok: 0,
    partial: 0,
    no_commands: 0,
    unreadable: 0,
  };
  let totalExternalUnconfirmed = 0;
  let totalExternalDispatchErrors = 0;
  let totalCwdMismatch = 0;

  for (const d of diagnostics) {
    counts[d.status]++;
    totalExternalUnconfirmed += d.unconfirmedExternalCalls ?? 0;
    totalExternalDispatchErrors += d.externalDispatchErrors ?? 0;
    totalCwdMismatch += d.cwdMismatchCalls ?? 0;
  }

  const effectiveUniqueExternal =
    typeof uniqueExternalCount === 'number'
      ? uniqueExternalCount
      : totalExternalUnconfirmed;
  const effectiveUniqueCwdMismatch =
    typeof uniqueCwdMismatchCount === 'number'
      ? uniqueCwdMismatchCount
      : totalCwdMismatch;

  const hasIssues =
    counts.partial > 0 ||
    counts.no_commands > 0 ||
    counts.unreadable > 0 ||
    (diagnostics.length > 0 && !hasGroups);

  const [isOpen, setIsOpen] = useState(hasIssues);

  useEffect(() => {
    setIsOpen(hasIssues);
  }, [resetNonce, diagnostics.length, hasIssues]);

  useEffect(() => {
    if (forceOpenNonce > 0) {
      setIsOpen(true);
      requestAnimationFrame(() => {
        detailsRef.current?.scrollIntoView({ block: 'nearest' });
        detailsRef.current?.querySelector('summary')?.focus();
      });
    }
  }, [forceOpenNonce]);

  if (!rejectedReason && !diagnostics.length) return null;
  return (
    <footer className="diagnostics-footer">
      {rejectedReason && (
        <div className="inline-alert tone-error" role="alert">
          <WarningIcon size={16} />
          <span>{rejectedReason}</span>
        </div>
      )}

      {diagnostics.length > 0 && (
        <details
          ref={detailsRef}
          key={`diag-${resetNonce}-${diagnostics.length}`}
          className="diagnostics-details"
          open={isOpen}
          onToggle={(e) => setIsOpen(e.currentTarget.open)}
        >
          <summary className="diagnostics-summary">
            <span className="diagnostics-title">
              {dict.diagnostics.title} ({diagnostics.length})
            </span>
            <span className="diagnostics-pills">
              {STATUS_ORDER.map((status) => {
                const count = counts[status];
                if (count === 0) return null;
                return (
                  <span
                    key={status}
                    className={`status-badge is-compact ${getDiagnosticTone(status)}`}
                  >
                    <DiagnosticStatusIcon status={status} size={12} />
                    <span>
                      {dict.diagnosticStatuses[status]}: {count}
                    </span>
                  </span>
                );
              })}
              {totalExternalUnconfirmed > 0 && (
                <span className="status-badge is-compact tone-warning">
                  <WarningIcon size={12} />
                  <span>
                    {dict.diagnostics.externalUnconfirmedPill}:{' '}
                    {effectiveUniqueExternal}
                    {totalExternalUnconfirmed > effectiveUniqueExternal
                      ? ` (${dict.diagnostics.rawInFilesPrefix} ${totalExternalUnconfirmed})`
                      : ''}
                  </span>
                </span>
              )}
              {totalCwdMismatch > 0 && (
                <span className="status-badge is-compact tone-warning">
                  <WarningIcon size={12} />
                  <span>
                    {dict.diagnostics.cwdMismatchPill}:{' '}
                    {effectiveUniqueCwdMismatch}
                    {totalCwdMismatch > effectiveUniqueCwdMismatch
                      ? ` (${dict.diagnostics.rawInFilesPrefix} ${totalCwdMismatch})`
                      : ''}
                  </span>
                </span>
              )}
              {totalExternalDispatchErrors > 0 && (
                <span className="status-badge is-compact tone-warning">
                  <WarningIcon size={12} />
                  <span>
                    {dict.diagnostics.externalDispatchErrorPill}:{' '}
                    {totalExternalDispatchErrors}
                  </span>
                </span>
              )}
            </span>
          </summary>

          <p className="diagnostic-info">
            {report.joinMode
              ? dict.diagnostics.singleProject
              : `${dict.diagnostics.projectsPrefix} ${report.projects.length}`}{' '}
            · {dict.diagnostics.duplicatesPrefix} {report.duplicateCount}
          </p>
          <ul className="diagnostics-list">
            {diagnostics.map((d) => (
              <li key={`${d.slot}-${d.fileName}`} className="diagnostic-row">
                <div className="diagnostic-row-head">
                  <span
                    className={`status-badge is-compact ${getDiagnosticTone(d.status)}`}
                  >
                    <DiagnosticStatusIcon status={d.status} size={12} />
                    <span>{dict.diagnosticStatuses[d.status]}</span>
                  </span>

                  <strong className="diagnostic-filename">
                    {dict.diagnostics.filePrefix} {d.slot} · {d.fileName}
                  </strong>

                  <span className="muted-text small-note">
                    {formatBytes(d.sizeBytes, dict)}
                  </span>

                  <span className="format-badge">
                    {d.formats.length > 0
                      ? d.formatLabel || d.formats.join(', ')
                      : dict.diagnostics.unknownFormat}
                  </span>

                  {d.experimental && (
                    <span className="experimental-tag">
                      {dict.diagnostics.experimentalTag}
                    </span>
                  )}

                  {d.duplicateFile && (
                    <span className="signal-chip is-warning">
                      {dict.diagnostics.duplicateFileTag}
                    </span>
                  )}
                </div>

                <div className="diagnostic-row-stats">
                  <span>
                    {dict.diagnostics.commandsLabel} {d.eventCount}
                  </span>
                  <span>·</span>
                  <span>
                    {dict.diagnostics.badLinesLabel} {d.badLines}
                  </span>
                  <span>·</span>
                  <span>
                    {dict.diagnostics.skippedCallsLabel} {d.skippedCalls}
                    {(d.cwdMismatchCalls ?? 0) > 0
                      ? ` (${dict.diagnostics.cwdMismatchInSkippedLabel} ${d.cwdMismatchCalls})`
                      : ''}
                  </span>
                  {d.truncatedOutputs > 0 && (
                    <>
                      <span>·</span>
                      <span>
                        {dict.diagnostics.truncatedOutputsLabel}{' '}
                        {d.truncatedOutputs}
                      </span>
                    </>
                  )}
                  {(d.unconfirmedExternalCalls ?? 0) > 0 && (
                    <>
                      <span>·</span>
                      <span className="warn-inline">
                        {dict.diagnostics.externalUnconfirmedLabel}{' '}
                        {d.unconfirmedExternalCalls}
                      </span>
                    </>
                  )}
                  {(d.externalDispatchErrors ?? 0) > 0 && (
                    <>
                      <span>·</span>
                      <span className="warn-inline">
                        {dict.diagnostics.externalDispatchErrorLabel}{' '}
                        {d.externalDispatchErrors}
                      </span>
                    </>
                  )}
                </div>

                {(() => {
                  const localizedReasons = localizeDiagnosticReasons(d, locale);
                  return (
                    localizedReasons.length > 0 && (
                      <ul className="diagnostic-reasons">
                        {localizedReasons.map((reason, idx) => (
                          <li key={idx}>{reason}</li>
                        ))}
                      </ul>
                    )
                  );
                })()}
              </li>
            ))}
          </ul>
        </details>
      )}
    </footer>
  );
}

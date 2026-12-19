/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  AnalysisReport,
  FileDiagnostic,
  FileDiagnosticStatus,
} from '../../core/types';
import type { Dictionary } from '../../i18n/index';
import { formatBytes } from '../utils';
import { DiagnosticStatusIcon, WarningIcon } from './Icons';

interface DiagnosticsBarProps {
  diagnostics: readonly FileDiagnostic[];
  rejectedReason: string | null;
  report: AnalysisReport;
  hasGroups: boolean;
  resetNonce: number;
  forceOpenNonce?: number;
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

export function DiagnosticsBar({
  diagnostics,
  rejectedReason,
  report,
  hasGroups,
  resetNonce,
  forceOpenNonce = 0,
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

  for (const d of diagnostics) {
    counts[d.status]++;
    totalExternalUnconfirmed += d.unconfirmedExternalCalls ?? 0;
  }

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
                    {dict.diagnostics.externalUnconfirmedPill}: {totalExternalUnconfirmed}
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
                    {d.formatLabel || dict.diagnostics.unknownFormat}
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
                </div>

                {d.reasons.length > 0 && (
                  <ul className="diagnostic-reasons">
                    {d.reasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </footer>
  );
}

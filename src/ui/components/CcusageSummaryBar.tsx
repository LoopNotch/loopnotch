/* SPDX-License-Identifier: MPL-2.0 */
import {
  formatTokenCount,
  type CcusageMatchSummary,
  type CcusageParsedReport,
  type CcusageUnmatchedReason,
} from '../../ccusage/index';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  CCUSAGE_COMMAND_STANDARD,
  formatActivityRange,
  formatBytes,
  formatCcusageErrorDetail,
  formatCcusageUsdSummary,
  type CcusageImportError,
  type DemoMode,
} from '../utils';
import { CloseIcon, UploadIcon, WarningIcon } from './Icons';
import { Mark } from './Marks';

const UNMATCHED_REASON_ORDER: readonly CcusageUnmatchedReason[] = [
  'not_in_report',
  'unsupported_agent',
  'fallback_file_hash',
  'missing_explicit_id',
  'invalid_session_id',
  'conflicting_log_files',
  'duplicate_export_row',
] as const;

interface CcusageSummaryBarProps {
  demoMode: DemoMode;
  demoCcusageEnabled: boolean;
  onToggleDemoCcusage: () => void;
  activeReport: CcusageParsedReport | null;
  summary: CcusageMatchSummary | null;
  hasLogGroups: boolean;
  error: CcusageImportError | null;
  pendingChoices: readonly CcusageParsedReport[];
  locale: Locale;
  dict: Dictionary;
  onPickCcusageFile: () => void;
  onRemoveCcusage: () => void;
  onOpenLogImport: () => void;
  onDismissError: () => void;
  onSelectPendingChoice: (report: CcusageParsedReport) => void;
  onCancelPendingChoices: () => void;
}

export function CcusageSummaryBar({
  demoMode,
  demoCcusageEnabled,
  onToggleDemoCcusage,
  activeReport,
  summary,
  hasLogGroups,
  error,
  pendingChoices,
  locale,
  dict,
  onPickCcusageFile,
  onRemoveCcusage,
  onOpenLogImport,
  onDismissError,
  onSelectPendingChoice,
  onCancelPendingChoices,
}: CcusageSummaryBarProps) {
  const showTutorialBanner = demoMode === 'priority_tutorial';
  const showOnlyReport =
    demoMode === 'none' &&
    activeReport !== null &&
    activeReport.ok &&
    !hasLogGroups;
  const showSummary = summary !== null && hasLogGroups;
  const showPicker = pendingChoices.length > 0;
  const showError = error !== null;

  if (
    !showTutorialBanner &&
    !showOnlyReport &&
    !showSummary &&
    !showPicker &&
    !showError
  ) {
    return null;
  }

  const usdDisplay = summary ? formatCcusageUsdSummary(summary, dict) : null;
  const activityRange = summary
    ? formatActivityRange(summary.earliestActivity, summary.latestActivity, locale)
    : activeReport
      ? formatActivityRange(
          activeReport.earliestActivity,
          activeReport.latestActivity,
          locale
        )
      : null;

  const otherSourceEntries = summary
    ? Object.entries(summary.ignoredOtherSourceCounts).sort((a, b) =>
        a[0].localeCompare(b[0])
      )
    : [];

  const activeUnmatchedReasons = summary
    ? UNMATCHED_REASON_ORDER.filter((r) => summary.unmatchedReasonCounts[r] > 0)
    : [];

  const showDetailsDisclosure =
    summary !== null &&
    (summary.unmatchedSessionCount > 0 ||
      summary.ignoredOtherSourceRowCount > 0 ||
      summary.invalidReportRowCount > 0 ||
      summary.duplicateExportKeyCount > 0 ||
      summary.reportUnmatchedSupportedRowCount > 0 ||
      activityRange !== null ||
      summary.reportFileName.length > 0);

  return (
    <div className="cc-stack">
      {showError && error && (
        <div className="inline-alert tone-error cc-alert" role="alert">
          <WarningIcon size={16} />
          <div className="alert-body">
            <strong>
              {dict.ccusage.errorTitle}: {error.fileName}
            </strong>
            <p>{formatCcusageErrorDetail(error, dict)}</p>
            {error.errorCode === 'unsupported_shape' && (
              <p className="small-note">
                {dict.ccusage.commandHintPrefix}{' '}
                <code className="is-mono">{CCUSAGE_COMMAND_STANDARD}</code>
              </p>
            )}
            <p className="small-note">
              {error.keptPreviousName
                ? `${dict.ccusage.previousKeptPrefix} ${error.keptPreviousName}`
                : dict.ccusage.noPreviousActive}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-sm"
            onClick={onDismissError}
            aria-label={dict.ccusage.dismissNotice}
            title={dict.ccusage.dismissNotice}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {showPicker && (
        <section
          className="cc-picker-card"
          aria-label={dict.ccusage.pickerTitle}
        >
          <div className="cc-picker-head">
            <div>
              <h2>{dict.ccusage.pickerTitle}</h2>
              <p className="small-note">{dict.ccusage.pickerNote}</p>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onCancelPendingChoices}
            >
              {dict.ccusage.pickerCancel}
            </button>
          </div>
          <ul className="cc-picker-list">
            {pendingChoices.map((candidate, idx) => (
              <li
                key={`${candidate.fileName}-${idx}`}
                className={`cc-picker-row${candidate.ok ? '' : ' is-invalid'}`}
              >
                <div className="cc-picker-info">
                  <strong className="is-mono">{candidate.fileName}</strong>
                  <span className="small-note">
                    {formatBytes(candidate.sizeBytes, dict)}
                    {candidate.ok
                      ? ` · ${candidate.uniqueSupportedRows.length} ${dict.ccusage.pickerValidRowsSuffix}`
                      : ` · ${
                          candidate.errorCode
                            ? formatCcusageErrorDetail(
                                {
                                  fileName: candidate.fileName,
                                  errorCode: candidate.errorCode,
                                  detectedShape: candidate.detectedShape,
                                  keptPreviousName: null,
                                },
                                dict
                              )
                            : dict.ccusage.errorCodes.unsupported_shape
                        }`}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-accent-outline"
                  disabled={!candidate.ok}
                  onClick={() => onSelectPendingChoice(candidate)}
                >
                  {dict.ccusage.pickerUse}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {showTutorialBanner && (
        <section
          className="cc-tutorial-bar"
          aria-label={dict.ccusage.fictionalBadge}
        >
          <div className="cc-tutorial-copy">
            <span className="status-badge is-compact tone-neutral">
              {dict.ccusage.fictionalBadge}
            </span>
            <p>
              {demoCcusageEnabled
                ? dict.ccusage.tutorialBannerOn
                : dict.ccusage.tutorialBannerOff}
            </p>
          </div>
          <button
            type="button"
            className={`btn btn-sm ${demoCcusageEnabled ? 'btn-ghost' : 'btn-accent-outline'}`}
            onClick={onToggleDemoCcusage}
          >
            {demoCcusageEnabled
              ? dict.ccusage.disableFictionalAction
              : dict.ccusage.enableFictionalAction}
          </button>
        </section>
      )}

      {showOnlyReport && activeReport && (
        <section
          className="cc-only-card"
          aria-label={dict.ccusage.onlyReportTitle}
        >
          <div className="cc-only-head">
            <div>
              <h2>{dict.ccusage.onlyReportTitle}</h2>
              <p className="muted-text">{dict.ccusage.onlyReportBody}</p>
            </div>
          </div>

          <div className="cc-only-meta">
            <span>
              {dict.ccusage.reportFileLabel}:{' '}
              <code className="is-mono">{activeReport.fileName}</code>
            </span>
            <span>
              {dict.ccusage.onlyReportSupportedRows}:{' '}
              <strong>{activeReport.uniqueSupportedRows.length}</strong>
            </span>
            {activeReport.ignoredOtherSourceRows.length > 0 && (
              <span>
                {dict.ccusage.onlyReportOtherRows}:{' '}
                <strong>{activeReport.ignoredOtherSourceRows.length}</strong>
              </span>
            )}
            {activeReport.invalidRows.length > 0 && (
              <span>
                {dict.ccusage.onlyReportInvalidRows}:{' '}
                <strong>{activeReport.invalidRows.length}</strong>
              </span>
            )}
            {activityRange && (
              <span>
                {dict.ccusage.activityRangeLabel}: {activityRange}
              </span>
            )}
          </div>

          <div className="cc-only-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onOpenLogImport}
            >
              <UploadIcon size={15} />
              <span>{dict.actions.selectLogs}</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onPickCcusageFile}
            >
              {dict.ccusage.replaceReportAction}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onRemoveCcusage}
            >
              {dict.ccusage.removeReportAction}
            </button>
          </div>
        </section>
      )}

      {showSummary && summary && usdDisplay && (
        <section
          className="cc-summary-strip"
          aria-label={dict.ccusage.stripTitle}
        >
          <div className="cc-strip-head">
            <div className="cc-strip-title">
              <h2>{dict.ccusage.stripTitle}</h2>
              <span className="status-badge is-compact tone-neutral">
                {dict.ccusage.perLoadedReport}
              </span>
              {summary.isFictionalDemo && (
                <span className="status-badge is-compact tone-warning">
                  {dict.ccusage.fictionalBadge}
                </span>
              )}
            </div>

            {demoMode === 'none' && (
              <div className="cc-strip-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onPickCcusageFile}
                >
                  {dict.ccusage.replaceReportAction}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onRemoveCcusage}
                >
                  {dict.ccusage.removeReportAction}
                </button>
              </div>
            )}
          </div>

          <div className="cc-metrics-row">
            <div className="cc-metric">
              <span className="cc-metric-label">
                {dict.ccusage.matchedSessionsLabel}
              </span>
              <strong className="cc-metric-value is-mono">
                {summary.matchedSessionCount} / {summary.selectedSessionCount}
              </strong>
            </div>

            <div className="cc-metric">
              <span className="cc-metric-label">{dict.ccusage.tokensLabel}</span>
              <strong className="cc-metric-value is-mono">
                {summary.matchedSessionCount > 0
                  ? formatTokenCount(summary.totalTokens, locale)
                  : '—'}
              </strong>
            </div>

            <div className="cc-metric">
              <span className="cc-metric-label">{dict.ccusage.usdLabel}</span>
              <strong
                className={`cc-metric-value is-mono${usdDisplay.tone === 'warning' ? ' is-warn' : ''}`}
              >
                {usdDisplay.tone === 'warning' && <WarningIcon size={14} />}
                <span>{usdDisplay.text}</span>
              </strong>
            </div>
          </div>

          {(usdDisplay.showZeroCaveat ||
            summary.unpricedModels.length > 0 ||
            summary.estimatedSessionCount > 0 ||
            summary.storedCostSessionCount > 0 ||
            summary.fallbackModelSessionCount > 0) && (
            <div className="cc-caveats">
              {usdDisplay.showZeroCaveat && (
                <p className="cc-caveat-item is-warn">
                  <WarningIcon size={14} />
                  <span>{dict.ccusage.caveatZeroWithTokens}</span>
                </p>
              )}
              {summary.unpricedModels.length > 0 && (
                <p className="cc-caveat-item is-warn">
                  <WarningIcon size={14} />
                  <span>
                    {dict.ccusage.unpricedModelsPrefix}:{' '}
                    <code className="is-mono">
                      {summary.unpricedModels.join(', ')}
                    </code>
                  </span>
                </p>
              )}
              {summary.estimatedSessionCount > 0 && (
                <p className="cc-caveat-item">
                  <span>
                    {dict.ccusage.caveatEstimated}
                    {summary.estimatedModels.length > 0 && (
                      <>
                        {' '}
                        ({dict.ccusage.estimatedModelsPrefix}:{' '}
                        <code className="is-mono">
                          {summary.estimatedModels.join(', ')}
                        </code>
                        )
                      </>
                    )}
                  </span>
                </p>
              )}
              {summary.storedCostSessionCount > 0 && (
                <p className="cc-caveat-item">{dict.ccusage.caveatStoredCost}</p>
              )}
              {summary.fallbackModelSessionCount > 0 && (
                <p className="cc-caveat-item">
                  {dict.ccusage.caveatFallbackModel}
                </p>
              )}
            </div>
          )}

          <p className="cc-scope-note">{dict.ccusage.caveatScope}</p>

          {showDetailsDisclosure && (
            <details className="cc-details">
              <summary>
                <span>
                  {dict.ccusage.detailsSummary}
                  {summary.unmatchedSessionCount > 0 &&
                    ` · ${dict.ccusage.unmatchedSectionTitle}: ${summary.unmatchedSessionCount}`}
                  {summary.ignoredOtherSourceRowCount > 0 &&
                    ` · ${dict.ccusage.otherSourcesTitle}: ${summary.ignoredOtherSourceRowCount}`}
                </span>
                <Mark name="next" size={14} />
              </summary>

              <div className="cc-details-body">
                <div className="cc-details-meta">
                  {summary.reportFileName && (
                    <span>
                      {dict.ccusage.reportFileLabel}:{' '}
                      <code className="is-mono">{summary.reportFileName}</code>
                    </span>
                  )}
                  {activityRange && (
                    <span>
                      {dict.ccusage.activityRangeLabel}: {activityRange}
                    </span>
                  )}
                  {summary.reportUnmatchedSupportedRowCount > 0 && (
                    <span>
                      {dict.ccusage.extraReportRowsLabel}:{' '}
                      <strong>{summary.reportUnmatchedSupportedRowCount}</strong>
                    </span>
                  )}
                  {summary.invalidReportRowCount > 0 && (
                    <span>
                      {dict.ccusage.invalidRowsLabel}:{' '}
                      <strong>{summary.invalidReportRowCount}</strong>
                    </span>
                  )}
                  {summary.duplicateExportKeyCount > 0 && (
                    <span>
                      {dict.ccusage.duplicateKeysLabel}:{' '}
                      <strong>{summary.duplicateExportKeyCount}</strong>
                    </span>
                  )}
                </div>

                {activeUnmatchedReasons.length > 0 && (
                  <div className="cc-details-group">
                    <h3>
                      {dict.ccusage.unmatchedSectionTitle} (
                      {summary.unmatchedSessionCount})
                    </h3>
                    <ul className="cc-reasons-list">
                      {activeUnmatchedReasons.map((reason) => (
                        <li key={reason}>
                          <strong>{summary.unmatchedReasonCounts[reason]}</strong>{' '}
                          — {dict.ccusage.unmatchedReasons[reason]}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {summary.ignoredOtherSourceRowCount > 0 && (
                  <div className="cc-details-group">
                    <h3>
                      {dict.ccusage.otherSourcesTitle} (
                      {summary.ignoredOtherSourceRowCount})
                    </h3>
                    <p className="small-note">
                      {otherSourceEntries
                        .map(([agent, count]) => `${agent}: ${count}`)
                        .join(' · ')}
                    </p>
                    <p className="small-note">{dict.ccusage.otherSourcesNote}</p>
                  </div>
                )}
              </div>
            </details>
          )}
        </section>
      )}
    </div>
  );
}

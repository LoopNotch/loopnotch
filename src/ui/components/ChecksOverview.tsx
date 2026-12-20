/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useState } from 'preact/hooks';
import {
  formatTokenCount,
  type CcusageMatchSummary,
} from '../../ccusage/index';
import type { CompoundCheckHint, ProjectSummary } from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  formatCompoundHintStatus,
  formatHintTime,
  formatLogRef,
  getCaseSafeTitle,
  getFreshnessTone,
  getStatusTone,
  isUnconfirmedRecoveryBranch,
  quantity,
} from '../utils';
import { StatusIcon, WarningIcon } from './Icons';
import { AgentGlyph, Mark } from './Marks';

interface ChecksOverviewProps {
  project: ProjectSummary | null;
  ccusageSummary: CcusageMatchSummary | null;
  selectedKey: string | null;
  selectedGroupNumber?: number | null;
  isDemo: boolean;
  customLabels: Record<string, string>;
  resetNonce: number;
  locale: Locale;
  dict: Dictionary;
  onSelectCase: (groupKey: string) => void;
  onSelectCompoundHint?: (hint: CompoundCheckHint) => void;
}

export function ChecksOverview({
  project,
  ccusageSummary,
  selectedKey,
  selectedGroupNumber: _selectedGroupNumber,
  isDemo,
  customLabels,
  resetNonce,
  locale,
  dict,
  onSelectCase,
  onSelectCompoundHint,
}: ChecksOverviewProps) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [compoundExpanded, setCompoundExpanded] = useState(false);

  useEffect(() => {
    setIsCollapsed(false);
  }, [resetNonce]);

  useEffect(() => {
    setCompoundExpanded(false);
  }, [resetNonce, project?.projectId]);

  const compoundHints = project?.compoundCheckHints ?? [];

  if (!project || (project.checks.length === 0 && compoundHints.length === 0)) {
    return null;
  }

  const hasStrictChecks = project.checks.length > 0;
  const hintsOnly = !hasStrictChecks && compoundHints.length > 0;
  const ch = dict.freshness.compoundHints;
  const compoundCountLabel = quantity(
    compoundHints.length,
    locale,
    ch.recordOne,
    ch.recordFew,
    ch.recordMany
  );

  const latestVersion = [
    project.latestGitBranch,
    project.latestGitCommit,
  ]
    .filter(Boolean)
    .join(' · ');
  const hasUnknownBranchCheck = project.checks.some((c) =>
    isUnconfirmedRecoveryBranch(c)
  );
  const showUnknownProjectBranch =
    !latestVersion && (isDemo || hasUnknownBranchCheck);

  const checksCountLabel = quantity(
    project.checks.length,
    locale,
    dict.freshness.checksCountOne,
    dict.freshness.checksCountFew,
    dict.freshness.checksCountMany
  );

  return (
    <section
      className={`checks-overview${isCollapsed ? ' is-collapsed' : ''}${hintsOnly ? ' is-hints-only' : ''}`}
      aria-label={hintsOnly ? ch.title : dict.freshness.sectionTitle}
    >
      {hasStrictChecks && (
        <>
          <div className="checks-overview-head">
        <div className="checks-overview-title-block">
          <h2>{dict.freshness.sectionTitle}</h2>
          <p className="checks-overview-subtitle">{dict.freshness.subtitle}</p>
        </div>
        <div className="checks-overview-actions">
          {((isDemo && latestVersion) || showUnknownProjectBranch) && (
            <div className="checks-latest-state">
              <span>{dict.freshness.latestStateLabel}:</span>
              <code className={latestVersion ? 'is-mono' : ''}>
                {latestVersion || dict.freshness.branchUnknown}
              </code>
            </div>
          )}
          <span className="checks-count-pill">{checksCountLabel}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm checks-toggle-btn"
            aria-expanded={!isCollapsed}
            aria-controls="checks-overview-body"
            aria-label={
              isCollapsed
                ? dict.freshness.expandAria
                : dict.freshness.collapseAria
            }
            onClick={() => setIsCollapsed((v) => !v)}
          >
            <span>
              {isCollapsed
                ? dict.freshness.expandTable
                : dict.freshness.collapseTable}
            </span>
            <span
              className={`checks-toggle-chevron${!isCollapsed ? ' is-expanded' : ''}`}
            >
              <Mark name="next" size={14} />
            </span>
          </button>
        </div>
      </div>

      {!isCollapsed && (
        <div id="checks-overview-body">
          <table className="checks-table">
            <thead>
              <tr className="checks-row checks-head">
                <th scope="col">{dict.freshness.columns.check}</th>
                <th scope="col">{dict.freshness.columns.lastResult}</th>
                <th scope="col">{dict.freshness.columns.freshness}</th>
              </tr>
            </thead>
            <tbody>
              {project.checks.map((check) => {
                const isSelected = check.groupKey === selectedKey;
                const safeName = isDemo
                  ? check.cmd
                  : getCaseSafeTitle(
                      { cmd: check.cmd, number: check.groupNumber },
                      customLabels[check.groupKey] ?? '',
                      false,
                      dict
                    );
                const isAmbiguousOrder = Boolean(check.hasAmbiguousOrder);
                const cwdMismatch = check.unlinkedCwdMismatch ?? null;
                const hasCwdMismatch =
                  !isAmbiguousOrder &&
                  check.lastStatus === 'ok' &&
                  Boolean(cwdMismatch && cwdMismatch.count > 0);
                const statusTone =
                  isAmbiguousOrder || hasCwdMismatch
                    ? 'warning'
                    : getStatusTone(check.lastStatus);
                const hasUnknownBranch = isUnconfirmedRecoveryBranch(check);
                const hasBranchAmbiguity =
                  check.successOnDifferentBranch ||
                  hasUnknownBranch ||
                  isAmbiguousOrder;
                const qualifyFreshness =
                  (hasBranchAmbiguity || hasCwdMismatch) &&
                  (check.freshness === 'matches_known_version' ||
                    check.freshness === 'same_branch_commit_unknown');
                const freshnessTone = qualifyFreshness
                  ? 'neutral'
                  : getFreshnessTone(check.freshness);
                const freshnessText =
                  hasCwdMismatch &&
                  (check.freshness === 'matches_known_version' ||
                    check.freshness === 'same_branch_commit_unknown')
                    ? `${dict.freshness.priorRunFreshnessPrefix} ${dict.freshness.labels[check.freshness]}`
                    : hasBranchAmbiguity && check.freshness === 'matches_known_version'
                      ? `${dict.freshness.latestRunPrefix} ${dict.freshness.labels[check.freshness]}`
                      : hasBranchAmbiguity && check.freshness === 'same_branch_commit_unknown'
                        ? dict.freshness.sameBranchNoCommitAmbiguous
                        : dict.freshness.labels[check.freshness];
                const freshnessDesc =
                  dict.freshness.descriptions[check.freshness];
                const branchInfo = isDemo
                  ? [
                      check.gitBranch ||
                        (check.gitCommit ? dict.freshness.branchUnknown : null),
                      check.gitCommit,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : '';
                const showUnknownBranchChip =
                  !check.gitBranch && (!isDemo || !check.gitCommit);
                const spendLink = ccusageSummary?.byGroupKey[check.groupKey];

                return (
                  <tr
                    key={check.groupKey}
                    className={`checks-row checks-item${isSelected ? ' is-selected' : ''}`}
                    onClick={() => onSelectCase(check.groupKey)}
                  >
                    <td className="checks-cell-name">
                      <button
                        type="button"
                        className="checks-select-btn"
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectCase(check.groupKey);
                        }}
                      >
                        <span
                          className={`checks-title${isDemo ? ' is-mono' : ''}`}
                        >
                          {safeName}
                        </span>
                      </button>
                      <span className="checks-meta">
                        <AgentGlyph agent={check.lastAgent} />
                        <span>{check.lastAgent}</span>
                        {branchInfo && (
                          <code className="checks-branch-chip is-mono">
                            {branchInfo}
                          </code>
                        )}
                        {showUnknownBranchChip && (
                          <span className="checks-branch-chip">
                            {dict.freshness.branchUnknown}
                          </span>
                        )}
                        {spendLink && spendLink.matchedSessionCount > 0 && (
                          <span className="checks-spend-chip is-mono">
                            {formatTokenCount(spendLink.totalTokens, locale)}{' '}
                            {dict.units.tokenShort}
                            {spendLink.hasSharedSession
                              ? ` · ${dict.ccusage.sharedSessionBadge}`
                              : ''}
                          </span>
                        )}
                      </span>
                    </td>

                    <td className="checks-cell-status">
                      <span
                        className={`status-badge is-compact tone-${statusTone}`}
                      >
                        {isAmbiguousOrder ? (
                          <>
                            <WarningIcon size={12} />
                            <span>{dict.classifications.ambiguous_order}</span>
                          </>
                        ) : hasCwdMismatch && cwdMismatch ? (
                          <>
                            <WarningIcon size={12} />
                            <span>
                              {cwdMismatch.chronology === 'after_latest'
                                ? dict.freshness.priorRunPassBadge
                                : dict.freshness.confirmedRunPassBadge}
                            </span>
                          </>
                        ) : (
                          <>
                            <StatusIcon status={check.lastStatus} size={12} />
                            <span>{dict.statuses[check.lastStatus]}</span>
                          </>
                        )}
                      </span>
                      {hasCwdMismatch && cwdMismatch && (
                        <span className="checks-mismatch-note">
                          {cwdMismatch.chronology === 'after_latest'
                            ? dict.freshness.cwdMismatchLaterNote
                            : dict.freshness.cwdMismatchAmbiguousNote}
                        </span>
                      )}
                    </td>

                    <td className="checks-cell-freshness">
                      <span
                        className={`status-badge is-compact tone-${freshnessTone}`}
                        title={freshnessDesc}
                      >
                        {check.freshness === 'different_branch' ||
                        check.freshness === 'different_commit' ? (
                          <WarningIcon size={12} />
                        ) : null}
                        <span>{freshnessText}</span>
                      </span>
                      {hasCwdMismatch && cwdMismatch && (
                        <span
                          className="status-badge is-compact tone-warning"
                          title={
                            cwdMismatch.chronology === 'after_latest'
                              ? dict.freshness.cwdMismatchLaterNote
                              : dict.freshness.cwdMismatchAmbiguousNote
                          }
                        >
                          <WarningIcon size={12} />
                          <span>
                            {cwdMismatch.chronology === 'after_latest'
                              ? dict.freshness.cwdMismatchLaterBadge
                              : dict.freshness.cwdMismatchAmbiguousBadge}
                          </span>
                        </span>
                      )}
                      {check.successOnDifferentBranch && (
                        <span
                          className="status-badge is-compact tone-warning"
                          title={dict.freshness.failingBranchUnconfirmedDesc}
                        >
                          <WarningIcon size={12} />
                          <span>{dict.freshness.failingBranchUnconfirmed}</span>
                        </span>
                      )}
                      {!check.successOnDifferentBranch &&
                        check.recoveryBranchComparison === 'unknown' &&
                        check.recoveryBranchMissingSide === 'pass' && (
                          <span
                            className="status-badge is-compact tone-warning"
                            title={dict.freshness.passBranchUnknownDesc}
                          >
                            <WarningIcon size={12} />
                            <span>{dict.freshness.passBranchUnknown}</span>
                          </span>
                        )}
                      {!check.successOnDifferentBranch &&
                        check.recoveryBranchComparison === 'unknown' &&
                        check.recoveryBranchMissingSide === 'error' && (
                          <span
                            className="status-badge is-compact tone-warning"
                            title={dict.freshness.errorBranchUnknownDesc}
                          >
                            <WarningIcon size={12} />
                            <span>{dict.freshness.errorBranchUnknown}</span>
                          </span>
                        )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <p className="checks-caveat">{dict.freshness.uncommittedCaveat}</p>
        </div>
      )}
        </>
      )}

      {compoundHints.length > 0 && (
        <div className="compound-hints-section">
          <button
            type="button"
            className="compound-hints-toggle"
            aria-expanded={compoundExpanded}
            aria-controls="compound-check-hints-panel"
            aria-label={`${compoundExpanded ? ch.collapseAriaPrefix : ch.expandAriaPrefix} (${compoundCountLabel})`}
            onClick={() => setCompoundExpanded((v) => !v)}
          >
            <span className="compound-hints-toggle-main">
              <span className="compound-hints-title">{ch.title}</span>
              <span className="checks-count-pill">{compoundCountLabel}</span>
            </span>
            <span className="compound-hints-toggle-actions">
              <span>{compoundExpanded ? ch.collapse : ch.expand}</span>
              <span
                className={`checks-toggle-chevron${compoundExpanded ? ' is-expanded' : ''}`}
              >
                <Mark name="next" size={14} />
              </span>
            </span>
          </button>

          {compoundExpanded && (
            <div id="compound-check-hints-panel" className="compound-hints-panel">
              <p className="compound-hints-note">{ch.explanation}</p>
              <ul className="compound-hints-list">
                {compoundHints.map((hint) => {
                  const commandLabel = `${dict.units.commandPrefix} ${hint.groupNumber}`;
                  const locator = `${dict.caseDetail.filePrefix} ${hint.fileSlot} · ${formatLogRef(hint.callRef, locale)}`;
                  const timeLabel = formatHintTime(hint.startedAt, locale, dict);
                  const statusLabel = formatCompoundHintStatus(hint.status, dict);
                  const canceledNote =
                    hint.status === 'canceled' ? ch.canceledNote : null;
                  const ariaLabel = canceledNote
                    ? `${ch.openRecordAriaPrefix}: ${commandLabel}, ${locator}, ${timeLabel}, ${statusLabel}, ${canceledNote}`
                    : `${ch.openRecordAriaPrefix}: ${commandLabel}, ${locator}, ${timeLabel}, ${statusLabel}`;

                  return (
                    <li
                      key={`${hint.projectId}-${hint.groupNumber}-${hint.runIndex}-${hint.fileSlot}-${hint.callRef}`}
                      className="compound-hints-item"
                    >
                      <button
                        type="button"
                        className="compound-hint-btn"
                        aria-label={ariaLabel}
                        onClick={() => onSelectCompoundHint?.(hint)}
                      >
                        <span className="compound-hint-main">
                          <span className="compound-hint-command">{commandLabel}</span>
                          <span className="compound-hint-meta">
                            <span>{locator}</span>
                            <span aria-hidden="true">·</span>
                            <span>{timeLabel}</span>
                          </span>
                        </span>
                        <span className="compound-hint-status">
                          <span className="status-badge is-compact tone-neutral">
                            {statusLabel}
                          </span>
                          {canceledNote && (
                            <span className="compound-hint-canceled-note">
                              {canceledNote}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

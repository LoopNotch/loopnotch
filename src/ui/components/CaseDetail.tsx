/* SPDX-License-Identifier: MPL-2.0 */
import type { CcusageMatchSummary } from '../../ccusage/index';
import {
  renderFindingText,
  type FindingEvidenceRef,
  type ReviewFinding,
} from '../../core/findings';
import {
  LIMITS,
  type CommandGroup,
  type FileDiagnostic,
  type UnconfirmedCwdMismatchSafeRef,
} from '../../core/types';
import type { DraftStore } from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  buildWhyInReport,
  formatAgents,
  formatErrorClusters,
  formatLogRef,
  formatRuns,
  formatSessions,
  formatTimeShort,
  formatTimestamp,
  getCaseSafeTitle,
  getFreshnessTone,
  getStatusTone,
  getVerifiedCheckDisplayState,
  hasUnlinkedCwdMismatch,
  isAmbiguousOrderGroup,
  isUnconfirmedRecoveryBranch,
} from '../utils';
import { CaseHandoffPanel } from './CaseHandoffPanel';
import { CaseSpendSection } from './CaseSpendSection';
import { StatusIcon, WarningIcon } from './Icons';
import { LogPathsHelp } from './LogPathsHelp';
import { AgentGlyph, Mark } from './Marks';
import { Timeline } from './Timeline';

interface CaseDetailProps {
  group: CommandGroup | null;
  findings?: readonly ReviewFinding[];
  externalFindings?: readonly ReviewFinding[];
  externalCandidateCount?: number;
  externalDispatchErrorCount?: number;
  unconfirmedCwdMismatchCount?: number;
  unconfirmedCwdMismatchRefs?: readonly UnconfirmedCwdMismatchSafeRef[];
  diagnostics?: readonly FileDiagnostic[];
  focusedRunIndex?: number | null;
  focusNonce?: number;
  onJumpToRun?: (runIndex: number) => void;
  onJumpToEvidenceRef?: (ref: FindingEvidenceRef) => void;
  returnFromJump?: { groupKey: string; groupNumber: number } | null;
  onReturnFromJump?: () => void;
  hasAnyGroups: boolean;
  hasActiveCcusageWithoutLogs: boolean;
  isDemo: boolean;
  ccusageSummary: CcusageMatchSummary | null;
  draftStore: DraftStore;
  taskGoal: string;
  onTaskGoalChange: (goal: string) => void;
  customLabel: string;
  onCustomLabelChange: (groupKey: string, label: string) => void;
  resetNonce: number;
  locale: Locale;
  dict: Dictionary;
  onOpenImport: () => void;
  onOpenCcusageImport: () => void;
  onLoadDemo: () => void;
  onLoadTutorialDemo: () => void;
}

function renderCodeLines(text: string, isDemo: boolean) {
  return text.split('\n').map((line, n) => (
    <div className="code-line" key={n}>
      <span>{n + 1}</span>
      <code>
        {isDemo
          ? line
              .split(
                /(ERROR|FileNotFoundError:|'fixtures\/sample\.csv'|'fixtures\/oauth_keys\.json'|1 failed|error TS\d+:)/g
              )
              .map((part, k) =>
                k % 2 ? (
                  <b key={k} className={part[0] === "'" ? 'literal' : ''}>
                    {part}
                  </b>
                ) : (
                  part
                )
              )
          : line}
      </code>
    </div>
  ));
}

export function CaseDetail({
  group,
  findings = [],
  externalFindings = [],
  externalCandidateCount = 0,
  externalDispatchErrorCount = 0,
  unconfirmedCwdMismatchCount = 0,
  unconfirmedCwdMismatchRefs = [],
  diagnostics = [],
  focusedRunIndex = null,
  focusNonce = 0,
  onJumpToRun,
  onJumpToEvidenceRef,
  returnFromJump = null,
  onReturnFromJump,
  hasAnyGroups,
  hasActiveCcusageWithoutLogs,
  isDemo,
  ccusageSummary,
  draftStore,
  taskGoal,
  onTaskGoalChange,
  customLabel,
  onCustomLabelChange,
  resetNonce,
  locale,
  dict,
  onOpenImport,
  onOpenCcusageImport,
  onLoadDemo,
  onLoadTutorialDemo,
}: CaseDetailProps) {
  if (!group) {
    if (!hasAnyGroups && hasActiveCcusageWithoutLogs) {
      return (
        <article className="detail-pane is-ccusage-only" aria-live="polite">
          <LogPathsHelp dict={dict} defaultOpen />
        </article>
      );
    }

    const hasExternalAny = externalCandidateCount > 0 || externalFindings.length > 0;
    const hasCwdMismatchOnly = !hasAnyGroups && unconfirmedCwdMismatchCount > 0;
    const hasDispatchErrors = externalDispatchErrorCount > 0;
    const hasQueuedOrOther = externalCandidateCount > externalDispatchErrorCount;
    const hasRecognizedNoCommands =
      !hasAnyGroups && diagnostics.some((d) => d.status === 'no_commands');
    const hasUnreadableOnly =
      !hasAnyGroups &&
      diagnostics.length > 0 &&
      !hasRecognizedNoCommands &&
      !hasExternalAny &&
      !hasCwdMismatchOnly;
    const emptyTitle = hasAnyGroups
      ? dict.caseDetail.emptyFilteredTitle
      : hasCwdMismatchOnly && hasExternalAny
        ? dict.reviewAction.cwdMismatchMixedHeading
        : hasCwdMismatchOnly
          ? dict.reviewAction.cwdMismatchOnlyHeading
          : hasExternalAny
            ? hasDispatchErrors && hasQueuedOrOther
              ? dict.reviewAction.externalMixedHeading
              : hasDispatchErrors
                ? dict.reviewAction.externalDispatchOnlyHeading
                : dict.reviewAction.externalOnlyHeading
            : hasRecognizedNoCommands
              ? dict.reviewAction.noCommandsHeading
              : hasUnreadableOnly
                ? dict.reviewAction.unreadableHeading
                : dict.caseDetail.emptyNoDataTitle;
    const emptyBody = hasAnyGroups
      ? dict.caseDetail.emptyFilteredBody
      : hasCwdMismatchOnly && hasExternalAny
        ? dict.reviewAction.cwdMismatchMixedBody
        : hasCwdMismatchOnly
          ? dict.reviewAction.cwdMismatchOnlyBody
          : hasExternalAny
            ? hasDispatchErrors && hasQueuedOrOther
              ? dict.reviewAction.externalMixedBody
              : hasDispatchErrors
                ? dict.reviewAction.externalDispatchOnlyBody
                : dict.reviewAction.externalOnlyBody
            : hasRecognizedNoCommands
              ? dict.reviewAction.noCommandsBody
              : hasUnreadableOnly
                ? dict.reviewAction.unreadableBody
                : dict.caseDetail.emptyNoDataBody;

    return (
      <article className="detail-pane is-empty" aria-live="polite">
        <div className="empty-detail-box">
          <h2>{emptyTitle}</h2>
          <p className="muted-text">{emptyBody}</p>
          {hasCwdMismatchOnly && (
            <div className="empty-external-findings">
              <section
                className="external-finding-card"
                aria-label={dict.reviewAction.cwdMismatchEmptyCardTitle}
              >
                <div className="external-finding-head">
                  <h3 className="external-finding-title">
                    {dict.reviewAction.cwdMismatchEmptyCardTitle} ({unconfirmedCwdMismatchCount})
                  </h3>
                  <span className="status-badge is-compact tone-warning">
                    <WarningIcon size={12} />
                    <span>
                      {locale === 'en' ? 'Insufficient data' : 'Недостаточно данных'}
                    </span>
                  </span>
                </div>
                <dl className="evidence-grid">
                  <div>
                    <dt>{dict.caseEvidence.visibleLabel}</dt>
                    <dd>{dict.reviewAction.cwdMismatchEmptyVisible}</dd>
                  </div>
                  <div>
                    <dt>{dict.caseEvidence.unknownLabel}</dt>
                    <dd>{dict.reviewAction.cwdMismatchEmptyUnknown}</dd>
                  </div>
                  <div>
                    <dt>{dict.caseEvidence.checkLabel}</dt>
                    <dd>{dict.reviewAction.cwdMismatchEmptyCheck}</dd>
                  </div>
                </dl>
                {unconfirmedCwdMismatchRefs.length > 0 && (
                  <div className="external-finding-refs">
                    <span className="evidence-refs-label">
                      {dict.caseEvidence.evidenceLabel}:
                    </span>
                    {unconfirmedCwdMismatchRefs.map((ref, idx) => (
                      <span
                        key={`${ref.fileSlot}-${ref.callRef}-${idx}`}
                        className="external-finding-ref-chip"
                      >
                        {dict.caseEvidence.unlinkedCallRefPrefix} ·{' '}
                        {dict.caseDetail.filePrefix} {ref.fileSlot} ·{' '}
                        {formatLogRef(ref.callRef, locale)}
                      </span>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
          {!hasAnyGroups && externalFindings.length > 0 && (
            <div className="empty-external-findings">
              {externalFindings.map((f) => {
                const text = renderFindingText(f, locale);
                return (
                  <section
                    key={f.id}
                    className="external-finding-card"
                    aria-label={text.title}
                  >
                    <div className="external-finding-head">
                      <h3 className="external-finding-title">{text.title}</h3>
                      <span
                        className={`status-badge is-compact ${
                          f.status === 'not_found'
                            ? 'tone-neutral'
                            : 'tone-warning'
                        }`}
                      >
                        <WarningIcon size={12} />
                        <span>{text.statusLabel}</span>
                      </span>
                    </div>
                    <dl className="evidence-grid">
                      <div>
                        <dt>{dict.caseEvidence.visibleLabel}</dt>
                        <dd>{text.whatIsVisible}</dd>
                      </div>
                      <div>
                        <dt>{dict.caseEvidence.unknownLabel}</dt>
                        <dd>{text.whatIsUnknown}</dd>
                      </div>
                      <div>
                        <dt>{dict.caseEvidence.checkLabel}</dt>
                        <dd>{text.whatToCheck}</dd>
                      </div>
                    </dl>
                    {f.evidenceRefs.length > 0 && (
                      <div className="external-finding-refs">
                        <span className="evidence-refs-label">
                          {dict.caseEvidence.evidenceLabel}:
                        </span>
                        {f.evidenceRefs.map((ref, idx) => (
                          <span
                            key={`${ref.fileSlot}-${ref.callRef}-${idx}`}
                            className="external-finding-ref-chip"
                          >
                            {dict.caseDetail.filePrefix} {ref.fileSlot} ·{' '}
                            {formatLogRef(ref.callRef, locale)}
                            {ref.resultRef
                              ? ` → ${formatLogRef(ref.resultRef, locale)}`
                              : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
          {!hasAnyGroups && (
            <>
              <p className="muted-text small-note">{dict.app.heroSubtitle}</p>
              <div className="empty-detail-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onOpenImport}
                >
                  {dict.actions.selectLogs}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={onOpenCcusageImport}
                >
                  <Mark name="coins" size={15} />
                  <span>{dict.ccusage.addSpendAction}</span>
                </button>
              </div>
              <div className="empty-demo-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onLoadDemo}
                >
                  {dict.ccusage.atlasDemoAction}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onLoadTutorialDemo}
                >
                  {dict.ccusage.tutorialDemoAction}
                </button>
              </div>
              <LogPathsHelp dict={dict} compact />
            </>
          )}
        </div>
      </article>
    );
  }

  const safeTitle = getCaseSafeTitle(group, customLabel, isDemo, dict);
  const uniqueCwds = Array.from(
    new Set(group.runs.map((r) => r.cwd || dict.caseDetail.unknownCwd))
  );

  const errorRuns = group.runs
    .filter((r) => r.outputPreview && r.outputPreview.length > 0)
    .slice(-LIMITS.MAX_ERROR_PREVIEWS);

  const hasMultiCluster = group.errorClusters.length >= 2;
  const clusterSummaryText = hasMultiCluster
    ? `${formatErrorClusters(group.errorClusters.length, dict, locale)}: ${group.errorClusters
        .map((cl) => `#${cl.id} (${cl.count}×)`)
        .join(', ')}`
    : '';

  const verifiedCheck = group.projectLastVerifiedCheck;
  const verifiedState = verifiedCheck
    ? getVerifiedCheckDisplayState(verifiedCheck)
    : null;
  const verifiedQualification = verifiedState
    ? verifiedState.kind === 'branch_unknown'
      ? dict.caseDetail.verifiedCheckBranchUnknown
      : verifiedState.kind === 'different_branch'
        ? dict.caseDetail.verifiedCheckDifferentBranch
        : verifiedState.kind === 'different_commit'
          ? dict.caseDetail.verifiedCheckDifferentCommit
          : verifiedState.kind === 'cwd_mismatch_later'
            ? dict.caseDetail.verifiedCheckCwdMismatchLater
            : verifiedState.kind === 'cwd_mismatch_ambiguous'
              ? dict.caseDetail.verifiedCheckCwdMismatchAmbiguous
              : verifiedState.kind === 'unconfirmed'
                ? dict.caseDetail.verifiedCheckRelevanceUnconfirmed
                : null
    : null;
  const status = group.last.status;
  const isAmbiguousOrder = isAmbiguousOrderGroup(group);
  const isCrossBranch = group.classification === 'cross_branch_unconfirmed';
  const hasUnknownBranch = isUnconfirmedRecoveryBranch(group);
  const hasCwdMismatch = hasUnlinkedCwdMismatch(group);
  const cwdMismatchInfo = group.unlinkedCwdMismatch ?? null;
  const hasCwdMismatchOnOk =
    status === 'ok' && hasCwdMismatch && !isAmbiguousOrder && !isCrossBranch && !hasUnknownBranch;
  const hasBranchAmbiguity = isCrossBranch || hasUnknownBranch;
  const hasWarningVerdict = isAmbiguousOrder || hasBranchAmbiguity || hasCwdMismatchOnOk;
  const showUnknownLastBranch =
    !group.last.gitBranch && (group.branches.length > 0 || hasUnknownBranch);
  const verdictTone = hasWarningVerdict ? 'warning' : getStatusTone(status);
  const oneError =
    !hasMultiCluster &&
    errorRuns.length > 1 &&
    errorRuns[0]?.errorClusterId != null &&
    errorRuns.every((r) => r.errorClusterId === errorRuns[0]?.errorClusterId);
  const previews = oneError ? errorRuns.slice(-1) : errorRuns;
  const verdict = isAmbiguousOrder
    ? dict.classifications.ambiguous_order
    : hasUnknownBranch
      ? dict.caseDetail.unknownBranchUnconfirmedVerdict
      : hasCwdMismatchOnOk && cwdMismatchInfo
        ? cwdMismatchInfo.chronology === 'after_latest'
          ? dict.caseDetail.cwdMismatchPriorPassVerdict
          : dict.caseDetail.cwdMismatchAmbiguousVerdict
        : group.classification === 'single_run'
          ? dict.statuses[status]
          : dict.classifications[group.classification];
  const note = buildWhyInReport(group, locale, !(isDemo && oneError));
  const primaryFinding = findings[0] ?? null;
  const renderedPrimary = primaryFinding
    ? renderFindingText(primaryFinding, locale, safeTitle)
    : null;
  const evidenceRefs: FindingEvidenceRef[] = [];
  const seenRefKeys = new Set<string>();
  for (const f of findings) {
    if (primaryFinding && f.tier > Math.max(50, primaryFinding.tier) && f.status === 'not_found') {
      continue;
    }
    for (const ref of f.evidenceRefs) {
      if (ref.kind === 'external_candidate') {
        continue;
      }
      if (ref.kind === 'run' && (ref.groupNumber === null || ref.runIndex === null)) {
        continue;
      }
      const key = `${ref.kind}:${ref.groupNumber}:${ref.runIndex}:${ref.fileSlot}:${ref.callRef}`;
      if (seenRefKeys.has(key)) continue;
      seenRefKeys.add(key);
      evidenceRefs.push(ref);
    }
  }

  const secretDetailParts = [
    `$ ${group.cmd}`,
    `${dict.caseDetail.cwdsHeading}:\n${uniqueCwds.join('\n')}`,
  ];
  if (group.branches.length > 0 || showUnknownLastBranch) {
    const branchDisplay = [
      ...group.branches,
      ...(showUnknownLastBranch ? [dict.caseDetail.branchUnknown] : []),
    ];
    secretDetailParts.push(
      `${dict.caseDetail.branchesHeading}:\n${branchDisplay.join(', ')}`
    );
  }
  if (group.commits.length > 0) {
    secretDetailParts.push(
      `${dict.caseDetail.commitsHeading}:\n${group.commits.map((c) => c.slice(0, 12)).join(', ')}`
    );
  }

  return (
    <article
      key={`${group.key}-${resetNonce}`}
      className="detail-pane"
      aria-live="polite"
    >
      {returnFromJump && returnFromJump.groupKey !== group.key && onReturnFromJump && (
        <div className="back-to-case-row">
          <button
            type="button"
            className="back-to-case-btn"
            onClick={onReturnFromJump}
          >
            ← {dict.caseEvidence.backToCasePrefix}{' '}
            {dict.units.commandPrefix} {returnFromJump.groupNumber}
          </button>
        </div>
      )}
      <header className="detail-header">
        <div className="title-line">
          <h1 className={isDemo ? 'is-mono' : ''}>{safeTitle}</h1>
          <span className={`verdict tone-${verdictTone}`}>
            {hasWarningVerdict ? (
              <WarningIcon size={16} />
            ) : (
              <StatusIcon status={status} size={16} />
            )}
            {verdict}
          </span>
        </div>
        <div className="case-meta">
          <span>
            <Mark name="play" size={15} />
            {formatRuns(group.runs.length, dict, locale)}
          </span>
          <span>
            <Mark name="layers" size={16} />
            {formatSessions(group.sessionCount, dict, locale)}
          </span>
          <span>
            <Mark name="branch" size={16} />
            {formatAgents(group.agents.length, dict, locale)}
          </span>
          {isDemo && (
            <strong className="mobile-demo">{dict.caseDetail.demoTag}</strong>
          )}
          <span>
            <Mark name="folder" size={16} />
            {isDemo
              ? uniqueCwds.join(', ')
              : `${dict.caseDetail.projectPrefix}${group.projectId}`}
          </span>
          {isDemo && group.branches.length > 0 && (
            <span className="is-mono">{group.branches.join(', ')}</span>
          )}
          {showUnknownLastBranch && (
            <span className="signal-chip is-warning">
              {dict.caseDetail.branchUnknown}
            </span>
          )}
          {group.freshness && (
            <span
              className={`status-badge is-compact tone-${
                (hasBranchAmbiguity || hasCwdMismatchOnOk) &&
                (group.freshness === 'matches_known_version' ||
                  group.freshness === 'same_branch_commit_unknown')
                  ? 'neutral'
                  : getFreshnessTone(group.freshness)
              }`}
              title={dict.freshness.descriptions[group.freshness]}
            >
              {hasCwdMismatchOnOk &&
              (group.freshness === 'matches_known_version' ||
                group.freshness === 'same_branch_commit_unknown')
                ? `${dict.freshness.priorRunFreshnessPrefix} ${dict.freshness.labels[group.freshness]}`
                : hasBranchAmbiguity && group.freshness === 'matches_known_version'
                  ? `${dict.freshness.latestRunPrefix} ${dict.freshness.labels[group.freshness]}`
                  : hasBranchAmbiguity && group.freshness === 'same_branch_commit_unknown'
                    ? dict.freshness.sameBranchNoCommitAmbiguous
                    : dict.freshness.labels[group.freshness]}
            </span>
          )}
          {group.hasParallelRuns && (
            <span className="signal-chip is-warning">
              {dict.caseDetail.parallelOverlap}
            </span>
          )}
        </div>
      </header>

      {renderedPrimary && primaryFinding && (
        <section
          className={`case-evidence-summary${primaryFinding.isOpen ? ' is-open' : ''}`}
          aria-label={dict.caseEvidence.sectionTitle}
        >
          <div className="case-evidence-head">
            <h2>{dict.caseEvidence.sectionTitle}</h2>
            <span
              className={`status-badge is-compact ${
                primaryFinding.status === 'not_found'
                  ? 'tone-neutral'
                  : 'tone-warning'
              }`}
            >
              <WarningIcon size={12} />
              <span>{renderedPrimary.statusLabel}</span>
            </span>
          </div>

          <dl className="evidence-grid">
            <div>
              <dt>{dict.caseEvidence.visibleLabel}</dt>
              <dd>{renderedPrimary.whatIsVisible}</dd>
            </div>
            <div>
              <dt>{dict.caseEvidence.unknownLabel}</dt>
              <dd>{renderedPrimary.whatIsUnknown}</dd>
            </div>
            <div>
              <dt>{dict.caseEvidence.checkLabel}</dt>
              <dd>{renderedPrimary.whatToCheck}</dd>
            </div>
          </dl>

          {evidenceRefs.length > 0 && (
            <div className="evidence-refs-row">
              <span className="evidence-refs-label">
                {dict.caseEvidence.evidenceLabel}:
              </span>
              {evidenceRefs.map((ref) => {
                if (ref.kind === 'unlinked_call') {
                  return (
                    <span
                      key={`unlinked-${ref.fileSlot}-${ref.callRef}`}
                      className="external-finding-ref-chip"
                    >
                      {dict.caseEvidence.unlinkedCallRefPrefix} ·{' '}
                      {dict.caseDetail.filePrefix} {ref.fileSlot} ·{' '}
                      {formatLogRef(ref.callRef, locale)}
                    </span>
                  );
                }
                const isSameGroup = ref.groupNumber === group.number;
                const refLabel = `${dict.caseEvidence.jumpToRunPrefix} #${(ref.runIndex ?? 0) + 1} · ${dict.caseDetail.filePrefix} ${ref.fileSlot} · ${formatLogRef(ref.callRef, locale)}`;
                return (
                  <button
                    key={`${ref.groupNumber}-${ref.runIndex}-${ref.fileSlot}-${ref.callRef}`}
                    type="button"
                    className="evidence-ref-btn"
                    onClick={() => {
                      if (onJumpToEvidenceRef) {
                        onJumpToEvidenceRef(ref);
                      } else if (ref.runIndex !== null && onJumpToRun) {
                        onJumpToRun(ref.runIndex);
                      }
                    }}
                  >
                    {isSameGroup
                      ? refLabel
                      : `${dict.units.commandPrefix} ${ref.groupNumber} · ${refLabel}`}
                  </button>
                );
              })}
            </div>
          )}

          {isAmbiguousOrder && (
            <p className="case-evidence-inline-note">
              {dict.caseDetail.ambiguousOrderBanner}
            </p>
          )}

          {status !== 'ok' && cwdMismatchInfo && cwdMismatchInfo.count > 0 && (
            <p className="case-evidence-inline-note">
              {cwdMismatchInfo.chronology === 'after_latest'
                ? group.isVerificationCheck
                  ? dict.freshness.cwdMismatchLaterNote
                  : dict.freshness.cwdMismatchLaterCommandNote
                : group.isVerificationCheck
                  ? dict.freshness.cwdMismatchAmbiguousNote
                  : dict.freshness.cwdMismatchAmbiguousCommandNote}
            </p>
          )}

          {group.hasParallelRuns && (
            <p className="case-evidence-inline-note">
              {dict.caseDetail.parallelBanner}
            </p>
          )}

          {findings.length > 0 && (
            <details className="case-rules-details">
              <summary>
                {dict.caseEvidence.rulesToggleLabel} ({findings.length})
              </summary>
              <ul className="case-rules-list">
                {findings.map((f) => {
                  const text = renderFindingText(f, locale, safeTitle);
                  return (
                    <li key={f.id}>
                      <div className="case-rule-head">
                        <code className="is-mono">
                          {f.ruleId}@{f.ruleVersion}
                        </code>
                        <span
                          className={`status-badge is-compact ${
                            f.status === 'not_found'
                              ? 'tone-neutral'
                              : 'tone-warning'
                          }`}
                        >
                          {text.statusLabel}
                        </span>
                      </div>
                      <p>
                        <strong>{dict.caseEvidence.conditionLabel}:</strong>{' '}
                        {text.condition}
                      </p>
                      <p>{text.whatIsVisible}</p>
                      {text.missingDataNote && (
                        <p className="warn-inline">
                          {dict.caseEvidence.missingDataLabel}:{' '}
                          {text.missingDataNote}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
        </section>
      )}

      {!renderedPrimary && isAmbiguousOrder && (
        <div className="inline-alert tone-warning case-banner" role="status">
          <WarningIcon size={16} />
          <span>{dict.caseDetail.ambiguousOrderBanner}</span>
        </div>
      )}

      {!renderedPrimary && group.hasParallelRuns && (
        <div className="inline-alert tone-neutral case-banner" role="status">
          <WarningIcon size={16} />
          <span>{dict.caseDetail.parallelBanner}</span>
        </div>
      )}

      {!isDemo && (
        <details className="secret-details">
          <summary>
            <Mark name="terminal" />
            {dict.caseDetail.commandAndPathTitle}{' '}
            <small>{dict.caseDetail.mayContainSecrets}</small>
            <Mark name="next" />
          </summary>
          <div className="secret-details-body">
            <p className="secret-caution">
              <WarningIcon /> {dict.caseDetail.dontShareWarning}
            </p>
            <pre className="code-well">{secretDetailParts.join('\n\n')}</pre>
          </div>
        </details>
      )}

      {hasMultiCluster ? (
        <details
          className={`terminal-output${isDemo ? ' example' : ''}`}
          open={isDemo}
        >
          <summary>
            <Mark name="terminal" size={18} />
            <strong>{dict.caseDetail.errorOutputTitle}</strong>
            <span>
              {!isDemo
                ? `${dict.caseDetail.mayContainSecrets} · ${clusterSummaryText}`
                : clusterSummaryText}
            </span>
            <Mark name="next" size={16} />
          </summary>
          <div className="terminal-body">
            <div className="terminal-note terminal-banner-note">
              {dict.caseDetail.multiClusterBanner} ({clusterSummaryText})
            </div>
            {group.errorClusters.map((cluster) => (
              <div className="error-cluster-block" key={cluster.id}>
                <div className="error-cluster-head">
                  <strong>
                    {dict.caseDetail.clusterLabel}
                    {cluster.id}
                  </strong>
                  <span>
                    {cluster.count}× ·{' '}
                    {formatSessions(cluster.sessionCount, dict, locale)} ·{' '}
                    {cluster.agents.join(', ')} · {dict.caseDetail.filePrefix}{' '}
                    {cluster.sampleFileSlot} ·{' '}
                    {formatLogRef(cluster.sampleCallRef, locale)}
                    {isDemo && cluster.branches.length > 0
                      ? ` · ${cluster.branches.join(', ')}`
                      : ''}
                  </span>
                </div>
                {renderCodeLines(cluster.preview, isDemo)}
              </div>
            ))}
          </div>
        </details>
      ) : (
        errorRuns.length > 0 && (
          <details
            className={`terminal-output${isDemo ? ' example' : ''}`}
            open={isDemo}
          >
            <summary>
              <Mark name="terminal" size={18} />
              <strong>{dict.caseDetail.errorOutputTitle}</strong>
              <span>
                {!isDemo
                  ? dict.caseDetail.mayContainSecrets
                  : oneError
                    ? `${dict.caseDetail.sameOutputPrefix} · ${formatRuns(errorRuns.length, dict, locale)}`
                    : dict.caseDetail.logFragments}
              </span>
              <Mark name="next" size={16} />
            </summary>
            <div className="terminal-body">
              {!isDemo && (
                <div className="terminal-note">
                  {dict.caseDetail.outputNotePrefix}{' '}
                  {LIMITS.ERROR_PREVIEW_CHARS}{' '}
                  {dict.caseDetail.outputNoteLimit}{' '}
                  {LIMITS.MAX_ERROR_PREVIEWS}.{' '}
                  {oneError && dict.caseDetail.matchedMerged}
                </div>
              )}
              {previews.map((r, i) => (
                <div key={i}>
                  {(!isDemo || previews.length > 1) && (
                    <div className="terminal-note">
                      {r.agent} · {dict.caseDetail.filePrefix} {r.fileSlot} ·{' '}
                      {formatLogRef(r.callRef, locale)}
                      {r.outputTruncated || r.outputTooLarge
                        ? ` · ${dict.caseDetail.outputTruncated}`
                        : ''}
                    </div>
                  )}
                  {r.outputPreview ? renderCodeLines(r.outputPreview, isDemo) : null}
                </div>
              ))}
            </div>
          </details>
        )
      )}

      {ccusageSummary && (
        <CaseSpendSection
          group={group}
          link={ccusageSummary.byGroupKey[group.key] ?? null}
          isFictionalDemo={ccusageSummary.isFictionalDemo}
          locale={locale}
          dict={dict}
        />
      )}

      <Timeline
        runs={group.runs}
        focusedRunIndex={focusedRunIndex}
        focusNonce={focusNonce}
        locale={locale}
        dict={dict}
      />
      {note && <p className="history-note">{note}</p>}

      <CaseHandoffPanel
        isDemo={isDemo}
        group={group}
        externalCandidateCount={externalCandidateCount}
        externalDispatchErrorCount={externalDispatchErrorCount}
        draftStore={draftStore}
        taskGoal={taskGoal}
        onTaskGoalChange={onTaskGoalChange}
        customLabel={customLabel}
        onCustomLabelChange={onCustomLabelChange}
        resetNonce={resetNonce}
        locale={locale}
        dict={dict}
      />

      {verifiedCheck && verifiedState && (
        <details
          className={`verified-check${verifiedState.tone === 'warning' ? ' is-unconfirmed' : ''}`}
        >
          <summary>
            {verifiedState.tone === 'warning' ? (
              <WarningIcon size={17} />
            ) : (
              <StatusIcon status="ok" size={17} />
            )}
            <span>{dict.caseDetail.verifiedCheckTitle}</span>
            <code>
              {isDemo
                ? verifiedCheck.cmd
                : `${dict.units.commandPrefix} ${verifiedCheck.groupNumber}`}
            </code>
            {verifiedQualification && (
              <span className="signal-chip is-warning">
                {verifiedQualification}
              </span>
            )}
            <time>{formatTimeShort(verifiedCheck.startedAt, locale)}</time>
            <Mark name="next" size={16} />
          </summary>
          <div className="run-info">
            {verifiedState.tone === 'warning' && (
              <p>{dict.caseDetail.verifiedCheckUnconfirmedNote}</p>
            )}
            <p>
              <AgentGlyph agent={verifiedCheck.agent} /> {verifiedCheck.agent} ·{' '}
              {dict.caseDetail.filePrefix} {verifiedCheck.fileSlot} ·{' '}
              {formatLogRef(verifiedCheck.callRef, locale)}
              {isDemo && verifiedCheck.gitBranch ? (
                <>
                  {' · '}
                  <code>{verifiedCheck.gitBranch}</code>
                </>
              ) : !verifiedCheck.gitBranch ? (
                <>
                  {' · '}
                  <span>{dict.caseDetail.branchUnknown}</span>
                </>
              ) : null}
              {isDemo && verifiedCheck.gitCommit && (
                <>
                  {' '}
                  <code>{verifiedCheck.gitCommit.slice(0, 12)}</code>
                </>
              )}
            </p>
            <p>
              {dict.caseDetail.startedPrefix} ·{' '}
              {formatTimestamp(verifiedCheck.startedAt, locale, dict)}
              {verifiedCheck.completedAt !== null &&
                ` · ${dict.caseDetail.completedPrefix} · ${formatTimestamp(
                  verifiedCheck.completedAt,
                  locale,
                  dict
                )}`}
            </p>
            {!isDemo && (
              <details>
                <summary>{dict.caseDetail.showCommandCaution}</summary>
                <pre className="code-well">
                  {[
                    verifiedCheck.cmd,
                    `${dict.caseDetail.branchesHeading}: ${verifiedCheck.gitBranch || dict.caseDetail.branchUnknown}`,
                    verifiedCheck.gitCommit
                      ? `${dict.caseDetail.commitsHeading}: ${verifiedCheck.gitCommit.slice(0, 12)}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join('\n')}
                </pre>
              </details>
            )}
          </div>
        </details>
      )}
    </article>
  );
}

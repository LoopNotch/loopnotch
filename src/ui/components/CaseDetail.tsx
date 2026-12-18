/* SPDX-License-Identifier: MPL-2.0 */
import type { CcusageMatchSummary } from '../../ccusage/index';
import { LIMITS, type CommandGroup } from '../../core/types';
import type { DraftStore } from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  buildWhyInReport,
  formatAgents,
  formatErrorClusters,
  formatRuns,
  formatSessions,
  formatTimeShort,
  formatTimestamp,
  getCaseSafeTitle,
  getFreshnessTone,
  getStatusTone,
  getVerifiedCheckDisplayState,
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

    return (
      <article className="detail-pane is-empty" aria-live="polite">
        <div className="empty-detail-box">
          <h2>
            {hasAnyGroups
              ? dict.caseDetail.emptyFilteredTitle
              : dict.caseDetail.emptyNoDataTitle}
          </h2>
          <p className="muted-text">
            {hasAnyGroups
              ? dict.caseDetail.emptyFilteredBody
              : dict.caseDetail.emptyNoDataBody}
          </p>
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
          : verifiedState.kind === 'unconfirmed'
            ? dict.caseDetail.verifiedCheckRelevanceUnconfirmed
            : null
    : null;
  const status = group.last.status;
  const isCrossBranch = group.classification === 'cross_branch_unconfirmed';
  const hasUnknownBranch = isUnconfirmedRecoveryBranch(group);
  const hasBranchAmbiguity = isCrossBranch || hasUnknownBranch;
  const showUnknownLastBranch =
    !group.last.gitBranch && (group.branches.length > 0 || hasUnknownBranch);
  const verdictTone = hasBranchAmbiguity ? 'warning' : getStatusTone(status);
  const oneError =
    !hasMultiCluster &&
    errorRuns.length > 1 &&
    errorRuns[0]?.errorClusterId != null &&
    errorRuns.every((r) => r.errorClusterId === errorRuns[0]?.errorClusterId);
  const previews = oneError ? errorRuns.slice(-1) : errorRuns;
  const verdict = hasUnknownBranch
    ? dict.caseDetail.unknownBranchUnconfirmedVerdict
    : group.classification === 'single_run'
      ? dict.statuses[status]
      : dict.classifications[group.classification];
  const note = buildWhyInReport(group, locale, !(isDemo && oneError));

  const showFreshnessWarning =
    hasBranchAmbiguity ||
    group.freshness === 'different_branch' ||
    group.freshness === 'different_commit';
  const freshnessWarningText = isCrossBranch
    ? group.freshness === 'matches_known_version'
      ? dict.caseDetail.crossBranchMatchesLatestBanner
      : group.freshness === 'same_branch_commit_unknown'
        ? dict.caseDetail.crossBranchSameBranchNoCommitBanner
        : dict.caseDetail.crossBranchBanner
    : hasUnknownBranch
      ? group.recoveryBranchMissingSide === 'pass'
        ? dict.caseDetail.unknownPassBranchBanner
        : dict.caseDetail.unknownErrorBranchBanner
      : group.freshness
        ? dict.freshness.descriptions[group.freshness]
        : '';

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
      <header className="detail-header">
        <div className="title-line">
          <h1 className={isDemo ? 'is-mono' : ''}>{safeTitle}</h1>
          <span className={`verdict tone-${verdictTone}`}>
            {hasBranchAmbiguity ? (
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
                hasBranchAmbiguity &&
                (group.freshness === 'matches_known_version' ||
                  group.freshness === 'same_branch_commit_unknown')
                  ? 'neutral'
                  : getFreshnessTone(group.freshness)
              }`}
              title={dict.freshness.descriptions[group.freshness]}
            >
              {hasBranchAmbiguity && group.freshness === 'matches_known_version'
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

      {showFreshnessWarning && freshnessWarningText && (
        <div className="inline-alert tone-warning case-banner" role="status">
          <WarningIcon size={16} />
          <span>{freshnessWarningText}</span>
        </div>
      )}

      {group.hasParallelRuns && (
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
                    {cluster.sampleFileSlot} · {cluster.sampleCallRef}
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
                      {r.callRef}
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

      <Timeline runs={group.runs} locale={locale} dict={dict} />
      {note && <p className="history-note">{note}</p>}

      <CaseHandoffPanel
        isDemo={isDemo}
        group={group}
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
              {verifiedCheck.callRef}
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

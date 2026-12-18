/* SPDX-License-Identifier: MPL-2.0 */
import {
  formatTokenCount,
  type CcusageGroupLink,
} from '../../ccusage/index';
import type { CommandGroup } from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  formatCcusageRowUsd,
  formatCcusageUsdSummary,
  isUnconfirmedRecoveryBranch,
} from '../utils';
import { WarningIcon } from './Icons';
import { AgentGlyph } from './Marks';

interface CaseSpendSectionProps {
  group: CommandGroup;
  link: CcusageGroupLink | null;
  isFictionalDemo: boolean;
  locale: Locale;
  dict: Dictionary;
}

export function CaseSpendSection({
  group,
  link,
  isFictionalDemo,
  locale,
  dict,
}: CaseSpendSectionProps) {
  const matched = link && link.matchedSessionCount > 0;
  const usdSummary = link ? formatCcusageUsdSummary(link, dict) : null;

  const resultParts: string[] = [];
  if (group.failCount > 0) {
    resultParts.push(`${dict.statuses.error}: ${group.failCount}`);
  }
  if (group.passCount > 0) {
    resultParts.push(`${dict.statuses.ok}: ${group.passCount}`);
  }
  if (group.unknownCount > 0) {
    resultParts.push(`${dict.statuses.unknown}: ${group.unknownCount}`);
  }
  if (group.canceledCount > 0) {
    resultParts.push(`${dict.statuses.canceled}: ${group.canceledCount}`);
  }

  const hasUnknownRecoveryBranch = isUnconfirmedRecoveryBranch(group);
  const gitParts: string[] = [];
  if (group.branches.length > 0) {
    gitParts.push(group.branches.join(', '));
  }
  if (!group.last.gitBranch && (group.branches.length > 0 || hasUnknownRecoveryBranch)) {
    gitParts.push(dict.caseDetail.branchUnknown);
  }
  if (group.commits.length > 0) {
    gitParts.push(group.commits.map((c) => c.slice(0, 10)).join(', '));
  }

  const limitReasons: string[] = [
    dict.ccusage.caseLimitUncommitted,
    dict.ccusage.caseLimitPerReport,
  ];
  if (
    group.classification === 'cross_branch_unconfirmed' ||
    group.successOnDifferentBranch ||
    hasUnknownRecoveryBranch
  ) {
    limitReasons.push(dict.ccusage.caseLimitBranchAmbiguity);
  }
  if (usdSummary?.isPartial) {
    limitReasons.push(dict.ccusage.caseLimitPartialPricing);
  }
  if (usdSummary?.showZeroCaveat) {
    limitReasons.push(dict.ccusage.caseLimitZeroWithTokens);
  }

  return (
    <section
      className="case-spend-section"
      aria-label={dict.ccusage.caseSpendTitle}
    >
      <div className="case-spend-head">
        <div className="case-spend-title-row">
          <h3>{dict.ccusage.caseSpendTitle}</h3>
          {isFictionalDemo && (
            <span className="status-badge is-compact tone-warning">
              {dict.ccusage.fictionalBadge}
            </span>
          )}
        </div>

        {matched && link && usdSummary && (
          <div className="case-spend-totals is-mono">
            <span>
              {formatTokenCount(link.totalTokens, locale)}{' '}
              {dict.units.tokenShort}
            </span>
            <span>·</span>
            <span className={usdSummary.tone === 'warning' ? 'is-warn' : ''}>
              {usdSummary.text}
            </span>
            <span>·</span>
            <span>
              {link.matchedSessionCount}/{link.totalSessionCount}{' '}
              {dict.units.sessionMany}
            </span>
          </div>
        )}
      </div>

      {matched && link && link.hasSharedSession && (
        <div className="inline-alert tone-warning case-spend-shared" role="note">
          <WarningIcon size={15} />
          <span>{dict.ccusage.sharedSpendWarning}</span>
        </div>
      )}

      {matched && link ? (
        <div className="case-spend-table-wrap">
          <table className="case-spend-table">
            <thead>
              <tr>
                <th scope="col">{dict.ccusage.sessionCol}</th>
                <th scope="col">{dict.ccusage.tokensCol}</th>
                <th scope="col">{dict.ccusage.usdCol}</th>
                <th scope="col">{dict.ccusage.modelsCol}</th>
                <th scope="col">{dict.ccusage.evidenceCol}</th>
              </tr>
            </thead>
            <tbody>
              {link.sessions.map((session) => {
                const sharedTags: string[] = [];
                if (session.isSharedAcrossGroups) {
                  sharedTags.push(dict.ccusage.sharedAcrossGroups);
                }
                if (session.isSharedAcrossBranches) {
                  sharedTags.push(dict.ccusage.sharedAcrossBranches);
                }
                if (session.isSharedAcrossProjects) {
                  sharedTags.push(dict.ccusage.sharedAcrossProjects);
                }

                return (
                  <tr key={session.matchKey}>
                    <td>
                      <div className="case-spend-session-cell">
                        <span className="agent">
                          <AgentGlyph agent={session.agentName} />
                          <span>{session.agentName}</span>
                        </span>
                        <code className="case-spend-id is-mono">
                          {session.rawSessionId}
                        </code>
                        {sharedTags.length > 0 && (
                          <div className="case-spend-tags">
                            {sharedTags.map((tag) => (
                              <span
                                key={tag}
                                className="signal-chip is-warning"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="is-mono">
                      {formatTokenCount(session.row.totalTokens, locale)}
                    </td>
                    <td className="is-mono">
                      <div>{formatCcusageRowUsd(session.row, dict)}</div>
                      {session.row.costState !== 'priced' && (
                        <small className="muted-text">
                          {dict.ccusage.rowCostStates[session.row.costState]}
                        </small>
                      )}
                    </td>
                    <td className="is-mono case-spend-models">
                      {session.row.modelsUsed.length > 0
                        ? session.row.modelsUsed.join(', ')
                        : '—'}
                    </td>
                    <td className="case-spend-evidence">
                      {session.fileSlots
                        .map((slot, idx) => {
                          const name = session.fileNames[idx] ?? '';
                          return `${dict.caseDetail.filePrefix} ${slot}${name ? ` · ${name}` : ''}`;
                        })
                        .join('; ')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted-text">{dict.ccusage.caseSpendNone}</p>
      )}

      {link && link.unmatchedReasons.length > 0 && (
        <ul className="case-spend-unmatched">
          {link.unmatchedReasons.map((reason) => (
            <li key={reason} className="small-note">
              {dict.ccusage.unmatchedReasons[reason]}
            </li>
          ))}
        </ul>
      )}

      <dl className="case-context-grid">
        <div>
          <dt>{dict.ccusage.caseResultsLabel}</dt>
          <dd>
            {resultParts.join(' · ')} ({dict.statuses[group.last.status]})
          </dd>
        </div>
        <div>
          <dt>{dict.ccusage.caseGitContextLabel}</dt>
          <dd className={gitParts.length > 0 ? 'is-mono' : ''}>
            {gitParts.length > 0
              ? gitParts.join(' · ')
              : dict.ccusage.caseGitUnknown}
          </dd>
        </div>
        <div>
          <dt>{dict.ccusage.caseLimitReasonLabel}</dt>
          <dd>{limitReasons.join(' ')}</dd>
        </div>
      </dl>
    </section>
  );
}

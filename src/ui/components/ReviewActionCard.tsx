/* SPDX-License-Identifier: MPL-2.0 */
import {
  renderFindingText,
  type FindingEvidenceRef,
  type FindingStatus,
  type TopNextAction,
} from '../../core/findings';
import type { CommandGroup, FileDiagnostic } from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import { getCaseSafeTitle } from '../utils';
import { StatusIcon, WarningIcon } from './Icons';

interface ReviewActionCardProps {
  action: TopNextAction;
  groups: readonly CommandGroup[];
  diagnostics: readonly FileDiagnostic[];
  isDemo: boolean;
  customLabels: Record<string, string>;
  locale: Locale;
  dict: Dictionary;
  onJumpToEvidence: (groupKey: string, evidence: FindingEvidenceRef | null) => void;
  onInspectDiagnostics: () => void;
}

function getFindingTone(status: FindingStatus): 'warning' | 'neutral' | 'success' {
  switch (status) {
    case 'observed':
      return 'warning';
    case 'insufficient_data':
      return 'warning';
    case 'not_found':
      return 'neutral';
  }
}

export function ReviewActionCard({
  action,
  groups,
  diagnostics,
  isDemo,
  customLabels,
  locale,
  dict,
  onJumpToEvidence,
  onInspectDiagnostics,
}: ReviewActionCardProps) {
  const hasDiagnostics = diagnostics.length > 0;
  if (
    action.kind === 'empty' &&
    action.externalCandidateCount === 0 &&
    !hasDiagnostics
  ) {
    return null;
  }

  const targetGroup =
    action.groupNumber !== null
      ? (groups.find((g) => g.number === action.groupNumber) ?? null)
      : null;

  const safeLabel = targetGroup
    ? getCaseSafeTitle(
        targetGroup,
        customLabels[targetGroup.key] ?? '',
        isDemo,
        dict
      )
    : undefined;

  const rendered = action.finding
    ? renderFindingText(action.finding, locale, safeLabel)
    : null;

  const isExternalOnly =
    action.kind === 'empty' && action.externalCandidateCount > 0;
  const hasRecognizedNoCommands =
    action.kind === 'empty' &&
    action.externalCandidateCount === 0 &&
    diagnostics.some((d) => d.status === 'no_commands');
  const isUnreadableOnly =
    action.kind === 'empty' &&
    action.externalCandidateCount === 0 &&
    !hasRecognizedNoCommands &&
    diagnostics.length > 0;

  let badgeText = rendered?.statusLabel ?? '';
  let badgeTone: 'warning' | 'neutral' | 'success' = action.finding
    ? getFindingTone(action.finding.status)
    : 'neutral';
  let titleText = rendered?.title ?? '';
  let summaryText = rendered?.whatToCheck ?? '';

  if (action.kind === 'caveat_only' && rendered) {
    titleText = dict.reviewAction.caveatHeading;
    summaryText = rendered.whatToCheck;
    badgeTone = 'neutral';
  } else if (action.kind === 'clean') {
    badgeText =
      locale === 'en'
        ? 'Not found in checked logs'
        : 'Не обнаружено в проверенных данных';
    badgeTone = 'success';
    titleText = dict.reviewAction.cleanHeading;
    summaryText = dict.reviewAction.cleanBody;
  } else if (isExternalOnly) {
    badgeText =
      locale === 'en' ? 'Insufficient data' : 'Недостаточно данных';
    badgeTone = 'warning';
    titleText = dict.reviewAction.externalOnlyHeading;
    summaryText = dict.reviewAction.externalOnlyBody;
  } else if (hasRecognizedNoCommands) {
    badgeText =
      locale === 'en' ? 'Not found in checked logs' : 'Не обнаружено в проверенных данных';
    badgeTone = 'neutral';
    titleText = dict.reviewAction.noCommandsHeading;
    summaryText = dict.reviewAction.noCommandsBody;
  } else if (isUnreadableOnly) {
    badgeText =
      locale === 'en' ? 'Insufficient data' : 'Недостаточно данных';
    badgeTone = 'warning';
    titleText = dict.reviewAction.unreadableHeading;
    summaryText = dict.reviewAction.unreadableBody;
  }

  const canJumpToGroup = Boolean(targetGroup);
  const showDiagnosticsButton =
    !canJumpToGroup &&
    (action.externalCandidateCount > 0 ||
      hasRecognizedNoCommands ||
      isUnreadableOnly);

  const showSecondaryExternal =
    action.externalCandidateCount > 0 &&
    action.finding?.ruleId !== 'LN-R05-external-unconfirmed' &&
    !isExternalOnly;

  return (
    <section
      className={`review-action-card is-tone-${badgeTone}`}
      aria-label={dict.reviewAction.ariaLabel}
    >
      <div className="review-action-main">
        <div className="review-action-meta">
          <span className="review-action-eyebrow">{dict.reviewAction.eyebrow}</span>
          {badgeText && (
            <span className={`status-badge is-compact tone-${badgeTone}`}>
              {badgeTone === 'success' ? (
                <StatusIcon status="ok" size={12} />
              ) : (
                <WarningIcon size={12} />
              )}
              <span>{badgeText}</span>
            </span>
          )}
          {action.openCheckCount > 0 && (
            <span className="review-action-count">
              {dict.reviewAction.openCountLabel}: {action.openCheckCount}
            </span>
          )}
          {action.externalCandidateCount > 0 && (
            <span className="review-action-count is-warning">
              {dict.reviewAction.externalCountLabel}: {action.externalCandidateCount}
            </span>
          )}
        </div>

        <h2 className="review-action-title">{titleText}</h2>
        <p className="review-action-body">{summaryText}</p>

        {action.usedCcusageTieBreak && (
          <p className="review-action-note">{dict.reviewAction.ccusageTieBreakNote}</p>
        )}

        {showSecondaryExternal && (
          <div className="review-action-secondary">
            <span>
              {dict.reviewAction.externalSecondaryPrefix}{' '}
              <strong>{action.externalCandidateCount}</strong>{' '}
              {dict.reviewAction.externalSecondarySuffix}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onInspectDiagnostics}
            >
              {dict.reviewAction.inspectDiagnostics}
            </button>
          </div>
        )}
      </div>

      <div className="review-action-cta">
        {canJumpToGroup && targetGroup && (
          <button
            type="button"
            className="btn btn-accent-outline btn-sm"
            onClick={() => onJumpToEvidence(targetGroup.key, action.primaryEvidence)}
          >
            {dict.reviewAction.jumpToEvidence}
          </button>
        )}
        {showDiagnosticsButton && (
          <button
            type="button"
            className="btn btn-accent-outline btn-sm"
            onClick={onInspectDiagnostics}
          >
            {dict.reviewAction.inspectDiagnostics}
          </button>
        )}
      </div>
    </section>
  );
}

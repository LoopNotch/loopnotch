/* SPDX-License-Identifier: MPL-2.0 */
import {
  ALLOWED_AGENTS,
  type AgentName,
  type CaseClassification,
  type CheckAssessment,
  type CommandGroup,
  type CompoundCheckHint,
  type VerifiedCheckRef,
} from '../core/types';
import type { Locale } from '../i18n/index';
import type {
  HandoffCaseBadge,
  SafeCaseFact,
  SafeCheckRow,
  SafeCompoundCheckHintSummary,
  SafeErrorClusterFact,
  SafeVerifiedCheckFact,
} from './types';

export const UNKNOWN_AGENT_LABEL = 'другой инструмент';
export const UNKNOWN_AGENT_LABEL_EN = 'another tool';

export function sanitizeAgentName(agent: string, locale: Locale = 'ru'): string {
  if ((ALLOWED_AGENTS as readonly string[]).includes(agent)) {
    return agent as AgentName;
  }
  return locale === 'en' ? UNKNOWN_AGENT_LABEL_EN : UNKNOWN_AGENT_LABEL;
}

function sanitizeCustomLabel(customLabel?: string): string {
  return (customLabel ?? '').replace(/\s+/g, ' ').trim();
}

function buildSafeLabel(
  groupNumber: number,
  customLabel?: string,
  locale: Locale = 'ru'
): { defaultLabel: string; customLabel: string; safeLabel: string } {
  const defaultLabel = locale === 'en' ? `command ${groupNumber}` : `команда ${groupNumber}`;
  const cleanCustom = sanitizeCustomLabel(customLabel);
  const safeLabel = cleanCustom ? `${cleanCustom} (${defaultLabel})` : defaultLabel;
  return { defaultLabel, customLabel: cleanCustom, safeLabel };
}

export function mapClassificationToBadge(
  classification: CaseClassification,
  regressedAfterSuccess = false
): HandoffCaseBadge {
  switch (classification) {
    case 'repeated_error':
      return 'repeated_error';
    case 'regressed_after_success':
      return 'regressed_after_success';
    case 'ambiguous_order':
      return 'ambiguous_order';
    case 'cross_branch_unconfirmed':
      return 'cross_branch_unconfirmed';
    case 'different_errors':
      return 'different_errors';
    case 'single_error_repeat':
      return regressedAfterSuccess ? 'regressed_after_success' : 'different_errors';
    case 'recovered_after_error':
      return 'recovered_after_error';
    case 'unknown_latest':
      return 'unknown_latest';
    case 'canceled_latest':
      return 'canceled_latest';
    case 'routine_success':
      return 'routine_success';
    case 'single_run':
      return 'single_run';
  }
}

export function toSafeCaseFact(
  group: CommandGroup,
  customLabel?: string,
  locale: Locale = 'ru'
): SafeCaseFact {
  const { defaultLabel, customLabel: cleanCustom, safeLabel } = buildSafeLabel(
    group.number,
    customLabel,
    locale
  );

  const agents: string[] = [];
  for (const agent of group.agents) {
    const safeAgent = sanitizeAgentName(agent, locale);
    if (!agents.includes(safeAgent)) {
      agents.push(safeAgent);
    }
  }

  const errorClusters: SafeErrorClusterFact[] = (group.errorClusters ?? []).map((cluster) => ({
    id: cluster.id,
    count: cluster.count,
    sessionCount: cluster.sessionCount,
  }));

  return {
    groupKey: group.key,
    groupNumber: group.number,
    projectId: group.projectId,
    safeLabel,
    defaultLabel,
    customLabel: cleanCustom,
    badge: mapClassificationToBadge(group.classification, group.regressedAfterSuccess),
    classification: group.classification,
    totalRuns: group.runs.length,
    sessionCount: group.sessionCount,
    crossSession: group.cross,
    agents,
    lastAgent: sanitizeAgentName(group.last.agent, locale),
    lastStatus: group.last.status,
    failCount: group.failCount,
    passCount: group.passCount,
    unknownCount: group.unknownCount,
    canceledCount: group.canceledCount,
    matchedErrorCount: group.matchedErrorCount,
    errorClusters,
    clusterCount: group.clusterCount ?? errorClusters.length,
    successBetweenFailures: group.successBetweenFailures,
    regressedAfterSuccess: group.regressedAfterSuccess,
    recoveredAfterFailure: group.recoveredAfterFailure,
    successOnDifferentBranch: group.successOnDifferentBranch ?? false,
    passedOnDifferentBranch: group.passedOnDifferentBranch ?? false,
    recoveryBranchComparison: group.recoveryBranchComparison ?? null,
    recoveryBranchMissingSide: group.recoveryBranchMissingSide ?? null,
    regressionBranchComparison: group.regressionBranchComparison ?? null,
    regressionBranchMissingSide: group.regressionBranchMissingSide ?? null,
    hasMixedBranches: group.hasMixedBranches ?? false,
    freshness: group.freshness ?? null,
    hasParallelRuns: group.hasParallelRuns ?? false,
    hasAmbiguousOrder: group.hasAmbiguousOrder ?? false,
    hasTruncatedError: group.hasTruncatedError,
    hasEmptyError: group.hasEmptyError,
    hasTooLargeError: group.hasTooLargeError ?? false,
    unlinkedCwdMismatchCount: group.unlinkedCwdMismatch?.count ?? 0,
    unlinkedCwdMismatchChronology: group.unlinkedCwdMismatch?.chronology ?? null,
    isVerificationCheck: group.isVerificationCheck,
  };
}

export function toSafeVerifiedCheckFact(
  check: VerifiedCheckRef,
  customLabel?: string,
  locale: Locale = 'ru'
): SafeVerifiedCheckFact {
  const { safeLabel } = buildSafeLabel(check.groupNumber, customLabel, locale);

  return {
    safeLabel,
    groupNumber: check.groupNumber,
    agent: sanitizeAgentName(check.agent, locale),
    projectId: check.projectId,
    branchKnown: typeof check.gitBranch === 'string' && check.gitBranch.trim() !== '',
    freshness: check.freshness ?? null,
    successOnDifferentBranch: check.successOnDifferentBranch ?? false,
    recoveryBranchComparison: check.recoveryBranchComparison ?? null,
    recoveryBranchMissingSide: check.recoveryBranchMissingSide ?? null,
    ...(check.ambiguousOrder ? { ambiguousOrder: true } : {}),
    ...(check.unlinkedCwdMismatch
      ? { unlinkedCwdMismatchChronology: check.unlinkedCwdMismatch.chronology }
      : {}),
  };
}

export function toSafeCheckRow(
  check: CheckAssessment,
  customLabel?: string,
  locale: Locale = 'ru'
): SafeCheckRow {
  const { customLabel: cleanCustom, safeLabel } = buildSafeLabel(
    check.groupNumber,
    customLabel,
    locale
  );

  return {
    safeLabel,
    customLabel: cleanCustom,
    groupNumber: check.groupNumber,
    projectId: check.projectId,
    lastStatus: check.lastStatus,
    lastAgent: sanitizeAgentName(check.lastAgent, locale),
    freshness: check.freshness,
    successOnDifferentBranch: check.successOnDifferentBranch,
    recoveryBranchComparison: check.recoveryBranchComparison ?? null,
    recoveryBranchMissingSide: check.recoveryBranchMissingSide ?? null,
    uncommittedCaveat: check.uncommittedCaveat,
    hasAmbiguousOrder: Boolean(check.hasAmbiguousOrder),
    unlinkedCwdMismatchCount: check.unlinkedCwdMismatch?.count ?? 0,
    unlinkedCwdMismatchChronology: check.unlinkedCwdMismatch?.chronology ?? null,
  };
}

export function toSafeCompoundCheckHintSummary(
  hints: readonly CompoundCheckHint[],
  customLabels?: Record<string, string>,
  groupKeyByNumber?: ReadonlyMap<number, string>,
  locale: Locale = 'ru'
): SafeCompoundCheckHintSummary | null {
  if (hints.length === 0) {
    return null;
  }

  let canceledCount = 0;
  const commandNumberSet = new Set<number>();
  for (const h of hints) {
    if (h.status === 'canceled') {
      canceledCount++;
    }
    commandNumberSet.add(h.groupNumber);
  }

  const commandNumbers = [...commandNumberSet].sort((a, b) => a - b);
  const safeLabels = commandNumbers.map((groupNumber) => {
    const groupKey = groupKeyByNumber?.get(groupNumber);
    const customLabel = groupKey ? customLabels?.[groupKey] : undefined;
    return buildSafeLabel(groupNumber, customLabel, locale).safeLabel;
  });

  return {
    recordCount: hints.length,
    canceledCount,
    commandNumbers,
    safeLabels,
  };
}

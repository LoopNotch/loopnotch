/* SPDX-License-Identifier: MPL-2.0 */
import type { AnalysisReport, CommandGroup } from '../core/types';
import type { Locale } from '../i18n/index';
import { toSafeCaseFact, toSafeCheckRow, toSafeVerifiedCheckFact } from './safeView';
import { resolveSelectedGroups } from './selection';
import type {
  HandoffFactBundle,
  HandoffSelectionState,
  SafeCheckRow,
  SafeVerifiedCheckFact,
} from './types';

export function buildCaseFactBundle(
  group: CommandGroup,
  options?: {
    taskGoal?: string;
    customLabel?: string;
    locale?: Locale;
    externalCandidateCount?: number;
    externalDispatchErrorCount?: number;
  }
): HandoffFactBundle {
  const locale = options?.locale ?? 'ru';
  const safeCase = toSafeCaseFact(group, options?.customLabel, locale);
  const verifiedChecks: SafeVerifiedCheckFact[] = [];

  if (group.projectLastVerifiedCheck && group.projectLastVerifiedCheck.groupNumber > 0) {
    const checkCustom =
      group.projectLastVerifiedCheck.groupKey === group.key ? options?.customLabel : undefined;
    verifiedChecks.push(
      toSafeVerifiedCheckFact(group.projectLastVerifiedCheck, checkCustom, locale)
    );
  }

  const checks: SafeCheckRow[] = [];
  if (group.isVerificationCheck && group.freshness !== null) {
    checks.push({
      safeLabel: safeCase.safeLabel,
      customLabel: safeCase.customLabel,
      groupNumber: group.number,
      projectId: group.projectId,
      lastStatus: group.last.status,
      lastAgent: safeCase.lastAgent,
      freshness: group.freshness,
      successOnDifferentBranch: safeCase.successOnDifferentBranch,
      recoveryBranchComparison: safeCase.recoveryBranchComparison,
      recoveryBranchMissingSide: safeCase.recoveryBranchMissingSide,
      uncommittedCaveat: true,
      hasAmbiguousOrder: safeCase.hasAmbiguousOrder,
    });
  }

  const hasCrossBranchUnconfirmed =
    safeCase.classification === 'cross_branch_unconfirmed' || safeCase.successOnDifferentBranch;
  const hasTruncatedData = safeCase.hasTruncatedError || group.hasTooLargeError;
  const hasIncompleteData =
    safeCase.hasAmbiguousOrder ||
    safeCase.unknownCount > 0 ||
    safeCase.canceledCount > 0 ||
    safeCase.hasEmptyError ||
    hasTruncatedData;

  return {
    level: 'case',
    projectIds: [group.projectId],
    multipleProjectsMixed: false,
    taskGoal: (options?.taskGoal ?? '').trim(),
    cases: [safeCase],
    verifiedChecks,
    checks,
    hasCrossBranchUnconfirmed,
    hasIncompleteData,
    hasTruncatedData,
    externalCandidateCount: Math.max(0, Math.trunc(options?.externalCandidateCount ?? 0)),
    externalDispatchErrorCount: Math.max(
      0,
      Math.trunc(options?.externalDispatchErrorCount ?? 0)
    ),
    singleCase: safeCase,
  };
}

export function buildReportFactBundle(
  report: AnalysisReport,
  selection: HandoffSelectionState,
  options?: {
    taskGoal?: string;
    customLabels?: Record<string, string>;
    locale?: Locale;
    externalCandidateCount?: number;
    externalDispatchErrorCount?: number;
  }
): HandoffFactBundle {
  const locale = options?.locale ?? 'ru';
  const customLabels = options?.customLabels ?? {};
  const selectedGroups = resolveSelectedGroups(report, selection);
  const cases = selectedGroups.map((g) => toSafeCaseFact(g, customLabels[g.key], locale));

  const projectIdSet = new Set<number>();
  for (const c of cases) {
    projectIdSet.add(c.projectId);
  }
  if (projectIdSet.size === 0 && typeof selection.selectedProjectId === 'number') {
    projectIdSet.add(selection.selectedProjectId);
  }
  const projectIds = [...projectIdSet].sort((a, b) => a - b);

  const verifiedChecks: SafeVerifiedCheckFact[] = [];
  const seenCheckKeys = new Set<string>();
  const checks: SafeCheckRow[] = [];
  const seenCheckRowKeys = new Set<string>();

  for (const project of report.projects) {
    if (!projectIdSet.has(project.projectId)) continue;

    const check = project.lastVerifiedCheck;
    if (check && check.groupNumber > 0) {
      const dedupeKey = `${check.projectId}:${check.groupNumber}`;
      if (!seenCheckKeys.has(dedupeKey)) {
        seenCheckKeys.add(dedupeKey);
        verifiedChecks.push(
          toSafeVerifiedCheckFact(check, customLabels[check.groupKey], locale)
        );
      }
    }

    for (const assessment of project.checks ?? []) {
      const rowKey = `${assessment.projectId}:${assessment.groupNumber}`;
      if (seenCheckRowKeys.has(rowKey)) continue;
      seenCheckRowKeys.add(rowKey);
      checks.push(toSafeCheckRow(assessment, customLabels[assessment.groupKey], locale));
    }
  }

  const hasCrossBranchUnconfirmed =
    cases.some(
      (c) => c.classification === 'cross_branch_unconfirmed' || c.successOnDifferentBranch
    ) || checks.some((chk) => chk.successOnDifferentBranch);

  const hasTruncatedData =
    cases.some((c) => c.hasTruncatedError) || selectedGroups.some((g) => g.hasTooLargeError);
  const hasIncompleteData =
    cases.some(
      (c) =>
        c.hasAmbiguousOrder || c.unknownCount > 0 || c.canceledCount > 0 || c.hasEmptyError
    ) || hasTruncatedData;

  return {
    level: 'report',
    projectIds,
    multipleProjectsMixed:
      selection.allowMixProjects && new Set(cases.map((c) => c.projectId)).size > 1,
    taskGoal: (options?.taskGoal ?? '').trim(),
    cases,
    verifiedChecks,
    checks,
    hasCrossBranchUnconfirmed,
    hasIncompleteData,
    hasTruncatedData,
    externalCandidateCount: Math.max(0, Math.trunc(options?.externalCandidateCount ?? 0)),
    externalDispatchErrorCount: Math.max(
      0,
      Math.trunc(options?.externalDispatchErrorCount ?? 0)
    ),
    singleCase: cases.length === 1 ? cases[0]! : null,
  };
}

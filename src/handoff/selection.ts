/* SPDX-License-Identifier: MPL-2.0 */
import type { AnalysisReport, CommandGroup } from '../core/types';
import type { HandoffSelectionState } from './types';

function needsAttentionByDefault(group: CommandGroup): boolean {
  return (
    group.last.status === 'error' ||
    group.classification === 'cross_branch_unconfirmed' ||
    (group.recoveryBranchComparison === 'unknown' &&
      (group.recoveryBranchMissingSide === 'pass' ||
        group.recoveryBranchMissingSide === 'error')) ||
    Boolean(group.unlinkedCwdMismatch && group.unlinkedCwdMismatch.count > 0)
  );
}

export function getDefaultSelection(
  report: AnalysisReport,
  preferredProjectId?: number
): HandoffSelectionState {
  if (report.projects.length === 0 || report.groups.length === 0) {
    return {
      selectedProjectId: report.projects[0]?.projectId ?? 1,
      allowMixProjects: false,
      selectedGroupKeys: [],
    };
  }

  const hasPreferred =
    preferredProjectId !== undefined &&
    report.projects.some((p) => p.projectId === preferredProjectId);

  let targetProjectId: number;
  if (hasPreferred) {
    targetProjectId = preferredProjectId!;
  } else {
    const firstUnresolved = report.groups.find(needsAttentionByDefault);
    targetProjectId = firstUnresolved ? firstUnresolved.projectId : report.projects[0]!.projectId;
  }

  const selectedGroupKeys = report.groups
    .filter((g) => g.projectId === targetProjectId && needsAttentionByDefault(g))
    .map((g) => g.key);

  return {
    selectedProjectId: targetProjectId,
    allowMixProjects: false,
    selectedGroupKeys,
  };
}

export function resolveSelectedGroups(
  report: AnalysisReport,
  selection: HandoffSelectionState
): CommandGroup[] {
  const selectedKeys = new Set(selection.selectedGroupKeys);
  const matched = report.groups.filter((g) => selectedKeys.has(g.key));

  if (selection.allowMixProjects) {
    return matched;
  }

  const allowedProjectId =
    typeof selection.selectedProjectId === 'number'
      ? selection.selectedProjectId
      : matched[0]?.projectId ?? report.projects[0]?.projectId;

  if (allowedProjectId === undefined) {
    return [];
  }

  return matched.filter((g) => g.projectId === allowedProjectId);
}

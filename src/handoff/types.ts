/* SPDX-License-Identifier: MPL-2.0 */
import type {
  BranchComparison,
  CaseClassification,
  CheckFreshness,
  MissingBranchSide,
  RunStatus,
  UnlinkedCwdMismatchChronology,
} from '../core/types';

export type HandoffPresetId = 'brief' | 'checklist' | 'continuation_prompt';

export type HandoffLevel = 'case' | 'report';

export type HandoffCaseBadge =
  | 'repeated_error'
  | 'regressed_after_success'
  | 'ambiguous_order'
  | 'cross_branch_unconfirmed'
  | 'different_errors'
  | 'recovered_after_error'
  | 'unknown_latest'
  | 'canceled_latest'
  | 'routine_success'
  | 'single_run';

export interface SafeErrorClusterFact {
  id: number;
  count: number;
  sessionCount: number;
}

export interface SafeCaseFact {
  groupKey: string;
  groupNumber: number;
  projectId: number;
  safeLabel: string;
  defaultLabel: string;
  customLabel: string;
  badge: HandoffCaseBadge;
  classification: CaseClassification;
  totalRuns: number;
  sessionCount: number;
  crossSession: boolean;
  agents: string[];
  lastAgent: string;
  lastStatus: RunStatus;
  failCount: number;
  passCount: number;
  unknownCount: number;
  canceledCount: number;
  matchedErrorCount: number;
  errorClusters: SafeErrorClusterFact[];
  clusterCount: number;
  successBetweenFailures: boolean;
  regressedAfterSuccess: boolean;
  recoveredAfterFailure: boolean;
  successOnDifferentBranch: boolean;
  passedOnDifferentBranch: boolean;
  recoveryBranchComparison: BranchComparison | null;
  recoveryBranchMissingSide: MissingBranchSide;
  regressionBranchComparison: BranchComparison | null;
  regressionBranchMissingSide: MissingBranchSide;
  hasMixedBranches: boolean;
  freshness: CheckFreshness | null;
  hasParallelRuns: boolean;
  hasAmbiguousOrder: boolean;
  hasTruncatedError: boolean;
  hasEmptyError: boolean;
  hasTooLargeError: boolean;
  unlinkedCwdMismatchCount: number;
  unlinkedCwdMismatchChronology: UnlinkedCwdMismatchChronology | null;
  isVerificationCheck: boolean;
}

export interface SafeVerifiedCheckFact {
  safeLabel: string;
  groupNumber: number;
  agent: string;
  projectId: number;
  branchKnown: boolean;
  freshness: CheckFreshness | null;
  successOnDifferentBranch: boolean;
  recoveryBranchComparison: BranchComparison | null;
  recoveryBranchMissingSide: MissingBranchSide;
  ambiguousOrder?: boolean;
  unlinkedCwdMismatchChronology?: UnlinkedCwdMismatchChronology | null;
}

export interface SafeCheckRow {
  safeLabel: string;
  customLabel: string;
  groupNumber: number;
  projectId: number;
  lastStatus: RunStatus;
  lastAgent: string;
  freshness: CheckFreshness;
  successOnDifferentBranch: boolean;
  recoveryBranchComparison: BranchComparison | null;
  recoveryBranchMissingSide: MissingBranchSide;
  uncommittedCaveat: boolean;
  hasAmbiguousOrder: boolean;
  unlinkedCwdMismatchCount: number;
  unlinkedCwdMismatchChronology: UnlinkedCwdMismatchChronology | null;
}

export interface SafeCompoundCheckHintSummary {
  recordCount: number;
  canceledCount: number;
  commandNumbers: number[];
  safeLabels: string[];
}

export interface HandoffFactBundle {
  level: HandoffLevel;
  projectIds: number[];
  multipleProjectsMixed: boolean;
  taskGoal: string;
  cases: SafeCaseFact[];
  verifiedChecks: SafeVerifiedCheckFact[];
  checks: SafeCheckRow[];
  hasCrossBranchUnconfirmed: boolean;
  hasIncompleteData: boolean;
  hasTruncatedData: boolean;
  externalCandidateCount?: number;
  externalDispatchErrorCount?: number;
  compoundCheckHints?: SafeCompoundCheckHintSummary | null;
  singleCase: SafeCaseFact | null;
}

export type SecretCategory =
  | 'api_key'
  | 'jwt_token'
  | 'bearer_token'
  | 'private_key'
  | 'connection_string'
  | 'sensitive_assignment';

export interface SecretFinding {
  category: SecretCategory;
  label: string;
  count: number;
}

export interface SecretCheckResult {
  hasFindings: boolean;
  totalMatches: number;
  findings: SecretFinding[];
}

export interface DraftEntry {
  text: string;
  baseText: string;
  isDirty: boolean;
  preset: HandoffPresetId;
}

export interface ClipboardResult {
  ok: boolean;
  method: 'clipboard_api' | 'exec_command' | 'manual_select';
  message: string;
}

export interface HandoffSelectionState {
  selectedProjectId: number | 'all';
  allowMixProjects: boolean;
  selectedGroupKeys: string[];
}

export interface DraftStore {
  getTaskGoal(): string;
  setTaskGoal(goal: string): void;
  getCustomLabel(groupKey: string): string;
  setCustomLabel(groupKey: string, label: string): void;
  getCustomLabelsRecord(): Record<string, string>;
  getDraft(draftKey: string): DraftEntry | null;
  syncGenerated(
    draftKey: string,
    preset: HandoffPresetId,
    generatedText: string
  ): {
    entry: DraftEntry;
    pendingRegeneration: boolean;
    pendingText: string | null;
  };
  updateManualText(draftKey: string, preset: HandoffPresetId, text: string): DraftEntry;
  applyRegeneration(draftKey: string): DraftEntry | null;
  keepManualEdits(draftKey: string): void;
  resetToGenerated(draftKey: string): DraftEntry | null;
  hasPendingRegeneration(draftKey: string): boolean;
  clearAll(): void;
}

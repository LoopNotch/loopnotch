/* SPDX-License-Identifier: MPL-2.0 */
import type { CcusageMatchSummary, CcusageSortMode } from '../ccusage/types';
import type { Locale } from '../i18n/index';
import { isProvablyAfter } from './analyze';
import { fnv1aHash } from './normalize';
import type {
  AnalysisReport,
  CommandGroup,
  ExternalRunCandidate,
  RunEvent,
} from './types';

export const FINDINGS_RULE_VERSION = '1.0.0';

export type FindingRuleId =
  | 'LN-R01-branch-verification'
  | 'LN-R02-commit-applicability'
  | 'LN-R03-repeated-failure'
  | 'LN-R04-unconfirmed-outcome'
  | 'LN-R05-external-unconfirmed';

export type FindingStatus = 'observed' | 'not_found' | 'insufficient_data';

export type FindingPriorityTier = 10 | 20 | 30 | 35 | 40 | 50 | 60;

export interface FindingEvidenceRef {
  kind: 'run' | 'external_candidate' | 'unlinked_call';
  groupNumber: number | null;
  runIndex: number | null;
  fileSlot: number;
  callRef: string;
  resultRef: string | null;
  role:
    | 'failure'
    | 'pass'
    | 'unconfirmed_run'
    | 'canceled_run'
    | 'commit_reference'
    | 'external_request'
    | 'unlinked_call';
  startedAt: number;
}

export interface ReviewFindingMetrics {
  failCount?: number;
  matchedErrorCount?: number;
  clusterCount?: number;
  sessionCount?: number;
  unconfirmedFailingBranchCount?: number;
  branchConfirmed?: boolean;
  externalCandidateCount?: number;
  toolName?: string;
  hasExplicitCwdOverride?: boolean;
  hasKnownParentBranch?: boolean;
  queuedCount?: number;
  acceptedCount?: number;
  dispatchErrorCount?: number;
  unpairedCount?: number;
  noResultCount?: number;
  unlinkedCwdMismatchCount?: number;
  isVerificationCheck?: boolean;
}

export interface ReviewFinding {
  id: string;
  ruleId: FindingRuleId;
  ruleVersion: string;
  caseId: string;
  projectId: number | null;
  groupNumber: number | null;
  status: FindingStatus;
  tier: FindingPriorityTier;
  isOpen: boolean;
  conditionCode: string;
  reasonCode: string;
  missingDataCode: string | null;
  nextActionCode: string;
  evidenceRefs: FindingEvidenceRef[];
  metrics: ReviewFindingMetrics;
}

export interface ReviewEvaluation {
  findings: ReviewFinding[];
  byGroupNumber: Record<number, ReviewFinding[]>;
  externalFindings: ReviewFinding[];
  openGroupNumbers: number[];
  singleRunOpenCount: number;
  externalCandidateCount: number;
  externalDispatchErrorCount: number;
  deduplicatedExternalCandidates: ExternalRunCandidate[];
}

export type TopNextActionKind =
  | 'open_finding'
  | 'caveat_only'
  | 'clean'
  | 'empty';

export interface TopNextAction {
  kind: TopNextActionKind;
  finding: ReviewFinding | null;
  groupNumber: number | null;
  primaryEvidence: FindingEvidenceRef | null;
  usedCcusageTieBreak: boolean;
  openCheckCount: number;
  externalCandidateCount: number;
  externalFinding: ReviewFinding | null;
}

export interface RenderedFindingText {
  statusLabel: string;
  title: string;
  condition: string;
  whatIsVisible: string;
  whatIsUnknown: string;
  whatToCheck: string;
  missingDataNote: string | null;
}

function normBranch(b?: string | null): string | null {
  return typeof b === 'string' && b.trim() ? b.trim() : null;
}

function outcomeTime(e: RunEvent): number {
  return e.completedAt !== null && e.completedAt >= e.startedAt
    ? e.completedAt
    : e.startedAt;
}

function isUnknownRecoveryBranch(group: CommandGroup): boolean {
  return (
    group.recoveryBranchComparison === 'unknown' &&
    (group.recoveryBranchMissingSide === 'pass' ||
      group.recoveryBranchMissingSide === 'error')
  );
}

interface OrderedRunEntry {
  run: RunEvent;
  runIndex: number;
}

interface BranchRecoveryEvidence {
  branch: string;
  errorsOnB: OrderedRunEntry[];
  lastErr: OrderedRunEntry;
  lastErrOrderPos: number;
  sameBranchPass: OrderedRunEntry | null;
  unknownBranchPass: OrderedRunEntry | null;
  differentBranchPass: OrderedRunEntry | null;
}

function compareOptionalOrder(a?: number | null, b?: number | null): number {
  const aFinite = typeof a === 'number' && Number.isFinite(a);
  const bFinite = typeof b === 'number' && Number.isFinite(b);
  if (aFinite && bFinite) {
    return a - b;
  }
  if (aFinite !== bFinite) {
    return aFinite ? -1 : 1;
  }
  return 0;
}

function sortRunsByCompletionWithIndex(
  runs: readonly RunEvent[]
): OrderedRunEntry[] {
  return runs
    .map((run, runIndex) => ({ run, runIndex }))
    .sort((a, b) => {
      const aOut = outcomeTime(a.run);
      const bOut = outcomeTime(b.run);
      if (aOut !== bOut) return aOut - bOut;
      if (a.run.startedAt !== b.run.startedAt) return a.run.startedAt - b.run.startedAt;
      const sidDiff = a.run.sessionId.localeCompare(b.run.sessionId);
      if (sidDiff !== 0) return sidDiff;
      const hashDiff = (a.run.fileHash ?? '').localeCompare(b.run.fileHash ?? '');
      if (hashDiff !== 0) return hashDiff;
      if (a.run.fileHash && a.run.fileHash === b.run.fileHash) {
        const callOrderDiff = compareOptionalOrder(a.run.callOrder, b.run.callOrder);
        if (callOrderDiff !== 0) return callOrderDiff;
        const resultOrderDiff = compareOptionalOrder(a.run.resultOrder, b.run.resultOrder);
        if (resultOrderDiff !== 0) return resultOrderDiff;
      }
      const callDiff = a.run.callId.localeCompare(b.run.callId);
      if (callDiff !== 0) return callDiff;
      return a.runIndex - b.runIndex;
    });
}

function pushUniqueRunRef(
  refs: FindingEvidenceRef[],
  seen: Set<string>,
  groupNumber: number,
  entry: OrderedRunEntry,
  role: FindingEvidenceRef['role']
): boolean {
  const key = `${entry.runIndex}:${role}`;
  if (seen.has(key)) return false;
  seen.add(key);
  refs.push(makeRunRef(groupNumber, entry.runIndex, entry.run, role));
  return true;
}

function makeRunRef(
  groupNumber: number,
  runIndex: number,
  run: RunEvent,
  role: FindingEvidenceRef['role']
): FindingEvidenceRef {
  return {
    kind: 'run',
    groupNumber,
    runIndex,
    fileSlot: run.fileSlot,
    callRef: run.callRef,
    resultRef: run.resultRef,
    role,
    startedAt: run.startedAt,
  };
}

function makeFinding(params: {
  ruleId: FindingRuleId;
  caseId: string;
  projectId: number | null;
  groupNumber: number | null;
  status: FindingStatus;
  tier: FindingPriorityTier;
  isOpen: boolean;
  conditionCode: string;
  reasonCode: string;
  missingDataCode?: string | null;
  nextActionCode: string;
  evidenceRefs: FindingEvidenceRef[];
  metrics?: ReviewFindingMetrics;
}): ReviewFinding {
  return {
    id: `${params.ruleId}@${FINDINGS_RULE_VERSION}:${params.caseId}`,
    ruleId: params.ruleId,
    ruleVersion: FINDINGS_RULE_VERSION,
    caseId: params.caseId,
    projectId: params.projectId,
    groupNumber: params.groupNumber,
    status: params.status,
    tier: params.tier,
    isOpen: params.isOpen,
    conditionCode: params.conditionCode,
    reasonCode: params.reasonCode,
    missingDataCode: params.missingDataCode ?? null,
    nextActionCode: params.nextActionCode,
    evidenceRefs: params.evidenceRefs,
    metrics: params.metrics ?? {},
  };
}

function analyzeBranchRecoveryEvidence(ordered: OrderedRunEntry[]): {
  branches: BranchRecoveryEvidence[];
  unknownErrors: OrderedRunEntry[];
} {
  const errorsByBranch = new Map<string, { errorsOnB: OrderedRunEntry[]; lastErrOrderPos: number }>();
  const unknownErrors: OrderedRunEntry[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i]!;
    if (item.run.status !== 'error') continue;
    const b = normBranch(item.run.gitBranch);
    if (b === null) {
      unknownErrors.push(item);
      continue;
    }
    let entry = errorsByBranch.get(b);
    if (!entry) {
      entry = { errorsOnB: [], lastErrOrderPos: i };
      errorsByBranch.set(b, entry);
    }
    entry.errorsOnB.push(item);
    entry.lastErrOrderPos = i;
  }

  const branches: BranchRecoveryEvidence[] = [];
  for (const [branch, { errorsOnB, lastErrOrderPos }] of errorsByBranch) {
    const lastErr = errorsOnB[errorsOnB.length - 1]!;
    let sameBranchPass: OrderedRunEntry | null = null;
    let unknownBranchPass: OrderedRunEntry | null = null;
    let differentBranchPass: OrderedRunEntry | null = null;

    for (let i = ordered.length - 1; i >= 0; i--) {
      const item = ordered[i]!;
      if (item.run.status !== 'ok') continue;
      if (!errorsOnB.every((err) => isProvablyAfter(item.run, err.run))) continue;
      const pb = normBranch(item.run.gitBranch);
      if (pb === branch) {
        if (!sameBranchPass) sameBranchPass = item;
      } else if (pb === null) {
        if (!unknownBranchPass) unknownBranchPass = item;
      } else if (!differentBranchPass) {
        differentBranchPass = item;
      }
      if (sameBranchPass && unknownBranchPass && differentBranchPass) {
        break;
      }
    }

    branches.push({
      branch,
      errorsOnB,
      lastErr,
      lastErrOrderPos,
      sameBranchPass,
      unknownBranchPass,
      differentBranchPass,
    });
  }

  branches.sort(
    (a, b) => a.lastErrOrderPos - b.lastErrOrderPos || a.branch.localeCompare(b.branch)
  );

  return { branches, unknownErrors };
}

function findConfirmingPassForUnknownErrors(
  ordered: OrderedRunEntry[],
  unknownErrors: OrderedRunEntry[],
  lastEntry: OrderedRunEntry | undefined,
  wantKnownBranch: boolean
): OrderedRunEntry | null {
  const matchesBranch = (run: RunEvent) =>
    wantKnownBranch
      ? normBranch(run.gitBranch) !== null
      : normBranch(run.gitBranch) === null;

  if (
    lastEntry &&
    lastEntry.run.status === 'ok' &&
    matchesBranch(lastEntry.run) &&
    unknownErrors.every((e) => isProvablyAfter(lastEntry.run, e.run))
  ) {
    return lastEntry;
  }

  for (let i = ordered.length - 1; i >= 0; i--) {
    const item = ordered[i]!;
    if (
      item.run.status === 'ok' &&
      matchesBranch(item.run) &&
      unknownErrors.every((e) => isProvablyAfter(item.run, e.run))
    ) {
      return item;
    }
  }

  const latestUnknownErr = unknownErrors[unknownErrors.length - 1] ?? null;
  if (latestUnknownErr) {
    for (let i = ordered.length - 1; i >= 0; i--) {
      const item = ordered[i]!;
      if (
        item.run.status === 'ok' &&
        matchesBranch(item.run) &&
        isProvablyAfter(item.run, latestUnknownErr.run)
      ) {
        return item;
      }
    }
  }

  return lastEntry ?? null;
}

function findLatestCommitReference(
  report: AnalysisReport,
  projectId: number,
  targetCommit: string
): FindingEvidenceRef | null {
  const normTarget = targetCommit.trim().toLowerCase();
  if (!normTarget) return null;

  let best: { ref: FindingEvidenceRef; outTime: number } | null = null;
  for (const g of report.groups) {
    if (g.projectId !== projectId) continue;
    for (let idx = 0; idx < g.runs.length; idx++) {
      const r = g.runs[idx]!;
      const rc = typeof r.gitCommit === 'string' ? r.gitCommit.trim().toLowerCase() : '';
      if (!rc) continue;
      if (rc === normTarget || rc.startsWith(normTarget) || normTarget.startsWith(rc)) {
        const outTime = outcomeTime(r);
        if (
          !best ||
          outTime > best.outTime ||
          (outTime === best.outTime && g.number < (best.ref.groupNumber ?? 0))
        ) {
          best = {
            outTime,
            ref: makeRunRef(g.number, idx, r, 'commit_reference'),
          };
        }
      }
    }
  }
  return best ? best.ref : null;
}

const FINDING_STATUS_ORDER: Record<FindingStatus, number> = {
  observed: 0,
  insufficient_data: 1,
  not_found: 2,
};

const EVIDENCE_ROLE_ORDER: Record<FindingEvidenceRef['role'], number> = {
  failure: 0,
  unconfirmed_run: 1,
  canceled_run: 2,
  pass: 3,
  commit_reference: 4,
  external_request: 5,
  unlinked_call: 6,
};

function statusToEvidenceRole(status: RunEvent['status']): FindingEvidenceRef['role'] {
  switch (status) {
    case 'error':
      return 'failure';
    case 'unknown':
      return 'unconfirmed_run';
    case 'canceled':
      return 'canceled_run';
    case 'ok':
      return 'pass';
  }
}

function compareFindings(a: ReviewFinding, b: ReviewFinding): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.groupNumber !== null && b.groupNumber !== null && a.groupNumber !== b.groupNumber) {
    return a.groupNumber - b.groupNumber;
  }
  if (a.groupNumber !== b.groupNumber) {
    return a.groupNumber !== null ? -1 : 1;
  }
  const statusDiff = FINDING_STATUS_ORDER[a.status] - FINDING_STATUS_ORDER[b.status];
  if (statusDiff !== 0) return statusDiff;
  return a.id.localeCompare(b.id);
}

/**
 * Deduplicates and sorts external execution candidates deterministically
 * without inspecting or copying raw commands, paths, or outputs.
 */
export function deduplicateExternalCandidates(
  candidates: readonly ExternalRunCandidate[]
): ExternalRunCandidate[] {
  const byKey = new Map<string, ExternalRunCandidate>();
  for (const c of candidates) {
    const compositeKey = `${c.scopeHash}\0${c.dedupeKey}`;
    const existing = byKey.get(compositeKey);
    if (!existing) {
      byKey.set(compositeKey, c);
      continue;
    }
    const existingUnpaired =
      existing.outcome === 'unpaired_request' || existing.resultRef === null;
    const candidatePaired =
      c.outcome !== 'unpaired_request' && c.resultRef !== null;
    if (existingUnpaired && candidatePaired) {
      byKey.set(compositeKey, c);
    }
  }
  const unique = Array.from(byKey.values());
  unique.sort((a, b) => {
    if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
    const scopeDiff = a.scopeHash.localeCompare(b.scopeHash);
    if (scopeDiff !== 0) return scopeDiff;
    const keyDiff = a.dedupeKey.localeCompare(b.dedupeKey);
    if (keyDiff !== 0) return keyDiff;
    const refDiff = a.callRef.localeCompare(b.callRef);
    if (refDiff !== 0) return refDiff;
    return a.fileSlot - b.fileSlot;
  });
  return unique;
}

/**
 * Evaluates all pure, deterministic P0 review rules over an AnalysisReport and
 * optional external run candidates without storing raw commands, paths, stderr,
 * branch names, commits, session IDs, or tokens.
 */
export function evaluateReviewFindings(
  report: AnalysisReport,
  options?: { externalCandidates?: readonly ExternalRunCandidate[] }
): ReviewEvaluation {
  const findings: ReviewFinding[] = [];
  const byGroupNumber: Record<number, ReviewFinding[]> = {};
  const externalFindings: ReviewFinding[] = [];
  const openGroupSet = new Set<number>();

  const projectById = new Map(report.projects.map((p) => [p.projectId, p]));
  const projectIdByScopeHash = new Map<string, number>();
  for (const p of report.projects) {
    projectIdByScopeHash.set(fnv1aHash(p.scope), p.projectId);
  }

  for (const group of report.groups) {
    const caseId = `project-${group.projectId}:command-${group.number}`;
    const groupFindings: ReviewFinding[] = [];
    const ordered = sortRunsByCompletionWithIndex(group.runs);
    const lastEntry = ordered[ordered.length - 1];
    const lastRunIndex = lastEntry ? lastEntry.runIndex : Math.max(0, group.runs.length - 1);
    const lastRun = lastEntry ? lastEntry.run : group.last;

    const addGroupFinding = (finding: ReviewFinding) => {
      groupFindings.push(finding);
      findings.push(finding);
      if (finding.isOpen) {
        openGroupSet.add(group.number);
      }
    };

    const { branches: branchEvidence, unknownErrors } =
      !group.hasAmbiguousOrder && group.failCount > 0 && lastRun.status === 'ok'
        ? analyzeBranchRecoveryEvidence(ordered)
        : { branches: [] as BranchRecoveryEvidence[], unknownErrors: [] as OrderedRunEntry[] };

    // LN-R01: Branch-scoped verification (FAIL A -> PASS B / unknown branch / multiple failing branches)
    if (!group.hasAmbiguousOrder && group.failCount > 0 && lastRun.status === 'ok') {
      if (group.successOnDifferentBranch) {
        const confirmedDifferent = branchEvidence.filter(
          (s) => !s.sameBranchPass && !s.unknownBranchPass
        );
        const refs: FindingEvidenceRef[] = [];
        const seen = new Set<string>();
        for (const s of confirmedDifferent) {
          pushUniqueRunRef(refs, seen, group.number, s.lastErr, 'failure');
        }
        if (refs.length === 0) {
          const latestErr = [...ordered].reverse().find((x) => x.run.status === 'error');
          if (latestErr) {
            pushUniqueRunRef(refs, seen, group.number, latestErr, 'failure');
          }
        }
        const lastEntryBranch = lastEntry ? normBranch(lastEntry.run.gitBranch) : null;
        if (
          lastEntry &&
          lastEntryBranch !== null &&
          confirmedDifferent.every(
            (s) =>
              lastEntryBranch !== s.branch &&
              s.errorsOnB.every((e) => isProvablyAfter(lastEntry.run, e.run))
          )
        ) {
          pushUniqueRunRef(refs, seen, group.number, lastEntry, 'pass');
        } else {
          let hasPassRef = false;
          for (const s of confirmedDifferent) {
            if (s.differentBranchPass) {
              pushUniqueRunRef(refs, seen, group.number, s.differentBranchPass, 'pass');
              hasPassRef = true;
            }
          }
          if (!hasPassRef && lastEntry) {
            pushUniqueRunRef(refs, seen, group.number, lastEntry, 'pass');
          }
        }

        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R01-branch-verification',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'observed',
            tier: group.isVerificationCheck ? 10 : 30,
            isOpen: true,
            conditionCode: 'fail_branch_unverified_after_pass',
            reasonCode:
              confirmedDifferent.length > 1
                ? 'multiple_failing_branches_unverified'
                : 'pass_on_different_branch',
            nextActionCode: 'confirm_branch_and_rerun_command',
            evidenceRefs: refs,
            metrics: {
              failCount: group.failCount,
              unconfirmedFailingBranchCount: Math.max(1, confirmedDifferent.length),
            },
          })
        );
      } else if (
        group.recoveryBranchComparison === 'unknown' &&
        group.recoveryBranchMissingSide === 'pass'
      ) {
        const unconfirmedWithUnknown = branchEvidence.filter(
          (s) => !s.sameBranchPass && s.unknownBranchPass !== null
        );
        const refs: FindingEvidenceRef[] = [];
        const seen = new Set<string>();
        for (const s of unconfirmedWithUnknown) {
          pushUniqueRunRef(refs, seen, group.number, s.lastErr, 'failure');
        }
        for (const s of unconfirmedWithUnknown) {
          pushUniqueRunRef(refs, seen, group.number, s.unknownBranchPass!, 'pass');
        }
        if (refs.length === 0) {
          const latestKnownErr = [...ordered]
            .reverse()
            .find((x) => x.run.status === 'error' && normBranch(x.run.gitBranch) !== null);
          if (latestKnownErr) {
            pushUniqueRunRef(refs, seen, group.number, latestKnownErr, 'failure');
          }
          const latestUnknownPass = [...ordered]
            .reverse()
            .find((x) => x.run.status === 'ok' && normBranch(x.run.gitBranch) === null);
          const fallbackPass = latestUnknownPass ?? lastEntry;
          if (fallbackPass) {
            pushUniqueRunRef(refs, seen, group.number, fallbackPass, 'pass');
          }
        }

        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R01-branch-verification',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'insufficient_data',
            tier: group.isVerificationCheck ? 10 : 30,
            isOpen: true,
            conditionCode: 'fail_branch_unverified_after_pass',
            reasonCode: 'pass_branch_unknown',
            missingDataCode: 'missing_git_branch',
            nextActionCode: 'confirm_branch_and_rerun_command',
            evidenceRefs: refs,
            metrics: {
              failCount: group.failCount,
              unconfirmedFailingBranchCount: unconfirmedWithUnknown.length || undefined,
            },
          })
        );
      } else if (
        group.recoveryBranchComparison === 'unknown' &&
        group.recoveryBranchMissingSide === 'error'
      ) {
        const latestUnknownErr = unknownErrors[unknownErrors.length - 1] ?? null;
        const knownPass = findConfirmingPassForUnknownErrors(
          ordered,
          unknownErrors,
          lastEntry,
          true
        );
        const refs: FindingEvidenceRef[] = [];
        const seen = new Set<string>();
        if (latestUnknownErr) {
          pushUniqueRunRef(refs, seen, group.number, latestUnknownErr, 'failure');
        }
        if (knownPass) {
          pushUniqueRunRef(refs, seen, group.number, knownPass, 'pass');
        }
        const unconfirmedCount = branchEvidence.filter((s) => !s.sameBranchPass).length;

        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R01-branch-verification',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'insufficient_data',
            tier: group.isVerificationCheck ? 10 : 30,
            isOpen: true,
            conditionCode: 'fail_branch_unverified_after_pass',
            reasonCode: 'error_branch_unknown',
            missingDataCode: 'missing_git_branch',
            nextActionCode: 'confirm_branch_and_rerun_command',
            evidenceRefs: refs,
            metrics: {
              failCount: group.failCount,
              unconfirmedFailingBranchCount: unconfirmedCount || undefined,
            },
          })
        );
      } else if (
        group.recoveryBranchComparison === 'unknown' &&
        group.recoveryBranchMissingSide === 'both'
      ) {
        const latestUnknownErr = unknownErrors[unknownErrors.length - 1] ?? null;
        const unknownPass = findConfirmingPassForUnknownErrors(
          ordered,
          unknownErrors,
          lastEntry,
          false
        );
        const refs: FindingEvidenceRef[] = [];
        const seen = new Set<string>();
        if (latestUnknownErr) {
          pushUniqueRunRef(refs, seen, group.number, latestUnknownErr, 'failure');
        }
        if (unknownPass) {
          pushUniqueRunRef(refs, seen, group.number, unknownPass, 'pass');
        }

        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R01-branch-verification',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'insufficient_data',
            tier: 50,
            isOpen: false,
            conditionCode: 'fail_branch_unverified_after_pass',
            reasonCode: 'both_branches_unknown',
            missingDataCode: 'missing_git_branch',
            nextActionCode: 'verify_branch_metadata_in_logs',
            evidenceRefs: refs,
            metrics: {
              failCount: group.failCount,
            },
          })
        );
      } else if (group.recoveryBranchComparison === 'same') {
        const recoveredBranches = branchEvidence.filter((s) => s.sameBranchPass !== null);
        const refs: FindingEvidenceRef[] = [];
        const seen = new Set<string>();
        for (const s of recoveredBranches) {
          pushUniqueRunRef(refs, seen, group.number, s.lastErr, 'failure');
          pushUniqueRunRef(refs, seen, group.number, s.sameBranchPass!, 'pass');
        }
        if (refs.length === 0) {
          const latestErr = [...ordered].reverse().find((x) => x.run.status === 'error');
          if (latestErr) {
            pushUniqueRunRef(refs, seen, group.number, latestErr, 'failure');
          }
          if (lastEntry) {
            pushUniqueRunRef(refs, seen, group.number, lastEntry, 'pass');
          }
        }

        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R01-branch-verification',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'not_found',
            tier: 60,
            isOpen: false,
            conditionCode: 'fail_branch_unverified_after_pass',
            reasonCode: 'same_branch_recovery_observed',
            nextActionCode: 'check_uncommitted_changes_and_coverage',
            evidenceRefs: refs,
            metrics: {
              failCount: group.failCount,
            },
          })
        );
      }
    }

    // LN-R02: Commit / version applicability for passing verification checks
    if (
      !group.hasAmbiguousOrder &&
      group.isVerificationCheck &&
      lastRun.status === 'ok' &&
      group.freshness !== null
    ) {
      const project = projectById.get(group.projectId);
      const passRef = makeRunRef(group.number, lastRunIndex, lastRun, 'pass');

      if (group.freshness === 'different_commit') {
        const refs = [passRef];
        if (project?.latestGitCommit) {
          const commitRef = findLatestCommitReference(
            report,
            group.projectId,
            project.latestGitCommit
          );
          if (
            commitRef &&
            !(
              commitRef.groupNumber === passRef.groupNumber &&
              commitRef.runIndex === passRef.runIndex
            )
          ) {
            refs.push(commitRef);
          }
        }
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R02-commit-applicability',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'observed',
            tier: 20,
            isOpen: true,
            conditionCode: 'pass_commit_applicability',
            reasonCode: 'different_commit_recorded',
            nextActionCode: 'rerun_on_current_commit',
            evidenceRefs: refs,
          })
        );
      } else if (group.freshness === 'different_branch' && !group.successOnDifferentBranch) {
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R02-commit-applicability',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'observed',
            tier: 20,
            isOpen: true,
            conditionCode: 'pass_commit_applicability',
            reasonCode: 'latest_project_branch_differs',
            nextActionCode: 'rerun_on_target_branch',
            evidenceRefs: [passRef],
          })
        );
      } else if (group.freshness === 'same_branch_commit_unknown') {
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R02-commit-applicability',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'insufficient_data',
            tier: 50,
            isOpen: false,
            conditionCode: 'pass_commit_applicability',
            reasonCode: 'same_branch_commit_unknown',
            missingDataCode: 'missing_commit_sha',
            nextActionCode: 'confirm_commit_and_uncommitted_changes',
            evidenceRefs: [passRef],
          })
        );
      } else if (group.freshness === 'version_unknown') {
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R02-commit-applicability',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'insufficient_data',
            tier: 50,
            isOpen: false,
            conditionCode: 'pass_commit_applicability',
            reasonCode: 'version_metadata_missing',
            missingDataCode: 'missing_branch_and_commit',
            nextActionCode: 'confirm_branch_commit_in_logs',
            evidenceRefs: [passRef],
          })
        );
      } else if (group.freshness === 'matches_known_version') {
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R02-commit-applicability',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'not_found',
            tier: 60,
            isOpen: false,
            conditionCode: 'pass_commit_applicability',
            reasonCode: 'matches_known_branch_and_commit',
            nextActionCode: 'check_uncommitted_changes_and_coverage',
            evidenceRefs: [passRef],
          })
        );
      }
    }

    // LN-R03: Repeated comparable failure
    if (group.failCount >= 2 || (group.failCount >= 1 && (group.canceledCount > 0 || group.unknownCount > 0))) {
      const recoveredCleanly =
        !group.hasAmbiguousOrder &&
        lastRun.status === 'ok' &&
        !group.successOnDifferentBranch &&
        !isUnknownRecoveryBranch(group);

      if (group.match && !recoveredCleanly) {
        const matchedRefs: FindingEvidenceRef[] = [];
        for (let idx = 0; idx < group.runs.length; idx++) {
          const r = group.runs[idx]!;
          if (r.errorClusterId != null) {
            matchedRefs.push(makeRunRef(group.number, idx, r, 'failure'));
          }
        }
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R03-repeated-failure',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'observed',
            tier: group.isVerificationCheck ? 10 : 30,
            isOpen: true,
            conditionCode: 'repeated_comparable_failure',
            reasonCode:
              group.clusterCount >= 2
                ? 'multiple_matching_error_groups'
                : 'matching_error_output_repeated',
            nextActionCode: 'inspect_root_cause_before_rerun',
            evidenceRefs: matchedRefs,
            metrics: {
              failCount: group.failCount,
              matchedErrorCount: group.matchedErrorCount,
              clusterCount: group.clusterCount,
              sessionCount: group.sessionCount,
            },
          })
        );
      } else if (
        group.failCount >= 2 &&
        !group.match &&
        (group.hasEmptyError || group.hasTruncatedError || group.hasTooLargeError)
      ) {
        const errRefs: FindingEvidenceRef[] = [];
        for (let idx = 0; idx < group.runs.length; idx++) {
          const r = group.runs[idx]!;
          if (r.status === 'error') {
            errRefs.push(makeRunRef(group.number, idx, r, 'failure'));
          }
        }
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R03-repeated-failure',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'insufficient_data',
            tier: lastRun.status !== 'ok' ? 40 : 50,
            isOpen: lastRun.status !== 'ok',
            conditionCode: 'repeated_comparable_failure',
            reasonCode: 'incomplete_error_output_prevents_match',
            missingDataCode: 'incomplete_error_output',
            nextActionCode: 'inspect_full_error_output_in_logs',
            evidenceRefs: errRefs,
            metrics: {
              failCount: group.failCount,
              matchedErrorCount: group.matchedErrorCount,
              sessionCount: group.sessionCount,
            },
          })
        );
      } else if (recoveredCleanly) {
        const refs: FindingEvidenceRef[] = [];
        const seen = new Set<string>();
        if (group.recoveryBranchComparison === 'same') {
          const recoveredBranches = branchEvidence.filter((s) => s.sameBranchPass !== null);
          for (const s of recoveredBranches) {
            pushUniqueRunRef(refs, seen, group.number, s.lastErr, 'failure');
            pushUniqueRunRef(refs, seen, group.number, s.sameBranchPass!, 'pass');
          }
        } else if (
          group.recoveryBranchComparison === 'unknown' &&
          group.recoveryBranchMissingSide === 'both'
        ) {
          const latestUnknownErr = unknownErrors[unknownErrors.length - 1] ?? null;
          const unknownPass = findConfirmingPassForUnknownErrors(
            ordered,
            unknownErrors,
            lastEntry,
            false
          );
          if (latestUnknownErr) {
            pushUniqueRunRef(refs, seen, group.number, latestUnknownErr, 'failure');
          }
          if (unknownPass) {
            pushUniqueRunRef(refs, seen, group.number, unknownPass, 'pass');
          }
        }
        if (refs.length === 0) {
          const latestErr = [...ordered].reverse().find((x) => x.run.status === 'error');
          if (latestErr) {
            pushUniqueRunRef(refs, seen, group.number, latestErr, 'failure');
          }
          if (lastEntry) {
            pushUniqueRunRef(refs, seen, group.number, lastEntry, 'pass');
          }
        }
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R03-repeated-failure',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'not_found',
            tier: 60,
            isOpen: false,
            conditionCode: 'repeated_comparable_failure',
            reasonCode: 'resolved_after_failure',
            nextActionCode: 'check_uncommitted_changes_and_coverage',
            evidenceRefs: refs,
            metrics: {
              failCount: group.failCount,
              matchedErrorCount: group.matchedErrorCount,
              branchConfirmed: group.recoveryBranchComparison === 'same',
            },
          })
        );
      } else if (group.failCount >= 2 && !group.match && group.distinctErrorCount >= 2) {
        const errRefs: FindingEvidenceRef[] = [];
        for (let idx = 0; idx < group.runs.length; idx++) {
          const r = group.runs[idx]!;
          if (r.status === 'error') {
            errRefs.push(makeRunRef(group.number, idx, r, 'failure'));
          }
        }
        addGroupFinding(
          makeFinding({
            ruleId: 'LN-R03-repeated-failure',
            caseId,
            projectId: group.projectId,
            groupNumber: group.number,
            status: 'not_found',
            tier: 60,
            isOpen: false,
            conditionCode: 'repeated_comparable_failure',
            reasonCode: 'distinct_error_outputs',
            nextActionCode: 'inspect_latest_failure_output',
            evidenceRefs: errRefs,
            metrics: {
              failCount: group.failCount,
              matchedErrorCount: 0,
            },
          })
        );
      }
    }

    // LN-R04: Unconfirmed / failing / canceled latest outcome (including single-run FAIL!)
    if (group.hasAmbiguousOrder) {
      const frontierEntries = group.runs
        .map((run, runIndex) => ({ run, runIndex }))
        .filter(
          (entry) =>
            !group.runs.some((other) => other !== entry.run && isProvablyAfter(other, entry.run))
        )
        .sort((a, b) => {
          const roleDiff =
            EVIDENCE_ROLE_ORDER[statusToEvidenceRole(a.run.status)] -
            EVIDENCE_ROLE_ORDER[statusToEvidenceRole(b.run.status)];
          if (roleDiff !== 0) return roleDiff;
          const aOut = outcomeTime(a.run);
          const bOut = outcomeTime(b.run);
          if (aOut !== bOut) return aOut - bOut;
          if (a.run.startedAt !== b.run.startedAt) return a.run.startedAt - b.run.startedAt;
          const sidDiff = a.run.sessionId.localeCompare(b.run.sessionId);
          if (sidDiff !== 0) return sidDiff;
          const hashDiff = (a.run.fileHash ?? '').localeCompare(b.run.fileHash ?? '');
          if (hashDiff !== 0) return hashDiff;
          const callDiff = a.run.callId.localeCompare(b.run.callId);
          if (callDiff !== 0) return callDiff;
          const refDiff = a.run.callRef.localeCompare(b.run.callRef);
          if (refDiff !== 0) return refDiff;
          if (a.run.fileSlot !== b.run.fileSlot) return a.run.fileSlot - b.run.fileSlot;
          return a.runIndex - b.runIndex;
        });

      const evidenceRefs = frontierEntries.map((entry) =>
        makeRunRef(group.number, entry.runIndex, entry.run, statusToEvidenceRole(entry.run.status))
      );

      addGroupFinding(
        makeFinding({
          ruleId: 'LN-R04-unconfirmed-outcome',
          caseId,
          projectId: group.projectId,
          groupNumber: group.number,
          status: 'insufficient_data',
          tier: group.isVerificationCheck ? 10 : 30,
          isOpen: true,
          conditionCode: 'latest_outcome_not_confirmed_pass',
          reasonCode: 'ambiguous_run_order',
          missingDataCode: 'unconfirmed_chronological_order',
          nextActionCode: 'rerun_to_confirm_outcome',
          evidenceRefs,
          metrics: {
            failCount: group.failCount,
          },
        })
      );
    } else if (lastRun.status === 'error') {
      addGroupFinding(
        makeFinding({
          ruleId: 'LN-R04-unconfirmed-outcome',
          caseId,
          projectId: group.projectId,
          groupNumber: group.number,
          status: 'observed',
          tier: group.isVerificationCheck ? 10 : 30,
          isOpen: true,
          conditionCode: 'latest_outcome_not_confirmed_pass',
          reasonCode: group.runs.length === 1 ? 'single_run_failed' : 'latest_run_failed',
          nextActionCode: 'inspect_latest_failure_output',
          evidenceRefs: [makeRunRef(group.number, lastRunIndex, lastRun, 'failure')],
          metrics: {
            failCount: group.failCount,
          },
        })
      );
    } else if (lastRun.status === 'unknown') {
      addGroupFinding(
        makeFinding({
          ruleId: 'LN-R04-unconfirmed-outcome',
          caseId,
          projectId: group.projectId,
          groupNumber: group.number,
          status: 'insufficient_data',
          tier: group.isVerificationCheck ? 20 : 40,
          isOpen: true,
          conditionCode: 'latest_outcome_not_confirmed_pass',
          reasonCode:
            lastRun.statusReason === 'background_running'
              ? 'background_task_unfinished'
              : lastRun.statusReason === 'ambiguous'
                ? 'ambiguous_tool_result'
                : 'missing_exit_status',
          missingDataCode:
            lastRun.statusReason === 'background_running'
              ? 'missing_background_completion'
              : lastRun.statusReason === 'ambiguous'
                ? 'ambiguous_tool_result'
                : 'missing_exit_status',
          nextActionCode: 'check_actual_run_outcome',
          evidenceRefs: [makeRunRef(group.number, lastRunIndex, lastRun, 'unconfirmed_run')],
        })
      );
    } else if (lastRun.status === 'canceled') {
      addGroupFinding(
        makeFinding({
          ruleId: 'LN-R04-unconfirmed-outcome',
          caseId,
          projectId: group.projectId,
          groupNumber: group.number,
          status: 'observed',
          tier: group.isVerificationCheck ? 20 : 40,
          isOpen: true,
          conditionCode: 'latest_outcome_not_confirmed_pass',
          reasonCode: 'latest_run_canceled',
          nextActionCode: 'confirm_if_rerun_needed',
          evidenceRefs: [makeRunRef(group.number, lastRunIndex, lastRun, 'canceled_run')],
        })
      );
    } else if (group.unlinkedCwdMismatch && group.unlinkedCwdMismatch.count > 0) {
      const mismatch = group.unlinkedCwdMismatch;
      const refs: FindingEvidenceRef[] = [
        makeRunRef(group.number, lastRunIndex, lastRun, 'pass'),
        ...mismatch.refs.map((u) => ({
          kind: 'unlinked_call' as const,
          groupNumber: group.number,
          runIndex: null,
          fileSlot: u.fileSlot,
          callRef: u.callRef,
          resultRef: null,
          role: 'unlinked_call' as const,
          startedAt: u.startedAt,
        })),
      ];
      addGroupFinding(
        makeFinding({
          ruleId: 'LN-R04-unconfirmed-outcome',
          caseId,
          projectId: group.projectId,
          groupNumber: group.number,
          status: 'insufficient_data',
          tier: group.isVerificationCheck ? 20 : 40,
          isOpen: true,
          conditionCode: 'latest_outcome_not_confirmed_pass',
          reasonCode:
            mismatch.chronology === 'after_latest'
              ? 'later_call_cwd_mismatch'
              : 'unlinked_cwd_mismatch_ambiguous_order',
          missingDataCode: 'incompatible_result_cwd',
          nextActionCode: 'inspect_unlinked_call_and_rerun',
          evidenceRefs: refs,
          metrics: {
            unlinkedCwdMismatchCount: mismatch.count,
            isVerificationCheck: group.isVerificationCheck,
          },
        })
      );
    } else {
      addGroupFinding(
        makeFinding({
          ruleId: 'LN-R04-unconfirmed-outcome',
          caseId,
          projectId: group.projectId,
          groupNumber: group.number,
          status: 'not_found',
          tier: 60,
          isOpen: false,
          conditionCode: 'latest_outcome_not_confirmed_pass',
          reasonCode:
            lastRun.statusReason === 'exit_zero'
              ? 'latest_run_passed_exit_zero'
              : 'latest_run_passed',
          nextActionCode: 'check_uncommitted_changes_and_coverage',
          evidenceRefs: [makeRunRef(group.number, lastRunIndex, lastRun, 'pass')],
        })
      );
    }

    groupFindings.sort(compareFindings);
    byGroupNumber[group.number] = groupFindings;
  }

  // LN-R05: External execution candidates without confirmed results (per scopeHash + toolName)
  const dedupedExternal = deduplicateExternalCandidates(options?.externalCandidates ?? []);
  const externalBuckets = new Map<string, ExternalRunCandidate[]>();
  for (const c of dedupedExternal) {
    const key = `${c.scopeHash}\0${c.toolName}`;
    let bucket = externalBuckets.get(key);
    if (!bucket) {
      bucket = [];
      externalBuckets.set(key, bucket);
    }
    bucket.push(c);
  }

  for (const bucket of externalBuckets.values()) {
    const first = bucket[0]!;
    const projectId = projectIdByScopeHash.get(first.scopeHash) ?? null;
    const dispatchErrors = bucket.filter((c) => c.outcome === 'dispatch_error');
    const unconfirmed = bucket.filter((c) => c.outcome !== 'dispatch_error');

    if (dispatchErrors.length > 0) {
      let hasExplicitCwdOverride = false;
      let hasKnownParentBranch = false;
      const refs: FindingEvidenceRef[] = dispatchErrors.map((c) => {
        if (c.hasExplicitCwdOverride) hasExplicitCwdOverride = true;
        if (c.hasKnownParentBranch) hasKnownParentBranch = true;
        return {
          kind: 'external_candidate',
          groupNumber: null,
          runIndex: null,
          fileSlot: c.fileSlot,
          callRef: c.callRef,
          resultRef: c.resultRef,
          role: 'external_request',
          startedAt: c.startedAt,
        };
      });
      const finding = makeFinding({
        ruleId: 'LN-R05-external-unconfirmed',
        caseId: `scope-${first.scopeHash}:external-${first.toolName}:dispatch-error`,
        projectId,
        groupNumber: null,
        status: 'observed',
        tier: 35,
        isOpen: true,
        conditionCode: 'external_dispatch_failed',
        reasonCode: 'external_dispatch_error',
        missingDataCode: null,
        nextActionCode: 'inspect_external_dispatch_error',
        evidenceRefs: refs,
        metrics: {
          externalCandidateCount: dispatchErrors.length,
          toolName: first.toolName,
          hasExplicitCwdOverride,
          hasKnownParentBranch,
          queuedCount: 0,
          acceptedCount: 0,
          dispatchErrorCount: dispatchErrors.length,
          unpairedCount: 0,
          noResultCount: 0,
        },
      });
      externalFindings.push(finding);
      findings.push(finding);
    }

    if (unconfirmed.length > 0) {
      let queuedCount = 0;
      let acceptedCount = 0;
      let unpairedCount = 0;
      let noResultCount = 0;
      let hasExplicitCwdOverride = false;
      let hasKnownParentBranch = false;

      const refs: FindingEvidenceRef[] = unconfirmed.map((c) => {
        if (c.outcome === 'queued') queuedCount++;
        else if (c.outcome === 'accepted_no_result') acceptedCount++;
        else if (c.outcome === 'unpaired_request') unpairedCount++;
        else noResultCount++;

        if (c.hasExplicitCwdOverride) hasExplicitCwdOverride = true;
        if (c.hasKnownParentBranch) hasKnownParentBranch = true;

        return {
          kind: 'external_candidate',
          groupNumber: null,
          runIndex: null,
          fileSlot: c.fileSlot,
          callRef: c.callRef,
          resultRef: c.resultRef,
          role: 'external_request',
          startedAt: c.startedAt,
        };
      });

      const finding = makeFinding({
        ruleId: 'LN-R05-external-unconfirmed',
        caseId: `scope-${first.scopeHash}:external-${first.toolName}`,
        projectId,
        groupNumber: null,
        status: 'insufficient_data',
        tier: 35,
        isOpen: true,
        conditionCode: 'external_run_without_result',
        reasonCode:
          queuedCount > 0
            ? 'external_job_queued_no_result'
            : unpairedCount === unconfirmed.length
              ? 'external_request_unpaired'
              : 'external_job_accepted_no_result',
        missingDataCode: 'missing_external_job_result',
        nextActionCode: 'check_external_runner_result',
        evidenceRefs: refs,
        metrics: {
          externalCandidateCount: unconfirmed.length,
          toolName: first.toolName,
          hasExplicitCwdOverride,
          hasKnownParentBranch,
          queuedCount,
          acceptedCount,
          dispatchErrorCount: 0,
          unpairedCount,
          noResultCount,
        },
      });
      externalFindings.push(finding);
      findings.push(finding);
    }
  }

  findings.sort(compareFindings);
  externalFindings.sort(compareFindings);

  const openGroupNumbers = Array.from(openGroupSet).sort((a, b) => a - b);
  const groupByNum = new Map(report.groups.map((g) => [g.number, g]));
  let singleRunOpenCount = 0;
  for (const num of openGroupNumbers) {
    const g = groupByNum.get(num);
    if (g && g.runs.length === 1) {
      singleRunOpenCount++;
    }
  }

  const externalDispatchErrorCount = dedupedExternal.filter(
    (c) => c.outcome === 'dispatch_error'
  ).length;

  return {
    findings,
    byGroupNumber,
    externalFindings,
    openGroupNumbers,
    singleRunOpenCount,
    externalCandidateCount: dedupedExternal.length,
    externalDispatchErrorCount,
    deduplicatedExternalCandidates: dedupedExternal,
  };
}

/**
 * Selects at most ONE highest-value next action.
 * Priority is strictly governed by verification importance and evidence sufficiency (tier);
 * optional ccusage session spend breaks ties ONLY within equal open tiers (10, 20, 30)
 * when sortMode === 'open_checks_first'.
 */
export function selectTopNextAction(
  evaluation: ReviewEvaluation,
  report: AnalysisReport,
  ccusageSummary?: CcusageMatchSummary | null,
  sortMode: CcusageSortMode = 'default'
): TopNextAction {
  const groupByNum = new Map(report.groups.map((g) => [g.number, g]));
  const openFindings = evaluation.findings.filter((f) => f.isOpen && f.tier <= 40);
  const primaryExternal = evaluation.externalFindings[0] ?? null;

  if (openFindings.length === 0) {
    const caveatFinding =
      evaluation.findings.find((f) => f.tier === 50 && f.groupNumber !== null) ??
      evaluation.findings.find((f) => f.tier === 50) ??
      null;
    if (caveatFinding) {
      return {
        kind: 'caveat_only',
        finding: caveatFinding,
        groupNumber: caveatFinding.groupNumber,
        primaryEvidence: caveatFinding.evidenceRefs[0] ?? null,
        usedCcusageTieBreak: false,
        openCheckCount: 0,
        externalCandidateCount: evaluation.externalCandidateCount,
        externalFinding: primaryExternal,
      };
    }
    if (report.groups.length === 0) {
      return {
        kind: 'empty',
        finding: null,
        groupNumber: null,
        primaryEvidence: null,
        usedCcusageTieBreak: false,
        openCheckCount: 0,
        externalCandidateCount: evaluation.externalCandidateCount,
        externalFinding: primaryExternal,
      };
    }
    const firstPassing = evaluation.findings.find((f) => f.groupNumber !== null) ?? null;
    return {
      kind: 'clean',
      finding: firstPassing,
      groupNumber: firstPassing?.groupNumber ?? report.groups[0]?.number ?? null,
      primaryEvidence: firstPassing?.evidenceRefs[0] ?? null,
      usedCcusageTieBreak: false,
      openCheckCount: 0,
      externalCandidateCount: evaluation.externalCandidateCount,
      externalFinding: primaryExternal,
    };
  }

  const canUseCcusage = Boolean(ccusageSummary && sortMode === 'open_checks_first');
  const getTokensForFinding = (f: ReviewFinding): number => {
    if (!canUseCcusage || !ccusageSummary || f.groupNumber === null) return -1;
    const g = groupByNum.get(f.groupNumber);
    if (!g) return -1;
    const link = ccusageSummary.byGroupKey[g.key];
    return link && link.matchedSessionCount > 0 ? link.totalTokens : -1;
  };

  const ranked = [...openFindings];
  ranked.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;

    if (canUseCcusage && a.tier <= 30) {
      const aTok = getTokensForFinding(a);
      const bTok = getTokensForFinding(b);
      if (aTok !== bTok) {
        return bTok - aTok;
      }
    }

    const ga = a.groupNumber !== null ? groupByNum.get(a.groupNumber) : undefined;
    const gb = b.groupNumber !== null ? groupByNum.get(b.groupNumber) : undefined;
    if (ga && gb) {
      if (ga.priority !== gb.priority) return ga.priority - gb.priority;
      if (ga.cross !== gb.cross) return Number(gb.cross) - Number(ga.cross);
      if (ga.matchedErrorCount !== gb.matchedErrorCount) {
        return gb.matchedErrorCount - ga.matchedErrorCount;
      }
    }
    return compareFindings(a, b);
  });

  const winner = ranked[0]!;
  let usedCcusageTieBreak = false;
  if (canUseCcusage && winner.tier <= 30) {
    const winnerTokens = getTokensForFinding(winner);
    const sameTierCompetitors = openFindings.filter(
      (f) => f.tier === winner.tier && f.caseId !== winner.caseId
    );
    if (
      winnerTokens >= 0 &&
      sameTierCompetitors.some((c) => getTokensForFinding(c) !== winnerTokens)
    ) {
      usedCcusageTieBreak = true;
    }
  }

  return {
    kind: 'open_finding',
    finding: winner,
    groupNumber: winner.groupNumber,
    primaryEvidence: winner.evidenceRefs[0] ?? null,
    usedCcusageTieBreak,
    openCheckCount: evaluation.openGroupNumbers.length,
    externalCandidateCount: evaluation.externalCandidateCount,
    externalFinding: winner.ruleId === 'LN-R05-external-unconfirmed' ? null : primaryExternal,
  };
}

function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const d = abs % 10;
  if (abs >= 11 && abs <= 19) return many;
  if (d === 1) return one;
  if (d >= 2 && d <= 4) return few;
  return many;
}

function formatStatusLabel(status: FindingStatus, locale: Locale): string {
  if (locale === 'en') {
    switch (status) {
      case 'observed':
        return 'Observed';
      case 'not_found':
        return 'Not found in checked logs';
      case 'insufficient_data':
        return 'Insufficient data';
    }
  }
  switch (status) {
    case 'observed':
      return 'Наблюдалось';
    case 'not_found':
      return 'Не обнаружено в проверенных данных';
    case 'insufficient_data':
      return 'Недостаточно данных';
  }
}

/**
 * Renders safe, honest bilingual text for a ReviewFinding without exposing raw log strings.
 */
export function renderFindingText(
  finding: ReviewFinding,
  locale: Locale,
  safeCaseLabel?: string
): RenderedFindingText {
  const label =
    safeCaseLabel ??
    (finding.groupNumber !== null
      ? locale === 'en'
        ? `Command ${finding.groupNumber}`
        : `Команда ${finding.groupNumber}`
      : finding.metrics.toolName ?? (locale === 'en' ? 'External call' : 'Внешний вызов'));

  const statusLabel = formatStatusLabel(finding.status, locale);
  const m = finding.metrics;

  if (locale === 'en') {
    switch (finding.ruleId) {
      case 'LN-R01-branch-verification': {
        const condition =
          'Every failing branch must have a later passing run on that same branch.';
        if (finding.reasonCode === 'multiple_failing_branches_unverified') {
          const count = m.unconfirmedFailingBranchCount ?? 2;
          return {
            statusLabel,
            title: `${label}: ${count} failing branches remain unconfirmed`,
            condition,
            whatIsVisible: `${count} distinct failing branches have no subsequent passing run on those same branches in the logs.`,
            whatIsUnknown: 'Whether the fix applies to each failing branch or the current working tree.',
            whatToCheck: `Verify the target branch and re-run ${label} on each unconfirmed branch if needed (future check, not yet run).`,
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'pass_on_different_branch') {
          return {
            statusLabel,
            title: `${label}: pass ran on a different branch`,
            condition,
            whatIsVisible: 'A passing run occurred on a different Git branch than the earlier failure.',
            whatIsUnknown: 'Whether the fix passes on the failing branch or whether uncommitted edits exist.',
            whatToCheck: `Confirm the target branch and re-run ${label} on the failing branch (future check, not yet run).`,
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'pass_branch_unknown') {
          return {
            statusLabel,
            title: `${label}: passing run branch is unknown`,
            condition,
            whatIsVisible: 'A failure happened on a known branch, followed by a passing run with no recorded branch.',
            whatIsUnknown: 'Which branch the passing run executed on — branch match or difference cannot be proven.',
            whatToCheck: `Confirm the branch of the passing run or re-run ${label} on the target branch (future check, not yet run).`,
            missingDataNote: 'Needs fresh Git branch metadata on the passing run record.',
          };
        }
        if (finding.reasonCode === 'error_branch_unknown') {
          return {
            statusLabel,
            title: `${label}: earlier failing branch is unknown`,
            condition,
            whatIsVisible: 'An earlier failure has no branch metadata; a later run passed on a known branch.',
            whatIsUnknown: 'Whether both runs executed on the same branch.',
            whatToCheck: `Verify which branch originally failed and confirm ${label} on the target branch (future check, not yet run).`,
            missingDataNote: 'Needs Git branch metadata on the earlier failing record.',
          };
        }
        if (finding.reasonCode === 'both_branches_unknown') {
          return {
            statusLabel,
            title: `${label}: branch metadata missing on failure and pass`,
            condition,
            whatIsVisible: 'Both the failing run and the later passing run lack Git branch metadata.',
            whatIsUnknown: 'Whether the pass ran on the same branch as the failure.',
            whatToCheck: 'Verify branch metadata in the source logs and confirm the target branch locally.',
            missingDataNote: 'Needs Git branch metadata for both runs.',
          };
        }
        return {
          statusLabel,
          title: `${label}: recovery observed on the same branch`,
          condition,
          whatIsVisible: 'After failure, a subsequent passing run occurred on the same recorded branch.',
          whatIsUnknown: 'Whether commit SHA matches or uncommitted local edits exist (see applicability rule).',
          whatToCheck: 'Confirm commit state and uncommitted edits before relying on this pass.',
          missingDataNote: null,
        };
      }
      case 'LN-R02-commit-applicability': {
        const condition =
          'A passing check matches the latest known branch and commit recorded in the logs.';
        if (finding.reasonCode === 'different_commit_recorded') {
          return {
            statusLabel,
            title: `${label}: pass recorded on a different commit`,
            condition,
            whatIsVisible:
              'A different commit SHA is recorded later in the logs for the same project than the commit of this passing run.',
            whatIsUnknown:
              'Commit ancestry, current HEAD, and whether files covered by this check changed between the two commits or locally.',
            whatToCheck: `Confirm the active commit and re-run ${label} if related files changed (future check, not yet run).`,
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'latest_project_branch_differs') {
          return {
            statusLabel,
            title: `${label}: pass branch differs from latest project branch`,
            condition,
            whatIsVisible: 'The latest known project branch in these logs differs from the branch of this passing check.',
            whatIsUnknown: 'Whether the check still applies to the latest branch.',
            whatToCheck: `Confirm the active branch and re-run ${label} if needed (future check, not yet run).`,
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'same_branch_commit_unknown') {
          return {
            statusLabel,
            title: `${label}: same branch, commit SHA unknown`,
            condition,
            whatIsVisible: 'The passing run shares the latest known branch name in the logs.',
            whatIsUnknown: 'Commit SHA is missing — matching branch name alone does not prove identical code or clean working tree.',
            whatToCheck: 'Verify the commit SHA and check for uncommitted local changes.',
            missingDataNote: 'Needs commit SHA metadata in session logs to prove version match.',
          };
        }
        if (finding.reasonCode === 'version_metadata_missing') {
          return {
            statusLabel,
            title: `${label}: branch and commit unknown`,
            condition,
            whatIsVisible: 'The run passed, but no branch or commit metadata was recorded.',
            whatIsUnknown: 'Which code version this pass applies to.',
            whatToCheck: 'Confirm the active branch, commit, and working tree state before relying on this pass.',
            missingDataNote: 'Needs Git branch and commit SHA metadata on the run record.',
          };
        }
        return {
          statusLabel,
          title: `${label}: matches known branch and commit`,
          condition,
          whatIsVisible: 'Branch and commit match the latest known state recorded in these logs.',
          whatIsUnknown: 'Uncommitted local changes outside the logs cannot be ruled out.',
          whatToCheck: 'Confirm no uncommitted edits exist and the check covers the target scenario.',
          missingDataNote: null,
        };
      }
      case 'LN-R03-repeated-failure': {
        const condition =
          'At least two failed runs produced identical non-empty, non-truncated error output without clean recovery.';
        if (finding.reasonCode === 'multiple_matching_error_groups') {
          return {
            statusLabel,
            title: `${label}: ${m.clusterCount ?? 2} separate repeated error groups`,
            condition,
            whatIsVisible: `${m.matchedErrorCount ?? 0} of ${m.failCount ?? 0} failed runs fall into ${m.clusterCount ?? 2} separate groups with matching non-empty output across ${m.sessionCount ?? 1} session(s).`,
            whatIsUnknown: 'Whether files changed between attempts or external environment differed.',
            whatToCheck: 'Inspect the root cause of each error group before running this command again.',
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'matching_error_output_repeated') {
          return {
            statusLabel,
            title: `${label}: identical error repeated ${m.matchedErrorCount ?? 2} times`,
            condition,
            whatIsVisible: `${m.matchedErrorCount ?? 2} failed runs (${m.failCount ?? 2} total failures across ${m.sessionCount ?? 1} session(s)) produced identical non-empty output.`,
            whatIsUnknown: 'Whether code or inputs changed between attempts; repetition alone does not prove wasted work.',
            whatToCheck: 'Inspect the root cause and diffs between attempts before re-running.',
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'incomplete_error_output_prevents_match') {
          return {
            statusLabel,
            title: `${label}: error outputs incomplete for comparison`,
            condition,
            whatIsVisible: `${m.failCount ?? 2} failed runs recorded, but empty, truncated, or oversized output prevents confirming identical root causes.`,
            whatIsUnknown: 'Whether the failures share the same underlying error.',
            whatToCheck: 'Inspect the full error output in the source logs.',
            missingDataNote: 'Needs complete, non-truncated error output on each failed run.',
          };
        }
        if (finding.reasonCode === 'resolved_after_failure') {
          return {
            statusLabel,
            title: `${label}: recovered after earlier failure`,
            condition,
            whatIsVisible:
              m.branchConfirmed === false
                ? 'Earlier failure(s) were followed by a passing run, but missing Git branch metadata prevents proving same-branch recovery.'
                : 'Earlier failure(s) were followed by a passing run on the same known branch.',
            whatIsUnknown: 'Whether uncommitted local edits remain outside the logs.',
            whatToCheck: 'Confirm applicability to the current commit and working tree.',
            missingDataNote: null,
          };
        }
        return {
          statusLabel,
          title: `${label}: failed with differing error outputs`,
          condition,
          whatIsVisible: `${m.failCount ?? 2} failed runs produced different outputs — no identical error repetition detected.`,
          whatIsUnknown: 'Whether the distinct failures share an upstream cause.',
          whatToCheck: 'Inspect the latest failure output.',
          missingDataNote: null,
        };
      }
      case 'LN-R04-unconfirmed-outcome': {
        const condition =
          'The latest run must finish with a confirmed passing status.';
        if (finding.reasonCode === 'ambiguous_run_order') {
          return {
            statusLabel,
            title: `${label}: conflicting outcomes with equal timestamps`,
            condition,
            whatIsVisible:
              'Conflicting runs share equal timestamps without proven chronological order, so neither recovery nor regression can be proven.',
            whatIsUnknown:
              'Which conflicting run finished last and what the actual state of the working tree is.',
            whatToCheck: `Re-run ${label} to confirm the current outcome (future check, not yet run).`,
            missingDataNote: 'Needs distinct timestamps or proven single-session sequential order.',
          };
        }
        if (finding.reasonCode === 'ambiguous_tool_result') {
          return {
            statusLabel,
            title: `${label}: ambiguous tool result matching`,
            condition,
            whatIsVisible:
              'Multiple pending tool calls shared the same call ID/context, so this outcome could not be reliably matched.',
            whatIsUnknown:
              'Which tool call produced which result and whether this specific command passed or failed.',
            whatToCheck: `Inspect the source log records and re-run ${label} if needed to confirm the outcome (future check, not yet run).`,
            missingDataNote: 'Needs unambiguous call-to-result pairing in the source logs.',
          };
        }
        if (finding.reasonCode === 'single_run_failed') {
          return {
            statusLabel,
            title: `${label}: single run failed`,
            condition,
            whatIsVisible: 'Recorded 1 run ending in an error (visible in All commands even with 0 repeat groups).',
            whatIsUnknown: 'Whether the failure was fixed in a later session outside these logs.',
            whatToCheck: `Inspect the failure output and re-run ${label} after fixing (future check, not yet run).`,
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'latest_run_failed') {
          return {
            statusLabel,
            title: `${label}: latest run failed`,
            condition,
            whatIsVisible: `The latest recorded run ended in an error (${m.failCount ?? 1} failure(s) in this command group).`,
            whatIsUnknown: 'Whether the failure was fixed after the last recorded log entry.',
            whatToCheck: 'Inspect the latest error output and verify related file changes.',
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'background_task_unfinished') {
          return {
            statusLabel,
            title: `${label}: background run has no completion result`,
            condition,
            whatIsVisible: 'The latest run started in the background without a final completion status in the logs.',
            whatIsUnknown: 'Whether the background job succeeded, failed, or is still running.',
            whatToCheck: 'Check the actual final outcome of the background task (does not mean PASS).',
            missingDataNote: 'Needs a completion record with final status for the background task.',
          };
        }
        if (finding.reasonCode === 'missing_exit_status') {
          return {
            statusLabel,
            title: `${label}: exit status missing`,
            condition,
            whatIsVisible: 'The latest run has no reliable exit code or pass/fail indicator.',
            whatIsUnknown: 'Whether the command passed or failed.',
            whatToCheck: 'Verify the actual outcome in the source logs (missing status does not mean PASS).',
            missingDataNote: 'Needs explicit exit code or tool completion status.',
          };
        }
        if (finding.reasonCode === 'latest_run_canceled') {
          return {
            statusLabel,
            title: `${label}: latest run was canceled`,
            condition,
            whatIsVisible: 'The latest run was interrupted or canceled before confirming completion.',
            whatIsUnknown: 'Whether the command needs to be re-run for the current task.',
            whatToCheck: `Confirm whether ${label} should be re-run (canceled does not mean PASS).`,
            missingDataNote: null,
          };
        }
        if (finding.reasonCode === 'later_call_cwd_mismatch') {
          const isCheck = m.isVerificationCheck === true;
          const noun = isCheck ? 'check' : 'command';
          const count = m.unlinkedCwdMismatchCount ?? 1;
          return {
            statusLabel,
            title:
              count > 1
                ? `${label}: ${count} later ${noun} calls unlinked (different working directory)`
                : `${label}: same ${noun} requested later, result cannot be linked to this directory`,
            condition,
            whatIsVisible:
              count > 1
                ? `Only the previous passing run is confirmed for this directory. Later ${count} request(s) for the same ${noun} only matched response(s) recorded under a different working directory and are not counted as confirmed runs.`
                : `Only the previous passing run is confirmed for this directory. A later request for the same ${noun} only matched a response recorded under a different working directory and is not counted as a confirmed run.`,
            whatIsUnknown:
              `Whether the later ${noun} call succeeded, failed, or applies to this directory — the unlinked response is not attributed here.`,
            whatToCheck: `Inspect the unlinked call record(s) in the source log and re-run ${label} in the target directory if needed (future check, not yet run).`,
            missingDataNote:
              'Needs a tool result recorded under a compatible working directory for the later call.',
          };
        }
        if (finding.reasonCode === 'unlinked_cwd_mismatch_ambiguous_order') {
          const isCheck = m.isVerificationCheck === true;
          const noun = isCheck ? 'check' : 'command';
          const count = m.unlinkedCwdMismatchCount ?? 1;
          return {
            statusLabel,
            title:
              count > 1
                ? `${label}: ${count} unlinked ${noun} calls with differing working directory (order ambiguous)`
                : `${label}: unlinked ${noun} call with differing working directory (order ambiguous)`,
            condition,
            whatIsVisible:
              `A confirmed passing run was recorded in this directory, and ${count} request(s) for the same ${noun} only matched response(s) under a different working directory. Timestamps/order are ambiguous, so it cannot be established which call occurred later.`,
            whatIsUnknown:
              `Which call ran later and whether the unlinked ${noun} call succeeded, failed, or applies to this directory.`,
            whatToCheck: `Inspect the source log records and re-run ${label} in the target directory if needed to confirm the current outcome (future check, not yet run).`,
            missingDataNote:
              'Needs compatible working directory metadata and unambiguous order between records.',
          };
        }
        if (finding.reasonCode === 'latest_run_passed_exit_zero') {
          return {
            statusLabel,
            title: `${label}: latest run exited 0`,
            condition,
            whatIsVisible: 'The latest recorded run completed with exit code 0.',
            whatIsUnknown: 'Branch/commit applicability and uncommitted changes are evaluated separately.',
            whatToCheck: 'Confirm applicability to the target branch and commit.',
            missingDataNote: null,
          };
        }
        return {
          statusLabel,
          title: `${label}: latest run completed without tool error`,
          condition,
          whatIsVisible: 'The latest recorded run completed without a tool error.',
          whatIsUnknown: 'Numeric exit code is not recorded separately; branch/commit applicability and uncommitted changes are evaluated separately.',
          whatToCheck: 'Confirm applicability to the target branch and commit.',
          missingDataNote: null,
        };
      }
      case 'LN-R05-external-unconfirmed': {
        const count = m.externalCandidateCount ?? 1;
        const tool = m.toolName ?? 'external tool';
        if (finding.reasonCode === 'external_dispatch_error') {
          return {
            statusLabel,
            title: `${count} external dispatch request(s) via ${tool} rejected`,
            condition:
              'External execution requests must be accepted by the runner before execution can start.',
            whatIsVisible: `Observed ${count} ${tool} request(s) rejected during dispatch (is_error:true). These request(s) did not enter execution.`,
            whatIsUnknown:
              'Whether the rejection was caused by invalid parameters, permissions, or runner availability.',
            whatToCheck:
              'Inspect the dispatch error in the source logs before attempting to re-submit the request.',
            missingDataNote: null,
          };
        }
        const condition =
          'External execution requests must have a recorded completion result before counting as verified.';
        const cwdNote = m.hasExplicitCwdOverride
          ? 'The tool call supplied its own working directory argument, whose resolved path and Git branch are not verified from the parent session.'
          : 'The background process working directory is not inferred from the parent session.';
        return {
          statusLabel,
          title: `${count} external run request(s) via ${tool} without confirmed result`,
          condition,
          whatIsVisible: `Observed ${count} ${tool} request(s) (queued: ${m.queuedCount ?? 0}, accepted without result: ${m.acceptedCount ?? 0}, dispatch error: ${m.dispatchErrorCount ?? 0}, unpaired: ${m.unpairedCount ?? 0}). A queued receipt or is_error:false confirms dispatch for these recorded request(s) only — never completion or other requests.`,
          whatIsUnknown: `Actual test completion, PASS/FAIL status, and effective working directory. ${cwdNote}`,
          whatToCheck: 'Check the external runner output or import a completion log before treating these jobs as verified.',
          missingDataNote: 'Needs a documented completion event with final job status, exit code, and actual working directory/commit.',
        };
      }
    }
  }

  // Inflect only the generated prefix. Keep user labels and literal commands intact.
  const objectLabel = label.replace(/^Команда (\d+)(?= · |$)/u, 'команду $1');
  // Russian locale
  switch (finding.ruleId) {
    case 'LN-R01-branch-verification': {
      const condition =
        'Для каждой ветки с ошибкой нужен более поздний успешный запуск на той же ветке.';
      if (finding.reasonCode === 'multiple_failing_branches_unverified') {
        const count = m.unconfirmedFailingBranchCount ?? 2;
        return {
          statusLabel,
          title: `${label}: ${count} ${pluralRu(count, 'ветка', 'ветки', 'веток')} с ошибкой не подтверждены`,
          condition,
          whatIsVisible: `Для ${count} ${pluralRu(count, 'ветки', 'веток', 'веток')} с ошибками нет последующего успешного запуска на тех же ветках.`,
          whatIsUnknown: 'Подтверждено ли исправление на каждой ветке с ошибкой и в текущей рабочей копии.',
          whatToCheck: `Уточните целевую ветку и при необходимости повторите ${objectLabel} на каждой неподтверждённой ветке (будущая проверка, ещё не выполнена).`,
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'pass_on_different_branch') {
        return {
          statusLabel,
          title: `${label}: успех зафиксирован на другой ветке`,
          condition,
          whatIsVisible: 'После ошибки успешный запуск выполнен на другой ветке Git.',
          whatIsUnknown: 'Проходит ли проверка на ветке с ошибкой и нет ли незафиксированных правок.',
          whatToCheck: `Проверьте целевую ветку и повторите ${objectLabel} на ветке с ошибкой (будущая проверка, ещё не выполнена).`,
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'pass_branch_unknown') {
        return {
          statusLabel,
          title: `${label}: ветка успешного запуска неизвестна`,
          condition,
          whatIsVisible: 'Ошибка зафиксирована на известной ветке, а последующий успех — без данных о ветке.',
          whatIsUnknown: 'На какой ветке прошёл успешный запуск: совпадение или различие веток доказать нельзя.',
          whatToCheck: `Уточните ветку успешного запуска или повторите ${objectLabel} на целевой ветке (будущая проверка, ещё не выполнена).`,
          missingDataNote: 'Нужна свежая запись ветки Git для успешного запуска.',
        };
      }
      if (finding.reasonCode === 'error_branch_unknown') {
        return {
          statusLabel,
          title: `${label}: ветка предыдущей ошибки неизвестна`,
          condition,
          whatIsVisible: 'Более ранняя ошибка не содержит данных о ветке; поздний запуск прошёл на известной ветке.',
          whatIsUnknown: 'Относятся ли оба запуска к одной ветке.',
          whatToCheck: `Уточните ветку исходной ошибки и проверьте ${objectLabel} на целевой ветке (будущая проверка, ещё не выполнена).`,
          missingDataNote: 'Нужна запись ветки Git для запуска с ошибкой.',
        };
      }
      if (finding.reasonCode === 'both_branches_unknown') {
        return {
          statusLabel,
          title: `${label}: нет данных о ветке у ошибки и успеха`,
          condition,
          whatIsVisible: 'И ошибка, и последующий успех не содержат данных о ветке Git.',
          whatIsUnknown: 'Совпадают ли ветки этих двух запусков.',
          whatToCheck: 'Проверьте метаданные ветки в исходных журналах и подтвердите целевую ветку локально.',
          missingDataNote: 'Нужны метаданные ветки Git для обоих запусков.',
        };
      }
      return {
        statusLabel,
        title: `${label}: успех подтверждён на той же ветке`,
        condition,
        whatIsVisible: 'После ошибки зафиксирован успешный запуск на той же известной ветке.',
        whatIsUnknown: 'Совпадение коммита и отсутствие незафиксированных правок (см. правило применимости).',
        whatToCheck: 'Убедитесь, что коммит актуален и нет незафиксированных изменений.',
        missingDataNote: null,
      };
    }
    case 'LN-R02-commit-applicability': {
      const condition =
        'Успешная проверка должна относиться к последним известным ветке и коммиту из журналов.';
      if (finding.reasonCode === 'different_commit_recorded') {
        return {
          statusLabel,
          title: `${label}: успех относится к другому коммиту`,
          condition,
          whatIsVisible:
            'Позже в журнале этого проекта отмечен другой SHA коммита, отличный от коммита этого успешного запуска.',
          whatIsUnknown:
            'Родство коммитов (предок/потомок), текущий HEAD и менялись ли связанные файлы между коммитами или локально.',
          whatToCheck: `Уточните текущий коммит и при изменении кода повторите ${objectLabel} (будущая проверка, ещё не выполнена).`,
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'latest_project_branch_differs') {
        return {
          statusLabel,
          title: `${label}: ветка успеха отличается от последней ветки проекта`,
          condition,
          whatIsVisible: 'Последняя известная ветка проекта в журналах отличается от ветки этой проверки.',
          whatIsUnknown: 'Актуален ли успех для последней ветки.',
          whatToCheck: `Уточните рабочую ветку и при необходимости повторите ${objectLabel} (будущая проверка, ещё не выполнена).`,
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'same_branch_commit_unknown') {
        return {
          statusLabel,
          title: `${label}: та же ветка, коммит неизвестен`,
          condition,
          whatIsVisible: 'Успешный запуск выполнен на той же известной ветке из журналов.',
          whatIsUnknown: 'SHA коммита отсутствует — совпадение имени ветки не доказывает тождество кода или чистоту рабочей копии.',
          whatToCheck: 'Проверьте коммит и отсутствие незафиксированных правок.',
          missingDataNote: 'Нужен SHA коммита в журнале для подтверждения версии кода.',
        };
      }
      if (finding.reasonCode === 'version_metadata_missing') {
        return {
          statusLabel,
          title: `${label}: ветка и коммит неизвестны`,
          condition,
          whatIsVisible: 'Запуск прошёл успешно, но ветка и коммит не записаны.',
          whatIsUnknown: 'К какому состоянию кода относится этот успех.',
          whatToCheck: 'Проверьте активную ветку, коммит и рабочее дерево перед опорой на результат.',
          missingDataNote: 'Нужны метаданные ветки Git и SHA коммита в записи запуска.',
        };
      }
      return {
        statusLabel,
        title: `${label}: совпадает известная версия кода`,
        condition,
        whatIsVisible: 'Ветка и коммит совпадают с последним известным состоянием в журналах.',
        whatIsUnknown: 'Незафиксированные локальные изменения вне журналов исключить нельзя.',
        whatToCheck: 'Убедитесь, что нет локальных правок и проверка покрывает нужный сценарий.',
        missingDataNote: null,
      };
    }
    case 'LN-R03-repeated-failure': {
      const condition =
        'Минимум две неудачные попытки с одинаковым непустым и неусечённым выводом ошибки без чистого восстановления.';
      if (finding.reasonCode === 'multiple_matching_error_groups') {
        return {
          statusLabel,
          title: `${label}: ${m.clusterCount ?? 2} отдельные группы повторяющихся ошибок`,
          condition,
          whatIsVisible: `${m.matchedErrorCount ?? 0} из ${m.failCount ?? 0} неудачных попыток образуют ${m.clusterCount ?? 2} группы с одинаковым выводом (${m.sessionCount ?? 1} ${pluralRu(m.sessionCount ?? 1, 'сессия', 'сессии', 'сессий')}).`,
          whatIsUnknown: 'Менялись ли файлы или окружение между попытками.',
          whatToCheck: 'Изучите причину каждой группы ошибок перед повторным запуском.',
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'matching_error_output_repeated') {
        return {
          statusLabel,
          title: `${label}: одинаковая ошибка повторилась ${m.matchedErrorCount ?? 2} ${pluralRu(m.matchedErrorCount ?? 2, 'раз', 'раза', 'раз')}`,
          condition,
          whatIsVisible: `${m.matchedErrorCount ?? 2} неудачных попыток (всего ошибок: ${m.failCount ?? 2}, сессий: ${m.sessionCount ?? 1}) дали одинаковый непустой вывод.`,
          whatIsUnknown: 'Менялись ли файлы или условия между попытками; сам факт повтора не доказывает лишний запуск.',
          whatToCheck: 'Проверьте причину ошибки и изменения между попытками перед повтором.',
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'incomplete_error_output_prevents_match') {
        return {
          statusLabel,
          title: `${label}: вывод ошибок неполон для сравнения`,
          condition,
          whatIsVisible: `Зафиксировано ${m.failCount ?? 2} ${pluralRu(m.failCount ?? 2, 'ошибка', 'ошибки', 'ошибок')}, но пустой, усечённый или слишком большой вывод не доказывает совпадение причины.`,
          whatIsUnknown: 'Вызваны ли эти падения одной и той же ошибкой.',
          whatToCheck: 'Проверьте полный текст ошибки в исходных журналах.',
          missingDataNote: 'Нужен полный, неусечённый вывод ошибки для каждой неудачной попытки.',
        };
      }
      if (finding.reasonCode === 'resolved_after_failure') {
        return {
          statusLabel,
          title: `${label}: восстановлено после ошибки`,
          condition,
          whatIsVisible:
            m.branchConfirmed === false
              ? 'После более ранних ошибок зафиксирован успешный запуск, но отсутствие метаданных ветки Git не позволяет доказать восстановление на той же ветке.'
              : 'После более ранней ошибки зафиксирован успешный запуск на той же известной ветке.',
          whatIsUnknown: 'Нет ли незафиксированных локальных правок вне журналов.',
          whatToCheck: 'Проверьте применимость к текущему коммиту и рабочему дереву.',
          missingDataNote: null,
        };
      }
      return {
        statusLabel,
        title: `${label}: ошибки с различающимся выводом`,
        condition,
        whatIsVisible: `${m.failCount ?? 2} неудачных попыток дали разный вывод — совпадения текста не обнаружено.`,
        whatIsUnknown: 'Связаны ли разные ошибки общей причиной.',
        whatToCheck: 'Изучите вывод последней ошибки.',
        missingDataNote: null,
      };
    }
    case 'LN-R04-unconfirmed-outcome': {
      const condition = 'Последний запуск должен завершиться подтверждённым успехом.';
      if (finding.reasonCode === 'ambiguous_run_order') {
        return {
          statusLabel,
          title: `${label}: конфликтующие исходы с одинаковым временем`,
          condition,
          whatIsVisible:
            'Конфликтующие запуски имеют одинаковые метки времени без доказанного порядка, поэтому нельзя подтвердить ни восстановление, ни регрессию.',
          whatIsUnknown:
            'Какой из конфликтующих запусков завершился последним и каково фактическое состояние рабочей копии.',
          whatToCheck: `Повторите ${objectLabel}, чтобы подтвердить текущий результат (будущая проверка, ещё не выполнена).`,
          missingDataNote: 'Нужны различающиеся метки времени или доказанный порядок в пределах одной сессии.',
        };
      }
      if (finding.reasonCode === 'ambiguous_tool_result') {
        return {
          statusLabel,
          title: `${label}: неоднозначное сопоставление результата инструмента`,
          condition,
          whatIsVisible:
            'Несколько ожидающих вызовов инструментов разделяли один идентификатор/контекст вызова, поэтому результат нельзя надёжно сопоставить.',
          whatIsUnknown:
            'Какой именно вызов дал какой результат и завершилась ли эта команда успехом или ошибкой.',
          whatToCheck: `Проверьте исходные записи журнала и при необходимости повторите ${objectLabel} для подтверждения (будущая проверка, ещё не выполнена).`,
          missingDataNote: 'Нужно однозначное сопоставление вызова и результата в исходных журналах.',
        };
      }
      if (finding.reasonCode === 'single_run_failed') {
        return {
          statusLabel,
          title: `${label}: одиночный запуск завершился ошибкой`,
          condition,
          whatIsVisible: 'Зафиксирован 1 запуск с ошибкой (остаётся видимым во «Все команды» даже при нуле повторных групп).',
          whatIsUnknown: 'Была ли ошибка исправлена позже вне выбранных журналов.',
          whatToCheck: `Изучите вывод ошибки и повторите ${objectLabel} после исправления (будущая проверка, ещё не выполнена).`,
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'latest_run_failed') {
        return {
          statusLabel,
          title: `${label}: последний запуск завершился ошибкой`,
          condition,
          whatIsVisible: `Последний запуск завершился ошибкой (всего ошибок в группе: ${m.failCount ?? 1}).`,
          whatIsUnknown: 'Исправлена ли ошибка после последней записи журнала.',
          whatToCheck: 'Изучите вывод последней ошибки и проверьте изменения в связанных файлах.',
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'background_task_unfinished') {
        return {
          statusLabel,
          title: `${label}: фоновое задание без итогового статуса`,
          condition,
          whatIsVisible: 'Последний запуск отправлен в фон, но итоговый статус завершения не записан.',
          whatIsUnknown: 'Завершился ли процесс успехом, ошибкой или продолжает работу.',
          whatToCheck: 'Проверьте фактический итог фоновой задачи (это не означает PASS).',
          missingDataNote: 'Нужна запись о завершении фоновой задачи с итоговым статусом.',
        };
      }
      if (finding.reasonCode === 'missing_exit_status') {
        return {
          statusLabel,
          title: `${label}: статус завершения отсутствует`,
          condition,
          whatIsVisible: 'Для последнего запуска нет надёжного кода выхода или флага успеха/ошибки.',
          whatIsUnknown: 'Прошла ли команда успешно или завершилась ошибкой.',
          whatToCheck: 'Проверьте фактический результат в исходном журнале (отсутствие статуса не означает PASS).',
          missingDataNote: 'Нужен явный код выхода или статус завершения инструмента.',
        };
      }
      if (finding.reasonCode === 'latest_run_canceled') {
        return {
          statusLabel,
          title: `${label}: последний запуск отменён`,
          condition,
          whatIsVisible: 'Последний запуск был прерван или отменён до завершения.',
          whatIsUnknown: 'Нужно ли повторить проверку для текущей задачи.',
          whatToCheck: `Уточните, нужно ли повторить ${objectLabel} (отмена не означает PASS).`,
          missingDataNote: null,
        };
      }
      if (finding.reasonCode === 'later_call_cwd_mismatch') {
        const isCheck = m.isVerificationCheck === true;
        const nounGen = isCheck ? 'той же проверки' : 'той же команды';
        const nounAcc = isCheck ? 'та же проверка' : 'та же команда';
        const count = m.unlinkedCwdMismatchCount ?? 1;
        return {
          statusLabel,
          title:
            count > 1
              ? `${label}: позже ${pluralRu(count, 'запрошен', 'запрошено', 'запрошено')} ещё ${count} ${pluralRu(count, 'вызов', 'вызова', 'вызовов')} ${nounGen} — результат не связан с этой папкой`
              : `${label}: позже запрошена ${nounAcc} — результат нельзя связать с этой папкой`,
          condition,
          whatIsVisible:
            count > 1
              ? `В этой папке известен только результат предыдущего успешного запуска. Позже ${pluralRu(count, 'зафиксирован', 'зафиксировано', 'зафиксировано')} ещё ${count} ${pluralRu(count, 'запрос', 'запроса', 'запросов')} ${nounGen}, но ответ для них пришёл с другой рабочей папкой — они не засчитаны в подтверждённые запуски.`
              : `В этой папке известен только результат предыдущего успешного запуска. Позже запрошена ${nounAcc}, но ответ для неё пришёл с другой рабочей папкой — этот вызов не засчитан в подтверждённые запуски.`,
          whatIsUnknown:
            'Успешно ли завершился более поздний вызов, была ли ошибка и относится ли ответ к этой папке — несвязанный ответ сюда не переносится.',
          whatToCheck: `Проверьте несопоставленную запись в исходном журнале и при необходимости повторите ${objectLabel} в целевой папке (будущая проверка, ещё не выполнена).`,
          missingDataNote:
            'Нужен результат более позднего вызова с совместимой рабочей папкой.',
        };
      }
      if (finding.reasonCode === 'unlinked_cwd_mismatch_ambiguous_order') {
        const isCheck = m.isVerificationCheck === true;
        const nounGen = isCheck ? 'той же проверки' : 'той же команды';
        const count = m.unlinkedCwdMismatchCount ?? 1;
        return {
          statusLabel,
          title:
            count > 1
              ? `${label}: ${count} ${pluralRu(count, 'несопоставленный вызов', 'несопоставленных вызова', 'несопоставленных вызовов')} ${nounGen} (разная папка, порядок неясен)`
              : `${label}: несопоставленный вызов ${nounGen} (разная папка, порядок неясен)`,
          condition,
          whatIsVisible:
            `В этой папке есть подтверждённый успешный запуск, и также ${pluralRu(count, 'зафиксирован', 'зафиксировано', 'зафиксировано')} ${count} ${pluralRu(count, 'запрос', 'запроса', 'запросов')} ${nounGen}, для которых ответ пришёл с другой рабочей папкой. Хронология неоднозначна — нельзя утверждать, какой вызов был позже.`,
          whatIsUnknown:
            'Какой вызов произошёл позже, завершился ли несвязанный вызов успехом или ошибкой и относится ли он к этой папке.',
          whatToCheck: `Проверьте исходные записи журнала и при необходимости повторите ${objectLabel} в целевой папке для подтверждения (будущая проверка, ещё не выполнена).`,
          missingDataNote:
            'Нужны совместимая рабочая папка и однозначный порядок записей.',
        };
      }
      if (finding.reasonCode === 'latest_run_passed_exit_zero') {
        return {
          statusLabel,
          title: `${label}: последний запуск завершился с кодом 0`,
          condition,
          whatIsVisible: 'Последний запуск в журнале завершился с кодом 0.',
          whatIsUnknown: 'Применимость к ветке/коммиту и локальные правки оцениваются отдельно.',
          whatToCheck: 'Проверьте актуальность для целевой ветки и коммита.',
          missingDataNote: null,
        };
      }
      return {
        statusLabel,
        title: `${label}: последний запуск завершился без ошибки инструмента`,
        condition,
        whatIsVisible: 'Последний запуск в журнале завершился без ошибки инструмента.',
        whatIsUnknown: 'Числовой код завершения отдельно не записан; применимость к ветке/коммиту и локальные правки оцениваются отдельно.',
        whatToCheck: 'Проверьте актуальность для целевой ветки и коммита.',
        missingDataNote: null,
      };
    }
    case 'LN-R05-external-unconfirmed': {
      const count = m.externalCandidateCount ?? 1;
      const tool = m.toolName ?? 'внешний инструмент';
      if (finding.reasonCode === 'external_dispatch_error') {
        return {
          statusLabel,
          title: `${count} ${pluralRu(count, 'запрос', 'запроса', 'запросов')} внешней отправки (${tool}) отклонён`,
          condition:
            'Запросы внешнего запуска должны быть приняты раннером до начала выполнения.',
          whatIsVisible: `Найдено ${count} ${pluralRu(count, 'запрос', 'запроса', 'запросов')} ${tool}, отклонённых при отправке (is_error:true). Они не были переданы на выполнение.`,
          whatIsUnknown:
            'Вызван ли отказ некорректными параметрами, правами доступа или недоступностью раннера.',
          whatToCheck:
            'Проверьте ошибку отправки в исходных журналах перед повторной попыткой запуска.',
          missingDataNote: null,
        };
      }
      const condition =
        'Запросы внешнего запуска должны иметь записанный итоговый результат, чтобы считаться проверкой.';
      const cwdNote = m.hasExplicitCwdOverride
        ? 'Инструменту передан собственный аргумент рабочего каталога, но его фактический путь и ветка не подтверждаются по родительской сессии.'
        : 'Рабочий каталог фонового процесса не угадывается по родительской сессии.';
      return {
        statusLabel,
        title: `${count} ${pluralRu(count, 'запрос', 'запроса', 'запросов')} внешнего запуска (${tool}) без итога`,
        condition,
        whatIsVisible: `Найдено ${count} ${pluralRu(count, 'вызов', 'вызова', 'вызовов')} ${tool} (в очереди: ${m.queuedCount ?? 0}, принято без итога: ${m.acceptedCount ?? 0}, ошибка отправки: ${m.dispatchErrorCount ?? 0}, без ответа: ${m.unpairedCount ?? 0}). Квитанция или is_error:false подтверждает отправку только для этих записанных запросов — никогда завершение или другие запросы.`,
        whatIsUnknown: `Фактическое завершение, PASS/FAIL и рабочий каталог. ${cwdNote}`,
        whatToCheck: 'Проверьте итоговый статус во внешнем раннере или добавьте журнал завершения.',
        missingDataNote: 'Нужна документированная запись завершения с итоговым статусом, кодом выхода и фактическим каталогом/коммитом.',
      };
    }
  }
}

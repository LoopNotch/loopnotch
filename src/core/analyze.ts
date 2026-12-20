/* SPDX-License-Identifier: MPL-2.0 */
import { detectCompoundCheckHint } from './compoundCheck';
import {
  applyGitStateTracking,
  isBranchInvalidatingEvent,
  isCommitInvalidatingEvent,
} from './gitState';
import {
  LIMITS,
  type AgentName,
  type AnalysisReport,
  type AnalyzeOptions,
  type BranchComparison,
  type CaseClassification,
  type CheckAssessment,
  type CheckFreshness,
  type CommandGroup,
  type CompoundCheckHint,
  type ErrorCluster,
  type GroupCwdMismatchInfo,
  type GroupCwdMismatchRef,
  type MissingBranchSide,
  type ProjectSummary,
  type RunEvent,
  type UnconfirmedCwdMismatchCall,
  type UnconfirmedCwdMismatchSafeRef,
  type UnlinkedCwdMismatchChronology,
  type VerifiedCheckRef,
} from './types';
import { isVerificationCommand } from './verifyCmd';

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/;

const FRESHNESS_SEVERITY: Record<CheckFreshness, number> = {
  needs_attention: 0,
  different_branch: 1,
  different_commit: 2,
  same_branch_commit_unknown: 3,
  version_unknown: 4,
  matches_known_version: 5,
};

function normBranch(b?: string | null): string | null {
  return typeof b === 'string' && b.trim() ? b.trim() : null;
}

function commitsMatch(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (HEX_SHA_RE.test(na) && HEX_SHA_RE.test(nb)) {
    return na.startsWith(nb) || nb.startsWith(na);
  }
  return false;
}

function effectiveCheckSeverity(c: CheckAssessment): number {
  if (c.freshness === 'needs_attention') return 0;
  if (
    c.successOnDifferentBranch ||
    c.freshness === 'different_branch' ||
    (c.recoveryBranchComparison === 'unknown' &&
      (c.recoveryBranchMissingSide === 'pass' ||
        c.recoveryBranchMissingSide === 'error')) ||
    (c.unlinkedCwdMismatch && c.unlinkedCwdMismatch.count > 0)
  ) {
    return 1;
  }
  return FRESHNESS_SEVERITY[c.freshness];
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

const AMBIGUOUS_STATUS_SEVERITY: Record<RunEvent['status'], number> = {
  error: 0,
  unknown: 1,
  canceled: 2,
  ok: 3,
};

function compareStableEventKey(a: RunEvent, b: RunEvent): number {
  const sidDiff = a.sessionId.localeCompare(b.sessionId);
  if (sidDiff !== 0) return sidDiff;
  const hashDiff = (a.fileHash ?? '').localeCompare(b.fileHash ?? '');
  if (hashDiff !== 0) return hashDiff;
  if (a.fileHash && a.fileHash === b.fileHash) {
    const callOrderDiff = compareOptionalOrder(a.callOrder, b.callOrder);
    if (callOrderDiff !== 0) return callOrderDiff;
    const resultOrderDiff = compareOptionalOrder(a.resultOrder, b.resultOrder);
    if (resultOrderDiff !== 0) return resultOrderDiff;
  }
  const callDiff = a.callId.localeCompare(b.callId);
  if (callDiff !== 0) return callDiff;
  const cmdDiff = a.cmd.localeCompare(b.cmd);
  if (cmdDiff !== 0) return cmdDiff;
  const cwdDiff = a.cwd.localeCompare(b.cwd);
  if (cwdDiff !== 0) return cwdDiff;
  const refDiff = a.callRef.localeCompare(b.callRef);
  if (refDiff !== 0) return refDiff;
  return a.fileSlot - b.fileSlot;
}

function compareEvents(a: RunEvent, b: RunEvent): number {
  if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
  const aComp = a.completedAt ?? Number.MAX_SAFE_INTEGER;
  const bComp = b.completedAt ?? Number.MAX_SAFE_INTEGER;
  if (aComp !== bComp) return aComp - bComp;
  return compareStableEventKey(a, b);
}

function hintOutcomeTime(h: CompoundCheckHint): number {
  if (typeof h.completedAt === 'number' && Number.isFinite(h.completedAt)) {
    return h.completedAt;
  }
  return typeof h.startedAt === 'number' && Number.isFinite(h.startedAt) ? h.startedAt : -Infinity;
}

function outcomeTime(e: RunEvent): number {
  return e.completedAt !== null && e.completedAt >= e.startedAt ? e.completedAt : e.startedAt;
}

export function isProvablyAfter(later: RunEvent, earlier: RunEvent): boolean {
  const outLater = outcomeTime(later);
  const outEarlier = outcomeTime(earlier);
  if (outLater > outEarlier) return true;
  if (outLater < outEarlier) return false;
  return (
    later.sessionId !== '' &&
    later.sessionId === earlier.sessionId &&
    Boolean(later.fileHash) &&
    later.fileHash === earlier.fileHash &&
    typeof earlier.resultOrder === 'number' &&
    Number.isFinite(earlier.resultOrder) &&
    typeof later.callOrder === 'number' &&
    Number.isFinite(later.callOrder) &&
    earlier.resultOrder < later.callOrder
  );
}

function compareByCompletion(a: RunEvent, b: RunEvent): number {
  const aOut = outcomeTime(a);
  const bOut = outcomeTime(b);
  if (aOut !== bOut) return aOut - bOut;
  if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
  return compareStableEventKey(a, b);
}

function detectSuccessBetweenFailures(runs: RunEvent[]): boolean {
  const errors = runs.filter((r) => r.status === 'error');
  if (errors.length < 2) return false;
  for (const pass of runs) {
    if (pass.status !== 'ok') continue;
    const hasEarlierErr = errors.some((err1) => isProvablyAfter(pass, err1));
    if (!hasEarlierErr) continue;
    const hasLaterErr = errors.some((err2) => isProvablyAfter(err2, pass));
    if (hasLaterErr) return true;
  }
  return false;
}

function classifyGroup(params: {
  runCount: number;
  lastStatus: RunEvent['status'];
  match: boolean;
  regressedAfterSuccess: boolean;
  successOnDifferentBranch: boolean;
  distinctErrorCount: number;
  failCount: number;
}): { classification: CaseClassification; priority: number } {
  const {
    runCount,
    lastStatus,
    match,
    regressedAfterSuccess,
    successOnDifferentBranch,
    distinctErrorCount,
    failCount,
  } = params;

  if (runCount <= 1) {
    return { classification: 'single_run', priority: 90 };
  }

  if (lastStatus === 'error') {
    if (match) {
      return { classification: 'repeated_error', priority: regressedAfterSuccess ? 8 : 10 };
    }
    if (regressedAfterSuccess) {
      return { classification: 'regressed_after_success', priority: 20 };
    }
    if (distinctErrorCount >= 2) {
      return { classification: 'different_errors', priority: 30 };
    }
    return { classification: 'single_error_repeat', priority: 35 };
  }

  if (lastStatus === 'unknown') {
    return { classification: 'unknown_latest', priority: failCount > 0 ? 40 : 45 };
  }

  if (lastStatus === 'canceled') {
    return { classification: 'canceled_latest', priority: 50 };
  }

  // lastStatus === 'ok'
  if (successOnDifferentBranch) {
    return { classification: 'cross_branch_unconfirmed', priority: 25 };
  }
  if (failCount > 0) {
    return { classification: 'recovered_after_error', priority: match ? 60 : 65 };
  }

  return { classification: 'routine_success', priority: 80 };
}

function computeCheckFreshness(params: {
  lastStatus: RunEvent['status'];
  checkBranch: string | null;
  checkCommit: string | null;
  projectLatestBranch: string | null;
  projectLatestCommit: string | null;
}): CheckFreshness {
  const {
    lastStatus,
    checkBranch,
    checkCommit,
    projectLatestBranch,
    projectLatestCommit,
  } = params;

  if (lastStatus !== 'ok') {
    return 'needs_attention';
  }
  if (checkBranch && projectLatestBranch && checkBranch !== projectLatestBranch) {
    return 'different_branch';
  }
  if (checkCommit && projectLatestCommit && !commitsMatch(checkCommit, projectLatestCommit)) {
    return 'different_commit';
  }
  if (checkCommit && projectLatestCommit && commitsMatch(checkCommit, projectLatestCommit)) {
    return 'matches_known_version';
  }
  if (checkBranch && projectLatestBranch && checkBranch === projectLatestBranch) {
    return 'same_branch_commit_unknown';
  }
  return 'version_unknown';
}

function isGitTimelineEvent(e: RunEvent): boolean {
  return (
    e.gitSource === 'git_command' ||
    isBranchInvalidatingEvent(e) ||
    isCommitInvalidatingEvent(e)
  );
}

function compareForProjectGitState(a: RunEvent, b: RunEvent): number {
  if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
  const aGit = isGitTimelineEvent(a) ? 1 : 0;
  const bGit = isGitTimelineEvent(b) ? 1 : 0;
  if (aGit !== bGit) return aGit - bGit;
  return compareByCompletion(a, b);
}

function resolveProjectGitState(scopeEvents: RunEvent[]): {
  latestGitBranch: string | null;
  latestGitCommit: string | null;
} {
  const ordered = [...scopeEvents].sort(compareForProjectGitState);

  let latestGitBranch: string | null = null;
  let branchWinner: RunEvent | null = null;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const e = ordered[i]!;
    const branch = normBranch(e.gitBranch);
    if (branch) {
      latestGitBranch = branch;
      branchWinner = e;
      break;
    }
    if (isBranchInvalidatingEvent(e)) {
      break;
    }
  }

  if (latestGitBranch !== null && branchWinner !== null) {
    const wOut = outcomeTime(branchWinner);
    const wGit = isGitTimelineEvent(branchWinner);
    const hasBranchConflict = ordered.some((e) => {
      if (e.sessionId === branchWinner!.sessionId) return false;
      if (e.startedAt !== branchWinner!.startedAt) return false;
      if (outcomeTime(e) !== wOut) return false;
      if (isGitTimelineEvent(e) !== wGit) return false;
      const eb = normBranch(e.gitBranch);
      return eb !== null && eb !== latestGitBranch;
    });
    if (hasBranchConflict) {
      latestGitBranch = null;
    }
  }

  let latestGitCommit: string | null = null;
  let commitWinner: RunEvent | null = null;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const e = ordered[i]!;
    const branch = normBranch(e.gitBranch);
    const commit =
      typeof e.gitCommit === 'string' && e.gitCommit.trim() ? e.gitCommit.trim() : null;

    if (latestGitBranch !== null && branch !== null && branch !== latestGitBranch) {
      break;
    }
    if (commit) {
      latestGitCommit = commit;
      commitWinner = e;
      break;
    }
    if (isBranchInvalidatingEvent(e) || isCommitInvalidatingEvent(e)) {
      break;
    }
  }

  if (latestGitCommit !== null && commitWinner !== null) {
    const wOut = outcomeTime(commitWinner);
    const wGit = isGitTimelineEvent(commitWinner);
    const hasCommitConflict = ordered.some((e) => {
      if (e.sessionId === commitWinner!.sessionId) return false;
      if (e.startedAt !== commitWinner!.startedAt) return false;
      if (outcomeTime(e) !== wOut) return false;
      if (isGitTimelineEvent(e) !== wGit) return false;
      const ec =
        typeof e.gitCommit === 'string' && e.gitCommit.trim() ? e.gitCommit.trim() : null;
      return ec !== null && !commitsMatch(ec, latestGitCommit!);
    });
    if (hasCommitConflict) {
      latestGitCommit = null;
    }
  }

  return { latestGitBranch, latestGitCommit };
}

function cloneCwdMismatchInfo(
  info?: GroupCwdMismatchInfo | null
): GroupCwdMismatchInfo | null | undefined {
  if (info === undefined) return undefined;
  if (info === null) return null;
  return {
    count: info.count,
    chronology: info.chronology,
    refs: info.refs.map((r) => ({ ...r })),
  };
}

function isSameSessionAndFile(c: UnconfirmedCwdMismatchCall, r: RunEvent): boolean {
  return (
    c.sessionId !== '' &&
    c.sessionId === r.sessionId &&
    Boolean(c.fileHash) &&
    c.fileHash === r.fileHash
  );
}

function hasSameFileSequentialOrder(c: UnconfirmedCwdMismatchCall, r: RunEvent): boolean {
  return (
    isSameSessionAndFile(c, r) &&
    typeof r.resultOrder === 'number' &&
    Number.isFinite(r.resultOrder) &&
    typeof c.callOrder === 'number' &&
    Number.isFinite(c.callOrder) &&
    r.resultOrder < c.callOrder
  );
}

function isMismatchProvablyAfterRun(c: UnconfirmedCwdMismatchCall, r: RunEvent): boolean {
  if (r.completedAt !== null && r.completedAt >= r.startedAt) {
    return (
      c.startedAt > r.completedAt ||
      (c.startedAt === r.completedAt && hasSameFileSequentialOrder(c, r))
    );
  }
  return c.startedAt >= r.startedAt && hasSameFileSequentialOrder(c, r);
}

function isMismatchProvablyBeforeRun(c: UnconfirmedCwdMismatchCall, r: RunEvent): boolean {
  return c.startedAt < r.startedAt && !hasSameFileSequentialOrder(c, r);
}

function classifyMismatchAgainstRun(
  c: UnconfirmedCwdMismatchCall,
  r: RunEvent
): 'after_latest' | 'before_latest' | 'ambiguous' {
  if (isMismatchProvablyAfterRun(c, r)) return 'after_latest';
  if (isMismatchProvablyBeforeRun(c, r)) return 'before_latest';
  return 'ambiguous';
}

function compareMismatchCalls(
  a: UnconfirmedCwdMismatchCall,
  b: UnconfirmedCwdMismatchCall
): number {
  if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
  if (a.fileSlot !== b.fileSlot) return a.fileSlot - b.fileSlot;
  const orderDiff = compareOptionalOrder(a.callOrder, b.callOrder);
  if (orderDiff !== 0) return orderDiff;
  const refDiff = a.callRef.localeCompare(b.callRef);
  if (refDiff !== 0) return refDiff;
  return a.callId.localeCompare(b.callId);
}

export function analyze(
  events: RunEvent[],
  join = false,
  options?: AnalyzeOptions
): AnalysisReport {
  const sorted = events.map((e) => ({ ...e })).sort(compareEvents);

  const seen = new Set<string>();
  const dedupedEvents: RunEvent[] = [];
  let duplicateCount = 0;

  for (const e of sorted) {
    const dedupeKey = JSON.stringify([
      e.agent,
      e.sessionIdSource === 'explicit' ? e.sessionId : '',
      e.callId || e.sessionId,
      e.startedAt,
      e.cmd,
      e.cwd,
    ]);
    if (seen.has(dedupeKey)) {
      duplicateCount++;
      continue;
    }
    seen.add(dedupeKey);
    dedupedEvents.push(e);
  }

  const seenMismatch = new Set<string>();
  const dedupedMismatches: UnconfirmedCwdMismatchCall[] = [];
  for (const c of options?.cwdMismatchCalls ?? []) {
    const dedupeKey = JSON.stringify([
      c.agent,
      c.sessionIdSource === 'explicit' ? c.sessionId : '',
      c.callId || c.sessionId,
      c.startedAt,
      c.cmd,
      c.cwd,
    ]);
    if (seen.has(dedupeKey) || seenMismatch.has(dedupeKey)) {
      continue;
    }
    seenMismatch.add(dedupeKey);
    dedupedMismatches.push(c);
  }
  dedupedMismatches.sort(compareMismatchCalls);

  const unconfirmedCwdMismatchCount = dedupedMismatches.length;
  const unconfirmedCwdMismatchRefs: UnconfirmedCwdMismatchSafeRef[] =
    dedupedMismatches.map((c) => ({
      fileSlot: c.fileSlot,
      callRef: c.callRef,
      startedAt: c.startedAt,
    }));

  const mismatchesByGroupKey = new Map<string, UnconfirmedCwdMismatchCall[]>();
  for (const c of dedupedMismatches) {
    const scope = join ? '*' : c.cwd || c.sessionId || `file:${c.fileSlot}`;
    const groupKey = JSON.stringify([scope, c.cmd]);
    let list = mismatchesByGroupKey.get(groupKey);
    if (!list) {
      list = [];
      mismatchesByGroupKey.set(groupKey, list);
    }
    list.push(c);
  }

  applyGitStateTracking(dedupedEvents);

  const projectIdsByScope = new Map<string, number>();
  const scopeKindsByScope = new Map<string, 'cwd' | 'session' | 'joined'>();
  const eventsByScope = new Map<string, RunEvent[]>();
  const groupsByKey = new Map<
    string,
    {
      key: string;
      projectId: number;
      scope: string;
      scopeKind: 'cwd' | 'session' | 'joined';
      cmd: string;
      runs: RunEvent[];
    }
  >();

  const uniqueSessionIds = new Set<string>();
  const totalRuns = dedupedEvents.length;

  for (const e of dedupedEvents) {
    if (e.sessionId) {
      uniqueSessionIds.add(e.sessionId);
    } else {
      uniqueSessionIds.add(`file:${e.fileSlot}`);
    }

    const scope = join ? '*' : e.cwd || e.sessionId || `file:${e.fileSlot}`;
    const scopeKind: 'cwd' | 'session' | 'joined' = join ? 'joined' : e.cwd ? 'cwd' : 'session';

    if (!projectIdsByScope.has(scope)) {
      projectIdsByScope.set(scope, projectIdsByScope.size + 1);
      scopeKindsByScope.set(scope, scopeKind);
    }
    const projectId = projectIdsByScope.get(scope)!;

    let scopeList = eventsByScope.get(scope);
    if (!scopeList) {
      scopeList = [];
      eventsByScope.set(scope, scopeList);
    }
    scopeList.push(e);

    const groupKey = JSON.stringify([scope, e.cmd]);
    let bucket = groupsByKey.get(groupKey);
    if (!bucket) {
      bucket = {
        key: groupKey,
        projectId,
        scope,
        scopeKind,
        cmd: e.cmd,
        runs: [],
      };
      groupsByKey.set(groupKey, bucket);
    }
    bucket.runs.push(e);
  }

  const lastVerifiedByScope = new Map<string, VerifiedCheckRef>();
  const allCheckRefs: VerifiedCheckRef[] = [];
  const scopeCompletionEvents = new Map<string, RunEvent[]>();

  for (const [scope, scopeEvents] of eventsByScope.entries()) {
    const projectId = projectIdsByScope.get(scope)!;
    const byCompletion = [...scopeEvents].sort(compareByCompletion);
    scopeCompletionEvents.set(scope, byCompletion);

    const verifiedRefs: Array<{ event: RunEvent; ref: VerifiedCheckRef }> = [];
    for (const e of byCompletion) {
      if (e.status === 'ok' && isVerificationCommand(e.cmd)) {
        const ref: VerifiedCheckRef = {
          groupKey: JSON.stringify([scope, e.cmd]),
          groupNumber: 0,
          projectId,
          agent: e.agent,
          cmd: e.cmd,
          startedAt: e.startedAt,
          completedAt: e.completedAt,
          fileSlot: e.fileSlot,
          callRef: e.callRef,
          resultRef: e.resultRef,
          gitBranch: e.gitBranch ?? null,
          gitCommit: e.gitCommit ?? null,
        };
        verifiedRefs.push({ event: e, ref });
        allCheckRefs.push(ref);
      }
    }

    if (verifiedRefs.length > 0) {
      lastVerifiedByScope.set(scope, verifiedRefs[verifiedRefs.length - 1]!.ref);
    }

    for (const e of scopeEvents) {
      if (e.status === 'ok') {
        e.previousCheck = null;
        continue;
      }
      let matchedRef: VerifiedCheckRef | null = null;
      for (let i = verifiedRefs.length - 1; i >= 0; i--) {
        const candidate = verifiedRefs[i]!;
        if (candidate.event === e) {
          continue;
        }
        const finishedBeforeStart =
          candidate.event.completedAt !== null
            ? candidate.event.completedAt <= e.startedAt
            : candidate.event.startedAt < e.startedAt;
        if (finishedBeforeStart) {
          matchedRef = candidate.ref;
          break;
        }
      }
      e.previousCheck = matchedRef;
    }
  }

  const groups: CommandGroup[] = [];

  for (const bucket of groupsByKey.values()) {
    const runs = bucket.runs;

    let active: RunEvent[] = [];
    for (const r of runs) {
      active = active.filter(
        (prev) =>
          (prev.statusReason === 'background_running' && prev.completedAt === null) ||
          outcomeTime(prev) > r.startedAt
      );
      if (active.length > 0) {
        r.parallelOverlap = true;
        for (const prev of active) {
          prev.parallelOverlap = true;
        }
      }
      active.push(r);
    }
    const hasParallelRuns = runs.some((r) => r.parallelOverlap === true);

    const runsByCompletion = [...runs].sort(compareByCompletion);
    const frontier = runs.filter(
      (r) => !runs.some((other) => other !== r && isProvablyAfter(other, r))
    );
    const hasAmbiguousOrder = new Set(frontier.map((r) => r.status)).size > 1;
    const last = hasAmbiguousOrder
      ? [...frontier].sort((a, b) => {
          const sevDiff = AMBIGUOUS_STATUS_SEVERITY[a.status] - AMBIGUOUS_STATUS_SEVERITY[b.status];
          if (sevDiff !== 0) return sevDiff;
          return compareByCompletion(a, b);
        })[0]!
      : runsByCompletion[runsByCompletion.length - 1]!;

    let failCount = 0;
    let passCount = 0;
    let unknownCount = 0;
    let canceledCount = 0;
    let hasTruncatedError = false;
    let hasEmptyError = false;
    let hasTooLargeError = false;
    let lastSuccessRun: RunEvent | null = null;

    const sessionIds = new Set<string>();
    const agents: AgentName[] = [];
    const modelsUsed: string[] = [];
    const branches: string[] = [];
    const commits: string[] = [];
    const errorBuckets = new Map<string, RunEvent[]>();

    for (const r of runsByCompletion) {
      if (r.status === 'ok') {
        lastSuccessRun = r;
      }
    }

    for (const r of runs) {
      sessionIds.add(r.sessionId || `file:${r.fileSlot}`);
      if (!agents.includes(r.agent)) {
        agents.push(r.agent);
      }
      if (r.model && !modelsUsed.includes(r.model)) {
        modelsUsed.push(r.model);
      }
      if (r.gitBranch && !branches.includes(r.gitBranch)) {
        branches.push(r.gitBranch);
      }
      if (r.gitCommit && !commits.includes(r.gitCommit)) {
        commits.push(r.gitCommit);
      }

      if (r.status === 'ok') {
        passCount++;
      } else if (r.status === 'error') {
        failCount++;
        r.outputPreview = r.output.slice(0, LIMITS.ERROR_PREVIEW_CHARS);
        r.errorClusterId = null;

        if (r.outputTruncated) {
          hasTruncatedError = true;
        }
        if (r.output.length === 0) {
          hasEmptyError = true;
        }
        if (r.outputTooLarge || r.output.length > LIMITS.MAX_ERROR_MATCH_CHARS) {
          r.outputTooLarge = true;
          hasTooLargeError = true;
        }

        if (
          r.output.length > 0 &&
          !r.outputTruncated &&
          r.output.length <= LIMITS.MAX_ERROR_MATCH_CHARS
        ) {
          let list = errorBuckets.get(r.output);
          if (!list) {
            list = [];
            errorBuckets.set(r.output, list);
          }
          list.push(r);
        }
      } else if (r.status === 'unknown') {
        unknownCount++;
      } else if (r.status === 'canceled') {
        canceledCount++;
      }
    }

    let nextClusterId = 1;
    let matchedErrorCount = 0;
    const errorClusters: ErrorCluster[] = [];

    for (const clusterRuns of errorBuckets.values()) {
      if (clusterRuns.length >= 2) {
        const clusterId = nextClusterId++;
        const clusterSessions = new Set<string>();
        const clusterAgents: AgentName[] = [];
        const clusterBranches: string[] = [];
        let firstAt = clusterRuns[0]!.startedAt;
        let lastAt = outcomeTime(clusterRuns[0]!);

        for (const cr of clusterRuns) {
          cr.errorClusterId = clusterId;
          clusterSessions.add(cr.sessionId || `file:${cr.fileSlot}`);
          if (!clusterAgents.includes(cr.agent)) {
            clusterAgents.push(cr.agent);
          }
          if (cr.gitBranch && !clusterBranches.includes(cr.gitBranch)) {
            clusterBranches.push(cr.gitBranch);
          }
          if (cr.startedAt < firstAt) {
            firstAt = cr.startedAt;
          }
          const crOut = outcomeTime(cr);
          if (crOut > lastAt) {
            lastAt = crOut;
          }
        }

        matchedErrorCount += clusterRuns.length;
        errorClusters.push({
          id: clusterId,
          count: clusterRuns.length,
          sessionCount: clusterSessions.size,
          agents: clusterAgents,
          branches: clusterBranches,
          firstAt,
          lastAt,
          preview: clusterRuns[0]!.output.slice(0, LIMITS.ERROR_PREVIEW_CHARS),
          sampleFileSlot: clusterRuns[0]!.fileSlot,
          sampleCallRef: clusterRuns[0]!.callRef,
        });
      }
    }

    const clusterCount = errorClusters.length;
    const largestClusterCount =
      errorClusters.length > 0 ? Math.max(...errorClusters.map((c) => c.count)) : 0;
    const distinctErrorCount = errorBuckets.size;
    const match = matchedErrorCount >= 2;
    const sessionCount = sessionIds.size;
    const cross = sessionCount > 1;
    const withinSession = runs.length > 1 && sessionCount === 1;
    const modelSwitched = modelsUsed.length > 1;
    const hasMixedBranches = branches.length > 1;
    const successBetweenFailures = detectSuccessBetweenFailures(runs);

    if (hasAmbiguousOrder) {
      agents.sort((a, b) => a.localeCompare(b));
    }

    let successOnDifferentBranch = false;
    let recoveredAfterFailure = false;
    let recoveryBranchComparison: BranchComparison | null = null;
    let recoveryBranchMissingSide: MissingBranchSide = null;
    if (!hasAmbiguousOrder && last.status === 'ok' && failCount > 0) {
      const lastBranch = normBranch(last.gitBranch);
      const failedBranches = new Set<string>();
      let hasUnknownErrorBranch = false;
      for (const r of runsByCompletion) {
        if (r.status === 'error') {
          const rb = normBranch(r.gitBranch);
          if (rb) {
            failedBranches.add(rb);
          } else {
            hasUnknownErrorBranch = true;
          }
        }
      }

      let hasUnconfirmedKnownBranchWithUnknownPass = false;
      let hasConfirmedDifferentBranch = false;
      for (const b of failedBranches) {
        const errorsOnB = runs.filter((r) => r.status === 'error' && normBranch(r.gitBranch) === b);
        const hasSubsequentOkOnB = runs.some(
          (okRun) =>
            okRun.status === 'ok' &&
            normBranch(okRun.gitBranch) === b &&
            errorsOnB.every((errRun) => isProvablyAfter(okRun, errRun))
        );
        const hasSubsequentUnknownOk =
          !hasSubsequentOkOnB &&
          runs.some(
            (okRun) =>
              okRun.status === 'ok' &&
              normBranch(okRun.gitBranch) === null &&
              errorsOnB.every((errRun) => isProvablyAfter(okRun, errRun))
          );
        if (!hasSubsequentOkOnB) {
          if (hasSubsequentUnknownOk) {
            hasUnconfirmedKnownBranchWithUnknownPass = true;
          } else {
            hasConfirmedDifferentBranch = true;
          }
        }
      }

      if (hasConfirmedDifferentBranch) {
        recoveryBranchComparison = 'different';
        recoveryBranchMissingSide = null;
        successOnDifferentBranch = true;
        recoveredAfterFailure = false;
      } else if (hasUnconfirmedKnownBranchWithUnknownPass) {
        recoveryBranchComparison = 'unknown';
        recoveryBranchMissingSide = 'pass';
        successOnDifferentBranch = false;
        recoveredAfterFailure = false;
      } else if (hasUnknownErrorBranch) {
        recoveryBranchComparison = 'unknown';
        recoveryBranchMissingSide = lastBranch !== null ? 'error' : 'both';
        successOnDifferentBranch = false;
        recoveredAfterFailure = lastBranch === null;
      } else {
        recoveryBranchComparison = 'same';
        recoveryBranchMissingSide = null;
        successOnDifferentBranch = false;
        recoveredAfterFailure = true;
      }
    }

    let regressedAfterSuccess = false;
    let passedOnDifferentBranch = false;
    let regressionBranchComparison: BranchComparison | null = null;
    let regressionBranchMissingSide: MissingBranchSide = null;
    if (!hasAmbiguousOrder && last.status === 'error' && passCount > 0) {
      const lastBranch = normBranch(last.gitBranch);
      const okRuns = runs.filter((r) => r.status === 'ok' && isProvablyAfter(last, r));
      if (okRuns.length > 0) {
        const hasSameBranchPass =
          lastBranch !== null && okRuns.some((r) => normBranch(r.gitBranch) === lastBranch);
        const hasUnknownPassBranch = okRuns.some((r) => normBranch(r.gitBranch) === null);
        const hasKnownPassBranch = okRuns.some((r) => normBranch(r.gitBranch) !== null);

        if (hasSameBranchPass) {
          regressionBranchComparison = 'same';
          regressionBranchMissingSide = null;
          regressedAfterSuccess = true;
          passedOnDifferentBranch = false;
        } else if (lastBranch !== null && !hasUnknownPassBranch) {
          regressionBranchComparison = 'different';
          regressionBranchMissingSide = null;
          regressedAfterSuccess = false;
          passedOnDifferentBranch = true;
        } else {
          regressionBranchComparison = 'unknown';
          regressionBranchMissingSide =
            lastBranch === null ? (hasKnownPassBranch ? 'error' : 'both') : 'pass';
          regressedAfterSuccess = true;
          passedOnDifferentBranch = false;
        }
      }
    }

    const { classification, priority: basePriority } = hasAmbiguousOrder
      ? { classification: 'ambiguous_order' as CaseClassification, priority: 22 }
      : classifyGroup({
          runCount: runs.length,
          lastStatus: last.status,
          match,
          regressedAfterSuccess,
          successOnDifferentBranch,
          distinctErrorCount,
          failCount,
        });

    const candidateMismatches = mismatchesByGroupKey.get(bucket.key) ?? [];
    const keptMismatchRefs: GroupCwdMismatchRef[] = [];
    for (const c of candidateMismatches) {
      let rel: 'after_latest' | 'before_latest' | 'ambiguous';
      if (hasAmbiguousOrder) {
        if (runs.every((r) => isMismatchProvablyAfterRun(c, r))) {
          rel = 'after_latest';
        } else if (runs.every((r) => isMismatchProvablyBeforeRun(c, r))) {
          rel = 'before_latest';
        } else {
          rel = 'ambiguous';
        }
      } else {
        rel = classifyMismatchAgainstRun(c, last);
      }
      if (rel === 'before_latest') {
        continue;
      }
      keptMismatchRefs.push({
        fileSlot: c.fileSlot,
        callRef: c.callRef,
        startedAt: c.startedAt,
        chronology: rel,
      });
    }
    const unlinkedCwdMismatch: GroupCwdMismatchInfo | null =
      keptMismatchRefs.length > 0
        ? {
            count: keptMismatchRefs.length,
            chronology: keptMismatchRefs.some((r) => r.chronology === 'after_latest')
              ? ('after_latest' as UnlinkedCwdMismatchChronology)
              : ('ambiguous' as UnlinkedCwdMismatchChronology),
            refs: keptMismatchRefs,
          }
        : null;

    const priority =
      unlinkedCwdMismatch !== null &&
      runs.length > 1 &&
      last.status === 'ok' &&
      basePriority > 42
        ? 42
        : basePriority;

    const isVerificationCheck = isVerificationCommand(bucket.cmd);

    groups.push({
      key: bucket.key,
      number: 0,
      projectId: bucket.projectId,
      scope: bucket.scope,
      scopeKind: bucket.scopeKind,
      cmd: bucket.cmd,
      runs,
      last,
      classification,
      priority,
      match,
      matchedErrorCount,
      distinctErrorCount,
      errorClusters,
      clusterCount,
      largestClusterCount,
      failCount,
      passCount,
      unknownCount,
      canceledCount,
      cross,
      withinSession,
      sessionCount,
      agents,
      modelsUsed,
      modelSwitched,
      branches,
      commits,
      hasMixedBranches,
      successBetweenFailures,
      regressedAfterSuccess,
      recoveredAfterFailure,
      successOnDifferentBranch,
      passedOnDifferentBranch,
      recoveryBranchComparison,
      recoveryBranchMissingSide,
      regressionBranchComparison,
      regressionBranchMissingSide,
      isVerificationCheck,
      freshness: null,
      hasParallelRuns,
      hasAmbiguousOrder,
      hasTruncatedError,
      hasEmptyError,
      hasTooLargeError,
      lastSuccessRun,
      projectLastVerifiedCheck: null,
      unlinkedCwdMismatch,
    });
  }

  groups.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.cross !== b.cross) return Number(b.cross) - Number(a.cross);
    if (a.matchedErrorCount !== b.matchedErrorCount) {
      return b.matchedErrorCount - a.matchedErrorCount;
    }
    const aOut = outcomeTime(a.last);
    const bOut = outcomeTime(b.last);
    if (aOut !== bOut) return bOut - aOut;
    if (a.last.startedAt !== b.last.startedAt) return b.last.startedAt - a.last.startedAt;
    if (a.runs.length !== b.runs.length) return b.runs.length - a.runs.length;
    return a.key.localeCompare(b.key);
  });

  const groupNumberByKey = new Map<string, number>();
  groups.forEach((g, idx) => {
    g.number = idx + 1;
    groupNumberByKey.set(g.key, g.number);
  });

  for (const ref of allCheckRefs) {
    ref.groupNumber = groupNumberByKey.get(ref.groupKey) ?? 0;
  }

  for (const g of groups) {
    g.projectLastVerifiedCheck = lastVerifiedByScope.get(g.scope) ?? null;
  }

  const projects: ProjectSummary[] = [];
  for (const [scope, projectId] of projectIdsByScope.entries()) {
    const scopeKind = scopeKindsByScope.get(scope)!;
    const projectGroups = groups.filter((g) => g.projectId === projectId);
    const scopeEvents = eventsByScope.get(scope) ?? [];
    const { latestGitBranch, latestGitCommit } = resolveProjectGitState(scopeEvents);

    const checks: CheckAssessment[] = [];
    for (const g of projectGroups) {
      if (!g.isVerificationCheck) {
        continue;
      }
      const checkBranch = g.last.gitBranch ?? null;
      const checkCommit = g.last.gitCommit ?? null;
      const freshness = g.hasAmbiguousOrder
        ? 'needs_attention'
        : computeCheckFreshness({
            lastStatus: g.last.status,
            checkBranch,
            checkCommit,
            projectLatestBranch: latestGitBranch,
            projectLatestCommit: latestGitCommit,
          });
      g.freshness = freshness;
      const lastVerified = lastVerifiedByScope.get(scope);
      if (lastVerified && lastVerified.groupKey === g.key) {
        lastVerified.freshness = freshness;
        lastVerified.successOnDifferentBranch = g.successOnDifferentBranch;
        lastVerified.recoveryBranchComparison = g.recoveryBranchComparison;
        lastVerified.recoveryBranchMissingSide = g.recoveryBranchMissingSide;
        if (g.hasAmbiguousOrder) {
          lastVerified.ambiguousOrder = true;
        }
        if (g.unlinkedCwdMismatch) {
          lastVerified.unlinkedCwdMismatch = cloneCwdMismatchInfo(g.unlinkedCwdMismatch);
        }
      }
      checks.push({
        groupKey: g.key,
        groupNumber: g.number,
        projectId,
        cmd: g.cmd,
        lastStatus: g.hasAmbiguousOrder ? 'unknown' : g.last.status,
        lastAgent: g.last.agent,
        startedAt: g.last.startedAt,
        completedAt: g.last.completedAt,
        freshness,
        gitBranch: checkBranch,
        gitCommit: checkCommit,
        projectLatestBranch: latestGitBranch,
        projectLatestCommit: latestGitCommit,
        successOnDifferentBranch: g.successOnDifferentBranch,
        recoveryBranchComparison: g.recoveryBranchComparison,
        recoveryBranchMissingSide: g.recoveryBranchMissingSide,
        uncommittedCaveat: true,
        ...(g.hasAmbiguousOrder ? { hasAmbiguousOrder: true } : {}),
        ...(g.unlinkedCwdMismatch
          ? { unlinkedCwdMismatch: cloneCwdMismatchInfo(g.unlinkedCwdMismatch) }
          : {}),
      });
    }

    checks.sort((a, b) => {
      const sevDiff = effectiveCheckSeverity(a) - effectiveCheckSeverity(b);
      if (sevDiff !== 0) return sevDiff;
      const aOut = a.completedAt ?? a.startedAt;
      const bOut = b.completedAt ?? b.startedAt;
      if (aOut !== bOut) return bOut - aOut;
      return a.groupNumber - b.groupNumber;
    });

    const compoundCheckHints: CompoundCheckHint[] = [];
    for (const g of projectGroups) {
      if (g.isVerificationCheck) {
        continue;
      }
      const candidate = detectCompoundCheckHint(g.cmd);
      if (!candidate) {
        continue;
      }
      for (let runIndex = 0; runIndex < g.runs.length; runIndex++) {
        const run = g.runs[runIndex]!;
        compoundCheckHints.push({
          kind: candidate.kind,
          projectId,
          groupNumber: g.number,
          runIndex,
          status: run.status,
          startedAt: run.startedAt,
          completedAt: run.completedAt,
          fileSlot: run.fileSlot,
          callRef: run.callRef,
          resultRef: run.resultRef,
        });
      }
    }
    compoundCheckHints.sort((a, b) => {
      const aOut = hintOutcomeTime(a);
      const bOut = hintOutcomeTime(b);
      if (aOut !== bOut) return bOut > aOut ? 1 : -1;
      if (a.groupNumber !== b.groupNumber) return a.groupNumber - b.groupNumber;
      return b.runIndex - a.runIndex;
    });

    projects.push({
      projectId,
      scope,
      scopeKind,
      cwdDisplay: scopeKind === 'cwd' ? scope : null,
      groupCount: projectGroups.length,
      repeatedCount: projectGroups.filter((g) => g.runs.length > 1).length,
      unresolvedErrorCount: projectGroups.filter(
        (g) => g.last.status === 'error' || (g.hasAmbiguousOrder && g.failCount > 0)
      ).length,
      lastVerifiedCheck: lastVerifiedByScope.get(scope) ?? null,
      latestGitBranch,
      latestGitCommit,
      checks,
      compoundCheckHints,
    });
  }
  projects.sort((a, b) => a.projectId - b.projectId);

  const repeatedCount = groups.filter((g) => g.runs.length > 1).length;
  const crossSessionCount = groups.filter((g) => g.runs.length > 1 && g.cross).length;
  const overallStatus: AnalysisReport['overallStatus'] =
    totalRuns === 0 ? 'empty' : repeatedCount > 0 ? 'has_repeats' : 'no_repeats';

  return {
    groups,
    projects,
    totalRuns,
    sessionCount: uniqueSessionIds.size,
    repeatedCount,
    crossSessionCount,
    duplicateCount,
    joinMode: join,
    overallStatus,
    unconfirmedCwdMismatchCount,
    unconfirmedCwdMismatchRefs,
  };
}

export function stripRawOutputsForUi(report: AnalysisReport): AnalysisReport {
  const groups = report.groups.map((g) => {
    const strippedRuns = g.runs.map((r) => ({ ...r, output: '' }));
    const lastIdx = g.runs.indexOf(g.last);
    const lastSuccessIdx = g.lastSuccessRun ? g.runs.indexOf(g.lastSuccessRun) : -1;

    return {
      ...g,
      runs: strippedRuns,
      last: lastIdx >= 0 ? strippedRuns[lastIdx]! : { ...g.last, output: '' },
      lastSuccessRun:
        lastSuccessIdx >= 0
          ? strippedRuns[lastSuccessIdx]!
          : g.lastSuccessRun
            ? { ...g.lastSuccessRun, output: '' }
            : null,
      errorClusters: g.errorClusters.map((c) => ({
        ...c,
        agents: [...c.agents],
        branches: [...c.branches],
        preview: c.preview.slice(0, LIMITS.ERROR_PREVIEW_CHARS),
      })),
      branches: [...g.branches],
      commits: [...g.commits],
      ...(g.projectLastVerifiedCheck
        ? {
            projectLastVerifiedCheck: {
              ...g.projectLastVerifiedCheck,
              ...(g.projectLastVerifiedCheck.unlinkedCwdMismatch !== undefined
                ? {
                    unlinkedCwdMismatch: cloneCwdMismatchInfo(
                      g.projectLastVerifiedCheck.unlinkedCwdMismatch
                    ),
                  }
                : {}),
            },
          }
        : {}),
      ...(g.unlinkedCwdMismatch !== undefined
        ? { unlinkedCwdMismatch: cloneCwdMismatchInfo(g.unlinkedCwdMismatch) }
        : {}),
    };
  });

  return {
    ...report,
    groups,
    projects: report.projects.map((p) => ({
      ...p,
      ...(p.lastVerifiedCheck
        ? {
            lastVerifiedCheck: {
              ...p.lastVerifiedCheck,
              ...(p.lastVerifiedCheck.unlinkedCwdMismatch !== undefined
                ? {
                    unlinkedCwdMismatch: cloneCwdMismatchInfo(
                      p.lastVerifiedCheck.unlinkedCwdMismatch
                    ),
                  }
                : {}),
            },
          }
        : {}),
      checks: p.checks.map((c) => ({
        ...c,
        ...(c.unlinkedCwdMismatch !== undefined
          ? { unlinkedCwdMismatch: cloneCwdMismatchInfo(c.unlinkedCwdMismatch) }
          : {}),
      })),
      compoundCheckHints: (p.compoundCheckHints ?? []).map((h) => ({ ...h })),
    })),
    ...(report.unconfirmedCwdMismatchCount !== undefined
      ? { unconfirmedCwdMismatchCount: report.unconfirmedCwdMismatchCount }
      : {}),
    ...(report.unconfirmedCwdMismatchRefs !== undefined
      ? {
          unconfirmedCwdMismatchRefs: report.unconfirmedCwdMismatchRefs.map((r) => ({
            ...r,
          })),
        }
      : {}),
  };
}

/* SPDX-License-Identifier: MPL-2.0 */
import type { AgentName, AnalysisReport, CommandGroup, RunEvent } from '../core/types';
import {
  buildSessionMatchKey,
  ccusageAgentToAgentName,
  normalizeLogAgentForCcusage,
  normalizeSessionId,
} from './normalize';
import type {
  CcusageAggregateMetrics,
  CcusageGroupLink,
  CcusageMatchSummary,
  CcusageMatchedSession,
  CcusageParsedReport,
  CcusageSessionRow,
  CcusageSortMode,
  CcusageSupportedAgent,
  CcusageUnmatchedReason,
  CcusageUnmatchedSession,
  CcusageUsdCoverage,
} from './types';

function cleanFloatSum(value: number): number {
  if (value === 0) return 0;
  return Number(value.toPrecision(12));
}

function emptyUnmatchedReasonCounts(): Record<CcusageUnmatchedReason, number> {
  return {
    not_in_report: 0,
    unsupported_agent: 0,
    fallback_file_hash: 0,
    missing_explicit_id: 0,
    invalid_session_id: 0,
    conflicting_log_files: 0,
    duplicate_export_row: 0,
  };
}

/**
 * Aggregates tokens and USD strictly across a deduplicated list of matched sessions.
 * Never sums group cards and never substitutes global report totals.
 */
export function aggregateMatchedSessions(
  sessions: readonly CcusageMatchedSession[]
): CcusageAggregateMetrics {
  let totalTokens = 0;
  let knownCostSum = 0;
  let knownCostCount = 0;
  let pricedSessionCount = 0;
  let partialUnpricedSessionCount = 0;
  let unpricedSessionCount = 0;
  let omittedCostSessionCount = 0;
  let zeroCostWithTokensSessionCount = 0;
  let estimatedSessionCount = 0;
  let storedCostSessionCount = 0;
  let fallbackModelSessionCount = 0;

  const unpricedModelsSet = new Set<string>();
  const estimatedModelsSet = new Set<string>();

  for (const s of sessions) {
    const row = s.row;
    totalTokens += row.totalTokens;

    if (row.hasEstimatedPricing) estimatedSessionCount++;
    if (row.hasStoredCost) storedCostSessionCount++;
    if (row.hasFallbackModel) fallbackModelSessionCount++;
    for (const m of row.unpricedModels) unpricedModelsSet.add(m);
    for (const m of row.estimatedModels) estimatedModelsSet.add(m);

    switch (row.costState) {
      case 'priced':
        pricedSessionCount++;
        if (row.totalCost !== null) {
          knownCostSum += row.totalCost;
          knownCostCount++;
        }
        break;
      case 'partial_unpriced':
        partialUnpricedSessionCount++;
        if (row.totalCost !== null) {
          knownCostSum += row.totalCost;
          knownCostCount++;
        }
        break;
      case 'unpriced':
        unpricedSessionCount++;
        break;
      case 'omitted':
        omittedCostSessionCount++;
        break;
      case 'zero_with_tokens':
        zeroCostWithTokensSessionCount++;
        break;
    }
  }

  const n = sessions.length;
  let usdCoverage: CcusageUsdCoverage;
  let usdTotal: number | null;

  if (n === 0) {
    usdCoverage = 'none';
    usdTotal = null;
  } else if (pricedSessionCount === n) {
    usdCoverage = 'full';
    usdTotal = cleanFloatSum(knownCostSum);
  } else if (zeroCostWithTokensSessionCount === n) {
    usdCoverage = 'zero_with_tokens';
    usdTotal = 0;
  } else if (knownCostCount > 0) {
    usdCoverage = 'partial';
    usdTotal = cleanFloatSum(knownCostSum);
  } else if (zeroCostWithTokensSessionCount > 0) {
    usdCoverage = 'partial';
    usdTotal = 0;
  } else {
    usdCoverage = 'none';
    usdTotal = null;
  }

  return {
    matchedSessionCount: n,
    totalTokens,
    usdTotal,
    usdCoverage,
    pricedSessionCount,
    partialUnpricedSessionCount,
    unpricedSessionCount,
    omittedCostSessionCount,
    zeroCostWithTokensSessionCount,
    estimatedSessionCount,
    storedCostSessionCount,
    fallbackModelSessionCount,
    unpricedModels: Array.from(unpricedModelsSet).sort(),
    estimatedModels: Array.from(estimatedModelsSet).sort(),
  };
}

interface LogSessionBucket {
  bucketKey: string;
  agent: AgentName;
  supportedAgent: CcusageSupportedAgent | null;
  normalizedId: string | null;
  matchKey: string | null;
  rawSessionId: string | null;
  preMatchError: CcusageUnmatchedReason | null;
  groupKeys: Set<string>;
  projectIds: Set<number>;
  branches: Set<string>;
  fileSlots: Set<number>;
  fileNames: Set<string>;
  fileHashes: Set<string>;
  runCount: number;
}

function resolveEventSessionIdentity(run: RunEvent): {
  bucketKey: string;
  supportedAgent: CcusageSupportedAgent | null;
  normalizedId: string | null;
  matchKey: string | null;
  rawSessionId: string | null;
  preMatchError: CcusageUnmatchedReason | null;
} {
  const fallbackBucket = run.sessionId || `file:${run.fileSlot}`;
  const supportedAgent = normalizeLogAgentForCcusage(run.agent);

  if (!supportedAgent) {
    return {
      bucketKey: fallbackBucket,
      supportedAgent: null,
      normalizedId: null,
      matchKey: null,
      rawSessionId: null,
      preMatchError: 'unsupported_agent',
    };
  }

  if (run.sessionIdSource === 'file_hash') {
    return {
      bucketKey: fallbackBucket,
      supportedAgent,
      normalizedId: null,
      matchKey: null,
      rawSessionId: null,
      preMatchError: 'fallback_file_hash',
    };
  }

  if (run.sessionIdSource !== 'explicit' || !run.rawSessionId) {
    return {
      bucketKey: fallbackBucket,
      supportedAgent,
      normalizedId: null,
      matchKey: null,
      rawSessionId: null,
      preMatchError: 'missing_explicit_id',
    };
  }

  const normalizedId = normalizeSessionId(supportedAgent, run.rawSessionId);
  if (!normalizedId) {
    return {
      bucketKey: fallbackBucket,
      supportedAgent,
      normalizedId: null,
      matchKey: null,
      rawSessionId: run.rawSessionId,
      preMatchError: 'invalid_session_id',
    };
  }

  const matchKey = buildSessionMatchKey(supportedAgent, normalizedId);
  return {
    bucketKey: matchKey,
    supportedAgent,
    normalizedId,
    matchKey,
    rawSessionId: run.rawSessionId,
    preMatchError: null,
  };
}

/**
 * Matches a validated ccusage session report against an AnalysisReport strictly by
 * `(normalizedAgent, explicitValidatedSessionId)` with zero double-counting and
 * explicit conflict / ambiguity isolation.
 */
export function matchCcusageToReport(
  report: AnalysisReport,
  ccusage: CcusageParsedReport
): CcusageMatchSummary {
  const buckets = new Map<string, LogSessionBucket>();
  const groupSessionKeys = new Map<string, Set<string>>();

  for (const group of report.groups) {
    const gKeys = new Set<string>();
    groupSessionKeys.set(group.key, gKeys);

    for (const run of group.runs) {
      const id = resolveEventSessionIdentity(run);
      gKeys.add(id.bucketKey);

      let bucket = buckets.get(id.bucketKey);
      if (!bucket) {
        bucket = {
          bucketKey: id.bucketKey,
          agent: run.agent,
          supportedAgent: id.supportedAgent,
          normalizedId: id.normalizedId,
          matchKey: id.matchKey,
          rawSessionId: id.rawSessionId,
          preMatchError: id.preMatchError,
          groupKeys: new Set<string>(),
          projectIds: new Set<number>(),
          branches: new Set<string>(),
          fileSlots: new Set<number>(),
          fileNames: new Set<string>(),
          fileHashes: new Set<string>(),
          runCount: 0,
        };
        buckets.set(id.bucketKey, bucket);
      }

      bucket.groupKeys.add(group.key);
      bucket.projectIds.add(group.projectId);
      if (typeof run.gitBranch === 'string' && run.gitBranch.trim()) {
        bucket.branches.add(run.gitBranch.trim());
      }
      bucket.fileSlots.add(run.fileSlot);
      if (run.fileName) {
        bucket.fileNames.add(run.fileName);
      }
      if (run.fileHash) {
        bucket.fileHashes.add(run.fileHash);
      }
      bucket.runCount++;
    }
  }

  const rowsByMatchKey = new Map<string, CcusageSessionRow>();
  if (ccusage.ok) {
    for (const row of ccusage.uniqueSupportedRows) {
      rowsByMatchKey.set(row.matchKey, row);
    }
  }
  const duplicateExportKeySet = new Set(ccusage.duplicateExportKeys);

  const matchedSessions: CcusageMatchedSession[] = [];
  const matchedByBucketKey = new Map<string, CcusageMatchedSession>();
  const unmatchedSessions: CcusageUnmatchedSession[] = [];
  const unmatchedByBucketKey = new Map<string, CcusageUnmatchedSession>();
  const unmatchedReasonCounts = emptyUnmatchedReasonCounts();

  for (const bucket of buckets.values()) {
    const fileSlots = Array.from(bucket.fileSlots).sort((a, b) => a - b);
    const fileNames = Array.from(bucket.fileNames).sort();
    const groupKeys = Array.from(bucket.groupKeys);

    let failReason: CcusageUnmatchedReason | null = bucket.preMatchError;

    if (!failReason && bucket.matchKey) {
      const hasConflictingHashes = bucket.fileHashes.size > 1;
      const hasConflictingNamesWithoutHash =
        bucket.fileHashes.size === 0 && bucket.fileNames.size > 1;

      if (hasConflictingHashes || hasConflictingNamesWithoutHash) {
        failReason = 'conflicting_log_files';
      } else if (duplicateExportKeySet.has(bucket.matchKey)) {
        failReason = 'duplicate_export_row';
      } else if (!rowsByMatchKey.has(bucket.matchKey)) {
        failReason = 'not_in_report';
      }
    }

    if (failReason || !bucket.matchKey || !bucket.supportedAgent || !bucket.normalizedId) {
      const reason = failReason ?? 'not_in_report';
      const unmatched: CcusageUnmatchedSession = {
        sessionKey: bucket.bucketKey,
        agent: bucket.agent,
        reason,
        fileSlots,
        fileNames,
        groupKeys,
        runCount: bucket.runCount,
      };
      unmatchedSessions.push(unmatched);
      unmatchedByBucketKey.set(bucket.bucketKey, unmatched);
      unmatchedReasonCounts[reason]++;
      continue;
    }

    const row = rowsByMatchKey.get(bucket.matchKey)!;
    const projectIds = Array.from(bucket.projectIds).sort((a, b) => a - b);
    const branches = Array.from(bucket.branches).sort();

    const matched: CcusageMatchedSession = {
      matchKey: bucket.matchKey,
      agent: bucket.supportedAgent,
      agentName: ccusageAgentToAgentName(bucket.supportedAgent),
      normalizedId: bucket.normalizedId,
      rawSessionId: bucket.rawSessionId ?? bucket.normalizedId,
      period: row.period,
      row,
      groupKeys,
      projectIds,
      branches,
      fileSlots,
      fileNames,
      runCount: bucket.runCount,
      isSharedAcrossGroups: groupKeys.length > 1,
      isSharedAcrossProjects: projectIds.length > 1,
      isSharedAcrossBranches: branches.length > 1,
    };

    matchedSessions.push(matched);
    matchedByBucketKey.set(bucket.bucketKey, matched);
  }

  matchedSessions.sort((a, b) => {
    if (b.row.totalTokens !== a.row.totalTokens) {
      return b.row.totalTokens - a.row.totalTokens;
    }
    return a.matchKey.localeCompare(b.matchKey);
  });

  const overall = aggregateMatchedSessions(matchedSessions);

  const byGroupKey: Record<string, CcusageGroupLink> = {};
  for (const group of report.groups) {
    const keys = groupSessionKeys.get(group.key) ?? new Set<string>();
    const groupMatched: CcusageMatchedSession[] = [];
    const groupUnmatchedReasons: CcusageUnmatchedReason[] = [];
    let groupUnmatchedCount = 0;

    for (const bk of keys) {
      const m = matchedByBucketKey.get(bk);
      if (m) {
        groupMatched.push(m);
      } else {
        groupUnmatchedCount++;
        const u = unmatchedByBucketKey.get(bk);
        if (u && !groupUnmatchedReasons.includes(u.reason)) {
          groupUnmatchedReasons.push(u.reason);
        }
      }
    }

    groupMatched.sort((a, b) => {
      if (b.row.totalTokens !== a.row.totalTokens) {
        return b.row.totalTokens - a.row.totalTokens;
      }
      return a.matchKey.localeCompare(b.matchKey);
    });

    const agg = aggregateMatchedSessions(groupMatched);
    const sharedAcrossGroups = groupMatched.some((s) => s.isSharedAcrossGroups);
    const sharedAcrossBranches = groupMatched.some((s) => s.isSharedAcrossBranches);
    const sharedAcrossProjects = groupMatched.some((s) => s.isSharedAcrossProjects);

    byGroupKey[group.key] = {
      ...agg,
      groupKey: group.key,
      totalSessionCount: keys.size,
      unmatchedSessionCount: groupUnmatchedCount,
      hasSharedSession:
        sharedAcrossGroups || sharedAcrossBranches || sharedAcrossProjects,
      sharedAcrossGroups,
      sharedAcrossBranches,
      sharedAcrossProjects,
      sessions: groupMatched,
      unmatchedReasons: groupUnmatchedReasons,
    };
  }

  const byProjectId: Record<number, CcusageAggregateMetrics> = {};
  for (const proj of report.projects) {
    const projMatched = matchedSessions.filter((s) =>
      s.projectIds.includes(proj.projectId)
    );
    byProjectId[proj.projectId] = aggregateMatchedSessions(projMatched);
  }

  const matchedRowCount = matchedSessions.length;
  const totalUniqueSupportedInReport = ccusage.ok
    ? ccusage.uniqueSupportedRows.length
    : 0;

  return {
    ...overall,
    selectedSessionCount: buckets.size,
    unmatchedSessionCount: unmatchedSessions.length,
    matchedSessions,
    unmatchedSessions,
    unmatchedReasonCounts,
    byGroupKey,
    byProjectId,
    reportMatchedRowCount: matchedRowCount,
    reportUnmatchedSupportedRowCount: Math.max(
      0,
      totalUniqueSupportedInReport - matchedRowCount
    ),
    ignoredOtherSourceRowCount: ccusage.ignoredOtherSourceRows.length,
    ignoredOtherSourceCounts: { ...ccusage.ignoredOtherSourceCounts },
    invalidReportRowCount: ccusage.invalidRows.length,
    duplicateExportKeyCount: ccusage.duplicateExportKeys.length,
    hasSharedSessions: matchedSessions.some(
      (s) =>
        s.isSharedAcrossGroups ||
        s.isSharedAcrossBranches ||
        s.isSharedAcrossProjects
    ),
    reportFileName: ccusage.fileName,
    isFictionalDemo: Boolean(ccusage.isFictionalDemo),
    earliestActivity: ccusage.earliestActivity,
    latestActivity: ccusage.latestActivity,
  };
}

/**
 * Determines whether a command group represents an open or unconfirmed check
 * (failed, unknown, canceled, ambiguous run order, passed on a different branch,
 * unconfirmed recovery branch, or stale relative to a different known branch/commit).
 */
export function isOpenVerificationGroup(group: CommandGroup): boolean {
  if (group.hasAmbiguousOrder || group.classification === 'ambiguous_order') {
    return true;
  }
  if (group.last.status !== 'ok') {
    return true;
  }
  if (
    group.classification === 'cross_branch_unconfirmed' ||
    group.successOnDifferentBranch
  ) {
    return true;
  }
  if (
    group.recoveryBranchComparison === 'unknown' &&
    (group.recoveryBranchMissingSide === 'pass' ||
      group.recoveryBranchMissingSide === 'error')
  ) {
    return true;
  }
  if (
    group.freshness === 'different_branch' ||
    group.freshness === 'different_commit'
  ) {
    return true;
  }
  if (group.unlinkedCwdMismatch && group.unlinkedCwdMismatch.count > 0) {
    return true;
  }
  return false;
}

/**
 * Returns a newly sorted list of command groups without mutating input groups,
 * classifications, or priorities.
 * In `open_checks_first` mode:
 * 1) Open/unconfirmed checks come before other groups.
 * 2) Within each partition, matched groups come before unmatched groups and are ordered
 *    by unique group tokens descending.
 * 3) Original order is preserved on ties and for unmatched groups.
 */
export function sortGroupsWithCcusage(
  groups: readonly CommandGroup[],
  summary: CcusageMatchSummary | null,
  mode: CcusageSortMode
): CommandGroup[] {
  if (mode === 'default' || !summary) {
    return [...groups];
  }

  const indexed = groups.map((group, index) => {
    const link = summary.byGroupKey[group.key];
    const hasMatch = Boolean(link && link.matchedSessionCount > 0);
    return {
      group,
      index,
      isOpen: isOpenVerificationGroup(group),
      hasMatch,
      tokens: hasMatch && link ? link.totalTokens : -1,
    };
  });

  indexed.sort((a, b) => {
    if (a.isOpen !== b.isOpen) {
      return a.isOpen ? -1 : 1;
    }
    if (a.hasMatch !== b.hasMatch) {
      return a.hasMatch ? -1 : 1;
    }
    if (a.tokens !== b.tokens) {
      return b.tokens - a.tokens;
    }
    return a.index - b.index;
  });

  return indexed.map((entry) => entry.group);
}

function trimFixedDecimals(fixed: string, minDecimals: number): string {
  const dotIdx = fixed.indexOf('.');
  if (dotIdx === -1) return fixed;
  let end = fixed.length;
  while (end > dotIdx + 1 + minDecimals && fixed[end - 1] === '0') {
    end--;
  }
  return fixed.slice(0, end);
}

/**
 * Formats a non-negative USD estimate without rounding small positive amounts to a false `$0`.
 */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    return '—';
  }
  if (value === 0) {
    return '$0.00';
  }
  if (value < 0.000001) {
    return '<$0.000001';
  }
  if (value >= 10) {
    return `$${value.toFixed(2)}`;
  }
  if (value >= 1) {
    return `$${trimFixedDecimals(value.toFixed(4), 2)}`;
  }
  if (value >= 0.01) {
    return `$${trimFixedDecimals(value.toFixed(6), 2)}`;
  }
  return `$${trimFixedDecimals(value.toFixed(6), 4)}`;
}

/** Formats an integer token count using locale-appropriate grouping separators. */
export function formatTokenCount(
  tokens: number,
  locale: 'en' | 'ru' = 'en'
): string {
  if (!Number.isFinite(tokens) || tokens < 0) {
    return '—';
  }
  return Math.trunc(tokens).toLocaleString(locale === 'ru' ? 'ru-RU' : 'en-US');
}

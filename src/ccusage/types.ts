/* SPDX-License-Identifier: MPL-2.0 */
import type { AgentName } from '../core/types';

export const CCUSAGE_VERIFIED_VERSION = '20.1.3';

export type CcusageSupportedAgent = 'claude' | 'codex';

export type CcusageDetectedShape =
  | 'unified_session'
  | 'focused_sessions'
  | 'session_detail_entries'
  | 'codex_detail'
  | 'time_report'
  | 'unknown_format';

export interface CcusageCandidateResult {
  isCandidate: boolean;
  shape: CcusageDetectedShape | null;
  oversized: boolean;
}

export type CcusageParseErrorCode =
  | 'file_too_large'
  | 'empty_file'
  | 'invalid_encoding'
  | 'invalid_json'
  | 'unsupported_shape'
  | 'not_an_object';

export type CcusageRowInvalidReason =
  | 'not_an_object'
  | 'missing_agent'
  | 'missing_period'
  | 'invalid_total_tokens'
  | 'invalid_total_cost'
  | 'invalid_period_id';

export type CcusageRowCostState =
  | 'priced'
  | 'partial_unpriced'
  | 'unpriced'
  | 'omitted'
  | 'zero_with_tokens';

export type CcusageUsdCoverage =
  | 'full'
  | 'partial'
  | 'none'
  | 'zero_with_tokens';

export type CcusageUnmatchedReason =
  | 'not_in_report'
  | 'unsupported_agent'
  | 'fallback_file_hash'
  | 'missing_explicit_id'
  | 'invalid_session_id'
  | 'conflicting_log_files'
  | 'duplicate_export_row';

export type CcusageSortMode = 'default' | 'open_checks_first';

export interface CcusageModelBreakdown {
  modelName: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
  cost: number | null;
  storedCost: number | null;
  missingPricing: boolean;
  estimatedPricing: boolean;
  isFallback: boolean;
}

export interface CcusageSessionRow {
  rowIndex: number;
  agent: CcusageSupportedAgent;
  rawAgent: string;
  period: string;
  normalizedId: string;
  matchKey: string;
  totalTokens: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
  totalCost: number | null;
  costState: CcusageRowCostState;
  hasMissingPricing: boolean;
  hasEstimatedPricing: boolean;
  hasStoredCost: boolean;
  hasFallbackModel: boolean;
  unpricedModels: string[];
  estimatedModels: string[];
  modelsUsed: string[];
  modelBreakdowns: CcusageModelBreakdown[];
  lastActivity: string | null;
  reasoningOutputTokens: number | null;
}

export interface CcusageInvalidRow {
  rowIndex: number;
  reason: CcusageRowInvalidReason;
}

export interface CcusageOtherSourceRow {
  rowIndex: number;
  rawAgent: string;
  totalTokens: number | null;
}

export interface CcusageReportTotals {
  totalTokens: number | null;
  totalCost: number | null;
  unpricedModels: string[];
  estimatedModels: string[];
}

export interface CcusageParsedReport {
  ok: boolean;
  fileName: string;
  sizeBytes: number;
  fileHash: string;
  detectedShape: CcusageDetectedShape;
  errorCode: CcusageParseErrorCode | null;
  isFictionalDemo?: boolean;
  totalRowCount: number;
  validSupportedRows: CcusageSessionRow[];
  uniqueSupportedRows: CcusageSessionRow[];
  ignoredOtherSourceRows: CcusageOtherSourceRow[];
  ignoredOtherSourceCounts: Record<string, number>;
  invalidRows: CcusageInvalidRow[];
  duplicateExportKeys: string[];
  ambiguousExportRowCount: number;
  reportTotals: CcusageReportTotals | null;
  unpricedModels: string[];
  estimatedModels: string[];
  hasAnyCostField: boolean;
  hasAnyOmittedCost: boolean;
  hasAnyStoredCost: boolean;
  hasAnyEstimatedPricing: boolean;
  hasAnyMissingPricing: boolean;
  hasAnyFallbackModel: boolean;
  earliestActivity: string | null;
  latestActivity: string | null;
}

export interface CcusageMatchedSession {
  matchKey: string;
  agent: CcusageSupportedAgent;
  agentName: 'Claude Code' | 'Codex';
  normalizedId: string;
  rawSessionId: string;
  period: string;
  row: CcusageSessionRow;
  groupKeys: string[];
  projectIds: number[];
  branches: string[];
  fileSlots: number[];
  fileNames: string[];
  runCount: number;
  isSharedAcrossGroups: boolean;
  isSharedAcrossProjects: boolean;
  isSharedAcrossBranches: boolean;
}

export interface CcusageUnmatchedSession {
  sessionKey: string;
  agent: AgentName;
  reason: CcusageUnmatchedReason;
  fileSlots: number[];
  fileNames: string[];
  groupKeys: string[];
  runCount: number;
}

export interface CcusageAggregateMetrics {
  matchedSessionCount: number;
  totalTokens: number;
  usdTotal: number | null;
  usdCoverage: CcusageUsdCoverage;
  pricedSessionCount: number;
  partialUnpricedSessionCount: number;
  unpricedSessionCount: number;
  omittedCostSessionCount: number;
  zeroCostWithTokensSessionCount: number;
  estimatedSessionCount: number;
  storedCostSessionCount: number;
  fallbackModelSessionCount: number;
  unpricedModels: string[];
  estimatedModels: string[];
}

export interface CcusageGroupLink extends CcusageAggregateMetrics {
  groupKey: string;
  totalSessionCount: number;
  unmatchedSessionCount: number;
  hasSharedSession: boolean;
  sharedAcrossGroups: boolean;
  sharedAcrossBranches: boolean;
  sharedAcrossProjects: boolean;
  sessions: CcusageMatchedSession[];
  unmatchedReasons: CcusageUnmatchedReason[];
}

export interface CcusageMatchSummary extends CcusageAggregateMetrics {
  selectedSessionCount: number;
  unmatchedSessionCount: number;
  matchedSessions: CcusageMatchedSession[];
  unmatchedSessions: CcusageUnmatchedSession[];
  unmatchedReasonCounts: Record<CcusageUnmatchedReason, number>;
  byGroupKey: Record<string, CcusageGroupLink>;
  byProjectId: Record<number, CcusageAggregateMetrics>;
  reportMatchedRowCount: number;
  reportUnmatchedSupportedRowCount: number;
  ignoredOtherSourceRowCount: number;
  ignoredOtherSourceCounts: Record<string, number>;
  invalidReportRowCount: number;
  duplicateExportKeyCount: number;
  hasSharedSessions: boolean;
  reportFileName: string;
  isFictionalDemo: boolean;
  earliestActivity: string | null;
  latestActivity: string | null;
}

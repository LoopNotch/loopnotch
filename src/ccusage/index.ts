/* SPDX-License-Identifier: MPL-2.0 */
export {
  CCUSAGE_VERIFIED_VERSION,
  type CcusageAggregateMetrics,
  type CcusageCandidateResult,
  type CcusageDetectedShape,
  type CcusageGroupLink,
  type CcusageInvalidRow,
  type CcusageMatchSummary,
  type CcusageMatchedSession,
  type CcusageModelBreakdown,
  type CcusageOtherSourceRow,
  type CcusageParseErrorCode,
  type CcusageParsedReport,
  type CcusageReportTotals,
  type CcusageRowCostState,
  type CcusageRowInvalidReason,
  type CcusageSessionRow,
  type CcusageSortMode,
  type CcusageSupportedAgent,
  type CcusageUnmatchedReason,
  type CcusageUnmatchedSession,
  type CcusageUsdCoverage,
} from './types';

export {
  buildSessionMatchKey,
  ccusageAgentToAgentName,
  normalizeCcusageAgent,
  normalizeClaudeSessionId,
  normalizeCodexSessionId,
  normalizeLogAgentForCcusage,
  normalizeSessionId,
} from './normalize';

export { detectCcusageCandidate, parseCcusageContent } from './parse';

export {
  aggregateMatchedSessions,
  formatTokenCount,
  formatUsd,
  isOpenVerificationGroup,
  matchCcusageToReport,
  sortGroupsWithCcusage,
} from './match';

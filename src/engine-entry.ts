/* SPDX-License-Identifier: MPL-2.0 */
import { parseBatch, parseLogContent } from './adapters/index';
import {
  aggregateMatchedSessions,
  buildSessionMatchKey,
  CCUSAGE_VERIFIED_VERSION,
  detectCcusageCandidate,
  formatTokenCount,
  formatUsd,
  isOpenVerificationGroup,
  matchCcusageToReport,
  normalizeCcusageAgent,
  normalizeClaudeSessionId,
  normalizeCodexSessionId,
  normalizeLogAgentForCcusage,
  normalizeSessionId,
  parseCcusageContent,
  sortGroupsWithCcusage,
} from './ccusage/index';
import { analyze, isProvablyAfter, stripRawOutputsForUi } from './core/analyze';
import { detectCompoundCheckHint, isCompoundCheckHint } from './core/compoundCheck';
import {
  deduplicateExternalCandidates,
  evaluateReviewFindings,
  FINDINGS_RULE_VERSION,
  renderFindingText,
  selectTopNextAction,
} from './core/findings';
import type {
  AgentName,
  AnalyzeOptions,
  RunEvent,
  RunStatus,
  StatusReason,
} from './core/types';
import { isVerificationCommand } from './core/verifyCmd';
import { createAtlasDemoEvents, createPriorityTutorialDemo } from './demo/sampleData';
import {
  buildCaseFactBundle,
  buildCaseHandoff,
  buildReportFactBundle,
  buildReportHandoff,
  copyTextExplicitly,
  createDraftStore,
  detectSecrets,
  generateHandoffText,
  getDefaultSelection,
  toSafeCompoundCheckHintSummary,
} from './handoff/index';

export {
  aggregateMatchedSessions,
  analyze,
  buildCaseFactBundle,
  buildCaseHandoff,
  buildReportFactBundle,
  buildReportHandoff,
  buildSessionMatchKey,
  CCUSAGE_VERIFIED_VERSION,
  copyTextExplicitly,
  createAtlasDemoEvents,
  createDraftStore,
  createPriorityTutorialDemo,
  deduplicateExternalCandidates,
  detectCcusageCandidate,
  detectCompoundCheckHint,
  detectSecrets,
  evaluateReviewFindings,
  FINDINGS_RULE_VERSION,
  formatTokenCount,
  formatUsd,
  generateHandoffText,
  getDefaultSelection,
  isCompoundCheckHint,
  isOpenVerificationGroup,
  isProvablyAfter,
  isVerificationCommand,
  matchCcusageToReport,
  normalizeCcusageAgent,
  normalizeClaudeSessionId,
  normalizeCodexSessionId,
  normalizeLogAgentForCcusage,
  normalizeSessionId,
  parseBatch,
  parseCcusageContent,
  parseLogContent,
  renderFindingText,
  selectTopNextAction,
  sortGroupsWithCcusage,
  stripRawOutputsForUi,
  toSafeCompoundCheckHintSummary,
};

export type CompatEvent = RunEvent & {
  sid: string;
  dir: string;
  ref: string;
  uid: string;
  slot: number;
};

function toCompatEvent(e: RunEvent): CompatEvent {
  return {
    agent: e.agent,
    sid: e.sessionId,
    rawSessionId: e.rawSessionId ?? null,
    sessionIdSource: e.sessionIdSource,
    fileHash: e.fileHash,
    uid: e.callId,
    dir: e.cwd,
    cmd: e.cmd,
    startedAt: e.startedAt,
    completedAt: e.completedAt,
    t: e.t,
    status: e.status,
    statusReason: e.statusReason,
    ok: e.ok,
    output: e.output,
    outputTruncated: e.outputTruncated,
    model: e.model,
    slot: e.fileSlot,
    fileName: e.fileName,
    ref: e.callRef,
    resultRef: e.resultRef,
    ...(e.callOrder !== undefined ? { callOrder: e.callOrder } : {}),
    ...(e.resultOrder !== undefined ? { resultOrder: e.resultOrder } : {}),
    gitBranch: e.gitBranch ?? null,
    gitCommit: e.gitCommit ?? null,
    gitDirty: e.gitDirty ?? null,
    gitSource: e.gitSource ?? null,
    parallelOverlap: e.parallelOverlap,
  } as CompatEvent;
}

function fromCompatEvent(raw: Partial<CompatEvent> & { cmd: string; t: number }): RunEvent {
  const ok = raw.ok ?? null;
  const status: RunStatus =
    raw.status ?? (ok === true ? 'ok' : ok === false ? 'error' : 'unknown');
  const statusReason: StatusReason =
    raw.statusReason ??
    (ok === true ? 'tool_ok' : ok === false ? 'tool_error' : 'missing_status');
  const startedAt = raw.startedAt ?? raw.t;
  const ev: RunEvent = {
    agent: (raw.agent ?? 'Codex') as AgentName,
    sessionId: raw.sessionId ?? raw.sid ?? 'compat/session',
    callId: raw.callId ?? raw.uid ?? '',
    cwd: raw.cwd ?? raw.dir ?? '',
    cmd: raw.cmd,
    startedAt,
    completedAt: raw.completedAt ?? null,
    t: startedAt,
    status,
    statusReason,
    ok,
    output: raw.output ?? '',
    outputTruncated: raw.outputTruncated ?? false,
    model: raw.model ?? null,
    fileSlot: raw.fileSlot ?? raw.slot ?? 1,
    fileName: raw.fileName ?? '',
    callRef: raw.callRef ?? raw.ref ?? '',
    resultRef: raw.resultRef ?? null,
    gitBranch: raw.gitBranch ?? null,
    gitCommit: raw.gitCommit ?? null,
    gitDirty: raw.gitDirty ?? null,
    gitSource: raw.gitSource ?? null,
    parallelOverlap: raw.parallelOverlap,
  };
  if (raw.rawSessionId !== undefined) {
    ev.rawSessionId = raw.rawSessionId;
  }
  if (raw.sessionIdSource !== undefined) {
    ev.sessionIdSource = raw.sessionIdSource;
  }
  if (raw.fileHash !== undefined) {
    ev.fileHash = raw.fileHash;
  }
  if (raw.callOrder !== undefined) {
    ev.callOrder = raw.callOrder;
  }
  if (raw.resultOrder !== undefined) {
    ev.resultOrder = raw.resultOrder;
  }
  return ev;
}

/** Compatibility wrapper for the original Tests.cjs parse(raw, slot) contract. */
export function parse(raw: string, slot = 1) {
  const res = parseLogContent(raw, slot);
  return {
    events: res.events.map(toCompatEvent),
    bad: res.bad,
    skip: res.skip,
    cwdMismatchCalls: res.cwdMismatchCalls ?? 0,
    cwdMismatchCandidates: res.cwdMismatchCandidates ?? [],
    format: res.format,
    diagnostic: res.diagnostic,
    fileHash: res.fileHash,
  };
}

/** Compatibility wrapper for the original Tests.cjs analyze(events, join) contract. */
export function analyzeCompat(
  events: Array<Partial<CompatEvent> & { cmd: string; t: number }>,
  join = false,
  options?: AnalyzeOptions
) {
  const normalized = events.map(fromCompatEvent);
  const report = analyze(normalized, join, options);
  return {
    values: report.groups,
    dup: report.duplicateCount,
    projects: report.projects.length,
    report,
  };
}

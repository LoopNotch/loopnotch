/* SPDX-License-Identifier: MPL-2.0 */
export type AgentName = 'Codex' | 'Claude Code' | 'OpenCode' | 'Antigravity';

export const ALLOWED_AGENTS: readonly AgentName[] = [
  'Antigravity',
  'Codex',
  'Claude Code',
  'OpenCode',
] as const;

export type RunStatus = 'ok' | 'error' | 'unknown' | 'canceled';

export type StatusReason =
  | 'exit_zero'
  | 'exit_nonzero'
  | 'tool_ok'
  | 'tool_error'
  | 'missing_status'
  | 'background_running'
  | 'canceled'
  | 'ambiguous';

export type GitMetadataSource = 'session_meta' | 'record' | 'git_command' | null;

export type SessionIdSource = 'explicit' | 'file_hash';

export type UnlinkedCwdMismatchChronology = 'after_latest' | 'ambiguous';

export interface UnconfirmedCwdMismatchCall {
  agent: AgentName;
  sessionId: string;
  rawSessionId?: string | null;
  sessionIdSource?: SessionIdSource;
  fileHash?: string;
  callId: string;
  cwd: string;
  cmd: string;
  startedAt: number;
  fileSlot: number;
  callRef: string;
  callOrder?: number;
}

export interface GroupCwdMismatchRef {
  fileSlot: number;
  callRef: string;
  startedAt: number;
  chronology: UnlinkedCwdMismatchChronology;
}

export interface GroupCwdMismatchInfo {
  count: number;
  chronology: UnlinkedCwdMismatchChronology;
  refs: GroupCwdMismatchRef[];
}

export interface UnconfirmedCwdMismatchSafeRef {
  fileSlot: number;
  callRef: string;
  startedAt: number;
}

export interface AnalyzeOptions {
  cwdMismatchCalls?: readonly UnconfirmedCwdMismatchCall[];
}

export interface VerifiedCheckRef {
  groupKey: string;
  groupNumber: number;
  projectId: number;
  agent: AgentName;
  cmd: string;
  startedAt: number;
  completedAt: number | null;
  fileSlot: number;
  callRef: string;
  resultRef: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  freshness?: CheckFreshness | null;
  successOnDifferentBranch?: boolean;
  recoveryBranchComparison?: BranchComparison | null;
  recoveryBranchMissingSide?: MissingBranchSide;
  ambiguousOrder?: boolean;
  unlinkedCwdMismatch?: GroupCwdMismatchInfo | null;
}

export interface RunEvent {
  agent: AgentName;
  sessionId: string;
  rawSessionId?: string | null;
  sessionIdSource?: SessionIdSource;
  fileHash?: string;
  callId: string;
  cwd: string;
  cmd: string;
  startedAt: number;
  completedAt: number | null;
  t: number;
  status: RunStatus;
  statusReason: StatusReason;
  ok: boolean | null;
  output: string;
  outputPreview?: string;
  outputTruncated: boolean;
  outputTooLarge?: boolean;
  errorClusterId?: number | null;
  model: string | null;
  fileSlot: number;
  fileName: string;
  callRef: string;
  resultRef: string | null;
  callOrder?: number;
  resultOrder?: number | null;
  previousCheck?: VerifiedCheckRef | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  gitDirty?: boolean | null;
  gitSource?: GitMetadataSource;
  parallelOverlap?: boolean;
}

export type FileDiagnosticStatus = 'ok' | 'partial' | 'no_commands' | 'unreadable';

export type ExternalRunOutcome =
  | 'queued'
  | 'accepted_no_result'
  | 'dispatch_error'
  | 'unpaired_request'
  | 'no_result';

export interface ExternalRunCandidate {
  id: string;
  agent: AgentName;
  toolName: string;
  sessionHash: string;
  scopeHash: string;
  hasParentCwd: boolean;
  hasExplicitCwdOverride: boolean;
  hasKnownParentBranch: boolean;
  startedAt: number;
  completedAt: number | null;
  fileSlot: number;
  callRef: string;
  resultRef: string | null;
  outcome: ExternalRunOutcome;
  dedupeKey: string;
}

export interface FileDiagnostic {
  slot: number;
  fileName: string;
  sizeBytes: number;
  status: FileDiagnosticStatus;
  formats: AgentName[];
  formatLabel: string;
  experimental: boolean;
  eventCount: number;
  badLines: number;
  skippedCalls: number;
  cwdMismatchCalls?: number;
  truncatedOutputs: number;
  unconfirmedExternalCalls: number;
  externalDispatchErrors?: number;
  recognizedRecords?: number;
  duplicateFile: boolean;
  reasons: string[];
}

export interface ParseFileResult {
  events: RunEvent[];
  diagnostic: FileDiagnostic;
  fileHash: string;
  bad: number;
  skip: number;
  cwdMismatchCalls?: number;
  cwdMismatchCandidates?: UnconfirmedCwdMismatchCall[];
  unconfirmedExternalCalls: number;
  externalCandidates: ExternalRunCandidate[];
  format: string;
}

export interface BatchInputFile {
  name: string;
  size: number;
  text: string;
}

export interface ParseBatchResult {
  events: RunEvent[];
  diagnostics: FileDiagnostic[];
  externalCandidates: ExternalRunCandidate[];
  cwdMismatchCandidates?: UnconfirmedCwdMismatchCall[];
  rejectedReason: string | null;
}

export interface ErrorCluster {
  id: number;
  count: number;
  sessionCount: number;
  agents: AgentName[];
  branches: string[];
  firstAt: number;
  lastAt: number;
  preview: string;
  sampleFileSlot: number;
  sampleCallRef: string;
}

export type CheckFreshness =
  | 'needs_attention'
  | 'different_branch'
  | 'different_commit'
  | 'same_branch_commit_unknown'
  | 'matches_known_version'
  | 'version_unknown';

export type BranchComparison = 'same' | 'different' | 'unknown';
export type MissingBranchSide = 'pass' | 'error' | 'both' | null;

export interface CheckAssessment {
  groupKey: string;
  groupNumber: number;
  projectId: number;
  cmd: string;
  lastStatus: RunStatus;
  lastAgent: AgentName;
  startedAt: number;
  completedAt: number | null;
  freshness: CheckFreshness;
  gitBranch: string | null;
  gitCommit: string | null;
  projectLatestBranch: string | null;
  projectLatestCommit: string | null;
  successOnDifferentBranch: boolean;
  recoveryBranchComparison: BranchComparison | null;
  recoveryBranchMissingSide: MissingBranchSide;
  uncommittedCaveat: boolean;
  hasAmbiguousOrder?: boolean;
  unlinkedCwdMismatch?: GroupCwdMismatchInfo | null;
}

export type CaseClassification =
  | 'repeated_error'
  | 'regressed_after_success'
  | 'ambiguous_order'
  | 'cross_branch_unconfirmed'
  | 'different_errors'
  | 'single_error_repeat'
  | 'unknown_latest'
  | 'canceled_latest'
  | 'recovered_after_error'
  | 'routine_success'
  | 'single_run';

export interface CommandGroup {
  key: string;
  number: number;
  projectId: number;
  scope: string;
  scopeKind: 'cwd' | 'session' | 'joined';
  cmd: string;
  runs: RunEvent[];
  last: RunEvent;
  classification: CaseClassification;
  priority: number;
  match: boolean;
  matchedErrorCount: number;
  distinctErrorCount: number;
  errorClusters: ErrorCluster[];
  clusterCount: number;
  largestClusterCount: number;
  failCount: number;
  passCount: number;
  unknownCount: number;
  canceledCount: number;
  cross: boolean;
  withinSession: boolean;
  sessionCount: number;
  agents: AgentName[];
  modelsUsed: string[];
  modelSwitched: boolean;
  branches: string[];
  commits: string[];
  hasMixedBranches: boolean;
  successBetweenFailures: boolean;
  regressedAfterSuccess: boolean;
  recoveredAfterFailure: boolean;
  successOnDifferentBranch: boolean;
  passedOnDifferentBranch: boolean;
  recoveryBranchComparison: BranchComparison | null;
  recoveryBranchMissingSide: MissingBranchSide;
  regressionBranchComparison: BranchComparison | null;
  regressionBranchMissingSide: MissingBranchSide;
  isVerificationCheck: boolean;
  freshness: CheckFreshness | null;
  hasParallelRuns: boolean;
  hasAmbiguousOrder: boolean;
  hasTruncatedError: boolean;
  hasEmptyError: boolean;
  hasTooLargeError: boolean;
  lastSuccessRun: RunEvent | null;
  projectLastVerifiedCheck: VerifiedCheckRef | null;
  unlinkedCwdMismatch?: GroupCwdMismatchInfo | null;
}

export type CompoundCheckHintKind = 'cd_and_check';

export interface CompoundCheckCandidate {
  kind: CompoundCheckHintKind;
}

export interface CompoundCheckHint {
  kind: CompoundCheckHintKind;
  projectId: number;
  groupNumber: number;
  runIndex: number;
  status: RunStatus;
  startedAt: number;
  completedAt: number | null;
  fileSlot: number;
  callRef: string;
  resultRef: string | null;
}

export interface ProjectSummary {
  projectId: number;
  scope: string;
  scopeKind: 'cwd' | 'session' | 'joined';
  cwdDisplay: string | null;
  groupCount: number;
  repeatedCount: number;
  unresolvedErrorCount: number;
  lastVerifiedCheck: VerifiedCheckRef | null;
  latestGitBranch: string | null;
  latestGitCommit: string | null;
  checks: CheckAssessment[];
  compoundCheckHints: CompoundCheckHint[];
}

export interface AnalysisReport {
  groups: CommandGroup[];
  projects: ProjectSummary[];
  totalRuns: number;
  sessionCount: number;
  repeatedCount: number;
  crossSessionCount: number;
  duplicateCount: number;
  joinMode: boolean;
  overallStatus: 'has_repeats' | 'no_repeats' | 'no_commands' | 'empty';
  unconfirmedCwdMismatchCount?: number;
  unconfirmedCwdMismatchRefs?: UnconfirmedCwdMismatchSafeRef[];
}

export const LIMITS = {
  MAX_FILES: 40,
  MAX_FILE_BYTES: 32 * 1024 * 1024,
  MAX_TOTAL_BYTES: 96 * 1024 * 1024,
  MAX_ERROR_MATCH_CHARS: 100_000,
  ERROR_PREVIEW_CHARS: 350,
  MAX_ERROR_PREVIEWS: 5,
} as const;

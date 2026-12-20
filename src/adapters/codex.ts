/* SPDX-License-Identifier: MPL-2.0 */
import {
  fnv1aHash,
  isRecord,
  normalizeErrorOutput,
  parseCodexOutput,
  parseJsonObject,
  parseTimestamp,
} from '../core/normalize';
import type {
  AgentName,
  ExternalRunCandidate,
  ExternalRunOutcome,
  GitMetadataSource,
  RunEvent,
  RunStatus,
  SessionIdSource,
  StatusReason,
  UnconfirmedCwdMismatchCall,
} from '../core/types';

export const OBSERVED_EXTERNAL_RUN_TOOLS = new Set(['mcp__pilot__run']);

const SHELL_TOOL_NAMES = new Set([
  'exec_command',
  'shell_command',
  'shell',
  'functions.exec_command',
  'container.exec',
]);

export function extractExternalCommandJson(input: Record<string, unknown>): string | null {
  const rawCmd = input.command;
  if (Array.isArray(rawCmd)) {
    if (rawCmd.length === 0) {
      return null;
    }
    const parts: string[] = [];
    for (const part of rawCmd) {
      if (typeof part !== 'string' || !part.trim()) {
        return null;
      }
      parts.push(part);
    }
    return JSON.stringify(parts);
  }
  if (typeof rawCmd === 'string' && rawCmd.trim()) {
    return JSON.stringify(rawCmd.trim());
  }
  return null;
}

export function computeExternalDedupeKey(params: {
  agent: AgentName;
  sessionId: string;
  cwd: string;
  callId: string;
  startedAt: number;
  toolName: string;
  commandJson: string;
  inputCwd: string;
}): string {
  return fnv1aHash(
    JSON.stringify([
      params.agent,
      params.sessionId,
      params.cwd,
      params.callId,
      params.startedAt,
      params.toolName,
      params.commandJson,
      params.inputCwd,
    ])
  );
}

export function buildExternalCandidate(params: {
  agent: AgentName;
  toolName: string;
  sessionId: string;
  cwd: string;
  hasExplicitCwdOverride: boolean;
  hasKnownParentBranch: boolean;
  startedAt: number;
  callRef: string;
  dedupeKey: string;
  slot: number;
  outcome: ExternalRunOutcome;
  completedAt: number | null;
  resultRef: string | null;
}): ExternalRunCandidate {
  const scopedSessionId = `${params.agent}/${params.sessionId}`;
  const scopeRaw = params.cwd || scopedSessionId;
  return {
    id: `ext-${params.dedupeKey}`,
    agent: params.agent,
    toolName: params.toolName,
    sessionHash: fnv1aHash(scopedSessionId),
    scopeHash: fnv1aHash(scopeRaw),
    hasParentCwd: params.cwd.length > 0,
    hasExplicitCwdOverride: params.hasExplicitCwdOverride,
    hasKnownParentBranch: params.hasKnownParentBranch,
    startedAt: params.startedAt,
    completedAt: params.completedAt,
    fileSlot: params.slot,
    callRef: params.callRef,
    resultRef: params.resultRef,
    outcome: params.outcome,
    dedupeKey: params.dedupeKey,
  };
}

interface CodexGitState {
  branch: string | null;
  commit: string | null;
  source: GitMetadataSource;
  hasTurnContextGit: boolean;
  hasFreshTurnGit: boolean;
}

interface PendingTurnGit {
  baseCwd: string;
  branch: string | null;
  commit: string | null;
}

interface CodexSessionState {
  cwd: string;
  model: string | null;
  gitByCwd: Map<string, CodexGitState>;
  pendingTurnGit: PendingTurnGit | null;
}

interface PendingCodexShellEntry {
  kind: 'shell';
  callId: string;
  sessionId: string;
  rawSessionId: string | null;
  sessionIdSource: SessionIdSource;
  cwd: string;
  cmd: string;
  startedAt: number;
  callRef: string;
  callOrder: number;
  model: string | null;
  gitBranch: string | null;
  gitCommit: string | null;
  gitSource: GitMetadataSource;
  ambiguousCollision: boolean;
}

interface PendingCodexExternalEntry {
  kind: 'external';
  callId: string;
  toolName: string;
  sessionId: string;
  cwd: string;
  hasExplicitCwdOverride: boolean;
  hasKnownParentBranch: boolean;
  startedAt: number;
  callRef: string;
  dedupeKey: string;
  ambiguousCollision: boolean;
}

interface PendingCodexOtherEntry {
  kind: 'other';
  sessionId: string;
  cwd: string;
  callId: string;
  toolName: string;
  startedAt: number;
  ambiguousCollision: boolean;
}

type PendingCodexEntry =
  | PendingCodexShellEntry
  | PendingCodexExternalEntry
  | PendingCodexOtherEntry;

export interface AdapterStreamResult {
  detected: boolean;
  experimental: boolean;
  events: RunEvent[];
  skippedCalls: number;
  cwdMismatchCalls?: number;
  cwdMismatchCandidates?: UnconfirmedCwdMismatchCall[];
  truncatedOutputs: number;
  externalCandidates?: ExternalRunCandidate[];
  recognizedRecords?: number;
}

export interface JsonlAdapterParser {
  feed(record: Record<string, unknown>, lineNumber: number): void;
  finish(): AdapterStreamResult;
}

function extractCodexCommand(args: Record<string, unknown>): string {
  let rawCmd: unknown = args.cmd ?? args.command;
  if (Array.isArray(rawCmd)) {
    if (rawCmd.includes('-lc') || rawCmd.includes('-c')) {
      rawCmd = rawCmd.at(-1);
    } else {
      rawCmd = JSON.stringify(rawCmd);
    }
  }
  return typeof rawCmd === 'string' ? rawCmd.trim() : '';
}

function extractGitMeta(gitObj: unknown): {
  branch: string | null;
  commit: string | null;
} | null {
  if (!isRecord(gitObj)) {
    return null;
  }
  const branch =
    typeof gitObj.branch === 'string' && gitObj.branch.trim()
      ? gitObj.branch.trim()
      : null;
  const rawCommit =
    typeof gitObj.commit_hash === 'string' && gitObj.commit_hash.trim()
      ? gitObj.commit_hash.trim()
      : typeof gitObj.commit === 'string' && gitObj.commit.trim()
        ? gitObj.commit.trim()
        : null;
  if (!branch && !rawCommit) {
    return null;
  }
  return { branch, commit: rawCommit };
}

function isSameOrSubpath(child: string, parent: string): boolean {
  if (!child || !parent) {
    return false;
  }
  const normChild = child.replace(/\\/g, '/').replace(/\/+$/, '');
  const normParent = parent.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/(^|\/)\.\.(\/|$)/.test(normChild) || /(^|\/)\.\.(\/|$)/.test(normParent)) {
    return false;
  }
  if (normChild === normParent) {
    return true;
  }
  return normChild.startsWith(`${normParent}/`);
}

function extractRawOutputText(output: unknown): string {
  if (typeof output === 'string') {
    return output;
  }
  if (Array.isArray(output)) {
    return output
      .map((item) => {
        if (typeof item === 'string') return item;
        if (isRecord(item) && typeof item.text === 'string') return item.text;
        return '';
      })
      .join('\n');
  }
  if (isRecord(output)) {
    if (typeof output.output === 'string') {
      return output.output;
    }
    if (typeof output.text === 'string') {
      return output.text;
    }
    if (typeof output.error === 'string') {
      return output.error;
    }
  }
  return '';
}

function resolveCommandExecutionStatus(
  item: Record<string, unknown>
): { status: RunStatus; ok: boolean | null; statusReason: StatusReason } {
  if (typeof item.exit_code === 'number' && Number.isInteger(item.exit_code)) {
    return item.exit_code === 0
      ? { status: 'ok', ok: true, statusReason: 'exit_zero' }
      : { status: 'error', ok: false, statusReason: 'exit_nonzero' };
  }
  const rawStatus = typeof item.status === 'string' ? item.status : '';
  if (rawStatus === 'failed' || rawStatus === 'error') {
    return { status: 'error', ok: false, statusReason: 'tool_error' };
  }
  if (rawStatus === 'declined' || rawStatus === 'canceled' || rawStatus === 'cancelled') {
    return { status: 'canceled', ok: null, statusReason: 'canceled' };
  }
  if (rawStatus === 'inProgress' || rawStatus === 'in_progress' || rawStatus === 'running') {
    return { status: 'unknown', ok: null, statusReason: 'background_running' };
  }
  return { status: 'unknown', ok: null, statusReason: 'missing_status' };
}

function matchesCommandExecution(
  a: { sessionId: string; callId: string; cwd: string; cmd: string; completedAt: number | null },
  b: { sessionId: string; callId: string; cwd: string; cmd: string; completedAt: number | null }
): boolean {
  if (a.sessionId !== b.sessionId) {
    return false;
  }
  if (a.callId === b.callId) {
    return true;
  }
  return (
    a.cwd === b.cwd &&
    a.cmd === b.cmd &&
    a.completedAt !== null &&
    b.completedAt !== null &&
    Math.abs(a.completedAt - b.completedAt) <= 2000
  );
}

/** Creates a stateful line-by-line parser for Codex rollout JSONL logs. */
export function createCodexParser(
  slot: number,
  fileName: string,
  fileHash: string
): JsonlAdapterParser {
  const events: RunEvent[] = [];
  const pendingByKey = new Map<string, PendingCodexEntry[]>();
  const seenExternalKeys = new Set<string>();
  const externalCandidates: ExternalRunCandidate[] = [];
  const commandExecutionEvents = new Set<RunEvent>();
  const sessionStates = new Map<string, CodexSessionState>();

  let detected = false;
  let currentSessionId = '';
  let skippedCalls = 0;
  let recognizedRecords = 0;

  const getSessionState = (sessionId: string): CodexSessionState => {
    let state = sessionStates.get(sessionId);
    if (!state) {
      state = {
        cwd: '',
        model: null,
        gitByCwd: new Map(),
        pendingTurnGit: null,
      };
      sessionStates.set(sessionId, state);
    }
    return state;
  };

  const getActiveIdentity = (): {
    explicitSid: string | null;
    sessionId: string;
    sessionIdSource: SessionIdSource;
    state: CodexSessionState;
  } => {
    const explicitSid = currentSessionId || null;
    const sessionId = explicitSid ?? fileHash;
    const sessionIdSource: SessionIdSource = explicitSid ? 'explicit' : 'file_hash';
    return {
      explicitSid,
      sessionId,
      sessionIdSource,
      state: getSessionState(sessionId),
    };
  };

  const updateGitForCwd = (
    state: CodexSessionState,
    cwd: string,
    gitObj: unknown,
    isTurnContext: boolean
  ) => {
    const meta = extractGitMeta(gitObj);
    if (!meta) return;
    let gitState = state.gitByCwd.get(cwd);
    if (!gitState) {
      gitState = {
        branch: null,
        commit: null,
        source: null,
        hasTurnContextGit: false,
        hasFreshTurnGit: false,
      };
      state.gitByCwd.set(cwd, gitState);
    }
    if (isTurnContext) {
      gitState.branch = meta.branch;
      gitState.commit = meta.commit;
      gitState.source = 'session_meta';
      gitState.hasTurnContextGit = true;
      gitState.hasFreshTurnGit = true;
      return;
    }
    if (gitState.hasTurnContextGit) {
      return;
    }
    if (meta.branch) {
      if (gitState.branch !== null && gitState.branch !== meta.branch && !meta.commit) {
        gitState.commit = null;
      }
      gitState.branch = meta.branch;
    }
    if (meta.commit) {
      gitState.commit = meta.commit;
    }
    gitState.source = 'session_meta';
  };

  const resolveGitForWorkdir = (
    state: CodexSessionState,
    workdir: string
  ): { branch: string | null; commit: string | null; source: GitMetadataSource } => {
    const gitState = state.gitByCwd.get(workdir);
    if (gitState && (gitState.branch !== null || gitState.commit !== null)) {
      if (gitState.hasFreshTurnGit) {
        gitState.hasFreshTurnGit = false;
        state.pendingTurnGit = null;
        return { branch: gitState.branch, commit: gitState.commit, source: 'record' };
      }
      return { branch: gitState.branch, commit: gitState.commit, source: gitState.source };
    }
    if (
      state.pendingTurnGit &&
      isSameOrSubpath(workdir, state.pendingTurnGit.baseCwd)
    ) {
      const pending = state.pendingTurnGit;
      state.pendingTurnGit = null;
      return {
        branch: pending.branch,
        commit: pending.commit,
        source: pending.branch !== null || pending.commit !== null ? 'record' : null,
      };
    }
    return { branch: null, commit: null, source: null };
  };

  const pushPending = (mapKey: string, entry: PendingCodexEntry): void => {
    let bucket = pendingByKey.get(mapKey);
    if (!bucket) {
      bucket = [];
      pendingByKey.set(mapKey, bucket);
    }
    if (entry.kind === 'shell') {
      const isDup = bucket.some(
        (e) =>
          e.kind === 'shell' &&
          e.cwd === entry.cwd &&
          e.cmd === entry.cmd &&
          e.startedAt === entry.startedAt
      );
      if (isDup) return;
    } else if (entry.kind === 'other') {
      const isDup = bucket.some(
        (e) =>
          e.kind === 'other' &&
          e.cwd === entry.cwd &&
          e.toolName === entry.toolName &&
          e.startedAt === entry.startedAt
      );
      if (isDup) return;
    }
    bucket.push(entry);
  };

  return {
    feed(record: Record<string, unknown>, lineNumber: number): void {
      const type = record.type;
      const payload = isRecord(record.payload) ? record.payload : null;

      if (type === 'session_meta' && payload) {
        detected = true;
        recognizedRecords++;
        const nextSessionId =
          typeof payload.id === 'string' && payload.id.trim()
            ? payload.id.trim()
            : typeof payload.session_id === 'string' && payload.session_id.trim()
              ? payload.session_id.trim()
              : '';
        if (nextSessionId) {
          currentSessionId = nextSessionId;
        }
        const { state } = getActiveIdentity();
        state.pendingTurnGit = null;
        if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
          state.cwd = payload.cwd.trim();
        }
        if (typeof payload.model === 'string' && payload.model.trim()) {
          state.model = payload.model.trim();
        } else if (
          typeof payload.model_provider === 'string' &&
          payload.model_provider.trim() &&
          !state.model
        ) {
          state.model = payload.model_provider.trim();
        }
        updateGitForCwd(state, state.cwd, payload.git, false);
        return;
      }

      if (type === 'turn_context' && payload) {
        detected = true;
        recognizedRecords++;
        const { state } = getActiveIdentity();
        const explicitCwd =
          typeof payload.cwd === 'string' && payload.cwd.trim()
            ? payload.cwd.trim()
            : null;
        if (explicitCwd !== null) {
          state.cwd = explicitCwd;
        }
        if (typeof payload.model === 'string' && payload.model.trim()) {
          state.model = payload.model.trim();
        }
        const meta = extractGitMeta(payload.git);
        if (meta) {
          updateGitForCwd(state, state.cwd, payload.git, true);
          state.pendingTurnGit =
            explicitCwd === null
              ? { baseCwd: state.cwd, branch: meta.branch, commit: meta.commit }
              : null;
        } else if (explicitCwd !== null) {
          state.pendingTurnGit = null;
        }
        return;
      }

      if (type === 'world_state' && payload && isRecord(payload.state)) {
        detected = true;
        recognizedRecords++;
        const { state } = getActiveIdentity();
        if (
          !state.model &&
          typeof payload.state.model === 'string' &&
          payload.state.model.trim()
        ) {
          state.model = payload.state.model.trim();
        }
        return;
      }

      if (
        type === 'event_msg' &&
        payload &&
        payload.type === 'item_completed' &&
        isRecord(payload.item) &&
        payload.item.type === 'CommandExecution'
      ) {
        detected = true;
        recognizedRecords++;
        const { explicitSid, sessionId, sessionIdSource, state } = getActiveIdentity();
        const item = payload.item;
        const cmd = extractCodexCommand({ command: item.command });
        const cwd =
          typeof item.cwd === 'string' && item.cwd.trim()
            ? item.cwd.trim()
            : state.cwd;
        const completedAt = parseTimestamp(record.timestamp);

        if (!cmd || !Number.isFinite(completedAt)) {
          skippedCalls++;
          return;
        }

        const dur = isRecord(item.duration) ? item.duration : null;
        const secs =
          dur && typeof dur.secs === 'number' && Number.isFinite(dur.secs)
            ? dur.secs
            : 0;
        const nanos =
          dur && typeof dur.nanos === 'number' && Number.isFinite(dur.nanos)
            ? dur.nanos
            : 0;
        const durationMs = Math.max(0, Math.round(secs * 1000 + nanos / 1_000_000));
        const startedAt = completedAt - durationMs;

        const callId =
          (typeof item.id === 'string' && item.id.trim()) ||
          (typeof item.process_id === 'string' && item.process_id.trim()) ||
          `ce@L${lineNumber}`;
        const fullSessionId = `Codex/${sessionId}`;

        const duplicateResponse = events.some(
          (e) =>
            !commandExecutionEvents.has(e) &&
            matchesCommandExecution(e, {
              sessionId: fullSessionId,
              callId,
              cwd,
              cmd,
              completedAt,
            })
        );
        if (duplicateResponse) {
          return;
        }

        const resolved = resolveCommandExecutionStatus(item);
        const output =
          typeof item.aggregated_output === 'string'
            ? normalizeErrorOutput(item.aggregated_output)
            : '';
        const ref = `Строка ${lineNumber}`;
        const isRunning = resolved.statusReason === 'background_running';
        const git = resolveGitForWorkdir(state, cwd);

        const ev: RunEvent = {
          agent: 'Codex',
          sessionId: fullSessionId,
          rawSessionId: explicitSid,
          sessionIdSource,
          fileHash,
          callId,
          cwd,
          cmd,
          startedAt,
          completedAt: isRunning ? null : completedAt,
          t: startedAt,
          status: resolved.status,
          statusReason: resolved.statusReason,
          ok: resolved.ok,
          output,
          outputTruncated: false,
          model: state.model,
          fileSlot: slot,
          fileName,
          callRef: ref,
          resultRef: isRunning ? null : ref,
          callOrder: lineNumber,
          resultOrder: isRunning ? null : lineNumber,
        };
        if (git.branch !== null) {
          ev.gitBranch = git.branch;
        }
        if (git.commit !== null) {
          ev.gitCommit = git.commit;
        }
        if (git.source !== null) {
          ev.gitSource = git.source;
        }

        events.push(ev);
        commandExecutionEvents.add(ev);
        return;
      }

      if (type !== 'response_item' || !payload) {
        return;
      }

      detected = true;
      recognizedRecords++;
      const ref = `Строка ${lineNumber}`;
      const { explicitSid, sessionId, sessionIdSource, state } = getActiveIdentity();

      if (
        payload.type === 'function_call' &&
        typeof payload.name === 'string' &&
        SHELL_TOOL_NAMES.has(payload.name)
      ) {
        const args = parseJsonObject(payload.arguments) ?? {};
        const cmd = extractCodexCommand(args);
        const startedAt = parseTimestamp(record.timestamp);
        const callId = typeof payload.call_id === 'string' ? payload.call_id.trim() : '';

        if (!callId || !cmd || !Number.isFinite(startedAt)) {
          skippedCalls++;
          return;
        }

        const workdir =
          typeof args.workdir === 'string' && args.workdir.trim()
            ? args.workdir.trim()
            : typeof args.cwd === 'string' && args.cwd.trim()
              ? args.cwd.trim()
              : state.cwd;
        const git = resolveGitForWorkdir(state, workdir);

        pushPending(`${sessionId}\0${callId}`, {
          kind: 'shell',
          callId,
          sessionId,
          rawSessionId: explicitSid,
          sessionIdSource,
          cwd: workdir,
          cmd,
          startedAt,
          callRef: ref,
          callOrder: lineNumber,
          model: state.model,
          gitBranch: git.branch,
          gitCommit: git.commit,
          gitSource: git.source,
          ambiguousCollision: false,
        });
        return;
      }

      if (
        payload.type === 'function_call' &&
        typeof payload.name === 'string' &&
        OBSERVED_EXTERNAL_RUN_TOOLS.has(payload.name)
      ) {
        const args = parseJsonObject(payload.arguments) ?? {};
        const commandJson = extractExternalCommandJson(args);
        const startedAt = parseTimestamp(record.timestamp);
        const callId = typeof payload.call_id === 'string' ? payload.call_id.trim() : '';

        if (!callId || !commandJson || !Number.isFinite(startedAt)) {
          return;
        }

        const parentCwd = state.cwd;
        const inputCwd =
          typeof args.cwd === 'string' && args.cwd.trim()
            ? args.cwd.trim()
            : typeof args.workdir === 'string' && args.workdir.trim()
              ? args.workdir.trim()
              : '';
        const hasExplicitCwdOverride = inputCwd.length > 0;
        const knownParentGit = state.gitByCwd.get(parentCwd);
        const hasKnownParentBranch = Boolean(knownParentGit?.branch);
        const dedupeKey = computeExternalDedupeKey({
          agent: 'Codex',
          sessionId,
          cwd: parentCwd,
          callId,
          startedAt,
          toolName: payload.name,
          commandJson,
          inputCwd,
        });

        if (seenExternalKeys.has(dedupeKey)) {
          return;
        }
        seenExternalKeys.add(dedupeKey);

        pushPending(`${sessionId}\0${callId}`, {
          kind: 'external',
          callId,
          toolName: payload.name,
          sessionId,
          cwd: parentCwd,
          hasExplicitCwdOverride,
          hasKnownParentBranch,
          startedAt,
          callRef: ref,
          dedupeKey,
          ambiguousCollision: false,
        });
        return;
      }

      if (payload.type === 'function_call' && typeof payload.name === 'string') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id.trim() : '';
        if (!callId) {
          return;
        }
        const startedTs = parseTimestamp(record.timestamp);
        pushPending(`${sessionId}\0${callId}`, {
          kind: 'other',
          sessionId,
          cwd: state.cwd,
          callId,
          toolName: payload.name,
          startedAt: Number.isFinite(startedTs) ? startedTs : 0,
          ambiguousCollision: false,
        });
        return;
      }

      if (payload.type === 'local_shell_call') {
        const action = isRecord(payload.action) ? payload.action : {};
        const cmd = extractCodexCommand({ command: action.command });
        const startedAt = parseTimestamp(record.timestamp);
        const callId = typeof payload.call_id === 'string' ? payload.call_id.trim() : '';

        if (!callId || !cmd || !Number.isFinite(startedAt)) {
          skippedCalls++;
          return;
        }

        const workdir =
          typeof action.working_directory === 'string' && action.working_directory.trim()
            ? action.working_directory.trim()
            : state.cwd;
        const git = resolveGitForWorkdir(state, workdir);

        pushPending(`${sessionId}\0${callId}`, {
          kind: 'shell',
          callId,
          sessionId,
          rawSessionId: explicitSid,
          sessionIdSource,
          cwd: workdir,
          cmd,
          startedAt,
          callRef: ref,
          callOrder: lineNumber,
          model: state.model,
          gitBranch: git.branch,
          gitCommit: git.commit,
          gitSource: git.source,
          ambiguousCollision: false,
        });
        return;
      }

      if (
        (payload.type === 'function_call_output' ||
          payload.type === 'local_shell_call_output') &&
        typeof payload.call_id === 'string'
      ) {
        const callId = payload.call_id.trim();
        if (!callId) {
          return;
        }
        const mapKey = `${sessionId}\0${callId}`;
        const bucket = pendingByKey.get(mapKey);
        if (!bucket || bucket.length === 0) {
          return;
        }
        if (bucket.length > 1) {
          for (const entry of bucket) {
            entry.ambiguousCollision = true;
          }
          return;
        }
        const entry = bucket[0]!;
        if (entry.ambiguousCollision) {
          return;
        }
        pendingByKey.delete(mapKey);

        if (entry.kind === 'other') {
          return;
        }

        if (entry.kind === 'external') {
          const parsed = parseCodexOutput(payload.output);
          const rawText = normalizeErrorOutput(
            extractRawOutputText(payload.output) || parsed.output
          );
          const explicitIsError =
            isRecord(payload.output) && payload.output.is_error === true;
          let outcome: ExternalRunOutcome;
          if (explicitIsError || parsed.status === 'error') {
            outcome = 'dispatch_error';
          } else if (/\bqueued\b/i.test(rawText)) {
            outcome = 'queued';
          } else if (
            (isRecord(payload.output) && payload.output.is_error === false) ||
            parsed.status === 'ok'
          ) {
            outcome = 'accepted_no_result';
          } else {
            outcome = 'no_result';
          }
          const completedTs = parseTimestamp(record.timestamp);
          const completedAt = Number.isFinite(completedTs) ? completedTs : null;
          externalCandidates.push(
            buildExternalCandidate({
              agent: 'Codex',
              toolName: entry.toolName,
              sessionId: entry.sessionId,
              cwd: entry.cwd,
              hasExplicitCwdOverride: entry.hasExplicitCwdOverride,
              hasKnownParentBranch: entry.hasKnownParentBranch,
              startedAt: entry.startedAt,
              callRef: entry.callRef,
              dedupeKey: entry.dedupeKey,
              slot,
              outcome,
              completedAt,
              resultRef: ref,
            })
          );
          return;
        }

        const parsed = parseCodexOutput(payload.output);
        const completedTs = parseTimestamp(record.timestamp);
        const isRunning = parsed.statusReason === 'background_running';
        const completedAt = isRunning
          ? null
          : Number.isFinite(completedTs)
            ? completedTs
            : null;
        const fullSessionId = `Codex/${entry.sessionId}`;

        const ev: RunEvent = {
          agent: 'Codex',
          sessionId: fullSessionId,
          rawSessionId: entry.rawSessionId,
          sessionIdSource: entry.sessionIdSource,
          fileHash,
          callId,
          cwd: entry.cwd,
          cmd: entry.cmd,
          startedAt: entry.startedAt,
          completedAt,
          t: entry.startedAt,
          status: parsed.status,
          statusReason: parsed.statusReason,
          ok: parsed.ok,
          output: parsed.output,
          outputTruncated: false,
          model: entry.model,
          fileSlot: slot,
          fileName,
          callRef: entry.callRef,
          resultRef: ref,
          callOrder: entry.callOrder,
          resultOrder: isRunning ? null : lineNumber,
        };
        if (entry.gitBranch !== null) {
          ev.gitBranch = entry.gitBranch;
        }
        if (entry.gitCommit !== null) {
          ev.gitCommit = entry.gitCommit;
        }
        if (entry.gitSource !== null) {
          ev.gitSource = entry.gitSource;
        }

        const existingCeIdx = events.findIndex(
          (e) =>
            commandExecutionEvents.has(e) &&
            matchesCommandExecution(e, {
              sessionId: fullSessionId,
              callId,
              cwd: entry.cwd,
              cmd: entry.cmd,
              completedAt,
            })
        );
        if (existingCeIdx !== -1) {
          const oldCe = events[existingCeIdx]!;
          commandExecutionEvents.delete(oldCe);
          events[existingCeIdx] = ev;
        } else {
          events.push(ev);
        }
      }
    },

    finish(): AdapterStreamResult {
      let totalSkipped = skippedCalls;
      for (const bucket of pendingByKey.values()) {
        for (const entry of bucket) {
          if (entry.kind === 'external') {
            externalCandidates.push(
              buildExternalCandidate({
                agent: 'Codex',
                toolName: entry.toolName,
                sessionId: entry.sessionId,
                cwd: entry.cwd,
                hasExplicitCwdOverride: entry.hasExplicitCwdOverride,
                hasKnownParentBranch: entry.hasKnownParentBranch,
                startedAt: entry.startedAt,
                callRef: entry.callRef,
                dedupeKey: entry.dedupeKey,
                slot,
                outcome: 'unpaired_request',
                completedAt: null,
                resultRef: null,
              })
            );
          } else if (entry.kind === 'shell') {
            if (entry.ambiguousCollision) {
              const ev: RunEvent = {
                agent: 'Codex',
                sessionId: `Codex/${entry.sessionId}`,
                rawSessionId: entry.rawSessionId,
                sessionIdSource: entry.sessionIdSource,
                fileHash,
                callId: entry.callId,
                cwd: entry.cwd,
                cmd: entry.cmd,
                startedAt: entry.startedAt,
                completedAt: null,
                t: entry.startedAt,
                status: 'unknown',
                statusReason: 'ambiguous',
                ok: null,
                output: '',
                outputTruncated: false,
                model: entry.model,
                fileSlot: slot,
                fileName,
                callRef: entry.callRef,
                resultRef: null,
                callOrder: entry.callOrder,
                resultOrder: null,
              };
              if (entry.gitBranch !== null) {
                ev.gitBranch = entry.gitBranch;
              }
              if (entry.gitCommit !== null) {
                ev.gitCommit = entry.gitCommit;
              }
              if (entry.gitSource !== null) {
                ev.gitSource = entry.gitSource;
              }
              events.push(ev);
            } else {
              totalSkipped++;
            }
          }
        }
      }
      pendingByKey.clear();
      return {
        detected,
        experimental: false,
        events,
        skippedCalls: totalSkipped,
        truncatedOutputs: 0,
        externalCandidates,
        recognizedRecords,
      };
    },
  };
}

/** Standalone helper to parse a full Codex JSONL string. */
export function parseCodex(
  raw: string,
  slot: number,
  fileName = ''
): AdapterStreamResult & { badLines: number } {
  const fileHash = fnv1aHash(raw);
  const parser = createCodexParser(slot, fileName, fileHash);
  let badLines = 0;

  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      badLines++;
      continue;
    }
    if (!isRecord(parsed)) {
      badLines++;
      continue;
    }
    parser.feed(parsed, i + 1);
  }

  return { ...parser.finish(), badLines };
}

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
  ExternalRunCandidate,
  GitMetadataSource,
  RunEvent,
  RunStatus,
  SessionIdSource,
  StatusReason,
} from '../core/types';

const SHELL_TOOL_NAMES = new Set([
  'exec_command',
  'shell_command',
  'shell',
  'functions.exec_command',
  'container.exec',
]);

interface PendingCodexCall {
  sessionId: string;
  rawSessionId: string | null;
  sessionIdSource: SessionIdSource;
  cwd: string;
  cmd: string;
  startedAt: number;
  callRef: string;
  model: string | null;
  gitBranch: string | null;
  gitCommit: string | null;
  gitSource: GitMetadataSource;
}

export interface AdapterStreamResult {
  detected: boolean;
  experimental: boolean;
  events: RunEvent[];
  skippedCalls: number;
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
  a: { callId: string; cwd: string; cmd: string; completedAt: number | null },
  b: { callId: string; cwd: string; cmd: string; completedAt: number | null }
): boolean {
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
  const pending = new Map<string, PendingCodexCall>();
  const commandExecutionEvents = new Set<RunEvent>();

  let detected = false;
  let currentSessionId = '';
  let currentCwd = '';
  let currentModel: string | null = null;
  let currentGitBranch: string | null = null;
  let currentGitCommit: string | null = null;
  let currentGitSource: GitMetadataSource = null;
  let hasTurnContextGit = false;
  let hasFreshTurnGit = false;
  let skippedCalls = 0;
  let recognizedRecords = 0;

  const updateGitFromMeta = (gitObj: unknown, isTurnContext: boolean) => {
    const meta = extractGitMeta(gitObj);
    if (!meta) return;
    if (isTurnContext) {
      currentGitBranch = meta.branch;
      currentGitCommit = meta.commit;
      currentGitSource = 'session_meta';
      hasTurnContextGit = true;
      hasFreshTurnGit = true;
      return;
    }
    if (hasTurnContextGit) {
      return;
    }
    if (meta.branch) {
      if (currentGitBranch !== null && currentGitBranch !== meta.branch && !meta.commit) {
        currentGitCommit = null;
      }
      currentGitBranch = meta.branch;
    }
    if (meta.commit) {
      currentGitCommit = meta.commit;
    }
    currentGitSource = 'session_meta';
  };

  const consumeGitSource = (): GitMetadataSource => {
    if (currentGitBranch === null && currentGitCommit === null) {
      return null;
    }
    if (hasFreshTurnGit) {
      hasFreshTurnGit = false;
      return 'record';
    }
    return currentGitSource;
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
          if (currentSessionId && nextSessionId !== currentSessionId) {
            hasTurnContextGit = false;
            hasFreshTurnGit = false;
          }
          currentSessionId = nextSessionId;
        }
        if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
          currentCwd = payload.cwd.trim();
        }
        if (typeof payload.model === 'string' && payload.model.trim()) {
          currentModel = payload.model.trim();
        } else if (
          typeof payload.model_provider === 'string' &&
          payload.model_provider.trim() &&
          !currentModel
        ) {
          currentModel = payload.model_provider.trim();
        }
        updateGitFromMeta(payload.git, false);
        return;
      }

      if (type === 'turn_context' && payload) {
        detected = true;
        recognizedRecords++;
        if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
          currentCwd = payload.cwd.trim();
        }
        if (typeof payload.model === 'string' && payload.model.trim()) {
          currentModel = payload.model.trim();
        }
        updateGitFromMeta(payload.git, true);
        return;
      }

      if (type === 'world_state' && payload && isRecord(payload.state)) {
        detected = true;
        recognizedRecords++;
        if (
          !currentModel &&
          typeof payload.state.model === 'string' &&
          payload.state.model.trim()
        ) {
          currentModel = payload.state.model.trim();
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
        const item = payload.item;
        const cmd = extractCodexCommand({ command: item.command });
        const cwd =
          typeof item.cwd === 'string' && item.cwd.trim()
            ? item.cwd.trim()
            : currentCwd;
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

        const duplicateResponse = events.some(
          (e) =>
            !commandExecutionEvents.has(e) &&
            matchesCommandExecution(e, { callId, cwd, cmd, completedAt })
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
        const explicitSid = currentSessionId || null;
        const sid = explicitSid ?? fileHash;
        const sessionIdSource: SessionIdSource = explicitSid ? 'explicit' : 'file_hash';

        const ev: RunEvent = {
          agent: 'Codex',
          sessionId: `Codex/${sid}`,
          rawSessionId: explicitSid,
          sessionIdSource,
          fileHash,
          callId,
          cwd,
          cmd,
          startedAt,
          completedAt: resolved.statusReason === 'background_running' ? null : completedAt,
          t: startedAt,
          status: resolved.status,
          statusReason: resolved.statusReason,
          ok: resolved.ok,
          output,
          outputTruncated: false,
          model: currentModel,
          fileSlot: slot,
          fileName,
          callRef: ref,
          resultRef: resolved.statusReason === 'background_running' ? null : ref,
        };
        const evGitSource = consumeGitSource();
        if (currentGitBranch !== null) {
          ev.gitBranch = currentGitBranch;
        }
        if (currentGitCommit !== null) {
          ev.gitCommit = currentGitCommit;
        }
        if (evGitSource !== null) {
          ev.gitSource = evGitSource;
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
              : currentCwd;

        const explicitSid = currentSessionId || null;
        pending.set(callId, {
          sessionId: explicitSid ?? fileHash,
          rawSessionId: explicitSid,
          sessionIdSource: explicitSid ? 'explicit' : 'file_hash',
          cwd: workdir,
          cmd,
          startedAt,
          callRef: ref,
          model: currentModel,
          gitBranch: currentGitBranch,
          gitCommit: currentGitCommit,
          gitSource: consumeGitSource(),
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
            : currentCwd;

        const explicitSid = currentSessionId || null;
        pending.set(callId, {
          sessionId: explicitSid ?? fileHash,
          rawSessionId: explicitSid,
          sessionIdSource: explicitSid ? 'explicit' : 'file_hash',
          cwd: workdir,
          cmd,
          startedAt,
          callRef: ref,
          model: currentModel,
          gitBranch: currentGitBranch,
          gitCommit: currentGitCommit,
          gitSource: consumeGitSource(),
        });
        return;
      }

      if (
        (payload.type === 'function_call_output' ||
          payload.type === 'local_shell_call_output') &&
        typeof payload.call_id === 'string'
      ) {
        const callId = payload.call_id.trim();
        const call = pending.get(callId);
        if (!call) {
          return;
        }
        pending.delete(callId);

        const parsed = parseCodexOutput(payload.output);
        const completedTs = parseTimestamp(record.timestamp);
        const completedAt =
          parsed.statusReason === 'background_running'
            ? null
            : Number.isFinite(completedTs)
              ? completedTs
              : null;

        const ev: RunEvent = {
          agent: 'Codex',
          sessionId: `Codex/${call.sessionId}`,
          rawSessionId: call.rawSessionId,
          sessionIdSource: call.sessionIdSource,
          fileHash,
          callId,
          cwd: call.cwd,
          cmd: call.cmd,
          startedAt: call.startedAt,
          completedAt,
          t: call.startedAt,
          status: parsed.status,
          statusReason: parsed.statusReason,
          ok: parsed.ok,
          output: parsed.output,
          outputTruncated: false,
          model: call.model,
          fileSlot: slot,
          fileName,
          callRef: call.callRef,
          resultRef: ref,
        };
        if (call.gitBranch !== null) {
          ev.gitBranch = call.gitBranch;
        }
        if (call.gitCommit !== null) {
          ev.gitCommit = call.gitCommit;
        }
        if (call.gitSource !== null) {
          ev.gitSource = call.gitSource;
        }

        const existingCeIdx = events.findIndex(
          (e) =>
            commandExecutionEvents.has(e) &&
            matchesCommandExecution(e, {
              callId,
              cwd: call.cwd,
              cmd: call.cmd,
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
      const totalSkipped = skippedCalls + pending.size;
      pending.clear();
      return {
        detected,
        experimental: false,
        events,
        skippedCalls: totalSkipped,
        truncatedOutputs: 0,
        externalCandidates: [],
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

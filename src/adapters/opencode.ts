/* SPDX-License-Identifier: MPL-2.0 */
import {
  fnv1aHash,
  isRecord,
  normalizeErrorOutput,
  parseTimestamp,
} from '../core/normalize';
import type { RunEvent, RunStatus, SessionIdSource, StatusReason } from '../core/types';
import type { AdapterStreamResult } from './codex';

export interface OpenCodeRoot extends Record<string, unknown> {
  info: Record<string, unknown>;
  messages: unknown[];
}

/** Checks whether a parsed JSON value matches OpenCode export structure. */
export function isOpenCodeRoot(val: unknown): val is OpenCodeRoot {
  return isRecord(val) && isRecord(val.info) && Array.isArray(val.messages);
}

/** Parses an already-parsed OpenCode JSON export object into RunEvents. */
export function parseOpenCodeRoot(
  root: OpenCodeRoot,
  slot: number,
  fileName: string,
  fileHash: string
): AdapterStreamResult {
  const events: RunEvent[] = [];
  let skippedCalls = 0;
  let truncatedOutputs = 0;

  const info = root.info;
  const explicitSid = typeof info.id === 'string' && info.id.trim() ? info.id.trim() : null;
  const rawSid = explicitSid ?? fileHash;
  const sessionId = `OpenCode/${rawSid}`;
  const sessionIdSource: SessionIdSource = explicitSid ? 'explicit' : 'file_hash';
  const rootDir = typeof info.directory === 'string' ? info.directory.trim() : '';

  const extractGit = (gitObj: unknown): { branch: string | null; commit: string | null } => {
    if (!isRecord(gitObj)) return { branch: null, commit: null };
    const branch =
      typeof gitObj.branch === 'string' && gitObj.branch.trim()
        ? gitObj.branch.trim()
        : null;
    const commit =
      typeof gitObj.commit === 'string' && gitObj.commit.trim()
        ? gitObj.commit.trim()
        : typeof gitObj.commit_hash === 'string' && gitObj.commit_hash.trim()
          ? gitObj.commit_hash.trim()
          : null;
    return { branch, commit };
  };
  const rootGit = extractGit(info.git);

  for (let j = 0; j < root.messages.length; j++) {
    const msg = root.messages[j];
    if (!isRecord(msg)) {
      continue;
    }

    const msgInfo = isRecord(msg.info) ? msg.info : null;
    const model =
      msgInfo && typeof msgInfo.modelID === 'string' && msgInfo.modelID.trim()
        ? msgInfo.modelID.trim()
        : null;
    const msgCreated =
      msgInfo && isRecord(msgInfo.time) ? msgInfo.time.created : undefined;

    const parts = Array.isArray(msg.parts) ? msg.parts : [];
    for (let k = 0; k < parts.length; k++) {
      const part = parts[k];
      if (
        !isRecord(part) ||
        part.type !== 'tool' ||
        (part.tool !== 'bash' && part.tool !== 'shell')
      ) {
        continue;
      }

      const state = isRecord(part.state) ? part.state : {};
      const input = isRecord(state.input) ? state.input : {};
      const cmd = typeof input.command === 'string' ? input.command.trim() : '';

      const stateTime = isRecord(state.time) ? state.time : null;
      const startedAt = parseTimestamp(stateTime?.start ?? msgCreated);

      if (!cmd || !Number.isFinite(startedAt)) {
        skippedCalls++;
        continue;
      }

      const completedTs = parseTimestamp(stateTime?.end);
      const completedAt = Number.isFinite(completedTs) ? completedTs : null;

      const cwd =
        typeof input.workdir === 'string' && input.workdir.trim()
          ? input.workdir.trim()
          : rootDir;

      const metadata = isRecord(state.metadata) ? state.metadata : null;
      const outputObj = isRecord(state.output) ? state.output : null;
      const exit = metadata?.exit ?? metadata?.exitCode ?? outputObj?.exitCode;

      let status: RunStatus;
      let statusReason: StatusReason;
      let ok: boolean | null;

      if (
        state.status === 'canceled' ||
        state.status === 'cancelled' ||
        state.status === 'aborted'
      ) {
        status = 'canceled';
        statusReason = 'canceled';
        ok = null;
      } else if (state.status === 'error') {
        status = 'error';
        statusReason = 'tool_error';
        ok = false;
      } else if (
        state.status === 'completed' &&
        typeof exit === 'number' &&
        Number.isInteger(exit)
      ) {
        if (exit === 0) {
          status = 'ok';
          statusReason = 'exit_zero';
          ok = true;
        } else {
          status = 'error';
          statusReason = 'exit_nonzero';
          ok = false;
        }
      } else if (state.status === 'running' || state.status === 'pending') {
        status = 'unknown';
        statusReason = 'background_running';
        ok = null;
      } else {
        status = 'unknown';
        statusReason = 'missing_status';
        ok = null;
      }

      const rawOutput =
        typeof state.error === 'string' && state.error.length > 0
          ? state.error
          : outputObj && typeof outputObj.output === 'string'
            ? outputObj.output
            : typeof state.output === 'string'
              ? state.output
              : '';
      const output = normalizeErrorOutput(rawOutput);

      const outputTruncated = Boolean(metadata?.truncated);
      if (outputTruncated) {
        truncatedOutputs++;
      }

      const ref = `Сообщение ${j + 1} · часть ${k + 1}`;
      const callId =
        typeof part.callID === 'string' && part.callID.trim()
          ? part.callID.trim()
          : typeof part.id === 'string' && part.id.trim()
            ? part.id.trim()
            : `msg${j + 1}-part${k + 1}`;

      const msgGit = msgInfo ? extractGit(msgInfo.git) : { branch: null, commit: null };
      const gitBranch = msgGit.branch ?? rootGit.branch;
      const gitCommit =
        msgGit.commit ??
        (msgGit.branch && rootGit.branch && msgGit.branch !== rootGit.branch
          ? null
          : rootGit.commit);

      const ev: RunEvent = {
        agent: 'OpenCode',
        sessionId,
        rawSessionId: explicitSid,
        sessionIdSource,
        fileHash,
        callId,
        cwd,
        cmd,
        startedAt,
        completedAt: statusReason === 'background_running' ? null : completedAt,
        t: startedAt,
        status,
        statusReason,
        ok,
        output,
        outputTruncated,
        model,
        fileSlot: slot,
        fileName,
        callRef: ref,
        resultRef: statusReason === 'background_running' ? null : ref,
      };
      if (gitBranch !== null) {
        ev.gitBranch = gitBranch;
      }
      if (gitCommit !== null) {
        ev.gitCommit = gitCommit;
      }
      if (gitBranch !== null || gitCommit !== null) {
        ev.gitSource = 'session_meta';
      }

      events.push(ev);
    }
  }

  return {
    detected: true,
    experimental: false,
    events,
    skippedCalls,
    truncatedOutputs,
  };
}

/** Standalone helper to parse a raw OpenCode JSON export string. */
export function parseOpenCode(
  raw: string,
  slot: number,
  fileName = ''
): AdapterStreamResult & { badLines: number } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return {
      detected: false,
      experimental: false,
      events: [],
      skippedCalls: 0,
      truncatedOutputs: 0,
      badLines: trimmed ? 1 : 0,
    };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isOpenCodeRoot(parsed)) {
      return {
        detected: false,
        experimental: false,
        events: [],
        skippedCalls: 0,
        truncatedOutputs: 0,
        badLines: 0,
      };
    }
    return {
      ...parseOpenCodeRoot(parsed, slot, fileName, fnv1aHash(raw)),
      badLines: 0,
    };
  } catch {
    return {
      detected: false,
      experimental: false,
      events: [],
      skippedCalls: 0,
      truncatedOutputs: 0,
      badLines: 1,
    };
  }
}

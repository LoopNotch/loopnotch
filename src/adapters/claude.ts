/* SPDX-License-Identifier: MPL-2.0 */
import {
  fnv1aHash,
  isRecord,
  normalizeErrorOutput,
  parseTimestamp,
} from '../core/normalize';
import type {
  ExternalRunCandidate,
  ExternalRunOutcome,
  GitMetadataSource,
  RunEvent,
  RunStatus,
  SessionIdSource,
  StatusReason,
} from '../core/types';
import type { AdapterStreamResult, JsonlAdapterParser } from './codex';

const OBSERVED_EXTERNAL_RUN_TOOLS = new Set(['mcp__pilot__run']);

const CLAUDE_METADATA_ONLY_TYPES = new Set([
  'session-owner',
  'permission-mode',
  'last-prompt',
  'cost-state',
  'file-history-snapshot',
  'queue-operation',
]);

interface PendingClaudeCall {
  sessionId: string;
  rawSessionId: string | null;
  sessionIdSource: SessionIdSource;
  cwd: string;
  cmd: string;
  startedAt: number;
  callRef: string;
  model: string | null;
  gitBranch: string | null;
  gitBranchExplicit: boolean;
}

interface PendingExternalCall {
  callId: string;
  toolName: string;
  sessionId: string;
  cwd: string;
  hasExplicitCwdOverride: boolean;
  hasKnownParentBranch: boolean;
  startedAt: number;
  callRef: string;
  dedupeKey: string;
}

function extractExternalCommandJson(input: Record<string, unknown>): string | null {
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

function buildExternalCandidate(
  pendingCall: PendingExternalCall,
  slot: number,
  outcome: ExternalRunOutcome,
  completedAt: number | null,
  resultRef: string | null
): ExternalRunCandidate {
  const scopedSessionId = `Claude Code/${pendingCall.sessionId}`;
  const scopeRaw = pendingCall.cwd || scopedSessionId;
  return {
    id: `ext-${pendingCall.dedupeKey}`,
    agent: 'Claude Code',
    toolName: pendingCall.toolName,
    sessionHash: fnv1aHash(scopedSessionId),
    scopeHash: fnv1aHash(scopeRaw),
    hasParentCwd: pendingCall.cwd.length > 0,
    hasExplicitCwdOverride: pendingCall.hasExplicitCwdOverride,
    hasKnownParentBranch: pendingCall.hasKnownParentBranch,
    startedAt: pendingCall.startedAt,
    completedAt,
    fileSlot: slot,
    callRef: pendingCall.callRef,
    resultRef,
    outcome,
    dedupeKey: pendingCall.dedupeKey,
  };
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((item) => (isRecord(item) && typeof item.text === 'string' ? item.text : ''))
      .join('\n');
  }
  return '';
}

/** Creates a stateful line-by-line parser for Claude Code JSONL session logs. */
export function createClaudeParser(
  slot: number,
  fileName: string,
  fileHash: string
): JsonlAdapterParser {
  const events: RunEvent[] = [];
  const pending = new Map<string, PendingClaudeCall>();
  const pendingExternal = new Map<string, PendingExternalCall[]>();
  const seenExternalKeys = new Set<string>();
  const externalCandidates: ExternalRunCandidate[] = [];

  let detected = false;
  let currentSessionId = '';
  let currentCwd = '';
  let currentModel: string | null = null;
  let currentGitBranch: string | null = null;
  let skippedCalls = 0;
  let truncatedOutputs = 0;
  let recognizedRecords = 0;

  return {
    feed(record: Record<string, unknown>, lineNumber: number): void {
      if (typeof record.sessionId === 'string' && record.sessionId.trim()) {
        currentSessionId = record.sessionId.trim();
      }
      if (typeof record.cwd === 'string' && record.cwd.trim()) {
        currentCwd = record.cwd.trim();
      }
      if (typeof record.gitBranch === 'string' && record.gitBranch.trim()) {
        currentGitBranch = record.gitBranch.trim();
      }

      if (
        (typeof record.type === 'string' && CLAUDE_METADATA_ONLY_TYPES.has(record.type)) ||
        (record.type === 'system' &&
          typeof record.sessionId === 'string' &&
          record.sessionId.trim() !== '')
      ) {
        detected = true;
        recognizedRecords++;
        return;
      }

      if (
        (record.type !== 'user' && record.type !== 'assistant') ||
        !isRecord(record.message)
      ) {
        return;
      }

      detected = true;
      recognizedRecords++;
      const ref = `Строка ${lineNumber}`;

      if (
        record.type === 'assistant' &&
        typeof record.message.model === 'string' &&
        record.message.model.trim()
      ) {
        currentModel = record.message.model.trim();
      }

      const contentItems = Array.isArray(record.message.content)
        ? record.message.content
        : [];

      for (const item of contentItems) {
        if (!isRecord(item)) {
          continue;
        }

        if (item.type === 'tool_use' && item.name === 'Bash') {
          const callId = typeof item.id === 'string' ? item.id.trim() : '';
          const cmd =
            isRecord(item.input) && typeof item.input.command === 'string'
              ? item.input.command.trim()
              : '';
          const startedAt = parseTimestamp(record.timestamp);

          if (!callId || !cmd || !Number.isFinite(startedAt)) {
            skippedCalls++;
            continue;
          }

          const explicitSessionId =
            typeof record.sessionId === 'string' && record.sessionId.trim()
              ? record.sessionId.trim()
              : currentSessionId || null;
          const sessionId = explicitSessionId ?? fileHash;
          const sessionIdSource: SessionIdSource = explicitSessionId
            ? 'explicit'
            : 'file_hash';
          const cwd =
            typeof record.cwd === 'string' && record.cwd.trim()
              ? record.cwd.trim()
              : currentCwd;
          const model =
            record.type === 'assistant' &&
            typeof record.message.model === 'string' &&
            record.message.model.trim()
              ? record.message.model.trim()
              : currentModel;
          const explicitCallBranch =
            typeof record.gitBranch === 'string' && record.gitBranch.trim()
              ? record.gitBranch.trim()
              : null;
          const gitBranch = explicitCallBranch ?? currentGitBranch;
          const gitBranchExplicit = explicitCallBranch !== null;

          pending.set(callId, {
            sessionId,
            rawSessionId: explicitSessionId,
            sessionIdSource,
            cwd,
            cmd,
            startedAt,
            callRef: ref,
            model,
            gitBranch,
            gitBranchExplicit,
          });
          continue;
        }

        if (
          item.type === 'tool_use' &&
          typeof item.name === 'string' &&
          OBSERVED_EXTERNAL_RUN_TOOLS.has(item.name)
        ) {
          const callId = typeof item.id === 'string' ? item.id.trim() : '';
          const commandJson = isRecord(item.input)
            ? extractExternalCommandJson(item.input)
            : null;
          const startedAt = parseTimestamp(record.timestamp);

          if (!callId || !commandJson || !Number.isFinite(startedAt)) {
            continue;
          }

          const explicitSessionId =
            typeof record.sessionId === 'string' && record.sessionId.trim()
              ? record.sessionId.trim()
              : currentSessionId || null;
          const sessionId = explicitSessionId ?? fileHash;
          const cwd =
            typeof record.cwd === 'string' && record.cwd.trim()
              ? record.cwd.trim()
              : currentCwd;
          const inputCwd =
            isRecord(item.input) && typeof item.input.cwd === 'string'
              ? item.input.cwd.trim()
              : '';
          const hasExplicitCwdOverride = inputCwd.length > 0;
          const explicitCallBranch =
            typeof record.gitBranch === 'string' && record.gitBranch.trim()
              ? record.gitBranch.trim()
              : null;
          const hasKnownParentBranch = (explicitCallBranch ?? currentGitBranch) !== null;
          const dedupeKey = fnv1aHash(
            JSON.stringify([
              'Claude Code',
              sessionId,
              callId,
              startedAt,
              item.name,
              commandJson,
              inputCwd,
            ])
          );

          if (seenExternalKeys.has(dedupeKey)) {
            continue;
          }
          seenExternalKeys.add(dedupeKey);

          const mapKey = `${sessionId}\0${callId}`;
          let bucket = pendingExternal.get(mapKey);
          if (!bucket) {
            bucket = [];
            pendingExternal.set(mapKey, bucket);
          }
          bucket.push({
            callId,
            toolName: item.name,
            sessionId,
            cwd,
            hasExplicitCwdOverride,
            hasKnownParentBranch,
            startedAt,
            callRef: ref,
            dedupeKey,
          });
          continue;
        }

        if (item.type === 'tool_result' && typeof item.tool_use_id === 'string') {
          const toolUseId = item.tool_use_id.trim();
          const call = pending.get(toolUseId);
          if (!call) {
            const explicitResultSessionId =
              typeof record.sessionId === 'string' && record.sessionId.trim()
                ? record.sessionId.trim()
                : currentSessionId || null;
            const effectiveSessionId = explicitResultSessionId ?? fileHash;
            const extMapKey = `${effectiveSessionId}\0${toolUseId}`;
            const extBucket = pendingExternal.get(extMapKey);
            if (!extBucket || extBucket.length !== 1) {
              continue;
            }
            const extCall = extBucket[0]!;
            const explicitResultCwd =
              typeof record.cwd === 'string' && record.cwd.trim()
                ? record.cwd.trim()
                : '';
            if (
              explicitResultCwd &&
              extCall.cwd &&
              explicitResultCwd !== extCall.cwd
            ) {
              continue;
            }
            pendingExternal.delete(extMapKey);

            const resultText = normalizeErrorOutput(extractToolResultText(item.content));
            let outcome: ExternalRunOutcome;
            if (item.is_error === true) {
              outcome = 'dispatch_error';
            } else if (/\bqueued\b/i.test(resultText)) {
              outcome = 'queued';
            } else if (item.is_error === false) {
              outcome = 'accepted_no_result';
            } else {
              outcome = 'no_result';
            }
            const completedTs = parseTimestamp(record.timestamp);
            const completedAt = Number.isFinite(completedTs) ? completedTs : null;
            externalCandidates.push(
              buildExternalCandidate(extCall, slot, outcome, completedAt, ref)
            );
            continue;
          }
          pending.delete(toolUseId);

          const output = normalizeErrorOutput(extractToolResultText(item.content));
          const toolUseResult = isRecord(record.toolUseResult)
            ? record.toolUseResult
            : null;
          const hasBackgroundTask = Boolean(toolUseResult?.backgroundTaskId);
          const isInterrupted = Boolean(toolUseResult?.interrupted);
          const outputTruncated = Boolean(toolUseResult?.truncated);
          if (outputTruncated) {
            truncatedOutputs++;
          }

          let status: RunStatus;
          let statusReason: StatusReason;
          let ok: boolean | null;

          if (isInterrupted) {
            status = 'canceled';
            statusReason = 'canceled';
            ok = null;
          } else if (hasBackgroundTask) {
            status = 'unknown';
            statusReason = 'background_running';
            ok = null;
          } else if (item.is_error === true) {
            status = 'error';
            statusReason = 'tool_error';
            ok = false;
          } else if (item.is_error === false) {
            status = 'ok';
            statusReason = 'exit_zero';
            ok = true;
          } else {
            status = 'unknown';
            statusReason = 'missing_status';
            ok = null;
          }

          const completedTs = parseTimestamp(record.timestamp);
          const explicitResultBranch =
            typeof record.gitBranch === 'string' && record.gitBranch.trim()
              ? record.gitBranch.trim()
              : null;
          let gitBranch: string | null;
          let gitSource: GitMetadataSource;
          if (call.gitBranchExplicit && call.gitBranch !== null) {
            gitBranch = call.gitBranch;
            gitSource = 'record';
          } else if (explicitResultBranch !== null) {
            gitBranch = explicitResultBranch;
            gitSource = 'record';
          } else if (call.gitBranch !== null) {
            gitBranch = call.gitBranch;
            gitSource = 'session_meta';
          } else if (currentGitBranch !== null) {
            gitBranch = currentGitBranch;
            gitSource = 'session_meta';
          } else {
            gitBranch = null;
            gitSource = null;
          }

          const ev: RunEvent = {
            agent: 'Claude Code',
            sessionId: `Claude Code/${call.sessionId}`,
            rawSessionId: call.rawSessionId,
            sessionIdSource: call.sessionIdSource,
            fileHash,
            callId: toolUseId,
            cwd: call.cwd,
            cmd: call.cmd,
            startedAt: call.startedAt,
            completedAt:
              hasBackgroundTask || !Number.isFinite(completedTs) ? null : completedTs,
            t: call.startedAt,
            status,
            statusReason,
            ok,
            output,
            outputTruncated,
            model: call.model,
            fileSlot: slot,
            fileName,
            callRef: call.callRef,
            resultRef: ref,
          };
          if (gitBranch !== null) {
            ev.gitBranch = gitBranch;
            ev.gitSource = gitSource;
          }

          events.push(ev);
        }
      }
    },

    finish(): AdapterStreamResult {
      const totalSkipped = skippedCalls + pending.size;
      pending.clear();
      for (const bucket of pendingExternal.values()) {
        for (const extCall of bucket) {
          externalCandidates.push(
            buildExternalCandidate(extCall, slot, 'unpaired_request', null, null)
          );
        }
      }
      pendingExternal.clear();
      return {
        detected,
        experimental: false,
        events,
        skippedCalls: totalSkipped,
        truncatedOutputs,
        externalCandidates,
        recognizedRecords,
      };
    },
  };
}

/** Standalone helper to parse a full Claude Code JSONL string. */
export function parseClaude(
  raw: string,
  slot: number,
  fileName = ''
): AdapterStreamResult & { badLines: number } {
  const fileHash = fnv1aHash(raw);
  const parser = createClaudeParser(slot, fileName, fileHash);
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

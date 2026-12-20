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
  UnconfirmedCwdMismatchCall,
} from '../core/types';
import {
  OBSERVED_EXTERNAL_RUN_TOOLS,
  buildExternalCandidate,
  computeExternalDedupeKey,
  extractExternalCommandJson,
  type AdapterStreamResult,
  type JsonlAdapterParser,
} from './codex';

const CLAUDE_METADATA_ONLY_TYPES = new Set([
  'session-owner',
  'permission-mode',
  'last-prompt',
  'cost-state',
  'file-history-snapshot',
  'queue-operation',
]);

interface ClaudeSessionState {
  cwd: string;
  model: string | null;
  branchByCwd: Map<string, string | null>;
}

interface IncompatibleResultRef {
  cwd: string;
  lineNumber: number;
  timestamp: number;
}

interface PendingBashEntry {
  kind: 'bash';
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
  gitBranchExplicit: boolean;
  ambiguousCollision: boolean;
  incompatibleResults: IncompatibleResultRef[];
}

interface PendingExternalEntry {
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

interface PendingOtherEntry {
  kind: 'other';
  sessionId: string;
  cwd: string;
  callId: string;
  toolName: string;
  startedAt: number;
  ambiguousCollision: boolean;
}

type PendingEntry = PendingBashEntry | PendingExternalEntry | PendingOtherEntry;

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
  const pendingByKey = new Map<string, PendingEntry[]>();
  const seenCallCwdsByKey = new Map<string, Set<string>>();
  const orphanResultsByKey = new Map<string, IncompatibleResultRef[]>();
  const cwdMismatchCandidates: UnconfirmedCwdMismatchCall[] = [];
  const seenExternalKeys = new Set<string>();
  const externalCandidates: ExternalRunCandidate[] = [];
  const sessionStates = new Map<string, ClaudeSessionState>();

  const recordSeenCallCwd = (mapKey: string, cwd: string): void => {
    if (!cwd) {
      return;
    }
    let seen = seenCallCwdsByKey.get(mapKey);
    if (!seen) {
      seen = new Set<string>();
      seenCallCwdsByKey.set(mapKey, seen);
    }
    seen.add(cwd);
  };

  let detected = false;
  let currentSessionId = '';
  let skippedCalls = 0;
  let truncatedOutputs = 0;
  let recognizedRecords = 0;

  const getSessionState = (sessionId: string): ClaudeSessionState => {
    let state = sessionStates.get(sessionId);
    if (!state) {
      state = {
        cwd: '',
        model: null,
        branchByCwd: new Map(),
      };
      sessionStates.set(sessionId, state);
    }
    return state;
  };

  const pushPending = (mapKey: string, entry: PendingEntry): void => {
    let bucket = pendingByKey.get(mapKey);
    if (!bucket) {
      bucket = [];
      pendingByKey.set(mapKey, bucket);
    }
    if (entry.kind === 'bash') {
      const isDup = bucket.some(
        (e) =>
          e.kind === 'bash' &&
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
      const isMetadataRecord =
        (typeof record.type === 'string' && CLAUDE_METADATA_ONLY_TYPES.has(record.type)) ||
        (record.type === 'system' &&
          typeof record.sessionId === 'string' &&
          record.sessionId.trim() !== '');
      const isMessageRecord =
        (record.type === 'user' || record.type === 'assistant') &&
        isRecord(record.message);

      if (!isMetadataRecord && !isMessageRecord) {
        return;
      }

      const recordSessionId =
        typeof record.sessionId === 'string' && record.sessionId.trim()
          ? record.sessionId.trim()
          : null;
      if (recordSessionId !== null) {
        currentSessionId = recordSessionId;
      }
      const explicitSessionId = recordSessionId ?? (currentSessionId || null);
      const activeSessionId = explicitSessionId ?? fileHash;
      const sessionIdSource: SessionIdSource = explicitSessionId ? 'explicit' : 'file_hash';
      const state = getSessionState(activeSessionId);

      const explicitCwd =
        typeof record.cwd === 'string' && record.cwd.trim() ? record.cwd.trim() : null;
      if (explicitCwd !== null) {
        state.cwd = explicitCwd;
      }
      const effectiveCwd = explicitCwd ?? state.cwd;

      const explicitBranch =
        typeof record.gitBranch === 'string' && record.gitBranch.trim()
          ? record.gitBranch.trim()
          : null;
      if (explicitBranch !== null) {
        state.branchByCwd.set(effectiveCwd, explicitBranch);
      }

      detected = true;
      recognizedRecords++;

      if (isMetadataRecord) {
        return;
      }

      const message = record.message as Record<string, unknown>;
      const ref = `Строка ${lineNumber}`;

      if (
        record.type === 'assistant' &&
        typeof message.model === 'string' &&
        message.model.trim()
      ) {
        state.model = message.model.trim();
      }

      const contentItems = Array.isArray(message.content) ? message.content : [];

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

          const model =
            record.type === 'assistant' &&
            typeof message.model === 'string' &&
            message.model.trim()
              ? message.model.trim()
              : state.model;
          const gitBranch =
            explicitBranch ?? (state.branchByCwd.get(effectiveCwd) ?? null);
          const gitBranchExplicit = explicitBranch !== null;

          const mapKey = `${activeSessionId}\0${callId}`;
          recordSeenCallCwd(mapKey, effectiveCwd);
          pushPending(mapKey, {
            kind: 'bash',
            callId,
            sessionId: activeSessionId,
            rawSessionId: explicitSessionId,
            sessionIdSource,
            cwd: effectiveCwd,
            cmd,
            startedAt,
            callRef: ref,
            callOrder: lineNumber,
            model,
            gitBranch,
            gitBranchExplicit,
            ambiguousCollision: false,
            incompatibleResults: [],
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

          const inputCwd =
            isRecord(item.input) && typeof item.input.cwd === 'string'
              ? item.input.cwd.trim()
              : '';
          const hasExplicitCwdOverride = inputCwd.length > 0;
          const knownBranch =
            explicitBranch ?? (state.branchByCwd.get(effectiveCwd) ?? null);
          const hasKnownParentBranch = knownBranch !== null;
          const dedupeKey = computeExternalDedupeKey({
            agent: 'Claude Code',
            sessionId: activeSessionId,
            cwd: effectiveCwd,
            callId,
            startedAt,
            toolName: item.name,
            commandJson,
            inputCwd,
          });

          if (seenExternalKeys.has(dedupeKey)) {
            continue;
          }
          seenExternalKeys.add(dedupeKey);

          const mapKey = `${activeSessionId}\0${callId}`;
          recordSeenCallCwd(mapKey, effectiveCwd);
          pushPending(mapKey, {
            kind: 'external',
            callId,
            toolName: item.name,
            sessionId: activeSessionId,
            cwd: effectiveCwd,
            hasExplicitCwdOverride,
            hasKnownParentBranch,
            startedAt,
            callRef: ref,
            dedupeKey,
            ambiguousCollision: false,
          });
          continue;
        }

        if (item.type === 'tool_use') {
          const callId = typeof item.id === 'string' ? item.id.trim() : '';
          if (!callId) {
            continue;
          }
          const toolName = typeof item.name === 'string' ? item.name : '';
          const startedTs = parseTimestamp(record.timestamp);
          const mapKey = `${activeSessionId}\0${callId}`;
          recordSeenCallCwd(mapKey, effectiveCwd);
          pushPending(mapKey, {
            kind: 'other',
            sessionId: activeSessionId,
            cwd: effectiveCwd,
            callId,
            toolName,
            startedAt: Number.isFinite(startedTs) ? startedTs : 0,
            ambiguousCollision: false,
          });
          continue;
        }

        if (item.type === 'tool_result' && typeof item.tool_use_id === 'string') {
          const toolUseId = item.tool_use_id.trim();
          if (!toolUseId) {
            continue;
          }
          const mapKey = `${activeSessionId}\0${toolUseId}`;
          const explicitResultCwd = explicitCwd ?? '';
          const resultTs = parseTimestamp(record.timestamp);
          const resultRefEntry: IncompatibleResultRef = {
            cwd: explicitResultCwd,
            lineNumber,
            timestamp: Number.isFinite(resultTs) ? resultTs : Number.NaN,
          };
          const bucket = pendingByKey.get(mapKey);
          if (!bucket || bucket.length === 0) {
            let orphans = orphanResultsByKey.get(mapKey);
            if (!orphans) {
              orphans = [];
              orphanResultsByKey.set(mapKey, orphans);
            }
            orphans.push(resultRefEntry);
            continue;
          }

          const compatible = bucket.filter(
            (entry) =>
              !explicitResultCwd || !entry.cwd || entry.cwd === explicitResultCwd
          );
          if (compatible.length === 0) {
            for (const entry of bucket) {
              if (entry.kind === 'bash') {
                entry.incompatibleResults.push(resultRefEntry);
              }
            }
            continue;
          }
          if (compatible.length > 1) {
            for (const entry of compatible) {
              entry.ambiguousCollision = true;
            }
            continue;
          }

          const entry = compatible[0]!;
          if (entry.ambiguousCollision) {
            continue;
          }

          const idx = bucket.indexOf(entry);
          if (idx !== -1) {
            bucket.splice(idx, 1);
          }
          if (bucket.length === 0) {
            pendingByKey.delete(mapKey);
            orphanResultsByKey.delete(mapKey);
          }

          if (entry.kind === 'other') {
            continue;
          }

          if (entry.kind === 'external') {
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
              buildExternalCandidate({
                agent: 'Claude Code',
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
            continue;
          }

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
            statusReason = 'tool_ok';
            ok = true;
          } else {
            status = 'unknown';
            statusReason = 'missing_status';
            ok = null;
          }

          const completedTs = parseTimestamp(record.timestamp);
          const fallbackBranch = state.branchByCwd.get(entry.cwd) ?? null;
          let gitBranch: string | null;
          let gitSource: GitMetadataSource;
          if (entry.gitBranchExplicit && entry.gitBranch !== null) {
            gitBranch = entry.gitBranch;
            gitSource = 'record';
          } else if (explicitBranch !== null) {
            gitBranch = explicitBranch;
            gitSource = 'record';
          } else if (entry.gitBranch !== null) {
            gitBranch = entry.gitBranch;
            gitSource = 'session_meta';
          } else if (fallbackBranch !== null) {
            gitBranch = fallbackBranch;
            gitSource = 'session_meta';
          } else {
            gitBranch = null;
            gitSource = null;
          }

          const ev: RunEvent = {
            agent: 'Claude Code',
            sessionId: `Claude Code/${entry.sessionId}`,
            rawSessionId: entry.rawSessionId,
            sessionIdSource: entry.sessionIdSource,
            fileHash,
            callId: toolUseId,
            cwd: entry.cwd,
            cmd: entry.cmd,
            startedAt: entry.startedAt,
            completedAt:
              hasBackgroundTask || !Number.isFinite(completedTs) ? null : completedTs,
            t: entry.startedAt,
            status,
            statusReason,
            ok,
            output,
            outputTruncated,
            model: entry.model,
            fileSlot: slot,
            fileName,
            callRef: entry.callRef,
            resultRef: ref,
            callOrder: entry.callOrder,
            resultOrder: hasBackgroundTask ? null : lineNumber,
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
      let totalSkipped = skippedCalls;
      let cwdMismatchCalls = 0;
      for (const [mapKey, bucket] of pendingByKey.entries()) {
        const orphans = orphanResultsByKey.get(mapKey) ?? [];
        const seenCwds = seenCallCwdsByKey.get(mapKey) ?? new Set<string>();
        const hasPendingWildcard = bucket.some((e) => !e.cwd);
        for (const entry of bucket) {
          if (entry.kind === 'external') {
            externalCandidates.push(
              buildExternalCandidate({
                agent: 'Claude Code',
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
          } else if (entry.kind === 'bash') {
            if (entry.ambiguousCollision) {
              const ev: RunEvent = {
                agent: 'Claude Code',
                sessionId: `Claude Code/${entry.sessionId}`,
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
                ev.gitSource = entry.gitBranchExplicit ? 'record' : 'session_meta';
              }
              events.push(ev);
            } else {
              totalSkipped++;
              if (entry.cwd !== '' && !hasPendingWildcard) {
                const allUnmatched = [...entry.incompatibleResults, ...orphans];
                const hasCompatibleUnmatched = allUnmatched.some(
                  (r) => !r.cwd || r.cwd === entry.cwd
                );
                const hasExclusiveIncompatible =
                  !hasCompatibleUnmatched &&
                  allUnmatched.some((r) => r.cwd !== '' && !seenCwds.has(r.cwd));
                if (hasExclusiveIncompatible) {
                  cwdMismatchCalls++;
                  cwdMismatchCandidates.push({
                    agent: 'Claude Code',
                    sessionId: `Claude Code/${entry.sessionId}`,
                    rawSessionId: entry.rawSessionId,
                    sessionIdSource: entry.sessionIdSource,
                    fileHash,
                    callId: entry.callId,
                    cwd: entry.cwd,
                    cmd: entry.cmd,
                    startedAt: entry.startedAt,
                    fileSlot: slot,
                    callRef: entry.callRef,
                    callOrder: entry.callOrder,
                  });
                }
              }
            }
          }
        }
      }
      pendingByKey.clear();
      orphanResultsByKey.clear();
      seenCallCwdsByKey.clear();
      return {
        detected,
        experimental: false,
        events,
        skippedCalls: totalSkipped,
        cwdMismatchCalls,
        cwdMismatchCandidates,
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

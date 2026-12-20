/* SPDX-License-Identifier: MPL-2.0 */
import {
  fnv1aHash,
  isRecord,
  parseAntigravityOutput,
  parseJsonObject,
  parseTimestamp,
} from '../core/normalize';
import type {
  ExternalRunCandidate,
  ExternalRunOutcome,
  RunEvent,
  RunStatus,
  SessionIdSource,
  StatusReason,
} from '../core/types';
import {
  OBSERVED_EXTERNAL_RUN_TOOLS,
  buildExternalCandidate,
  computeExternalDedupeKey,
  extractExternalCommandJson,
  type AdapterStreamResult,
  type JsonlAdapterParser,
} from './codex';

const TASK_ID_RE = /task id:\s*([^\s\n]+)/i;

interface PendingAntigravityCall {
  kind: 'run_command';
  valid: boolean;
  sessionId: string;
  rawSessionId: string | null;
  sessionIdSource: SessionIdSource;
  cwd: string;
  cmd: string;
  startedAt: number;
  callRef: string;
  callOrder: number;
  model: string | null;
  callId: string;
}

interface PendingAntigravityExternalCall {
  kind: 'external';
  callId: string;
  toolName: string;
  sessionId: string;
  cwd: string;
  hasExplicitCwdOverride: boolean;
  startedAt: number;
  callRef: string;
  dedupeKey: string;
}

interface NonRunCommandCall {
  kind: 'other';
}

type AntigravityBatchCall =
  | PendingAntigravityCall
  | PendingAntigravityExternalCall
  | NonRunCommandCall;

interface BufferedStep {
  record: Record<string, unknown>;
  ref: string;
  lineNumber: number;
}

interface PendingTurnBatch {
  sessionId: string;
  plannerStepIndex: number;
  totalCalls: number;
  calls: AntigravityBatchCall[];
  steps: BufferedStep[];
  runCommandCount: number;
  externalCount: number;
}

interface PendingBackgroundTask {
  sessionId: string;
  taskId: string;
  baseEvent: Omit<
    RunEvent,
    | 'completedAt'
    | 'status'
    | 'statusReason'
    | 'ok'
    | 'output'
    | 'outputTruncated'
    | 'resultRef'
    | 'resultOrder'
  >;
  initialOutput: string;
  initialResultRef: string;
  outputTruncated: boolean;
}

function looksLikeCommandResponse(record: Record<string, unknown>): boolean {
  if (record.type === 'RUN_COMMAND') {
    return true;
  }
  if (record.status === 'CANCELED' || record.status === 'ERROR') {
    return true;
  }
  if (typeof record.content === 'string') {
    return (
      record.content.includes('Command exited with code ') ||
      TASK_ID_RE.test(record.content) ||
      record.content.includes('Command output:') ||
      record.content.includes('No output from the command.')
    );
  }
  return false;
}

function hasTruncatedOutputFields(record: Record<string, unknown>): boolean {
  if (!Array.isArray(record.truncated_fields)) {
    return false;
  }
  return (
    record.truncated_fields.includes('content') ||
    record.truncated_fields.includes('error')
  );
}

function resolveResultStatus(
  rawStatus: unknown,
  exitCode: number | null
): { status: RunStatus; ok: boolean | null; statusReason: StatusReason } {
  if (rawStatus === 'CANCELED') {
    return { status: 'canceled', ok: null, statusReason: 'canceled' };
  }
  if (rawStatus === 'ERROR') {
    return {
      status: 'error',
      ok: false,
      statusReason:
        exitCode !== null && exitCode !== 0 ? 'exit_nonzero' : 'tool_error',
    };
  }
  if (rawStatus === 'DONE') {
    if (exitCode !== null) {
      return exitCode === 0
        ? { status: 'ok', ok: true, statusReason: 'exit_zero' }
        : { status: 'error', ok: false, statusReason: 'exit_nonzero' };
    }
    return { status: 'unknown', ok: null, statusReason: 'missing_status' };
  }
  if (rawStatus === 'RUNNING') {
    return { status: 'unknown', ok: null, statusReason: 'background_running' };
  }
  return { status: 'unknown', ok: null, statusReason: 'missing_status' };
}

/** Creates a stateful line-by-line parser for Antigravity transcript JSONL logs. */
export function createAntigravityParser(
  slot: number,
  fileName: string,
  fileHash: string
): JsonlAdapterParser {
  const events: RunEvent[] = [];
  const bgTasks = new Map<string, PendingBackgroundTask>();
  const modelBySession = new Map<string, string | null>();
  const pendingBatches = new Map<string, PendingTurnBatch>();
  const externalCandidates: ExternalRunCandidate[] = [];
  const seenExternalKeys = new Set<string>();

  let detected = false;
  let skippedCalls = 0;
  let truncatedOutputs = 0;
  let recognizedRecords = 0;

  const dropBatch = (batch: PendingTurnBatch): void => {
    skippedCalls += batch.runCommandCount;
    for (const call of batch.calls) {
      if (call.kind === 'external') {
        externalCandidates.push(
          buildExternalCandidate({
            agent: 'Antigravity',
            toolName: call.toolName,
            sessionId: call.sessionId,
            cwd: call.cwd,
            hasExplicitCwdOverride: call.hasExplicitCwdOverride,
            hasKnownParentBranch: false,
            startedAt: call.startedAt,
            callRef: call.callRef,
            dedupeKey: call.dedupeKey,
            slot,
            outcome: 'unpaired_request',
            completedAt: null,
            resultRef: null,
          })
        );
      }
    }
  };

  const commitBatch = (batch: PendingTurnBatch): void => {
    for (let j = 0; j < batch.totalCalls; j++) {
      const call = batch.calls[j]!;
      if (call.kind === 'other') {
        continue;
      }

      const step = batch.steps[j]!;
      if (call.kind === 'external') {
        const contentText = typeof step.record.content === 'string' ? step.record.content : '';
        const errText = typeof step.record.error === 'string' ? step.record.error : '';
        const combinedText = `${contentText}\n${errText}`;
        let outcome: ExternalRunOutcome;
        if (step.record.status === 'ERROR') {
          outcome = 'dispatch_error';
        } else if (/\bqueued\b/i.test(combinedText)) {
          outcome = 'queued';
        } else if (step.record.status === 'DONE') {
          outcome = 'accepted_no_result';
        } else {
          outcome = 'no_result';
        }
        const recordCreatedTs = parseTimestamp(step.record.created_at);
        const completedAt = Number.isFinite(recordCreatedTs) ? recordCreatedTs : null;
        externalCandidates.push(
          buildExternalCandidate({
            agent: 'Antigravity',
            toolName: call.toolName,
            sessionId: call.sessionId,
            cwd: call.cwd,
            hasExplicitCwdOverride: call.hasExplicitCwdOverride,
            hasKnownParentBranch: false,
            startedAt: call.startedAt,
            callRef: call.callRef,
            dedupeKey: call.dedupeKey,
            slot,
            outcome,
            completedAt,
            resultRef: step.ref,
          })
        );
        continue;
      }

      if (!call.valid) {
        skippedCalls++;
        continue;
      }
      if (batch.totalCalls >= 2 && !looksLikeCommandResponse(step.record)) {
        skippedCalls++;
        continue;
      }

      const parsedOut = parseAntigravityOutput(step.record.content, step.record.error);
      const outputTruncated = hasTruncatedOutputFields(step.record);
      const recordCreatedTs = parseTimestamp(step.record.created_at);
      const startedAt =
        parsedOut.createdAt !== undefined && parsedOut.createdAt !== null
          ? parsedOut.createdAt
          : call.startedAt;
      const completedAt =
        parsedOut.completedAt !== undefined && parsedOut.completedAt !== null
          ? parsedOut.completedAt
          : Number.isFinite(recordCreatedTs)
            ? recordCreatedTs
            : null;

      const baseEvent = {
        agent: 'Antigravity' as const,
        sessionId: `Antigravity/${call.sessionId}`,
        rawSessionId: call.rawSessionId,
        sessionIdSource: call.sessionIdSource,
        fileHash,
        callId: call.callId,
        cwd: call.cwd,
        cmd: call.cmd,
        startedAt,
        t: startedAt,
        model: call.model,
        fileSlot: slot,
        fileName,
        callRef: call.callRef,
        callOrder: call.callOrder,
      };

      const taskMatch =
        step.record.status === 'RUNNING' && typeof step.record.content === 'string'
          ? step.record.content.match(TASK_ID_RE)
          : null;

      if (taskMatch && taskMatch[1]) {
        const taskId = taskMatch[1];
        bgTasks.set(`${call.sessionId}\0${taskId}`, {
          sessionId: call.sessionId,
          taskId,
          baseEvent,
          initialOutput: parsedOut.output,
          initialResultRef: step.ref,
          outputTruncated,
        });
      } else {
        const resolved = resolveResultStatus(step.record.status, parsedOut.exitCode);
        if (outputTruncated) {
          truncatedOutputs++;
        }
        const isRunning = resolved.statusReason === 'background_running';
        events.push({
          ...baseEvent,
          completedAt: isRunning ? null : completedAt,
          status: resolved.status,
          statusReason: resolved.statusReason,
          ok: resolved.ok,
          output: parsedOut.output,
          outputTruncated,
          resultRef: step.ref,
          resultOrder: isRunning ? null : step.lineNumber,
        });
      }
    }
  };

  return {
    feed(record: Record<string, unknown>, lineNumber: number): void {
      const hasAntigravityHeader =
        typeof record.step_index === 'number' &&
        Number.isInteger(record.step_index) &&
        record.created_at !== undefined &&
        record.created_at !== null &&
        record.created_at !== '';

      if (!hasAntigravityHeader) {
        return;
      }

      detected = true;
      recognizedRecords++;
      const stepIndex = record.step_index as number;
      const ref = `Строка ${lineNumber}`;
      const explicitSid =
        typeof record.conversation_id === 'string' && record.conversation_id.trim()
          ? record.conversation_id.trim()
          : null;
      const recordSessionId = explicitSid ?? fileHash;

      if (
        record.type === 'PLANNER_RESPONSE' &&
        typeof record.model === 'string' &&
        record.model.trim()
      ) {
        modelBySession.set(recordSessionId, record.model.trim());
      }

      let targetBatch: PendingTurnBatch | undefined;
      if (explicitSid !== null) {
        targetBatch = pendingBatches.get(explicitSid);
      } else if (pendingBatches.size === 1) {
        targetBatch = pendingBatches.values().next().value;
      }

      if (targetBatch) {
        const expectedStepIndex =
          targetBatch.plannerStepIndex + 1 + targetBatch.steps.length;
        if (
          stepIndex === expectedStepIndex &&
          (record.type === 'GENERIC' || record.type === 'RUN_COMMAND')
        ) {
          targetBatch.steps.push({ record, ref, lineNumber });
          if (targetBatch.steps.length === targetBatch.totalCalls) {
            pendingBatches.delete(targetBatch.sessionId);
            commitBatch(targetBatch);
          }
          return;
        }
        pendingBatches.delete(targetBatch.sessionId);
        dropBatch(targetBatch);
      }

      if (
        record.type === 'SYSTEM_MESSAGE' &&
        typeof record.content === 'string' &&
        bgTasks.size > 0
      ) {
        const sysTruncated = hasTruncatedOutputFields(record);
        const fallbackTs = parseTimestamp(record.created_at);
        const fallbackCompletedAt = Number.isFinite(fallbackTs) ? fallbackTs : null;

        const matchingKeys: string[] = [];
        const uniqueSessions = new Set<string>();
        for (const [bgKey, bgEntry] of bgTasks) {
          if (explicitSid !== null && bgEntry.sessionId !== explicitSid) {
            continue;
          }
          const marker = `Task id "${bgEntry.taskId}" finished with result:`;
          if (record.content.includes(marker)) {
            matchingKeys.push(bgKey);
            uniqueSessions.add(bgEntry.sessionId);
          }
        }

        // Only resolve untagged SYSTEM_MESSAGE when it matches a single unambiguous session
        if (explicitSid !== null || uniqueSessions.size === 1) {
          for (const bgKey of matchingKeys) {
            const bgEntry = bgTasks.get(bgKey);
            if (!bgEntry) continue;
            const marker = `Task id "${bgEntry.taskId}" finished with result:`;
            const markerIdx = record.content.indexOf(marker);
            if (markerIdx === -1) continue;

            const resultSlice = record.content.slice(markerIdx + marker.length);
            const parsedOut = parseAntigravityOutput(resultSlice, record.error);
            const outputTruncated = bgEntry.outputTruncated || sysTruncated;
            if (outputTruncated) {
              truncatedOutputs++;
            }

            let status: RunStatus;
            let ok: boolean | null;
            let statusReason: StatusReason;

            if (record.status === 'CANCELED') {
              status = 'canceled';
              ok = null;
              statusReason = 'canceled';
            } else if (parsedOut.exitCode !== null) {
              if (parsedOut.exitCode === 0) {
                status = 'ok';
                ok = true;
                statusReason = 'exit_zero';
              } else {
                status = 'error';
                ok = false;
                statusReason = 'exit_nonzero';
              }
            } else if (record.status === 'ERROR') {
              status = 'error';
              ok = false;
              statusReason = 'tool_error';
            } else {
              status = 'unknown';
              ok = null;
              statusReason = 'missing_status';
            }

            const startedAt =
              parsedOut.createdAt !== undefined && parsedOut.createdAt !== null
                ? parsedOut.createdAt
                : bgEntry.baseEvent.startedAt;
            const completedAt =
              parsedOut.completedAt !== undefined && parsedOut.completedAt !== null
                ? parsedOut.completedAt
                : fallbackCompletedAt;

            events.push({
              ...bgEntry.baseEvent,
              startedAt,
              t: startedAt,
              completedAt,
              status,
              statusReason,
              ok,
              output: parsedOut.output,
              outputTruncated,
              resultRef: ref,
              resultOrder: lineNumber,
            });
            bgTasks.delete(bgKey);
          }
        }
      }

      const calls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
      if (calls.length === 0) {
        return;
      }

      const sessionModel = modelBySession.get(recordSessionId) ?? null;
      const parsedCalls: AntigravityBatchCall[] = [];
      let runCommandCount = 0;
      let externalCount = 0;

      for (let j = 0; j < calls.length; j++) {
        const call = calls[j];
        if (!isRecord(call) || typeof call.name !== 'string') {
          parsedCalls.push({ kind: 'other' });
          continue;
        }

        const callId =
          calls.length === 1
            ? `step${stepIndex}@L${lineNumber}`
            : `step${stepIndex}@L${lineNumber}#${j}`;

        if (OBSERVED_EXTERNAL_RUN_TOOLS.has(call.name)) {
          const args = parseJsonObject(call.args ?? call.arguments) ?? {};
          const commandJson = extractExternalCommandJson(args);
          const startedAt = parseTimestamp(record.created_at);
          if (!commandJson || !Number.isFinite(startedAt)) {
            parsedCalls.push({ kind: 'other' });
            continue;
          }
          const parentCwd = '';
          const inputCwd =
            typeof args.cwd === 'string' && args.cwd.trim()
              ? args.cwd.trim()
              : typeof args.Cwd === 'string' && args.Cwd.trim()
                ? args.Cwd.trim()
                : '';
          const dedupeKey = computeExternalDedupeKey({
            agent: 'Antigravity',
            sessionId: recordSessionId,
            cwd: parentCwd,
            callId,
            startedAt,
            toolName: call.name,
            commandJson,
            inputCwd,
          });
          if (seenExternalKeys.has(dedupeKey)) {
            parsedCalls.push({ kind: 'other' });
            continue;
          }
          seenExternalKeys.add(dedupeKey);
          externalCount++;
          parsedCalls.push({
            kind: 'external',
            callId,
            toolName: call.name,
            sessionId: recordSessionId,
            cwd: parentCwd,
            hasExplicitCwdOverride: inputCwd.length > 0,
            startedAt,
            callRef: ref,
            dedupeKey,
          });
          continue;
        }

        if (call.name !== 'run_command') {
          parsedCalls.push({ kind: 'other' });
          continue;
        }

        runCommandCount++;
        const args = parseJsonObject(call.args ?? call.arguments) ?? {};
        const rawCmd =
          typeof args.CommandLine === 'string'
            ? args.CommandLine
            : typeof args.command === 'string'
              ? args.command
              : '';
        const cmd = rawCmd.trim();
        const startedAt = parseTimestamp(record.created_at);
        const rawCwd =
          typeof args.Cwd === 'string'
            ? args.Cwd
            : typeof args.cwd === 'string'
              ? args.cwd
              : '';
        const sessionIdSource: SessionIdSource = explicitSid ? 'explicit' : 'file_hash';

        parsedCalls.push({
          kind: 'run_command',
          valid: Boolean(cmd) && Number.isFinite(startedAt),
          sessionId: recordSessionId,
          rawSessionId: explicitSid,
          sessionIdSource,
          cwd: rawCwd.trim(),
          cmd,
          startedAt: Number.isFinite(startedAt) ? startedAt : 0,
          callRef: ref,
          callOrder: lineNumber,
          model: sessionModel,
          callId,
        });
      }

      if (runCommandCount > 0 || externalCount > 0) {
        const existingBatch = pendingBatches.get(recordSessionId);
        if (existingBatch) {
          dropBatch(existingBatch);
        }
        pendingBatches.set(recordSessionId, {
          sessionId: recordSessionId,
          plannerStepIndex: stepIndex,
          totalCalls: calls.length,
          calls: parsedCalls,
          steps: [],
          runCommandCount,
          externalCount,
        });
      }
    },

    finish(): AdapterStreamResult {
      for (const batch of pendingBatches.values()) {
        dropBatch(batch);
      }
      pendingBatches.clear();

      for (const bgEntry of bgTasks.values()) {
        if (bgEntry.outputTruncated) {
          truncatedOutputs++;
        }
        events.push({
          ...bgEntry.baseEvent,
          completedAt: null,
          status: 'unknown',
          statusReason: 'background_running',
          ok: null,
          output: bgEntry.initialOutput,
          outputTruncated: bgEntry.outputTruncated,
          resultRef: bgEntry.initialResultRef,
          resultOrder: null,
        });
      }
      bgTasks.clear();

      return {
        detected,
        experimental: detected,
        events,
        skippedCalls,
        truncatedOutputs,
        externalCandidates,
        recognizedRecords,
      };
    },
  };
}

/** Standalone helper to parse a full Antigravity transcript JSONL string. */
export function parseAntigravity(
  raw: string,
  slot: number,
  fileName = ''
): AdapterStreamResult & { badLines: number } {
  const fileHash = fnv1aHash(raw);
  const parser = createAntigravityParser(slot, fileName, fileHash);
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

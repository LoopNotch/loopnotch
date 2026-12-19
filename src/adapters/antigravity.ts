/* SPDX-License-Identifier: MPL-2.0 */
import {
  fnv1aHash,
  isRecord,
  parseAntigravityOutput,
  parseJsonObject,
  parseTimestamp,
} from '../core/normalize';
import type { RunEvent, RunStatus, SessionIdSource, StatusReason } from '../core/types';
import type { AdapterStreamResult, JsonlAdapterParser } from './codex';

const TASK_ID_RE = /task id:\s*([^\s\n]+)/i;

interface PendingAntigravityCall {
  isRunCommand: true;
  valid: boolean;
  sessionId: string;
  rawSessionId: string | null;
  sessionIdSource: SessionIdSource;
  cwd: string;
  cmd: string;
  startedAt: number;
  callRef: string;
  model: string | null;
  callId: string;
}

interface NonRunCommandCall {
  isRunCommand: false;
}

interface BufferedStep {
  record: Record<string, unknown>;
  ref: string;
}

interface PendingTurnBatch {
  plannerStepIndex: number;
  totalCalls: number;
  calls: Array<PendingAntigravityCall | NonRunCommandCall>;
  steps: BufferedStep[];
  runCommandCount: number;
}

interface PendingBackgroundTask {
  baseEvent: Omit<
    RunEvent,
    'completedAt' | 'status' | 'statusReason' | 'ok' | 'output' | 'outputTruncated' | 'resultRef'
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

  let detected = false;
  let latestModel: string | null = null;
  let pendingBatch: PendingTurnBatch | null = null;
  let skippedCalls = 0;
  let truncatedOutputs = 0;
  let recognizedRecords = 0;

  const commitBatch = (batch: PendingTurnBatch): void => {
    for (let j = 0; j < batch.totalCalls; j++) {
      const call = batch.calls[j]!;
      if (!call.isRunCommand) {
        continue;
      }
      if (!call.valid) {
        skippedCalls++;
        continue;
      }
      const step = batch.steps[j]!;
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
      };

      const taskMatch =
        step.record.status === 'RUNNING' && typeof step.record.content === 'string'
          ? step.record.content.match(TASK_ID_RE)
          : null;

      if (taskMatch && taskMatch[1]) {
        bgTasks.set(taskMatch[1], {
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
        events.push({
          ...baseEvent,
          completedAt:
            resolved.statusReason === 'background_running' ? null : completedAt,
          status: resolved.status,
          statusReason: resolved.statusReason,
          ok: resolved.ok,
          output: parsedOut.output,
          outputTruncated,
          resultRef: step.ref,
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

      if (
        record.type === 'PLANNER_RESPONSE' &&
        typeof record.model === 'string' &&
        record.model.trim()
      ) {
        latestModel = record.model.trim();
      }

      if (pendingBatch) {
        const expectedStepIndex =
          pendingBatch.plannerStepIndex + 1 + pendingBatch.steps.length;
        if (
          stepIndex === expectedStepIndex &&
          (record.type === 'GENERIC' || record.type === 'RUN_COMMAND')
        ) {
          pendingBatch.steps.push({ record, ref });
          if (pendingBatch.steps.length === pendingBatch.totalCalls) {
            const completed = pendingBatch;
            pendingBatch = null;
            commitBatch(completed);
          }
          return;
        }
        skippedCalls += pendingBatch.runCommandCount;
        pendingBatch = null;
      }

      if (
        record.type === 'SYSTEM_MESSAGE' &&
        typeof record.content === 'string' &&
        bgTasks.size > 0
      ) {
        const sysTruncated = hasTruncatedOutputFields(record);
        const fallbackTs = parseTimestamp(record.created_at);
        const fallbackCompletedAt = Number.isFinite(fallbackTs) ? fallbackTs : null;

        for (const [taskId, bgEntry] of bgTasks) {
          const marker = `Task id "${taskId}" finished with result:`;
          const markerIdx = record.content.indexOf(marker);
          if (markerIdx === -1) {
            continue;
          }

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
          });
          bgTasks.delete(taskId);
        }
      }

      const calls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
      if (calls.length === 0) {
        return;
      }

      const parsedCalls: Array<PendingAntigravityCall | NonRunCommandCall> = [];
      let runCommandCount = 0;

      for (let j = 0; j < calls.length; j++) {
        const call = calls[j];
        if (!isRecord(call) || call.name !== 'run_command') {
          parsedCalls.push({ isRunCommand: false });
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
        const explicitSid =
          typeof record.conversation_id === 'string' && record.conversation_id.trim()
            ? record.conversation_id.trim()
            : null;
        const sid = explicitSid ?? fileHash;
        const sessionIdSource: SessionIdSource = explicitSid ? 'explicit' : 'file_hash';
        const callId =
          calls.length === 1
            ? `step${stepIndex}@L${lineNumber}`
            : `step${stepIndex}@L${lineNumber}#${j}`;

        parsedCalls.push({
          isRunCommand: true,
          valid: Boolean(cmd) && Number.isFinite(startedAt),
          sessionId: sid,
          rawSessionId: explicitSid,
          sessionIdSource,
          cwd: rawCwd.trim(),
          cmd,
          startedAt: Number.isFinite(startedAt) ? startedAt : 0,
          callRef: ref,
          model: latestModel,
          callId,
        });
      }

      if (runCommandCount > 0) {
        pendingBatch = {
          plannerStepIndex: stepIndex,
          totalCalls: calls.length,
          calls: parsedCalls,
          steps: [],
          runCommandCount,
        };
      }
    },

    finish(): AdapterStreamResult {
      if (pendingBatch) {
        skippedCalls += pendingBatch.runCommandCount;
        pendingBatch = null;
      }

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
        });
      }
      bgTasks.clear();

      return {
        detected,
        experimental: detected,
        events,
        skippedCalls,
        truncatedOutputs,
        externalCandidates: [],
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

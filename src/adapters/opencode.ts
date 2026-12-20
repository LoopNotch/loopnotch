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
} from './codex';

export interface OpenCodeRoot extends Record<string, unknown> {
  info: Record<string, unknown>;
  messages: unknown[];
}

interface ExtractedGit {
  branch: string | null;
  commit: string | null;
}

const OPENCODE_SYNTHETIC_NO_OUTPUT = new Set([
  '(no output)',
  '(no output, exit code 0)',
]);
const OPENCODE_SYNTHETIC_EXIT_BLOCK_RE =
  /^Exit code:\s*(?:\d+(?:\s+\([A-Z0-9_]+\))?|unknown)$/;

function extractGit(gitObj: unknown): ExtractedGit {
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
}

function extractDirectory(container: Record<string, unknown>): string {
  if (typeof container.directory === 'string' && container.directory.trim()) {
    return container.directory.trim();
  }
  if (
    isRecord(container.location) &&
    typeof container.location.directory === 'string' &&
    container.location.directory.trim()
  ) {
    return container.location.directory.trim();
  }
  return '';
}

function extractV2Model(msg: Record<string, unknown>): string | null {
  if (typeof msg.modelID === 'string' && msg.modelID.trim()) {
    return msg.modelID.trim();
  }
  if (typeof msg.model === 'string' && msg.model.trim()) {
    return msg.model.trim();
  }
  if (isRecord(msg.model)) {
    const id =
      typeof msg.model.id === 'string' && msg.model.id.trim()
        ? msg.model.id.trim()
        : typeof msg.model.modelID === 'string' && msg.model.modelID.trim()
          ? msg.model.modelID.trim()
          : '';
    if (id) return id;
  }
  return null;
}

function extractErrorInfo(errVal: unknown): { message: string; isCanceled: boolean } {
  if (typeof errVal === 'string') {
    return {
      message: errVal,
      isCanceled: /command interrupted by the user|aborted|cancell?ed/i.test(errVal),
    };
  }
  if (isRecord(errVal)) {
    const msg = typeof errVal.message === 'string' ? errVal.message : '';
    const errType = typeof errVal.type === 'string' ? errVal.type : '';
    return {
      message: msg,
      isCanceled:
        /abort|cancel/i.test(errType) ||
        /command interrupted by the user|aborted|cancell?ed/i.test(msg),
    };
  }
  return { message: '', isCanceled: false };
}

function extractV2StateContent(
  content: unknown,
  hasStructuredExit: boolean
): string {
  if (!Array.isArray(content)) return '';
  const blocks: string[] = [];
  for (const item of content) {
    if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') {
      const trimmed = item.text.trim();
      if (OPENCODE_SYNTHETIC_NO_OUTPUT.has(trimmed)) {
        continue;
      }
      blocks.push(item.text);
    }
  }
  if (
    hasStructuredExit &&
    blocks.length > 0 &&
    OPENCODE_SYNTHETIC_EXIT_BLOCK_RE.test(blocks[blocks.length - 1]!.trim())
  ) {
    blocks.pop();
  }
  return blocks.join('\n');
}

function resolveToolStateOutcome(
  state: Record<string, unknown>,
  exit: unknown,
  metadata: Record<string, unknown> | null
): { status: RunStatus; statusReason: StatusReason; ok: boolean | null; errorText: string } {
  if (
    state.status === 'canceled' ||
    state.status === 'cancelled' ||
    state.status === 'aborted'
  ) {
    return { status: 'canceled', statusReason: 'canceled', ok: null, errorText: '' };
  }

  if (state.status === 'error') {
    const errInfo = extractErrorInfo(state.error);
    if (errInfo.isCanceled) {
      return {
        status: 'canceled',
        statusReason: 'canceled',
        ok: null,
        errorText: errInfo.message,
      };
    }
    return {
      status: 'error',
      statusReason: 'tool_error',
      ok: false,
      errorText: errInfo.message,
    };
  }

  if (
    state.status === 'running' ||
    state.status === 'pending' ||
    (state.status === 'completed' &&
      (metadata?.status === 'running' ||
        (typeof metadata?.shellID === 'string' && typeof exit !== 'number')))
  ) {
    return {
      status: 'unknown',
      statusReason: 'background_running',
      ok: null,
      errorText: '',
    };
  }

  if (
    state.status === 'completed' &&
    typeof exit === 'number' &&
    Number.isInteger(exit)
  ) {
    return exit === 0
      ? { status: 'ok', statusReason: 'exit_zero', ok: true, errorText: '' }
      : { status: 'error', statusReason: 'exit_nonzero', ok: false, errorText: '' };
  }

  if (state.status === 'completed' && metadata?.killed === true) {
    return { status: 'canceled', statusReason: 'canceled', ok: null, errorText: '' };
  }
  if (state.status === 'completed' && metadata?.timeout === true) {
    return { status: 'error', statusReason: 'tool_error', ok: false, errorText: '' };
  }

  return { status: 'unknown', statusReason: 'missing_status', ok: null, errorText: '' };
}

/** Checks whether a parsed JSON value matches OpenCode export structure. */
export function isOpenCodeRoot(val: unknown): val is OpenCodeRoot {
  return isRecord(val) && isRecord(val.info) && Array.isArray(val.messages);
}

/** Parses an already-parsed OpenCode JSON export object (V1 or V2) into RunEvents. */
export function parseOpenCodeRoot(
  root: OpenCodeRoot,
  slot: number,
  fileName: string,
  fileHash: string
): AdapterStreamResult {
  const events: RunEvent[] = [];
  const externalCandidates: ExternalRunCandidate[] = [];
  const seenExternalKeys = new Set<string>();
  const gitByDir = new Map<string, ExtractedGit>();
  let skippedCalls = 0;
  let truncatedOutputs = 0;
  let recognizedRecords = 0;

  const info = root.info;
  const explicitSid =
    typeof info.id === 'string' && info.id.trim() ? info.id.trim() : null;
  const rawSid = explicitSid ?? fileHash;
  const sessionId = `OpenCode/${rawSid}`;
  const sessionIdSource: SessionIdSource = explicitSid ? 'explicit' : 'file_hash';
  const rootDir = extractDirectory(info);
  let currentDir = rootDir;
  const rootGit = extractGit(info.git);
  if (rootGit.branch !== null || rootGit.commit !== null) {
    gitByDir.set(rootDir, rootGit);
  }

  const pushEvent = (params: {
    callId: string;
    cwd: string;
    cmd: string;
    startedAt: number;
    completedAt: number | null;
    status: RunStatus;
    statusReason: StatusReason;
    ok: boolean | null;
    rawOutput: string;
    outputTruncated: boolean;
    model: string | null;
    ref: string;
    msgOrder: number;
    git: ExtractedGit;
  }) => {
    const output = normalizeErrorOutput(params.rawOutput);
    if (params.outputTruncated) {
      truncatedOutputs++;
    }
    const isRunning = params.statusReason === 'background_running';
    const ev: RunEvent = {
      agent: 'OpenCode',
      sessionId,
      rawSessionId: explicitSid,
      sessionIdSource,
      fileHash,
      callId: params.callId,
      cwd: params.cwd,
      cmd: params.cmd,
      startedAt: params.startedAt,
      completedAt: isRunning ? null : params.completedAt,
      t: params.startedAt,
      status: params.status,
      statusReason: params.statusReason,
      ok: params.ok,
      output,
      outputTruncated: params.outputTruncated,
      model: params.model,
      fileSlot: slot,
      fileName,
      callRef: params.ref,
      resultRef: isRunning ? null : params.ref,
      callOrder: params.msgOrder,
      resultOrder: isRunning ? null : params.msgOrder,
    };
    const dirGit = gitByDir.get(params.cwd) ?? { branch: null, commit: null };
    const gitBranch = params.git.branch ?? dirGit.branch;
    const gitCommit =
      params.git.commit ??
      (params.git.branch && dirGit.branch && params.git.branch !== dirGit.branch
        ? null
        : dirGit.commit);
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
  };

  const processToolPart = (
    part: unknown,
    msgIndex: number,
    partIndex: number,
    model: string | null,
    msgCreated: unknown,
    msgGit: ExtractedGit
  ) => {
    if (!isRecord(part) || part.type !== 'tool') return;
    const toolName =
      typeof part.name === 'string'
        ? part.name
        : typeof part.tool === 'string'
          ? part.tool
          : '';

    const state = isRecord(part.state) ? part.state : {};
    const input = isRecord(state.input) ? state.input : {};
    const partTime = isRecord(part.time)
      ? part.time
      : isRecord(state.time)
        ? state.time
        : null;
    const startedAt = parseTimestamp(
      partTime?.ran ?? partTime?.start ?? partTime?.created ?? msgCreated
    );
    const completedTs = parseTimestamp(partTime?.completed ?? partTime?.end);
    const completedAt = Number.isFinite(completedTs) ? completedTs : null;
    const metadata = isRecord(state.metadata) ? state.metadata : null;
    const structured = isRecord(state.structured) ? state.structured : null;
    const outputObj = isRecord(state.output) ? state.output : null;
    const exit =
      metadata?.exit ??
      metadata?.exitCode ??
      structured?.exit ??
      structured?.exitCode ??
      outputObj?.exitCode;
    const hasStructuredExit = typeof exit === 'number' && Number.isInteger(exit);
    const contentText = extractV2StateContent(state.content, hasStructuredExit);
    const callId =
      typeof part.callID === 'string' && part.callID.trim()
        ? part.callID.trim()
        : typeof part.id === 'string' && part.id.trim()
          ? part.id.trim()
          : `msg${msgIndex + 1}-part${partIndex + 1}`;
    const ref = `Сообщение ${msgIndex + 1} · часть ${partIndex + 1}`;

    if (OBSERVED_EXTERNAL_RUN_TOOLS.has(toolName)) {
      const commandJson = extractExternalCommandJson(input);
      if (!commandJson || !Number.isFinite(startedAt)) {
        return;
      }
      const parentCwd = currentDir;
      const inputCwd =
        typeof input.cwd === 'string' && input.cwd.trim()
          ? input.cwd.trim()
          : typeof input.workdir === 'string' && input.workdir.trim()
            ? input.workdir.trim()
            : '';
      const hasExplicitCwdOverride = inputCwd.length > 0;
      const dirGit = gitByDir.get(parentCwd);
      const hasKnownParentBranch =
        (msgGit.branch ?? dirGit?.branch ?? null) !== null;
      const dedupeKey = computeExternalDedupeKey({
        agent: 'OpenCode',
        sessionId: rawSid,
        cwd: parentCwd,
        callId,
        startedAt,
        toolName,
        commandJson,
        inputCwd,
      });
      if (seenExternalKeys.has(dedupeKey)) {
        return;
      }
      seenExternalKeys.add(dedupeKey);

      const errInfo = extractErrorInfo(state.error);
      const rawText = normalizeErrorOutput(
        contentText.length > 0
          ? contentText
          : errInfo.message.length > 0
            ? errInfo.message
            : outputObj && typeof outputObj.output === 'string'
              ? outputObj.output
              : typeof state.output === 'string'
                ? state.output
                : ''
      );
      let outcome: ExternalRunOutcome;
      if (state.status === 'error') {
        outcome = 'dispatch_error';
      } else if (/\bqueued\b/i.test(rawText)) {
        outcome = 'queued';
      } else if (state.status === 'completed') {
        outcome = 'accepted_no_result';
      } else {
        outcome = 'unpaired_request';
      }
      externalCandidates.push(
        buildExternalCandidate({
          agent: 'OpenCode',
          toolName,
          sessionId: rawSid,
          cwd: parentCwd,
          hasExplicitCwdOverride,
          hasKnownParentBranch,
          startedAt,
          callRef: ref,
          dedupeKey,
          slot,
          outcome,
          completedAt: outcome === 'unpaired_request' ? null : completedAt,
          resultRef: outcome === 'unpaired_request' ? null : ref,
        })
      );
      return;
    }

    if (toolName !== 'bash' && toolName !== 'shell') return;

    if (state.status === 'streaming') {
      skippedCalls++;
      return;
    }

    const cmd = typeof input.command === 'string' ? input.command.trim() : '';

    if (!cmd || !Number.isFinite(startedAt)) {
      skippedCalls++;
      return;
    }

    const cwd =
      typeof input.workdir === 'string' && input.workdir.trim()
        ? input.workdir.trim()
        : currentDir;

    const outcome = resolveToolStateOutcome(state, exit, metadata);

    const rawOutput =
      contentText.length > 0
        ? contentText
        : outcome.errorText.length > 0
          ? outcome.errorText
          : outputObj && typeof outputObj.output === 'string'
            ? outputObj.output
            : typeof state.output === 'string'
              ? state.output
              : '';

    pushEvent({
      callId,
      cwd,
      cmd,
      startedAt,
      completedAt,
      status: outcome.status,
      statusReason: outcome.statusReason,
      ok: outcome.ok,
      rawOutput,
      outputTruncated: Boolean(metadata?.truncated),
      model,
      ref,
      msgOrder: msgIndex + 1,
      git: msgGit,
    });
  };

  for (let j = 0; j < root.messages.length; j++) {
    const msg = root.messages[j];
    if (!isRecord(msg)) continue;
    recognizedRecords++;

    // V2 location switch updates active working directory for subsequent messages
    if (msg.type === 'location-switched') {
      const switchedDir = extractDirectory(msg);
      if (switchedDir) {
        currentDir = switchedDir;
        const switchedGit = extractGit(msg.git);
        if (switchedGit.branch !== null || switchedGit.commit !== null) {
          gitByDir.set(switchedDir, switchedGit);
        }
      }
      continue;
    }

    // V2 top-level user shell execution (`Session.Message.Shell`)
    if (msg.type === 'shell') {
      const cmd = typeof msg.command === 'string' ? msg.command.trim() : '';
      const msgTime = isRecord(msg.time) ? msg.time : null;
      const startedAt = parseTimestamp(msgTime?.created);
      if (!cmd || !Number.isFinite(startedAt)) {
        skippedCalls++;
        continue;
      }
      const completedTs = parseTimestamp(msgTime?.completed);
      const completedAt = Number.isFinite(completedTs) ? completedTs : null;
      const exit = msg.exit;
      let status: RunStatus;
      let statusReason: StatusReason;
      let ok: boolean | null;
      if (msg.status === 'killed') {
        status = 'canceled';
        statusReason = 'canceled';
        ok = null;
      } else if (msg.status === 'running') {
        status = 'unknown';
        statusReason = 'background_running';
        ok = null;
      } else if (msg.status === 'timeout') {
        status = 'error';
        statusReason = 'tool_error';
        ok = false;
      } else if (
        msg.status === 'exited' &&
        typeof exit === 'number' &&
        Number.isInteger(exit)
      ) {
        status = exit === 0 ? 'ok' : 'error';
        statusReason = exit === 0 ? 'exit_zero' : 'exit_nonzero';
        ok = exit === 0;
      } else {
        status = 'unknown';
        statusReason = 'missing_status';
        ok = null;
      }
      const outputObj = isRecord(msg.output) ? msg.output : null;
      const rawOutput =
        outputObj && typeof outputObj.output === 'string' ? outputObj.output : '';
      const callId =
        typeof msg.shellID === 'string' && msg.shellID.trim()
          ? msg.shellID.trim()
          : typeof msg.id === 'string' && msg.id.trim()
            ? msg.id.trim()
            : `msg${j + 1}`;

      pushEvent({
        callId,
        cwd: currentDir,
        cmd,
        startedAt,
        completedAt,
        status,
        statusReason,
        ok,
        rawOutput,
        outputTruncated: Boolean(outputObj?.truncated),
        model: null,
        ref: `Сообщение ${j + 1}`,
        msgOrder: j + 1,
        git: extractGit(msg.git),
      });
      continue;
    }

    // V1 message layout (`msg.info` + `msg.parts[]`)
    if (Array.isArray(msg.parts)) {
      const msgInfo = isRecord(msg.info) ? msg.info : null;
      const model =
        msgInfo && typeof msgInfo.modelID === 'string' && msgInfo.modelID.trim()
          ? msgInfo.modelID.trim()
          : null;
      const msgCreated =
        msgInfo && isRecord(msgInfo.time) ? msgInfo.time.created : undefined;
      const msgGit = msgInfo ? extractGit(msgInfo.git) : { branch: null, commit: null };

      for (let k = 0; k < msg.parts.length; k++) {
        processToolPart(msg.parts[k], j, k, model, msgCreated, msgGit);
      }
    }

    // V2 assistant message layout (`msg.type === 'assistant'` + `msg.content[]`)
    if (msg.type === 'assistant' && Array.isArray(msg.content)) {
      const model = extractV2Model(msg);
      const msgCreated = isRecord(msg.time) ? msg.time.created : undefined;
      const msgGit = extractGit(msg.git);

      for (let k = 0; k < msg.content.length; k++) {
        processToolPart(msg.content[k], j, k, model, msgCreated, msgGit);
      }
    }
  }

  return {
    detected: true,
    experimental: false,
    events,
    skippedCalls,
    truncatedOutputs,
    externalCandidates,
    recognizedRecords,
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

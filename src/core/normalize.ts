/* SPDX-License-Identifier: MPL-2.0 */
import type { StatusReason } from './types';

const MAX_TIMESTAMP_MS = 8.64e15;
const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;

const CODEX_EXIT_RE =
  /^(?:Process exited with code|Exit code:|Command exited with code)\s*(-?\d+)\.?\s*$/im;
const CODEX_WRAPPER_RE = /^(?:[\s\S]{0,512}?\n)?Output:\s*/i;
const ANTIGRAVITY_EXIT_RE = /^Command exited with code (-?\d+)\.?\s*$/m;
const ANTIGRAVITY_CREATED_AT_RE = /^Created At:\s*(.+)$/m;
const ANTIGRAVITY_COMPLETED_AT_RE = /^Completed At:\s*(.+)$/m;
const ANTIGRAVITY_OUTPUT_MARKER = 'Command output:';
const CODEX_TEXT_ITEM_TYPES = new Set(['text', 'input_text', 'output_text']);

/** Type guard for plain non-null, non-array objects. */
export function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/** Parses a JSON string or returns an existing plain object; returns null otherwise. */
export function parseJsonObject(val: unknown): Record<string, unknown> | null {
  if (isRecord(val)) {
    return val;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Deterministic 32-bit FNV-1a file fingerprint returned as 8-char lowercase hex. */
export function fnv1aHash(text: string): string {
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    hash ^= code & 0xff;
    hash = Math.imul(hash, FNV1A_PRIME);
    if (code > 0xff) {
      hash ^= code >>> 8;
      hash = Math.imul(hash, FNV1A_PRIME);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Parses epoch milliseconds or ISO date strings; returns NaN if invalid or out of ECMAScript range. */
export function parseTimestamp(val: unknown): number {
  let ts: number;
  if (typeof val === 'number') {
    ts = val;
  } else if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) {
      return NaN;
    }
    ts = Date.parse(trimmed);
  } else {
    return NaN;
  }

  if (!Number.isFinite(ts) || Math.abs(ts) > MAX_TIMESTAMP_MS) {
    return NaN;
  }
  return ts;
}

/** Normalizes CRLF to LF and trims outer whitespace only. */
export function normalizeErrorOutput(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

export interface ParsedCodexOutput {
  ok: boolean | null;
  status: 'ok' | 'error' | 'unknown';
  statusReason: StatusReason;
  output: string;
}

function unwrapCodexOutputArray(items: unknown[]): string {
  const parts: string[] = [];
  for (const item of items) {
    if (
      isRecord(item) &&
      typeof item.text === 'string' &&
      (item.type === undefined ||
        (typeof item.type === 'string' && CODEX_TEXT_ITEM_TYPES.has(item.type)))
    ) {
      parts.push(item.text);
    }
  }
  return parts.join('\n');
}

/** Extracts status, exit code, and clean command output from Codex function_call_output. */
export function parseCodexOutput(rawOutput: unknown): ParsedCodexOutput {
  let unwrapped: unknown = rawOutput;
  if (Array.isArray(rawOutput)) {
    unwrapped = unwrapCodexOutputArray(rawOutput);
  } else if (typeof rawOutput === 'string') {
    const trimmed = rawOutput.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsedArr: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsedArr)) {
          unwrapped = unwrapCodexOutputArray(parsedArr);
        }
      } catch {
        // Keep original string if not valid JSON array
      }
    }
  }

  const parsed = parseJsonObject(unwrapped);
  let body: string;

  if (parsed && 'output' in parsed && typeof parsed.output === 'string') {
    body = parsed.output;
  } else if (typeof unwrapped === 'string') {
    body = unwrapped;
  } else {
    body = '';
  }

  const normalizedBody = body.replace(/\r\n/g, '\n');
  const metaCode =
    parsed && isRecord(parsed.metadata)
      ? parsed.metadata.exit_code
      : undefined;
  const directCode = parsed?.exit_code;
  const rawMetaCode = metaCode ?? directCode;

  const header = normalizedBody.slice(0, 512).split(/^Output:/im)[0] ?? '';
  let exitCode: number | null = null;
  if (typeof rawMetaCode === 'number' && Number.isInteger(rawMetaCode)) {
    exitCode = rawMetaCode;
  } else {
    const match = header.match(CODEX_EXIT_RE);
    if (match) {
      const n = Number(match[1]);
      if (Number.isInteger(n)) {
        exitCode = n;
      }
    }
  }

  const output = normalizeErrorOutput(normalizedBody.replace(CODEX_WRAPPER_RE, ''));

  if (exitCode !== null) {
    return exitCode === 0
      ? { ok: true, status: 'ok', statusReason: 'exit_zero', output }
      : { ok: false, status: 'error', statusReason: 'exit_nonzero', output };
  }

  if (/^Process running with session ID\s+\d+/im.test(header)) {
    return {
      ok: null,
      status: 'unknown',
      statusReason: 'background_running',
      output,
    };
  }

  return {
    ok: null,
    status: 'unknown',
    statusReason: 'missing_status',
    output,
  };
}

export interface ParsedAntigravityOutput {
  exitCode: number | null;
  output: string;
  createdAt?: number | null;
  completedAt?: number | null;
}

/** Extracts exit code, output body, and optional timestamps from an Antigravity command step result. */
export function parseAntigravityOutput(
  content: unknown,
  errorField: unknown
): ParsedAntigravityOutput {
  const contentStr = typeof content === 'string' ? content.replace(/\r\n/g, '\n') : '';
  const errorStr = typeof errorField === 'string' ? errorField : '';

  const markerIndex = contentStr.indexOf(ANTIGRAVITY_OUTPUT_MARKER);
  const headerStr = markerIndex !== -1 ? contentStr.slice(0, markerIndex) : contentStr;

  const match = headerStr.match(ANTIGRAVITY_EXIT_RE);
  let exitCode: number | null = null;
  if (match) {
    const n = Number(match[1]);
    if (Number.isInteger(n)) {
      exitCode = n;
    }
  }

  let output = '';
  if (errorStr.trim().length > 0) {
    output = normalizeErrorOutput(errorStr);
  } else if (markerIndex !== -1) {
    output = normalizeErrorOutput(
      contentStr.slice(markerIndex + ANTIGRAVITY_OUTPUT_MARKER.length)
    );
  }

  const result: ParsedAntigravityOutput = { exitCode, output };
  const createdMatch = headerStr.match(ANTIGRAVITY_CREATED_AT_RE);
  if (createdMatch && createdMatch[1]) {
    const ts = parseTimestamp(createdMatch[1]);
    if (Number.isFinite(ts)) {
      result.createdAt = ts;
    }
  }
  const completedMatch = headerStr.match(ANTIGRAVITY_COMPLETED_AT_RE);
  if (completedMatch && completedMatch[1]) {
    const ts = parseTimestamp(completedMatch[1]);
    if (Number.isFinite(ts)) {
      result.completedAt = ts;
    }
  }

  return result;
}

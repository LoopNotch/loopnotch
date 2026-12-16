/* SPDX-License-Identifier: MPL-2.0 */
import type { AgentName } from '../core/types';
import type { CcusageSupportedAgent } from './types';

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const PATH_SEP_RE = /[/\\]/;
const MAX_CLAUDE_ID_LEN = 256;

const EXACT_UUID_RE =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const CODEX_ROLLOUT_PATH_RE =
  /^(?:(?:\d{4}\/\d{2}\/\d{2}|archived_sessions)\/)?rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\.jsonl(?:\.zst)?)?$/i;

/** Normalizes a ccusage report `agent` string to a supported linking provider, or null. */
export function normalizeCcusageAgent(raw: unknown): CcusageSupportedAgent | null {
  if (typeof raw !== 'string') return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'claude') return 'claude';
  if (norm === 'codex') return 'codex';
  return null;
}

/** Maps a LoopNotch log AgentName to a supported ccusage provider, or null. */
export function normalizeLogAgentForCcusage(
  agent: AgentName
): CcusageSupportedAgent | null {
  if (agent === 'Claude Code') return 'claude';
  if (agent === 'Codex') return 'codex';
  return null;
}

/** Maps a supported ccusage agent key back to LoopNotch's display AgentName. */
export function ccusageAgentToAgentName(
  agent: CcusageSupportedAgent
): 'Claude Code' | 'Codex' {
  return agent === 'claude' ? 'Claude Code' : 'Codex';
}

/** Validates an explicit Claude Code session identifier (exact match, no path separators or control chars). */
export function normalizeClaudeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_CLAUDE_ID_LEN) return null;
  if (CONTROL_CHAR_RE.test(trimmed) || PATH_SEP_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Strictly extracts and lowercases a full UUID for Codex sessions.
 * Accepts ONLY:
 * 1) an exact standalone full UUID, OR
 * 2) a strictly formatted Codex rollout path/filename ending with a full UUID.
 * Rejects truncated UUIDs, arbitrary prefixes, and unknown path formats.
 */
export function normalizeCodexSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;

  const unixPath = trimmed.replace(/\\/g, '/');
  if (EXACT_UUID_RE.test(unixPath)) {
    return unixPath.toLowerCase();
  }

  const rolloutMatch = CODEX_ROLLOUT_PATH_RE.exec(unixPath);
  if (rolloutMatch && rolloutMatch[1]) {
    return rolloutMatch[1].toLowerCase();
  }

  return null;
}

/** Normalizes a session identifier strictly according to its provider rules. */
export function normalizeSessionId(
  agent: CcusageSupportedAgent,
  raw: unknown
): string | null {
  return agent === 'claude'
    ? normalizeClaudeSessionId(raw)
    : normalizeCodexSessionId(raw);
}

/** Builds a collision-free normalized key scoped by provider and validated session ID. */
export function buildSessionMatchKey(
  agent: CcusageSupportedAgent,
  normalizedId: string
): string {
  return `${agent}:${normalizedId}`;
}

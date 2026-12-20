/* SPDX-License-Identifier: MPL-2.0 */
import type { CompoundCheckCandidate } from './types';
import { isVerificationCommand } from './verifyCmd';

const SIMPLE_PATH_SEGMENT_RE = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const SEGMENT_HAS_ALNUM_RE = /[A-Za-z0-9_]/;
const SAFE_RHS_TOKEN_RE = /^[A-Za-z0-9._/:=@+,-]+$/;

const DISALLOWED_SHELL_CHARS = new Set([
  "'",
  '"',
  '\\',
  '`',
  '$',
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  '|',
  ';',
  '>',
  '<',
  '#',
  '!',
  '*',
  '?',
  '~',
]);

/**
 * Narrow, linear-time detector for compound commands of the form `cd <simple-rel-dir> && <strict-check>`.
 * Returns only a coarse hint kind and never retains paths, commands, or arguments.
 */
export function detectCompoundCheckHint(cmd: string): CompoundCheckCandidate | null {
  if (typeof cmd !== 'string' || cmd.length === 0) {
    return null;
  }

  let ampIndex = -1;
  for (let i = 0; i < cmd.length; i++) {
    const code = cmd.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09) || code >= 0x7f) {
      return null;
    }

    const ch = cmd[i]!;
    if (DISALLOWED_SHELL_CHARS.has(ch)) {
      return null;
    }

    if (ch === '&') {
      if (ampIndex !== -1 || cmd[i + 1] !== '&' || cmd[i + 2] === '&') {
        return null;
      }
      ampIndex = i;
      i++;
    }
  }

  if (ampIndex === -1) {
    return null;
  }

  const left = cmd.slice(0, ampIndex).trim();
  const right = cmd.slice(ampIndex + 2).trim();
  if (left.length === 0 || right.length === 0) {
    return null;
  }

  const leftTokens = left.split(/[ \t]+/);
  if (leftTokens.length !== 2 || leftTokens[0] !== 'cd') {
    return null;
  }

  let dir = leftTokens[1]!;
  if (dir.startsWith('-') || dir.startsWith('/') || dir.includes(':')) {
    return null;
  }

  if (dir.startsWith('./')) {
    dir = dir.slice(2);
  }
  if (dir.endsWith('/')) {
    dir = dir.slice(0, -1);
  }
  if (dir.length === 0 || dir.endsWith('/')) {
    return null;
  }

  const segments = dir.split('/');
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      !SIMPLE_PATH_SEGMENT_RE.test(segment) ||
      !SEGMENT_HAS_ALNUM_RE.test(segment)
    ) {
      return null;
    }
  }

  const rightTokens = right.split(/[ \t]+/);
  if (rightTokens.length < 1) {
    return null;
  }
  for (const token of rightTokens) {
    if (!SAFE_RHS_TOKEN_RE.test(token)) {
      return null;
    }
  }

  if (!isVerificationCommand(right)) {
    return null;
  }

  return { kind: 'cd_and_check' };
}

export function isCompoundCheckHint(cmd: string): boolean {
  return detectCompoundCheckHint(cmd) !== null;
}

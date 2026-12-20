/* SPDX-License-Identifier: MPL-2.0 */
import type { GitMetadataSource, RunEvent } from './types';

interface TrackedGitState {
  branch: string | null;
  commit: string | null;
  dirty: boolean | null;
  source: GitMetadataSource;
  lastStructuredBranch: string | null;
  lastStructuredCommit: string | null;
  gitCmdOverride: boolean;
  lastGitCmdAt: number | null;
}

interface ParsedGitInvocation {
  subcmd: string;
  args: string[];
}

interface ParsedGitCommandSegment {
  inv: ParsedGitInvocation;
  isLast: boolean;
  hasFollowingSegment: boolean;
}

interface ShellSegment {
  text: string;
  precededBy: 'start' | '&&' | ';';
}

const COMMIT_HEX_RE = /^[0-9a-f]{7,40}$/i;
const STATUS_SB_HEADER_PREFIX_RE = /^##\s+/;
const STATUS_SB_NO_COMMITS_PREFIX_RE = /^(?:No commits yet on|Initial commit on)\s+/i;
const STATUS_LONG_BRANCH_RE = /^On branch\s+(.+)$/m;
const STATUS_LONG_DETACHED_RE = /^HEAD detached at\s+([0-9a-f]{7,40})/im;
const STATUS_LONG_CLEAN_RE = /nothing to commit, working (?:tree|directory) clean/i;
const STATUS_LONG_DIRTY_RE =
  /^(?:Changes not staged for commit|Changes to be committed|Untracked files):/m;
const CHECKOUT_SWITCH_RE =
  /(?:Switched to (?:a new )?branch|Already on|Reset branch)\s+'([^']+)'/;
const CHECKOUT_DETACHED_HEAD_RE = /^HEAD is now at ([0-9a-f]{7,40})\b/im;
const CHECKOUT_FILE_RESTORE_OUT_RE = /^Updated \d+ paths? from\b/m;
const COMMIT_OUTPUT_RE =
  /^\[(detached HEAD|[^\s\]]+)\s+(?:\(root-commit\)\s+)?([0-9a-f]{7,40})\]/m;
const LOG_ONELINE_HEAD_RE = /^([0-9a-f]{7,40})\s+\(HEAD -> ([^,)]+)/m;
const TRAILING_HARMLESS_REDIR_RE =
  /(?:^|\s)(?:(?:[12]|&)?>>?\s*\/dev\/null|[12]?>&[12])\s*$/;

const COMMIT_INVALIDATING_SUBCMDS = new Set([
  'pull',
  'rebase',
  'merge',
  'reset',
  'cherry-pick',
]);

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
]);

function compareOptionalOrder(a?: number | null, b?: number | null): number {
  const aFinite = typeof a === 'number' && Number.isFinite(a);
  const bFinite = typeof b === 'number' && Number.isFinite(b);
  if (aFinite && bFinite) {
    return a - b;
  }
  if (aFinite !== bFinite) {
    return aFinite ? -1 : 1;
  }
  return 0;
}

function compareChronological(a: RunEvent, b: RunEvent): number {
  if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
  const aComp = a.completedAt ?? Number.MAX_SAFE_INTEGER;
  const bComp = b.completedAt ?? Number.MAX_SAFE_INTEGER;
  if (aComp !== bComp) return aComp - bComp;
  const sidDiff = a.sessionId.localeCompare(b.sessionId);
  if (sidDiff !== 0) return sidDiff;
  const hashDiff = (a.fileHash ?? '').localeCompare(b.fileHash ?? '');
  if (hashDiff !== 0) return hashDiff;
  if (a.fileHash && a.fileHash === b.fileHash) {
    const callOrderDiff = compareOptionalOrder(a.callOrder, b.callOrder);
    if (callOrderDiff !== 0) return callOrderDiff;
    const resultOrderDiff = compareOptionalOrder(a.resultOrder, b.resultOrder);
    if (resultOrderDiff !== 0) return resultOrderDiff;
  }
  const callDiff = a.callId.localeCompare(b.callId);
  if (callDiff !== 0) return callDiff;
  const cmdDiff = a.cmd.localeCompare(b.cmd);
  if (cmdDiff !== 0) return cmdDiff;
  const cwdDiff = a.cwd.localeCompare(b.cwd);
  if (cwdDiff !== 0) return cwdDiff;
  const refDiff = a.callRef.localeCompare(b.callRef);
  if (refDiff !== 0) return refDiff;
  return a.fileSlot - b.fileSlot;
}

function tokenizeSimple(segment: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: "'" | '"' | null = null;
  let inTok = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && i + 1 < segment.length) cur += segment[++i]!;
      else cur += ch;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (inTok) {
        tokens.push(cur);
        cur = '';
        inTok = false;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inTok = true;
      continue;
    }
    if (ch === '\\' && i + 1 < segment.length) {
      cur += segment[++i]!;
      inTok = true;
      continue;
    }
    cur += ch;
    inTok = true;
  }
  if (inTok) tokens.push(cur);
  return tokens;
}

function normalizeDirPath(dir: string): string {
  const trimmed = dir.trim();
  if (!trimmed) {
    return '';
  }
  const unified = trimmed.replace(/\\+/g, '/');
  const driveMatch = unified.match(/^([A-Za-z]:)(\/.*)?$/);
  let prefix = '';
  let rest = unified;
  if (driveMatch) {
    prefix = driveMatch[1]!.toLowerCase();
    rest = driveMatch[2] ?? '';
  } else if (unified.startsWith('/')) {
    prefix = '/';
    rest = unified.slice(1);
  }

  const stack: string[] = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!prefix) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }

  if (prefix === '/') {
    return '/' + stack.join('/');
  }
  if (prefix) {
    return prefix + (rest.startsWith('/') ? '/' : '') + stack.join('/');
  }
  return stack.length > 0 ? stack.join('/') : '.';
}

function parseStatusShortBranchHeader(
  line: string
): { branch?: string; clearBranch?: boolean } | null {
  if (!STATUS_SB_HEADER_PREFIX_RE.test(line)) {
    return null;
  }
  let rest = line.replace(STATUS_SB_HEADER_PREFIX_RE, '').trim();
  if (!rest) {
    return null;
  }
  rest = rest.replace(STATUS_SB_NO_COMMITS_PREFIX_RE, '').trim();
  if (!rest) {
    return null;
  }
  if (rest === 'HEAD' || rest.startsWith('HEAD ')) {
    return { clearBranch: true };
  }
  const token = rest.split(/\s+/)[0] ?? '';
  const localBranch = (token.split('...')[0] ?? '').trim();
  if (!localBranch || localBranch === 'HEAD') {
    return { clearBranch: true };
  }
  return { branch: localBranch };
}

function isShortStatusWithBranch(args: string[]): boolean {
  let hasShortOrPorcelainV1 = false;
  let hasBranch = false;

  for (const arg of args) {
    if (arg === '--short') {
      hasShortOrPorcelainV1 = true;
    } else if (arg === '--branch') {
      hasBranch = true;
    } else if (arg === '--porcelain' || arg === '--porcelain=v1' || arg === '--porcelain=1') {
      hasShortOrPorcelainV1 = true;
    } else if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
      const flags = arg.slice(1);
      if (!flags.startsWith('u') && flags.includes('s')) {
        hasShortOrPorcelainV1 = true;
      }
      if (!flags.startsWith('u') && flags.includes('b')) {
        hasBranch = true;
      }
    }
  }

  return hasShortOrPorcelainV1 && hasBranch;
}

function splitShellSegments(cmd: string): ShellSegment[] | null {
  if (/[\n\r]/.test(cmd)) {
    return null;
  }

  const segments: ShellSegment[] = [];
  let cur = '';
  let precededBy: ShellSegment['precededBy'] = 'start';
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if (quote === "'") {
      cur += ch;
      if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < cmd.length) {
        cur += ch + cmd[i + 1]!;
        i++;
        continue;
      }
      if (ch === '`' || (ch === '$' && cmd[i + 1] === '(')) {
        return null;
      }
      cur += ch;
      if (ch === '"') {
        quote = null;
      }
      continue;
    }

    if (ch === '\\' && i + 1 < cmd.length) {
      cur += ch + cmd[i + 1]!;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '|' || ch === '<' || ch === '`' || ch === '(' || ch === ')') {
      return null;
    }
    if (ch === ';') {
      segments.push({ text: cur, precededBy });
      cur = '';
      precededBy = ';';
      continue;
    }
    if (ch === '&') {
      if (cmd[i + 1] === '&') {
        segments.push({ text: cur, precededBy });
        cur = '';
        precededBy = '&&';
        i++;
        continue;
      }
      if (cmd[i + 1] === '>' || (i > 0 && cmd[i - 1] === '>')) {
        cur += ch;
        continue;
      }
      return null;
    }
    cur += ch;
  }

  if (quote !== null) {
    return null;
  }
  segments.push({ text: cur, precededBy });
  return segments;
}

function stripTrailingHarmlessRedirections(segment: string): string | null {
  let cur = segment.trim();
  while (TRAILING_HARMLESS_REDIR_RE.test(cur)) {
    cur = cur.replace(TRAILING_HARMLESS_REDIR_RE, '').trimEnd();
  }

  let quote: "'" | '"' | null = null;
  for (let i = 0; i < cur.length; i++) {
    const ch = cur[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < cur.length) {
        i++;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < cur.length) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '>' || ch === '&') {
      return null;
    }
  }
  return cur;
}

function parseGitTokens(tokens: string[], normalizedEventCwd: string): ParsedGitInvocation | null {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) {
    i++;
  }
  const exec = (tokens[i] ?? '').split(/[/\\]/).pop()?.toLowerCase() ?? '';
  if (exec !== 'git') {
    return null;
  }
  i++;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (
      tok === '--git-dir' ||
      tok === '--work-tree' ||
      tok.startsWith('--git-dir=') ||
      tok.startsWith('--work-tree=')
    ) {
      return null;
    }
    if (tok === '-C' || (tok.startsWith('-C') && tok.length > 2)) {
      const targetDir = tok === '-C' ? tokens[i + 1] : tok.slice(2);
      if (!targetDir) {
        return null;
      }
      const normalizedTarget = normalizeDirPath(targetDir);
      if (
        normalizedTarget !== '.' &&
        (!normalizedEventCwd || normalizedTarget !== normalizedEventCwd)
      ) {
        return null;
      }
      i += tok === '-C' ? 2 : 1;
      continue;
    }
    if (GIT_GLOBAL_VALUE_FLAGS.has(tok)) {
      i += 2;
      continue;
    }
    if (tok.startsWith('-')) {
      i++;
      continue;
    }
    return {
      subcmd: tok.toLowerCase(),
      args: tokens.slice(i + 1),
    };
  }
  return null;
}

function unwrapLiteralShellWrapper(tokens: string[]): string | null {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) {
    i++;
  }
  if (i >= tokens.length) {
    return null;
  }

  const prefixTok = tokens[i]!;
  if (prefixTok === 'command') {
    i++;
    if (tokens[i] === '--') {
      i++;
    }
  } else if (prefixTok === 'env' || prefixTok === '/usr/bin/env' || prefixTok === '/bin/env') {
    i++;
    if (tokens[i] === '--') {
      i++;
    }
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) {
      i++;
    }
    if (i < tokens.length && tokens[i]!.startsWith('-')) {
      return null;
    }
  }

  const shellTok = tokens[i] ?? '';
  if (!/^(?:\/(?:usr\/)?bin\/)?(?:sh|bash|zsh)$/.test(shellTok)) {
    return null;
  }
  i++;

  let sawDashC = false;
  while (i < tokens.length) {
    const flagTok = tokens[i]!;
    if (flagTok === '--') {
      i++;
      break;
    }
    if (!flagTok.startsWith('-') || flagTok === '-' || flagTok.startsWith('--')) {
      break;
    }
    const letters = flagTok.slice(1);
    if (!/^[cle]+$/.test(letters)) {
      return null;
    }
    if (letters.includes('c')) {
      sawDashC = true;
    }
    i++;
  }

  if (!sawDashC || i !== tokens.length - 1) {
    return null;
  }

  const innerCmd = tokens[i]!;
  if (!innerCmd.trim() || /[\n\r`$]/.test(innerCmd)) {
    return null;
  }
  return innerCmd;
}

function collectGitInvocations(
  cmd: string,
  normalizedEventCwd: string,
  allowShellWrapper: boolean,
  outerHasFollowing: boolean,
  initialInEventRepo: boolean,
  out: ParsedGitCommandSegment[]
): void {
  const segments = splitShellSegments(cmd);
  if (!segments || segments.length === 0) {
    return;
  }

  const nonEmptySegments = segments
    .map((seg) => ({ text: seg.text.trim(), precededBy: seg.precededBy }))
    .filter((seg) => seg.text.length > 0);
  if (nonEmptySegments.length === 0) {
    return;
  }

  let inEventRepo = initialInEventRepo;

  for (let sIdx = 0; sIdx < nonEmptySegments.length; sIdx++) {
    const hasFollowingSegment = outerHasFollowing || sIdx < nonEmptySegments.length - 1;
    const isLast = !hasFollowingSegment;
    const cleaned = stripTrailingHarmlessRedirections(nonEmptySegments[sIdx]!.text);
    if (cleaned === null || !cleaned) {
      continue;
    }
    const tokens = tokenizeSimple(cleaned);
    if (tokens.length === 0) {
      continue;
    }

    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
      idx++;
    }
    const cmdName = (tokens[idx] ?? '').toLowerCase();
    if (cmdName === 'cd' || cmdName === 'pushd' || cmdName === 'popd') {
      if (cmdName === 'popd') {
        inEventRepo = false;
      } else {
        let argIdx = idx + 1;
        while (
          argIdx < tokens.length &&
          (tokens[argIdx] === '-L' ||
            tokens[argIdx] === '-P' ||
            tokens[argIdx] === '-e' ||
            tokens[argIdx] === '--')
        ) {
          const flag = tokens[argIdx]!;
          argIdx++;
          if (flag === '--') {
            break;
          }
        }
        const targetDir = tokens[argIdx];
        if (!targetDir || targetDir === '-') {
          inEventRepo = false;
        } else {
          const normalizedTarget = normalizeDirPath(targetDir);
          if (normalizedTarget === '.') {
            // Stay in current repo state
          } else if (normalizedEventCwd && normalizedTarget === normalizedEventCwd) {
            inEventRepo = true;
          } else {
            inEventRepo = false;
          }
        }
      }
      continue;
    }

    if (!inEventRepo) {
      continue;
    }

    if (allowShellWrapper) {
      const unwrapped = unwrapLiteralShellWrapper(tokens);
      if (unwrapped !== null) {
        collectGitInvocations(
          unwrapped,
          normalizedEventCwd,
          false,
          hasFollowingSegment,
          inEventRepo,
          out
        );
        continue;
      }
    }

    const inv = parseGitTokens(tokens, normalizedEventCwd);
    if (inv) {
      out.push({
        inv,
        isLast,
        hasFollowingSegment,
      });
    }
  }
}

/**
 * Extracts simple `git <subcmd> ...` invocations across `;` and `&&` segments in execution
 * order (including `cd <cwd>`, `-C`, single-level literal `sh`/`bash`/`zsh -c`/`-lc` wrappers,
 * and trailing harmless redirections like `2>/dev/null` or `>/dev/null 2>&1`). Rejects pipes,
 * input redirects, backticks, subshells, multiline, and cross-repository `-C`, `--git-dir`,
 * `--work-tree`, or `cd <other>`.
 */
function parseGitInvocations(cmd: string, eventCwd: string): ParsedGitCommandSegment[] {
  const result: ParsedGitCommandSegment[] = [];
  collectGitInvocations(cmd, normalizeDirPath(eventCwd), true, false, true, result);
  return result;
}

function isSwitchBranchCommand(args: string[]): boolean {
  let hasTarget = false;
  let afterDashDash = false;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (afterDashDash) {
      positional.push(arg);
      continue;
    }
    if (arg === '--') {
      afterDashDash = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      return false;
    }
    if (
      arg === '-c' ||
      arg === '-C' ||
      arg === '--create' ||
      arg === '--force-create' ||
      arg === '--orphan'
    ) {
      if (i + 1 >= args.length || !args[i + 1]) {
        return false;
      }
      hasTarget = true;
      i++;
      continue;
    }
    if (
      arg.startsWith('--create=') ||
      arg.startsWith('--force-create=') ||
      arg.startsWith('--orphan=')
    ) {
      const val = arg.slice(arg.indexOf('=') + 1);
      if (!val) {
        return false;
      }
      hasTarget = true;
      continue;
    }
    if (arg === '-d' || arg === '--detach') {
      hasTarget = true;
      continue;
    }
    if (arg === '-') {
      positional.push(arg);
      continue;
    }
    if (arg.startsWith('--')) {
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      const flags = arg.slice(1);
      for (let j = 0; j < flags.length; j++) {
        const ch = flags[j]!;
        if (ch === 'h') {
          return false;
        }
        if (ch === 'd') {
          hasTarget = true;
        } else if (ch === 'c' || ch === 'C') {
          if (j === flags.length - 1) {
            if (i + 1 >= args.length || !args[i + 1]) {
              return false;
            }
            i++;
          }
          hasTarget = true;
          break;
        }
      }
      continue;
    }
    positional.push(arg);
  }

  return hasTarget || positional.length >= 1;
}

function isBranchSwitchCommand(subcmd: string, args: string[]): boolean {
  if (args.length === 0) {
    return false;
  }
  if (subcmd === 'switch') {
    return isSwitchBranchCommand(args);
  }
  if (subcmd !== 'checkout') {
    return false;
  }

  const dashDashIdx = args.indexOf('--');
  let evalArgs = args;
  if (dashDashIdx !== -1) {
    if (args.slice(dashDashIdx + 1).length > 0) {
      return false;
    }
    evalArgs = args.slice(0, dashDashIdx);
  }

  if (evalArgs.length === 0 || evalArgs.includes('-h') || evalArgs.includes('--help')) {
    return false;
  }

  let hasExplicitBranchFlag = false;
  const positional: string[] = [];

  for (let i = 0; i < evalArgs.length; i++) {
    const arg = evalArgs[i]!;
    if (
      arg === '-p' ||
      arg === '--patch' ||
      arg === '--ours' ||
      arg === '--theirs' ||
      arg === '--conflict' ||
      arg.startsWith('--conflict=') ||
      arg === '--pathspec-from-file' ||
      arg.startsWith('--pathspec-from-file=') ||
      arg === '--pathspec-file-nul'
    ) {
      return false;
    }
    if (arg === '--orphan') {
      if (i + 1 >= evalArgs.length || !evalArgs[i + 1]) {
        return false;
      }
      hasExplicitBranchFlag = true;
      i++;
      continue;
    }
    if (arg.startsWith('--orphan=')) {
      if (!arg.slice('--orphan='.length)) {
        return false;
      }
      hasExplicitBranchFlag = true;
      continue;
    }
    if (arg === '--detach') {
      hasExplicitBranchFlag = true;
      continue;
    }
    if (arg === '-') {
      positional.push(arg);
      continue;
    }
    if (arg.startsWith('--')) {
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      const flags = arg.slice(1);
      for (let j = 0; j < flags.length; j++) {
        const ch = flags[j]!;
        if (ch === 'p' || ch === '2' || ch === '3' || ch === 'h') {
          return false;
        }
        if (ch === 'd') {
          hasExplicitBranchFlag = true;
        } else if (ch === 'b' || ch === 'B') {
          if (j === flags.length - 1) {
            if (i + 1 >= evalArgs.length || !evalArgs[i + 1]) {
              return false;
            }
            i++;
          }
          hasExplicitBranchFlag = true;
          break;
        }
      }
      continue;
    }
    positional.push(arg);
  }

  if (hasExplicitBranchFlag) {
    return true;
  }
  if (positional.length !== 1) {
    return false;
  }
  const target = positional[0]!;
  if (
    target === '.' ||
    target.startsWith('./') ||
    target.startsWith('../') ||
    target.startsWith('/') ||
    target.startsWith('.\\') ||
    target.startsWith('..\\')
  ) {
    return false;
  }
  return true;
}

function parseGitCommandOutput(
  inv: ParsedGitInvocation,
  output: string
): {
  branch?: string | null;
  commit?: string | null;
  dirty?: boolean;
  clearBranch?: boolean;
  clearCommit?: boolean;
  overrideMeta?: boolean;
} | null {
  const normalized = output.replace(/\r\n/g, '\n');
  const trimmed = normalized.trim();
  const { subcmd, args } = inv;

  if (subcmd === 'status') {
    if (isShortStatusWithBranch(args)) {
      const lines = normalized.split('\n');
      let branch: string | undefined;
      let clearBranch = false;
      let dirty = false;
      let sawBranchHeader = false;
      for (const rawLine of lines) {
        const line = rawLine.trimEnd();
        if (!line) continue;
        if (line.startsWith('## ')) {
          sawBranchHeader = true;
          const headerInfo = parseStatusShortBranchHeader(line);
          if (headerInfo?.branch) {
            branch = headerInfo.branch;
            clearBranch = false;
          } else if (headerInfo?.clearBranch) {
            branch = undefined;
            clearBranch = true;
          }
        } else {
          dirty = true;
        }
      }
      if (!sawBranchHeader && !dirty) {
        return null;
      }
      return clearBranch
        ? { clearBranch: true, dirty, overrideMeta: true }
        : { branch, dirty };
    }

    let branch: string | undefined;
    let commit: string | undefined;
    let dirty: boolean | undefined;
    let clearBranch = false;
    let overrideMeta = false;

    const branchMatch = normalized.match(STATUS_LONG_BRANCH_RE);
    if (branchMatch && branchMatch[1]) {
      branch = branchMatch[1].trim();
    } else {
      const detachedMatch = normalized.match(STATUS_LONG_DETACHED_RE);
      if (detachedMatch && detachedMatch[1]) {
        commit = detachedMatch[1];
        clearBranch = true;
        overrideMeta = true;
      }
    }

    if (STATUS_LONG_CLEAN_RE.test(normalized)) {
      dirty = false;
    } else if (STATUS_LONG_DIRTY_RE.test(normalized)) {
      dirty = true;
    }

    if (branch !== undefined || commit !== undefined || dirty !== undefined || clearBranch) {
      return {
        branch,
        commit,
        dirty,
        ...(clearBranch ? { clearBranch: true } : {}),
        ...(overrideMeta ? { overrideMeta: true } : {}),
      };
    }
    return null;
  }

  if (subcmd === 'branch' && args.includes('--show-current')) {
    if (trimmed && !/\s/.test(trimmed) && trimmed !== 'HEAD') {
      return { branch: trimmed };
    }
    return null;
  }

  if (subcmd === 'rev-parse') {
    if (!trimmed || /\s/.test(trimmed)) {
      return null;
    }
    if (args.includes('--abbrev-ref') && args.includes('HEAD')) {
      return trimmed !== 'HEAD' ? { branch: trimmed } : null;
    }
    if (args.includes('HEAD') && COMMIT_HEX_RE.test(trimmed)) {
      return { commit: trimmed };
    }
    return null;
  }

  if (subcmd === 'checkout' || subcmd === 'switch') {
    const m = normalized.match(CHECKOUT_SWITCH_RE);
    if (m && m[1]) {
      return { branch: m[1], clearCommit: true, overrideMeta: true };
    }
    if (isBranchSwitchCommand(subcmd, args)) {
      if (subcmd === 'checkout' && CHECKOUT_FILE_RESTORE_OUT_RE.test(normalized)) {
        return null;
      }
      const detached = normalized.match(CHECKOUT_DETACHED_HEAD_RE);
      if (detached && detached[1]) {
        return { clearBranch: true, commit: detached[1], overrideMeta: true };
      }
      return { clearBranch: true, clearCommit: true, overrideMeta: true };
    }
    return null;
  }

  if (subcmd === 'commit') {
    if (args.includes('--dry-run')) {
      return null;
    }
    const m = normalized.match(COMMIT_OUTPUT_RE);
    if (m && m[1] && m[2]) {
      if (m[1] === 'detached HEAD') {
        return { commit: m[2], clearBranch: true, overrideMeta: true };
      }
      return { branch: m[1], commit: m[2], overrideMeta: true };
    }
    return { clearCommit: true, overrideMeta: true };
  }

  if (subcmd === 'log') {
    const m = normalized.match(LOG_ONELINE_HEAD_RE);
    if (m && m[1] && m[2]) {
      return { commit: m[1], branch: m[2].trim() };
    }
    return null;
  }

  if (COMMIT_INVALIDATING_SUBCMDS.has(subcmd)) {
    return { clearCommit: true, overrideMeta: true };
  }

  return null;
}

/**
 * Returns true when an event is a git command (including compound/trailing/wrapped chains)
 * that invalidated the tracked branch without producing a fresh confirmed branch name.
 */
export function isBranchInvalidatingEvent(e: RunEvent): boolean {
  if (typeof e.gitBranch === 'string' && e.gitBranch.trim()) {
    return false;
  }
  const invocations = parseGitInvocations(e.cmd, e.cwd);
  if (invocations.length === 0) {
    return false;
  }
  let invalidated = false;
  for (const { inv, isLast, hasFollowingSegment } of invocations) {
    if (e.status !== 'ok' && !hasFollowingSegment) {
      continue;
    }
    const parsed = parseGitCommandOutput(inv, e.status === 'ok' && isLast ? e.output : '');
    if (!parsed) {
      continue;
    }
    if (parsed.clearBranch) {
      invalidated = true;
    }
    if (e.status === 'ok' && parsed.branch !== undefined && parsed.branch !== null) {
      invalidated = false;
    }
  }
  return invalidated;
}

/**
 * Returns true when an event is a git command (including compound/trailing/wrapped chains)
 * that invalidated the tracked commit without producing a fresh confirmed commit hash.
 */
export function isCommitInvalidatingEvent(e: RunEvent): boolean {
  if (typeof e.gitCommit === 'string' && e.gitCommit.trim()) {
    return false;
  }
  const invocations = parseGitInvocations(e.cmd, e.cwd);
  if (invocations.length === 0) {
    return false;
  }
  let invalidated = false;
  for (const { inv, isLast, hasFollowingSegment } of invocations) {
    if (e.status !== 'ok' && !hasFollowingSegment) {
      continue;
    }
    const parsed = parseGitCommandOutput(inv, e.status === 'ok' && isLast ? e.output : '');
    if (!parsed) {
      continue;
    }
    if (parsed.clearCommit) {
      invalidated = true;
    }
    if (e.status === 'ok' && parsed.commit !== undefined && parsed.commit !== null) {
      invalidated = false;
    }
  }
  return invalidated;
}

/**
 * Tracks branch, commit, and dirty-tree state chronologically per (sessionId, cwd)
 * using structured adapter metadata and conservative git command output parsing.
 */
export function applyGitStateTracking(events: RunEvent[]): void {
  if (events.length === 0) {
    return;
  }

  const order = events.map((_, idx) => idx);
  order.sort((ia, ib) => compareChronological(events[ia]!, events[ib]!));

  const stateByScope = new Map<string, TrackedGitState>();

  for (const idx of order) {
    const e = events[idx]!;
    const scopeKey = JSON.stringify([e.sessionId || `file:${e.fileSlot}`, e.cwd || '']);
    let state = stateByScope.get(scopeKey);
    if (!state) {
      state = {
        branch: null,
        commit: null,
        dirty: null,
        source: null,
        lastStructuredBranch: null,
        lastStructuredCommit: null,
        gitCmdOverride: false,
        lastGitCmdAt: null,
      };
      stateByScope.set(scopeKey, state);
    }

    const eventBranch =
      typeof e.gitBranch === 'string' && e.gitBranch.trim() ? e.gitBranch.trim() : null;
    const eventCommit =
      typeof e.gitCommit === 'string' && e.gitCommit.trim() ? e.gitCommit.trim() : null;

    const isStaleSessionMeta =
      e.gitSource === 'session_meta' &&
      state.gitCmdOverride &&
      (eventBranch !== null || eventCommit !== null) &&
      eventBranch === state.lastStructuredBranch &&
      eventCommit === state.lastStructuredCommit;

    const isLatePreSwitchEvent =
      state.lastGitCmdAt !== null &&
      e.startedAt <= state.lastGitCmdAt &&
      e.gitSource !== 'git_command';

    if ((eventBranch || eventCommit) && !isStaleSessionMeta && !isLatePreSwitchEvent) {
      if (eventBranch) {
        if (state.branch !== null && state.branch !== eventBranch && !eventCommit) {
          state.commit = null;
        }
        state.branch = eventBranch;
        state.lastStructuredBranch = eventBranch;
      } else if (e.gitSource === 'session_meta' || e.gitSource === 'record') {
        state.lastStructuredBranch = null;
      }
      if (eventCommit) {
        state.commit = eventCommit;
        state.lastStructuredCommit = eventCommit;
      } else if (e.gitSource === 'session_meta' || e.gitSource === 'record') {
        state.lastStructuredCommit = null;
      }
      if (e.gitSource) {
        state.source = e.gitSource;
      }
      state.gitCmdOverride = false;
    }

    // Fill missing branch/commit from tracked state
    if (isStaleSessionMeta || (isLatePreSwitchEvent && e.gitSource === 'session_meta')) {
      e.gitBranch = state.branch;
      e.gitCommit = state.commit;
      e.gitSource =
        state.branch !== null || state.commit !== null
          ? (state.source ?? 'git_command')
          : null;
    } else if (!isLatePreSwitchEvent) {
      if (!eventBranch) {
        if (state.branch !== null) {
          e.gitBranch = state.branch;
          if (!e.gitSource) {
            e.gitSource = state.source ?? 'git_command';
          }
        } else if (state.gitCmdOverride) {
          e.gitBranch = null;
        }
      }
      if (!eventCommit) {
        if (state.commit !== null) {
          e.gitCommit = state.commit;
          if (!e.gitSource) {
            e.gitSource = state.source ?? 'git_command';
          }
        } else if (state.gitCmdOverride) {
          e.gitCommit = null;
        }
      }
    }

    // Parse git command invocations (never trusting stdout when status !== 'ok')
    const invocations = parseGitInvocations(e.cmd, e.cwd);
    for (const { inv, isLast, hasFollowingSegment } of invocations) {
      if (e.status !== 'ok' && !hasFollowingSegment) {
        continue;
      }
      const parsed = parseGitCommandOutput(
        inv,
        e.status === 'ok' && isLast ? e.output : ''
      );
      if (!parsed) {
        continue;
      }
      let touchedBranchOrCommit = false;
      let shouldMarkGitCommandSource = false;

      if (parsed.clearBranch) {
        state.branch = null;
        e.gitBranch = null;
        state.gitCmdOverride = true;
        touchedBranchOrCommit = true;
        shouldMarkGitCommandSource = true;
      }
      if (parsed.branch !== undefined && parsed.branch !== null) {
        const branchChanged = state.branch !== null && state.branch !== parsed.branch;
        if (branchChanged && !parsed.commit) {
          state.commit = null;
          e.gitCommit = null;
        }
        if (branchChanged) {
          state.gitCmdOverride = true;
        }
        state.branch = parsed.branch;
        e.gitBranch = parsed.branch;
        touchedBranchOrCommit = true;
        if (!e.gitSource || parsed.overrideMeta || branchChanged) {
          shouldMarkGitCommandSource = true;
        }
      }
      if (parsed.clearCommit) {
        state.commit = null;
        e.gitCommit = null;
        touchedBranchOrCommit = true;
        if (!e.gitSource || parsed.overrideMeta) {
          shouldMarkGitCommandSource = true;
        }
      }
      if (parsed.commit !== undefined && parsed.commit !== null) {
        if (state.commit !== null && state.commit !== parsed.commit) {
          state.gitCmdOverride = true;
        }
        state.commit = parsed.commit;
        e.gitCommit = parsed.commit;
        touchedBranchOrCommit = true;
        if (!e.gitSource || parsed.overrideMeta) {
          shouldMarkGitCommandSource = true;
        }
      }
      if (touchedBranchOrCommit) {
        state.lastGitCmdAt = e.startedAt;
        const hasEventGit =
          (typeof e.gitBranch === 'string' && e.gitBranch.trim() !== '') ||
          (typeof e.gitCommit === 'string' && e.gitCommit.trim() !== '');
        const hasStateGit = state.branch !== null || state.commit !== null;
        if (!hasEventGit) {
          e.gitSource = null;
        } else if (shouldMarkGitCommandSource) {
          e.gitSource = 'git_command';
        }
        state.source = hasStateGit ? 'git_command' : null;
      }
      if (parsed.dirty !== undefined) {
        state.dirty = parsed.dirty;
        e.gitDirty = parsed.dirty;
      }
      if (parsed.overrideMeta) {
        state.gitCmdOverride = true;
      }
    }
  }
}

/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { parseBatch, parseLogContent } from '../src/adapters/index';
import { isOpenVerificationGroup, matchCcusageToReport } from '../src/ccusage/index';
import { analyze } from '../src/core/analyze';
import {
  deduplicateExternalCandidates,
  evaluateReviewFindings,
  FINDINGS_RULE_VERSION,
  renderFindingText,
  selectTopNextAction,
} from '../src/core/findings';
import type { ExternalRunCandidate, RunEvent, RunStatus } from '../src/core/types';
import { createPriorityTutorialDemo } from '../src/demo/sampleData';
import { buildCaseHandoff, buildReportHandoff, getDefaultSelection } from '../src/handoff/index';
import { getDictionary } from '../src/i18n/index';
import { buildProInterestText, PRO_FEEDBACK_EMAIL } from '../src/ui/utils';
import { APP_VERSION } from '../src/version';

function makeEvent(overrides: Partial<RunEvent> = {}): RunEvent {
  const startedAt = overrides.startedAt ?? 1_700_000_000_000;
  const status: RunStatus = overrides.status ?? 'ok';
  return {
    agent: 'Claude Code',
    sessionId: 'Claude Code/s1',
    callId: `call-${startedAt}-${Math.random().toString(36).slice(2, 7)}`,
    cwd: '/work/example',
    cmd: 'dotnet test --project Example.Tests',
    startedAt,
    completedAt: startedAt + 1000,
    t: startedAt,
    status,
    statusReason:
      status === 'ok'
        ? 'exit_zero'
        : status === 'error'
          ? 'tool_error'
          : status === 'canceled'
            ? 'canceled'
            : 'missing_status',
    ok: status === 'ok' ? true : status === 'error' ? false : null,
    output: status === 'error' ? '2 tests failed' : '38 tests passed',
    outputTruncated: false,
    model: 'secret-model-x',
    fileSlot: 1,
    fileName: 'session.jsonl',
    callRef: 'Строка 1',
    resultRef: 'Строка 2',
    ...overrides,
  };
}

function claudePair(
  sessionId: string,
  callId: string,
  name: string,
  input: Record<string, unknown>,
  result: { is_error?: boolean; content: unknown },
  ts: { start: string; end: string },
  meta?: { cwd?: string; gitBranch?: string }
): string {
  const useLine = {
    sessionId,
    cwd: meta?.cwd ?? '/work/example',
    ...(meta?.gitBranch ? { gitBranch: meta.gitBranch } : {}),
    timestamp: ts.start,
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: callId, name, input }],
    },
  };
  const resLine = {
    sessionId,
    cwd: meta?.cwd ?? '/work/example',
    ...(meta?.gitBranch ? { gitBranch: meta.gitBranch } : {}),
    timestamp: ts.end,
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: callId, ...result }],
    },
  };
  return `${JSON.stringify(useLine)}\n${JSON.stringify(resLine)}`;
}

// Synthetic reproductions of the 4 market scenarios (inline, no raw JSONL/ZIP committed)
const SCENARIO_01_SAME_BRANCH = [
  claudePair('01-same-branch', 'tool0', 'Bash', { command: 'dotnet test --project Example.Tests' }, { is_error: true, content: '2 tests failed' }, { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' }, { gitBranch: 'feat/demo' }),
  claudePair('01-same-branch', 'tool1', 'Bash', { command: 'dotnet test --project Example.Tests' }, { is_error: false, content: '38 tests passed' }, { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:01Z' }, { gitBranch: 'feat/demo' }),
].join('\n');

const SCENARIO_02_OTHER_BRANCH = [
  claudePair('02-other-branch', 'tool0', 'Bash', { command: 'dotnet test --project Example.Tests' }, { is_error: true, content: '2 tests failed' }, { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' }, { gitBranch: 'feat/demo' }),
  claudePair('02-other-branch', 'tool1', 'Bash', { command: 'dotnet test --project Example.Tests' }, { is_error: false, content: '38 tests passed' }, { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:01Z' }, { gitBranch: 'main' }),
].join('\n');

const SCENARIO_03_MIXED = [
  claudePair('03-mixed', 'tool0', 'Bash', { command: 'dotnet test --project Example.Tests' }, { is_error: true, content: '2 tests failed' }, { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' }, { gitBranch: 'feat/demo' }),
  claudePair('03-mixed', 'tool1', 'mcp__pilot__run', { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' }, { is_error: false, content: 'job j1 queued' }, { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:01Z' }, { gitBranch: 'feat/demo' }),
].join('\n');

const SCENARIO_04_MCP_ONLY = [
  claudePair('04-mcp-only', 'tool0', 'mcp__pilot__run', { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' }, { is_error: false, content: 'job j0 queued' }, { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' }, { gitBranch: 'feat/demo' }),
  claudePair('04-mcp-only', 'tool1', 'mcp__pilot__run', { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' }, { is_error: false, content: 'job j1 queued' }, { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:01Z' }, { gitBranch: 'feat/demo' }),
].join('\n');

describe('LoopNotch 0.5.0 external candidate visibility (mcp__pilot__run)', () => {
  it('handles all 4 synthetic market scenarios accurately', () => {
    // 01-same-branch: 2 Bash, closed recovery with commit-unknown caveat
    const p1 = parseLogContent(SCENARIO_01_SAME_BRANCH, 1, '01-same-branch.jsonl', 0, 'en');
    expect(p1.events).toHaveLength(2);
    expect(p1.skip).toBe(0);
    expect(p1.unconfirmedExternalCalls).toBe(0);
    const r1 = analyze(p1.events);
    expect(isOpenVerificationGroup(r1.groups[0]!)).toBe(false);
    const e1 = evaluateReviewFindings(r1, { externalCandidates: p1.externalCandidates });
    expect(e1.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')?.status).toBe('not_found');
    expect(e1.findings.find((f) => f.ruleId === 'LN-R02-commit-applicability')?.status).toBe('insufficient_data');
    expect(e1.findings.find((f) => f.ruleId === 'LN-R02-commit-applicability')?.reasonCode).toBe('same_branch_commit_unknown');
    expect(selectTopNextAction(e1, r1).kind).toBe('caveat_only');

    // 02-other-branch: 2 Bash, open cross-branch with targeted next step
    const p2 = parseLogContent(SCENARIO_02_OTHER_BRANCH, 1, '02-other-branch.jsonl', 0, 'en');
    expect(p2.events).toHaveLength(2);
    expect(p2.unconfirmedExternalCalls).toBe(0);
    const r2 = analyze(p2.events);
    expect(isOpenVerificationGroup(r2.groups[0]!)).toBe(true);
    const e2 = evaluateReviewFindings(r2, { externalCandidates: p2.externalCandidates });
    const f2 = e2.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(f2.status).toBe('observed');
    expect(f2.reasonCode).toBe('pass_on_different_branch');
    expect(selectTopNextAction(e2, r2).finding?.ruleId).toBe('LN-R01-branch-verification');

    // 03-mixed: 1 Bash error kept + 1 external mcp__pilot__run queued without fabricating PASS/FAIL
    const p3 = parseLogContent(SCENARIO_03_MIXED, 1, '03-mixed.jsonl', 0, 'en');
    expect(p3.events).toHaveLength(1);
    expect(p3.skip).toBe(0);
    expect(p3.unconfirmedExternalCalls).toBe(1);
    expect(p3.diagnostic.status).toBe('ok');
    expect(p3.diagnostic.unconfirmedExternalCalls).toBe(1);
    expect(p3.externalCandidates[0]!.outcome).toBe('queued');
    expect(p3.externalCandidates[0]!.hasExplicitCwdOverride).toBe(true);
    const r3 = analyze(p3.events);
    const e3 = evaluateReviewFindings(r3, { externalCandidates: p3.externalCandidates });
    expect(e3.singleRunOpenCount).toBe(1);
    expect(e3.externalCandidateCount).toBe(1);
    expect(e3.externalFindings).toHaveLength(1);
    expect(e3.externalFindings[0]!.ruleId).toBe('LN-R05-external-unconfirmed');
    const top3 = selectTopNextAction(e3, r3);
    expect(top3.finding?.ruleId).toBe('LN-R04-unconfirmed-outcome');
    expect(top3.externalCandidateCount).toBe(1);

    // 04-mcp-only: 0 shell commands, 0 skipped, 2 external queued requests (no fabricated PASS/FAIL)
    const p4 = parseLogContent(SCENARIO_04_MCP_ONLY, 1, '04-mcp-only.jsonl', 0, 'en');
    expect(p4.events).toHaveLength(0);
    expect(p4.skip).toBe(0);
    expect(p4.unconfirmedExternalCalls).toBe(2);
    expect(p4.diagnostic.status).toBe('no_commands');
    expect(p4.diagnostic.reasons[0]).toContain('2 external run request');
    const r4 = analyze(p4.events);
    const e4 = evaluateReviewFindings(r4, { externalCandidates: p4.externalCandidates });
    expect(e4.externalCandidateCount).toBe(2);
    expect(e4.externalFindings).toHaveLength(1);
    expect(e4.externalFindings[0]!.metrics.queuedCount).toBe(2);
    expect(selectTopNextAction(e4, r4).finding?.ruleId).toBe('LN-R05-external-unconfirmed');
  });

  it('ignores non-run MCP/read/search tools and never double-counts or mixes sessions/projects', () => {
    const raw = [
      claudePair('sess-a', 'r1', 'Read', { file_path: '/work/secret.env' }, { is_error: false, content: 'SECRET' }, { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' }),
      claudePair('sess-a', 'r2', 'Grep', { pattern: 'token' }, { is_error: false, content: 'match' }, { start: '2026-12-17T10:00:02Z', end: '2026-12-17T10:00:03Z' }),
      claudePair('sess-a', 'r3', 'mcp__pilot__status', { job: 'j1' }, { is_error: false, content: 'done' }, { start: '2026-12-17T10:00:04Z', end: '2026-12-17T10:00:05Z' }),
      claudePair('sess-a', 'r4', 'mcp__docs__search', { q: 'test' }, { is_error: false, content: 'ok' }, { start: '2026-12-17T10:00:06Z', end: '2026-12-17T10:00:07Z' }),
      // Valid accepted_no_result (is_error: false without "queued")
      claudePair('sess-a', 'same-id', 'mcp__pilot__run', { command: ['npm', 'test'] }, { is_error: false, content: 'submitted' }, { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:01Z' }),
      // Dispatch error
      claudePair('sess-a', 'err-id', 'mcp__pilot__run', { command: 'pytest -q' }, { is_error: true, content: 'runner offline' }, { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:01Z' }),
      // Cross-session same callId with unpaired request in sess-b — result in sess-c must NOT close sess-b!
      JSON.stringify({ sessionId: 'sess-b', cwd: '/work/a', timestamp: '2026-12-17T10:03:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'shared-call', name: 'mcp__pilot__run', input: { command: ['cargo', 'test'] } }] } }),
      JSON.stringify({ sessionId: 'sess-c', cwd: '/work/a', timestamp: '2026-12-17T10:03:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'shared-call', is_error: false, content: 'job j9 queued' }] } }),
      // Cross-project cwd mismatch between tool_use and tool_result — must NOT pair!
      JSON.stringify({ sessionId: 'sess-d', cwd: '/work/proj-1', timestamp: '2026-12-17T10:04:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'cross-cwd', name: 'mcp__pilot__run', input: { command: ['go', 'test'] } }] } }),
      JSON.stringify({ sessionId: 'sess-d', cwd: '/work/proj-2', timestamp: '2026-12-17T10:04:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'cross-cwd', is_error: false, content: 'job j10 queued' }] } }),
    ].join('\n');

    const res = parseLogContent(raw, 1, 'mixed-tools.jsonl', 0, 'en');
    expect(res.events).toHaveLength(0);
    expect(res.skip).toBe(0);
    expect(res.unconfirmedExternalCalls).toBe(4);
    const outcomes = res.externalCandidates.map((c) => c.outcome).sort();
    expect(outcomes).toEqual(['accepted_no_result', 'dispatch_error', 'unpaired_request', 'unpaired_request']);

    // Ensure zero raw commands, paths, stderr, or tokens leak into ExternalRunCandidate
    const serialized = JSON.stringify(res.externalCandidates);
    for (const secret of ['secret.env', 'SECRET', 'npm', 'pytest', 'cargo', 'runner offline', '/work/proj-1', '/work/proj-2', 'sess-a', 'sess-b']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('distinguishes zero supported commands from unreadable files and duplicate external imports', () => {
    const claudeNoCmds = claudePair('empty-claude', 'r1', 'Read', { file_path: 'a.ts' }, { is_error: false, content: 'hi' }, { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' });
    const parsedNoCmds = parseLogContent(claudeNoCmds, 1, 'read-only.jsonl', 0, 'en');
    expect(parsedNoCmds.diagnostic.status).toBe('no_commands');
    expect(parsedNoCmds.diagnostic.unconfirmedExternalCalls).toBe(0);
    expect(parsedNoCmds.diagnostic.reasons[0]).toContain('0 supported shell commands and 0 external run requests');

    // Duplicate import of 04-mcp-only deduplicates external candidates in findings
    const dupBatch = parseBatch(
      [
        { name: 'a.jsonl', size: SCENARIO_04_MCP_ONLY.length, text: SCENARIO_04_MCP_ONLY },
        { name: 'b.jsonl', size: SCENARIO_04_MCP_ONLY.length, text: SCENARIO_04_MCP_ONLY },
      ],
      'en'
    );
    expect(dupBatch.diagnostics[1]?.duplicateFile).toBe(true);
    const evalDup = evaluateReviewFindings(analyze(dupBatch.events), {
      externalCandidates: dupBatch.externalCandidates,
    });
    expect(evalDup.externalCandidateCount).toBe(2);
  });
});

describe('LoopNotch 0.5.0 verifiable rules (LN-R01..LN-R04), order invariance, safety & scale', () => {
  it('LN-R01: handles FAIL A -> PASS B -> PASS A and multiple unclosed failing branches', () => {
    const t = 1_700_000_000_000;
    const closedReport = analyze([
      makeEvent({ cmd: 'pytest', status: 'error', gitBranch: 'feat/a', startedAt: t }),
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', startedAt: t + 2000 }),
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'feat/a', startedAt: t + 4000 }),
    ]);
    const closedEval = evaluateReviewFindings(closedReport);
    const r01Closed = closedEval.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(r01Closed.status).toBe('not_found');
    expect(r01Closed.isOpen).toBe(false);

    // Two distinct failing branches, pass only on main
    const multiBranchReport = analyze([
      makeEvent({ cmd: 'pytest', status: 'error', gitBranch: 'feat/a', startedAt: t }),
      makeEvent({ cmd: 'pytest', status: 'error', gitBranch: 'feat/b', startedAt: t + 2000 }),
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', startedAt: t + 4000 }),
    ]);
    const multiEval = evaluateReviewFindings(multiBranchReport);
    const r01Multi = multiEval.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(r01Multi.status).toBe('observed');
    expect(r01Multi.isOpen).toBe(true);
    expect(r01Multi.reasonCode).toBe('multiple_failing_branches_unverified');
    expect(r01Multi.metrics.unconfirmedFailingBranchCount).toBe(2);
    expect(r01Multi.evidenceRefs).toHaveLength(3); // fail feat/a + fail feat/b + pass main
  });

  it('LN-R02: compares commits accurately and refuses to guess changes when SHA is missing', () => {
    const t = 1_700_000_000_000;
    const oldCommit = analyze([
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: 'aaa1111', startedAt: t }),
      makeEvent({ cmd: 'git rev-parse HEAD', status: 'ok', output: 'bbb2222', gitBranch: 'main', gitCommit: 'bbb2222', startedAt: t + 2000 }),
    ]);
    const evalOld = evaluateReviewFindings(oldCommit);
    const r02Old = evalOld.findings.find((f) => f.ruleId === 'LN-R02-commit-applicability')!;
    expect(r02Old.status).toBe('observed');
    expect(r02Old.reasonCode).toBe('different_commit_recorded');
    expect(r02Old.evidenceRefs).toHaveLength(2);

    const sameNoSha = analyze([
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: null, startedAt: t }),
    ]);
    const evalNoSha = evaluateReviewFindings(sameNoSha);
    const r02NoSha = evalNoSha.findings.find((f) => f.ruleId === 'LN-R02-commit-applicability')!;
    expect(r02NoSha.status).toBe('insufficient_data');
    expect(r02NoSha.isOpen).toBe(false);
    expect(r02NoSha.missingDataCode).toBe('missing_commit_sha');

    const matchSha = analyze([
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: 'abc1234', startedAt: t }),
    ]);
    const evalMatch = evaluateReviewFindings(matchSha);
    const r02Match = evalMatch.findings.find((f) => f.ruleId === 'LN-R02-commit-applicability')!;
    expect(r02Match.status).toBe('not_found');
    expect(r02Match.isOpen).toBe(false);
  });

  it('LN-R03: distinguishes repeated identical errors, unrelated errors, incomplete outputs, and clean FAIL->PASS recovery', () => {
    const t = 1_700_000_000_000;
    const repeated = analyze([
      makeEvent({ cmd: 'pytest', status: 'error', output: 'AssertionError: X', startedAt: t }),
      makeEvent({ cmd: 'pytest', status: 'error', output: 'AssertionError: X', startedAt: t + 2000 }),
    ]);
    const r03Rep = evaluateReviewFindings(repeated).findings.find((f) => f.ruleId === 'LN-R03-repeated-failure')!;
    expect(r03Rep.status).toBe('observed');
    expect(r03Rep.metrics.matchedErrorCount).toBe(2);
    expect(renderFindingText(r03Rep, 'en').whatToCheck).not.toMatch(/save money|wasted/i);

    const incomplete = analyze([
      makeEvent({ cmd: 'pytest', status: 'error', output: '', startedAt: t }),
      makeEvent({ cmd: 'pytest', status: 'error', output: 'AssertionError', outputTruncated: true, startedAt: t + 2000 }),
    ]);
    const r03Inc = evaluateReviewFindings(incomplete).findings.find((f) => f.ruleId === 'LN-R03-repeated-failure')!;
    expect(r03Inc.status).toBe('insufficient_data');
    expect(r03Inc.missingDataCode).toBe('incomplete_error_output');

    const distinct = analyze([
      makeEvent({ cmd: 'pytest', status: 'error', output: 'err A', startedAt: t }),
      makeEvent({ cmd: 'pytest', status: 'error', output: 'err B', startedAt: t + 2000 }),
    ]);
    const r03Dist = evaluateReviewFindings(distinct).findings.find((f) => f.ruleId === 'LN-R03-repeated-failure')!;
    expect(r03Dist.status).toBe('not_found');
    expect(r03Dist.reasonCode).toBe('distinct_error_outputs');

    const recovered = analyze([
      makeEvent({ cmd: 'pytest', status: 'error', output: 'same', gitBranch: 'main', startedAt: t }),
      makeEvent({ cmd: 'pytest', status: 'error', output: 'same', gitBranch: 'main', startedAt: t + 2000 }),
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', startedAt: t + 4000 }),
    ]);
    const r03Rec = evaluateReviewFindings(recovered).findings.find((f) => f.ruleId === 'LN-R03-repeated-failure')!;
    expect(r03Rec.status).toBe('not_found');
    expect(r03Rec.isOpen).toBe(false);
    expect(r03Rec.reasonCode).toBe('resolved_after_failure');
  });

  it('LN-R04: treats single FAIL, canceled, and background/unknown as open and never PASS', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({ cmd: 'pytest -k one', status: 'error', startedAt: t }),
      makeEvent({ cmd: 'pytest -k two', status: 'canceled', startedAt: t + 2000 }),
      makeEvent({ cmd: 'pytest -k three', status: 'unknown', statusReason: 'background_running', completedAt: null, startedAt: t + 4000 }),
    ]);
    const ev = evaluateReviewFindings(report);
    expect(ev.singleRunOpenCount).toBe(3);
    expect(ev.openGroupNumbers).toHaveLength(3);
    const byCmd = new Map(report.groups.map((g) => [g.cmd, ev.byGroupNumber[g.number]!.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!]));
    expect(byCmd.get('pytest -k one')!.status).toBe('observed');
    expect(byCmd.get('pytest -k one')!.reasonCode).toBe('single_run_failed');
    expect(byCmd.get('pytest -k two')!.status).toBe('observed');
    expect(byCmd.get('pytest -k two')!.reasonCode).toBe('latest_run_canceled');
    expect(byCmd.get('pytest -k three')!.status).toBe('insufficient_data');
    expect(byCmd.get('pytest -k three')!.reasonCode).toBe('background_task_unfinished');
  });

  it('produces identical finding IDs, ordering, and top action across all 6 permutations of a 3-file batch', () => {
    const f1 = { name: 'a.jsonl', size: SCENARIO_01_SAME_BRANCH.length, text: SCENARIO_01_SAME_BRANCH };
    const f2 = { name: 'b.jsonl', size: SCENARIO_02_OTHER_BRANCH.length, text: SCENARIO_02_OTHER_BRANCH };
    const f3 = { name: 'c.jsonl', size: SCENARIO_03_MIXED.length, text: SCENARIO_03_MIXED };
    const perms = [
      [f1, f2, f3],
      [f1, f3, f2],
      [f2, f1, f3],
      [f2, f3, f1],
      [f3, f1, f2],
      [f3, f2, f1],
    ];
    let baseline: string | null = null;
    for (const perm of perms) {
      const parsed = parseBatch(perm, 'en');
      const rep = analyze(parsed.events, false);
      const ev = evaluateReviewFindings(rep, { externalCandidates: parsed.externalCandidates });
      const top = selectTopNextAction(ev, rep);
      const signature = JSON.stringify({
        ids: ev.findings.map((f) => [f.id, f.status, f.tier, f.isOpen, f.reasonCode]),
        topId: top.finding?.id ?? null,
        extCount: ev.externalCandidateCount,
      });
      if (baseline === null) {
        baseline = signature;
      } else {
        expect(signature).toBe(baseline);
      }
    }
  });

  it('never leaks raw commands, paths, stderr, branches, commits, sessionIds, or tokens in ReviewFinding', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({
        cwd: '/home/secret/private-repo',
        cmd: 'pytest tests/secret.py --api-key=sk-1234567890abcdef',
        sessionId: 'Claude Code/secret-session-id',
        gitBranch: 'feat/secret-branch',
        gitCommit: 'deadbeef123456',
        output: 'TRACEBACK_SECRET_VALUE_999',
        status: 'error',
        startedAt: t,
      }),
      makeEvent({
        cwd: '/home/secret/private-repo',
        cmd: 'pytest tests/secret.py --api-key=sk-1234567890abcdef',
        sessionId: 'Claude Code/secret-session-id-2',
        gitBranch: 'main-secret-branch',
        gitCommit: 'cafe9876543210',
        output: 'ok',
        status: 'ok',
        startedAt: t + 2000,
      }),
    ]);
    const ev = evaluateReviewFindings(report);
    expect(ev.findings.every((f) => f.ruleVersion === FINDINGS_RULE_VERSION)).toBe(true);
    const json = JSON.stringify(ev);
    for (const secret of [
      '/home/secret/private-repo',
      'tests/secret.py',
      'sk-1234567890abcdef',
      'secret-session-id',
      'feat/secret-branch',
      'main-secret-branch',
      'deadbeef123456',
      'TRACEBACK_SECRET_VALUE_999',
      'secret-model-x',
    ]) {
      expect(json).not.toContain(secret);
    }

    // Safe handoff marks planned checks as future and reports externalCandidateCount safely
    const enChecklist = buildCaseHandoff(report.groups[0]!, 'checklist', { locale: 'en', externalCandidateCount: 2 }).text;
    const ruChecklist = buildCaseHandoff(report.groups[0]!, 'checklist', { locale: 'ru', externalCandidateCount: 2 }).text;
    const enPrompt = buildReportHandoff(report, getDefaultSelection(report), 'continuation_prompt', { locale: 'en', externalCandidateCount: 2 }).text;
    expect(enChecklist).toContain('planned, not yet run');
    expect(enChecklist).toContain('2 external run requests without confirmed completion results');
    expect(ruChecklist).toContain('запланировано, ещё не выполнено');
    expect(ruChecklist).toContain('2 запроса внешнего запуска');
    expect(enPrompt).toContain('Planned checks listed above have not been run yet.');
  });

  it('uses ccusage spend only as a tie-breaker within equal open tiers and preserves ProInterestPanel guarantees', () => {
    const tutorial = createPriorityTutorialDemo();
    const rep = analyze(tutorial.events, false);
    const match = matchCcusageToReport(rep, tutorial.ccusageReport);
    const ev = evaluateReviewFindings(rep);
    const topDefault = selectTopNextAction(ev, rep, match, 'default');
    const topSpend = selectTopNextAction(ev, rep, match, 'open_checks_first');
    expect(topDefault.usedCcusageTieBreak).toBe(false);
    expect(topSpend.usedCcusageTieBreak).toBe(true);
    // Higher-spend open checkout auth check rises when breaking equal tier-10 tie
    const checkoutGroup = rep.groups.find((g) => g.cmd === 'pytest tests/test_checkout_auth.py -q')!;
    expect(topSpend.groupNumber).toBe(checkoutGroup.number);

    // ProInterestPanel willingness options & safe copy text
    expect(PRO_FEEDBACK_EMAIL).toBe('ivangutenko.dev@gmail.com');
    const ruDict = getDictionary('ru');
    const enDict = getDictionary('en');
    expect(ruDict.proInterest.willingnessOptions.consider).toBe('Сообщить, когда можно купить');
    expect(ruDict.proInterest.willingnessOptions.lower).toBe('Полезно, но дороже, чем готов платить');
    expect(ruDict.proInterest.willingnessOptions.freeOnly).toBe('Достаточно Free');
    expect(enDict.proInterest.willingnessOptions.consider).toBe('Notify me when available to buy');
    const text = buildProInterestText({ dict: enDict, selectedWorkflows: ['detectNew'], willingness: 'consider' });
    expect(text).toContain(`LoopNotch ${APP_VERSION}`);
    expect(text).not.toContain('$');
  });

  it('handles large 500+ event batch deterministically with no duplicate rule cards per case', () => {
    const base = 1_700_000_000_000;
    const events: RunEvent[] = [];
    for (let i = 0; i < 600; i++) {
      events.push(
        makeEvent({
          cwd: `/proj/${i % 4}`,
          sessionId: `Claude Code/s-${i % 12}`,
          callId: `c-${i}`,
          cmd: `pytest suite_${i % 5}.py`,
          status: i % 3 === 0 ? 'error' : 'ok',
          output: i % 3 === 0 ? `err-${i % 2}` : 'ok',
          gitBranch: i % 2 === 0 ? 'feat/x' : 'main',
          startedAt: base + i * 1000,
        })
      );
    }
    const rep = analyze(events);
    const ev = evaluateReviewFindings(rep);
    const ids = ev.findings.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps distinct explicit sessions with identical callIds/timestamps separate in combined batches and still deduplicates exact copies', () => {
    const s1 = [
      JSON.stringify({ sessionId: '01-same-branch', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] } }),
      JSON.stringify({ sessionId: '01-same-branch', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }] } }),
      JSON.stringify({ sessionId: '01-same-branch', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool1', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] } }),
      JSON.stringify({ sessionId: '01-same-branch', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: '38 tests passed' }] } }),
    ].join('\n');
    const s2 = [
      JSON.stringify({ sessionId: '02-other-branch', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] } }),
      JSON.stringify({ sessionId: '02-other-branch', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }] } }),
      JSON.stringify({ sessionId: '02-other-branch', cwd: '/work/example', gitBranch: 'main', timestamp: '2026-12-17T10:01:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool1', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] } }),
      JSON.stringify({ sessionId: '02-other-branch', cwd: '/work/example', gitBranch: 'main', timestamp: '2026-12-17T10:01:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: '38 tests passed' }] } }),
    ].join('\n');
    const s3 = [
      JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] } }),
      JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool0', is_error: true, content: '2 tests failed' }] } }),
      JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool1', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }] } }),
      JSON.stringify({ sessionId: '03-mixed', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: 'job j1 queued' }] } }),
    ].join('\n');
    const s4 = [
      JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool0', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }] } }),
      JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:00:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool0', is_error: false, content: 'job j0 queued' }] } }),
      JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:00Z', type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool1', name: 'mcp__pilot__run', input: { command: ['dotnet', 'test', '--project', 'Example.Tests'], cwd: 'src' } }] } }),
      JSON.stringify({ sessionId: '04-mcp-only', cwd: '/work/example', gitBranch: 'feat/demo', timestamp: '2026-12-17T10:01:01Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', is_error: false, content: 'job j1 queued' }] } }),
    ].join('\n');

    const files = [
      { name: '01-same-branch.jsonl', text: s1, size: s1.length },
      { name: '02-other-branch.jsonl', text: s2, size: s2.length },
      { name: '03-mixed.jsonl', text: s3, size: s3.length },
      { name: '04-mcp-only.jsonl', text: s4, size: s4.length },
    ];
    const stripFileSlot = (val: unknown) =>
      JSON.parse(JSON.stringify(val, (k, v) => (k === 'fileSlot' ? undefined : v)));

    const fwdBatch = parseBatch(files, 'en');
    const revBatch = parseBatch([...files].reverse(), 'en');
    const fwdRep = analyze(fwdBatch.events, false);
    const revRep = analyze(revBatch.events, false);
    expect(fwdRep.totalRuns).toBe(5);
    expect(fwdRep.groups).toHaveLength(1);
    expect(fwdRep.groups[0]!.runs).toHaveLength(5);
    expect(fwdRep.duplicateCount).toBe(0);
    expect(fwdBatch.externalCandidates).toHaveLength(3);

    const fwdEval = evaluateReviewFindings(fwdRep, { externalCandidates: fwdBatch.externalCandidates });
    const revEval = evaluateReviewFindings(revRep, { externalCandidates: revBatch.externalCandidates });
    expect(stripFileSlot(fwdEval.findings)).toEqual(stripFileSlot(revEval.findings));
    const fwdTop = selectTopNextAction(fwdEval, fwdRep, null, 'default');
    const revTop = selectTopNextAction(revEval, revRep, null, 'default');
    expect(stripFileSlot(fwdTop)).toEqual(stripFileSlot(revTop));

    // Importing the exact same file twice still deduplicates Bash runs and external candidates
    const dupBatch = parseBatch([files[1]!, { ...files[1]!, name: '02-copy.jsonl' }], 'en');
    const dupRep = analyze(dupBatch.events, false);
    expect(dupRep.totalRuns).toBe(2);
    expect(dupRep.duplicateCount).toBe(2);
    expect(dupBatch.diagnostics[1]?.duplicateFile).toBe(true);
  });

  it('P0.3: emits open ambiguous_run_order finding with both frontier refs, skips R01/R02, and handles ambiguous_tool_result', () => {
    const t = 1_700_000_000_000;
    const makePair = (passSid: string, failSid: string) => [
      makeEvent({
        agent: 'Codex',
        sessionId: passSid,
        callId: 'c-pass',
        cwd: '/repo/amb',
        cmd: 'pytest -q',
        status: 'ok',
        output: 'ok',
        gitBranch: 'main',
        startedAt: t,
        completedAt: t + 1000,
      }),
      makeEvent({
        agent: 'Claude Code',
        sessionId: failSid,
        callId: 'c-fail',
        cwd: '/repo/amb',
        cmd: 'pytest -q',
        status: 'error',
        output: 'boom',
        gitBranch: 'feat',
        startedAt: t,
        completedAt: t + 1000,
      }),
    ];

    const eval1 = evaluateReviewFindings(analyze(makePair('a-pass', 'z-fail')));
    const eval2 = evaluateReviewFindings(analyze(makePair('z-pass', 'a-fail')));

    for (const ev of [eval1, eval2]) {
      expect(ev.findings.some((f) => f.ruleId === 'LN-R01-branch-verification')).toBe(false);
      expect(ev.findings.some((f) => f.ruleId === 'LN-R02-commit-applicability')).toBe(false);
      const r04 = ev.findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
      expect(r04.status).toBe('insufficient_data');
      expect(r04.tier).toBe(10);
      expect(r04.isOpen).toBe(true);
      expect(r04.reasonCode).toBe('ambiguous_run_order');
      expect(r04.missingDataCode).toBe('unconfirmed_chronological_order');
      expect(r04.nextActionCode).toBe('rerun_to_confirm_outcome');
      expect(r04.evidenceRefs.map((r) => r.role)).toEqual(['failure', 'pass']);
      const enText = renderFindingText(r04, 'en');
      const ruText = renderFindingText(r04, 'ru');
      expect(enText.whatIsVisible).toMatch(/equal timestamps/i);
      expect(ruText.whatIsVisible).toMatch(/одинаковые метки времени/i);
    }

    // Ambiguous tool result pairing emits ambiguous_tool_result
    const ambToolRep = analyze([
      makeEvent({
        cmd: 'pytest -q',
        status: 'unknown',
        statusReason: 'ambiguous',
        ok: null,
        completedAt: null,
        startedAt: t,
      }),
    ]);
    const ambToolEval = evaluateReviewFindings(ambToolRep);
    const r04Amb = ambToolEval.findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
    expect(r04Amb.reasonCode).toBe('ambiguous_tool_result');
    expect(r04Amb.missingDataCode).toBe('ambiguous_tool_result');
    expect(renderFindingText(r04Amb, 'en').whatIsVisible).toMatch(/multiple pending tool calls/i);
    expect(renderFindingText(r04Amb, 'ru').whatIsVisible).toMatch(/Несколько ожидающих вызовов/i);
  });

  it('P1.1: deduplicates external candidates by scopeHash+dedupeKey and prefers paired over unpaired', () => {
    const base: ExternalRunCandidate = {
      id: 'c1',
      agent: 'Claude Code',
      toolName: 'mcp__pilot__run',
      sessionHash: 'sh1',
      scopeHash: 'ext-1',
      hasParentCwd: true,
      hasExplicitCwdOverride: false,
      hasKnownParentBranch: true,
      startedAt: 1_700_000_000_000,
      completedAt: null,
      fileSlot: 1,
      callRef: 'L1',
      resultRef: null,
      outcome: 'unpaired_request',
      dedupeKey: 'shared-dedupe',
    };

    const twoScopes = deduplicateExternalCandidates([
      base,
      { ...base, id: 'c2', scopeHash: 'ext-2', fileSlot: 2 },
    ]);
    expect(twoScopes).toHaveLength(2);
    const emptyRep = analyze([]);
    const twoScopesEval = evaluateReviewFindings(emptyRep, { externalCandidates: twoScopes });
    expect(twoScopesEval.externalFindings).toHaveLength(2);

    const sameScopeDup = deduplicateExternalCandidates([
      base,
      {
        ...base,
        id: 'c3',
        outcome: 'queued',
        resultRef: 'L2',
      },
    ]);
    expect(sameScopeDup).toHaveLength(1);
    expect(sameScopeDup[0]!.outcome).toBe('queued');
    expect(sameScopeDup[0]!.resultRef).toBe('L2');
  });

  it('P1.2: avoids older/newer commit wording in different_commit_recorded EN/RU findings while keeping both evidence refs', () => {
    const t = 1_700_000_000_000;
    const rep = analyze([
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: 'aaa1111', startedAt: t }),
      makeEvent({ cmd: 'git rev-parse HEAD', status: 'ok', output: 'bbb2222', gitBranch: 'main', gitCommit: 'bbb2222', startedAt: t + 2000 }),
    ]);
    const ev = evaluateReviewFindings(rep);
    const r02 = ev.findings.find((f) => f.ruleId === 'LN-R02-commit-applicability')!;
    expect(r02.reasonCode).toBe('different_commit_recorded');
    expect(r02.evidenceRefs.map((r) => r.groupNumber)).toEqual([2, 1]);

    const en = renderFindingText(r02, 'en');
    const ru = renderFindingText(r02, 'ru');
    for (const field of [en.title, en.whatIsVisible, en.whatIsUnknown, en.whatToCheck]) {
      expect(field).not.toMatch(/\b(older|newer)\b/i);
    }
    for (const field of [ru.title, ru.whatIsVisible, ru.whatIsUnknown, ru.whatToCheck]) {
      expect(field).not.toMatch(/стар|нов(?:ый|ого|ее)/i);
    }
    expect(en.title).toContain('different commit');
    expect(en.whatIsUnknown).toContain('Commit ancestry');
    expect(ru.title).toContain('другому коммиту');
    expect(ru.whatIsUnknown).toContain('Родство коммитов');
  });

  it('P1.3: splits mixed external dispatch_error and queued receipts into separate LN-R05 findings', () => {
    const t = 1_700_000_000_000;
    const candidates: ExternalRunCandidate[] = [
      {
        id: 'e1',
        agent: 'Claude Code',
        toolName: 'mcp__pilot__run',
        sessionHash: 's1',
        scopeHash: 'sc1',
        hasParentCwd: true,
        hasExplicitCwdOverride: false,
        hasKnownParentBranch: true,
        startedAt: t,
        completedAt: t + 100,
        fileSlot: 1,
        callRef: 'L1',
        resultRef: 'L2',
        outcome: 'dispatch_error',
        dedupeKey: 'k1',
      },
      {
        id: 'e2',
        agent: 'Claude Code',
        toolName: 'mcp__pilot__run',
        sessionHash: 's1',
        scopeHash: 'sc1',
        hasParentCwd: true,
        hasExplicitCwdOverride: false,
        hasKnownParentBranch: true,
        startedAt: t + 200,
        completedAt: t + 300,
        fileSlot: 1,
        callRef: 'L3',
        resultRef: 'L4',
        outcome: 'queued',
        dedupeKey: 'k2',
      },
    ];

    const ev = evaluateReviewFindings(analyze([]), { externalCandidates: candidates });
    expect(ev.externalCandidateCount).toBe(2);
    expect(ev.externalDispatchErrorCount).toBe(1);
    expect(ev.externalFindings).toHaveLength(2);

    // observed dispatch error sorts before insufficient_data queued finding
    const [errFinding, queuedFinding] = ev.externalFindings;
    expect(errFinding!.status).toBe('observed');
    expect(errFinding!.reasonCode).toBe('external_dispatch_error');
    expect(errFinding!.missingDataCode).toBeNull();
    expect(errFinding!.metrics.dispatchErrorCount).toBe(1);
    expect(errFinding!.metrics.queuedCount).toBe(0);

    expect(queuedFinding!.status).toBe('insufficient_data');
    expect(queuedFinding!.reasonCode).toBe('external_job_queued_no_result');
    expect(queuedFinding!.metrics.dispatchErrorCount).toBe(0);
    expect(queuedFinding!.metrics.queuedCount).toBe(1);

    const errEn = renderFindingText(errFinding!, 'en');
    const errRu = renderFindingText(errFinding!, 'ru');
    expect(errEn.whatIsVisible).toContain('did not enter execution');
    expect(errEn.missingDataNote).toBeNull();
    expect(errRu.whatIsVisible).toContain('не были переданы на выполнение');
    expect(errRu.missingDataNote).toBeNull();

    const qEn = renderFindingText(queuedFinding!, 'en');
    const qRu = renderFindingText(queuedFinding!, 'ru');
    expect(qEn.whatIsVisible).toContain('these recorded request(s) only');
    expect(qRu.whatIsVisible).toContain('только для этих записанных запросов');
  });
});

describe('LoopNotch 0.5.0 r3 evidence integrity (recovery refs & exit code 0 honesty)', () => {
  const EXIT_ZERO_EN_RE = /\b(?:exit\s*(?:code\s*)?0|exited\s*(?:with\s*(?:code\s*)?)?0)\b/i;
  const EXIT_ZERO_RU_RE = /код(?:ом)?(?:\s+завершения)?\s*0\b/i;

  function expectNoExitZeroClaims(text: string, locale: 'en' | 'ru', context: string) {
    if (locale === 'en') {
      expect(text, context).not.toMatch(EXIT_ZERO_EN_RE);
    } else {
      expect(text, context).not.toMatch(EXIT_ZERO_RU_RE);
    }
  }

  function claudeBash(
    sessionId: string,
    callId: string,
    isError: boolean | undefined,
    content: string,
    ts: { start: string; end: string },
    gitBranch?: string | null,
    cmd = 'dotnet test --project Example.Tests'
  ): string {
    const meta = gitBranch === undefined ? {} : { gitBranch };
    const result: { is_error?: boolean; content: string } = { content };
    if (isError !== undefined) result.is_error = isError;
    return [
      JSON.stringify({
        sessionId,
        cwd: '/work/example',
        ...meta,
        timestamp: ts.start,
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: callId, name: 'Bash', input: { command: cmd } }],
        },
      }),
      JSON.stringify({
        sessionId,
        cwd: '/work/example',
        ...meta,
        timestamp: ts.end,
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: callId, ...result }],
        },
      }),
    ].join('\n');
  }

  it('Issue 1: two-passes points LN-R01 to confirming PASS A (L3), keeping group.last as PASS B (L5)', () => {
    const raw = [
      claudeBash('s0', 't0', true, '1 failed', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('s1', 't1', false, '1 passed', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, 'feat/a'),
      claudeBash('s2', 't2', false, '1 passed', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/b'),
    ].join('\n');
    const parsed = parseLogContent(raw, 1, 'two-passes.jsonl', 0, 'en');
    const report = analyze(parsed.events);
    const group = report.groups[0]!;
    expect(group.runs).toHaveLength(3);
    expect(group.last.callRef).toBe('Строка 5');
    expect(group.last.gitBranch).toBe('feat/b');

    const ev = evaluateReviewFindings(report);
    const r01 = ev.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(r01.status).toBe('not_found');
    expect(r01.isOpen).toBe(false);
    expect(r01.reasonCode).toBe('same_branch_recovery_observed');
    expect(r01.evidenceRefs.map((r) => ({ runIndex: r.runIndex, callRef: r.callRef, role: r.role }))).toEqual([
      { runIndex: 0, callRef: 'Строка 1', role: 'failure' },
      { runIndex: 1, callRef: 'Строка 3', role: 'pass' },
    ]);
  });

  it('Issue 1: multiple, two-fail, and no-meta emit exact confirming evidence refs', () => {
    const multipleRaw = [
      claudeBash('s0', 't0', true, '1 failed', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('s1', 't1', false, '1 passed', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, 'feat/b'),
      claudeBash('s2', 't2', false, '1 passed', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/a'),
    ].join('\n');
    const multipleEv = evaluateReviewFindings(analyze(parseLogContent(multipleRaw, 1, 'multiple.jsonl').events));
    const multipleR01 = multipleEv.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(multipleR01.reasonCode).toBe('same_branch_recovery_observed');
    expect(multipleR01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 1', role: 'failure' },
      { callRef: 'Строка 5', role: 'pass' },
    ]);

    const twoFailRaw = [
      claudeBash('s0', 't0', true, '1 failed', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('s1', 't1', true, '1 failed', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, 'feat/b'),
      claudeBash('s2', 't2', false, '1 passed', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/a'),
    ].join('\n');
    const twoFailEv = evaluateReviewFindings(analyze(parseLogContent(twoFailRaw, 1, 'two-fail.jsonl').events));
    const twoFailR01 = twoFailEv.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(twoFailR01.reasonCode).toBe('pass_on_different_branch');
    expect(twoFailR01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 3', role: 'failure' },
      { callRef: 'Строка 5', role: 'pass' },
    ]);

    const noMetaRaw = [
      claudeBash('s0', 't0', true, '1 failed', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, null),
      claudeBash('s1', 't1', false, '1 passed', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, null),
    ].join('\n');
    const noMetaEv = evaluateReviewFindings(analyze(parseLogContent(noMetaRaw, 1, 'no-meta.jsonl').events));
    const noMetaR01 = noMetaEv.findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(noMetaR01.status).toBe('insufficient_data');
    expect(noMetaR01.isOpen).toBe(false);
    expect(noMetaR01.reasonCode).toBe('both_branches_unknown');
    expect(noMetaR01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 1', role: 'failure' },
      { callRef: 'Строка 3', role: 'pass' },
    ]);
  });

  it('Issue 1: multi-branch full recovery pairs each failing branch with its own pass and omits unrelated later pass', () => {
    const raw = [
      claudeBash('s0', 't0', true, 'fail a', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('s1', 't1', true, 'fail b', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, 'feat/b'),
      claudeBash('s2', 't2', false, 'pass a', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/a'),
      claudeBash('s3', 't3', false, 'pass b', { start: '2026-12-17T10:03:00Z', end: '2026-12-17T10:03:00Z' }, 'feat/b'),
      claudeBash('s4', 't4', false, 'pass c', { start: '2026-12-17T10:04:00Z', end: '2026-12-17T10:04:00Z' }, 'feat/c'),
    ].join('\n');
    const report = analyze(parseLogContent(raw, 1, 'multi-full.jsonl').events);
    const group = report.groups[0]!;
    const r01 = evaluateReviewFindings(report).findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(r01.reasonCode).toBe('same_branch_recovery_observed');
    expect(r01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 1', role: 'failure' },
      { callRef: 'Строка 5', role: 'pass' },
      { callRef: 'Строка 3', role: 'failure' },
      { callRef: 'Строка 7', role: 'pass' },
    ]);
    expect(r01.evidenceRefs.some((r) => r.callRef === 'Строка 9')).toBe(false);
    // Verify zero cross-branch pairs
    for (let i = 0; i < r01.evidenceRefs.length; i += 2) {
      const failBranch = group.runs[r01.evidenceRefs[i]!.runIndex!]!.gitBranch;
      const passBranch = group.runs[r01.evidenceRefs[i + 1]!.runIndex!]!.gitBranch;
      expect(failBranch).toBe(passBranch);
    }
  });

  it('Issue 1: intermediate unknown-branch PASS, multi-branch pass/error unknown, and same-session equal-timestamp tie-break', () => {
    // Intermediate unknown-branch PASS followed by later different-branch PASS
    const interRaw = [
      claudeBash('s0', 't0', true, 'fail a', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('s1', 't1', false, 'pass null', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, null),
      claudeBash('s2', 't2', false, 'pass b', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/b'),
    ].join('\n');
    const interReport = analyze(parseLogContent(interRaw, 1, 'inter.jsonl').events);
    expect(interReport.groups[0]!.last.callRef).toBe('Строка 5');
    expect(interReport.groups[0]!.last.gitBranch).toBe('feat/b');
    const interR01 = evaluateReviewFindings(interReport).findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(interR01.reasonCode).toBe('pass_branch_unknown');
    expect(interR01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 1', role: 'failure' },
      { callRef: 'Строка 3', role: 'pass' },
    ]);

    // Multi-branch pass_branch_unknown: FAIL A [L1], PASS null [L3], FAIL C [L5], PASS C [L7]
    const multiPassUnkRaw = [
      claudeBash('s0', 't0', true, 'fail a', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('s1', 't1', false, 'pass null', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, null),
      claudeBash('s2', 't2', true, 'fail c', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/c'),
      claudeBash('s3', 't3', false, 'pass c', { start: '2026-12-17T10:03:00Z', end: '2026-12-17T10:03:00Z' }, 'feat/c'),
    ].join('\n');
    const multiPassUnkR01 = evaluateReviewFindings(
      analyze(parseLogContent(multiPassUnkRaw, 1, 'multi-pass-unk.jsonl').events)
    ).findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(multiPassUnkR01.reasonCode).toBe('pass_branch_unknown');
    expect(multiPassUnkR01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 1', role: 'failure' },
      { callRef: 'Строка 3', role: 'pass' },
    ]);

    // Multi-branch error_branch_unknown: FAIL null [L1], FAIL A [L3], PASS A [L5]
    const multiErrUnkRaw = [
      claudeBash('s0', 't0', true, 'fail null', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, null),
      claudeBash('s1', 't1', true, 'fail a', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, 'feat/a'),
      claudeBash('s2', 't2', false, 'pass a', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/a'),
    ].join('\n');
    const multiErrUnkR01 = evaluateReviewFindings(
      analyze(parseLogContent(multiErrUnkRaw, 1, 'multi-err-unk.jsonl').events)
    ).findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(multiErrUnkR01.reasonCode).toBe('error_branch_unknown');
    expect(multiErrUnkR01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 1', role: 'failure' },
      { callRef: 'Строка 5', role: 'pass' },
    ]);

    // Same-session equal-timestamp proven order (reversed callIds to verify order keys, not lexicographic callId)
    const eqTsRaw = [
      claudeBash('same-s', 'zzz-fail', true, 'fail a', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('same-s', 'aaa-pass', false, 'pass a', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('other-s', 'bbb-pass', false, 'pass b', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, 'feat/b'),
    ].join('\n');
    const eqTsR01 = evaluateReviewFindings(
      analyze(parseLogContent(eqTsRaw, 1, 'eq-ts.jsonl').events)
    ).findings.find((f) => f.ruleId === 'LN-R01-branch-verification')!;
    expect(eqTsR01.reasonCode).toBe('same_branch_recovery_observed');
    expect(eqTsR01.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 1', role: 'failure' },
      { callRef: 'Строка 3', role: 'pass' },
    ]);
  });

  it('Issue 1: LN-R03 resolved_after_failure points to PASS A (not PASS B) and qualifies missing branch metadata', () => {
    const sameBranchRaw = [
      claudeBash('s0', 't0', true, 'same error', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, 'feat/a'),
      claudeBash('s1', 't1', true, 'same error', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, 'feat/a'),
      claudeBash('s2', 't2', false, '1 passed', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, 'feat/a'),
      claudeBash('s3', 't3', false, '1 passed', { start: '2026-12-17T10:03:00Z', end: '2026-12-17T10:03:00Z' }, 'feat/b'),
    ].join('\n');
    const sameR03 = evaluateReviewFindings(
      analyze(parseLogContent(sameBranchRaw, 1, 'r03-same.jsonl').events)
    ).findings.find((f) => f.ruleId === 'LN-R03-repeated-failure')!;
    expect(sameR03.reasonCode).toBe('resolved_after_failure');
    expect(sameR03.metrics.branchConfirmed).toBe(true);
    expect(sameR03.evidenceRefs.map((r) => ({ callRef: r.callRef, role: r.role }))).toEqual([
      { callRef: 'Строка 3', role: 'failure' },
      { callRef: 'Строка 5', role: 'pass' },
    ]);

    const noMetaRaw = [
      claudeBash('s0', 't0', true, 'same error', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:00Z' }, null),
      claudeBash('s1', 't1', true, 'same error', { start: '2026-12-17T10:01:00Z', end: '2026-12-17T10:01:00Z' }, null),
      claudeBash('s2', 't2', false, '1 passed', { start: '2026-12-17T10:02:00Z', end: '2026-12-17T10:02:00Z' }, null),
    ].join('\n');
    const noMetaR03 = evaluateReviewFindings(
      analyze(parseLogContent(noMetaRaw, 1, 'r03-nometa.jsonl').events)
    ).findings.find((f) => f.ruleId === 'LN-R03-repeated-failure')!;
    expect(noMetaR03.reasonCode).toBe('resolved_after_failure');
    expect(noMetaR03.metrics.branchConfirmed).toBe(false);
    expect(renderFindingText(noMetaR03, 'en').whatIsVisible).toBe(
      'Earlier failure(s) were followed by a passing run, but missing Git branch metadata prevents proving same-branch recovery.'
    );
    expect(renderFindingText(noMetaR03, 'ru').whatIsVisible).toBe(
      'После более ранних ошибок зафиксирован успешный запуск, но отсутствие метаданных ветки Git не позволяет доказать восстановление на той же ветке.'
    );
  });

  it('Issue 2: covers all 5 exit-code control cases in EN and RU', () => {
    // 1. Explicit numeric exit code 0 (Codex / OpenCode / Antigravity)
    const codexZero = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'cx-0', cwd: '/work/example', git: { branch: 'feat/a' } } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c0', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c0', output: JSON.stringify({ output: 'ok', metadata: { exit_code: 0 } }) } }),
    ].join('\n');
    const opZero = JSON.stringify({
      info: { id: 'op-0', directory: '/work/example' },
      messages: [
        {
          info: { role: 'assistant', time: { created: 1_700_000_000_000 } },
          parts: [
            {
              type: 'tool',
              tool: 'shell',
              callID: 'op0',
              state: { status: 'completed', metadata: { exit: 0 }, output: 'ok', input: { command: 'pytest -q' } },
            },
          ],
        },
      ],
    });
    const agZero = [
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-17T10:00:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'pytest -q', Cwd: '/work/example' } }] }),
      JSON.stringify({ step_index: 2, type: 'RUN_COMMAND', status: 'DONE', created_at: '2026-12-17T10:00:01Z', content: 'Command exited with code 0.\n\nCommand output:\nok' }),
    ].join('\n');
    for (const [label, raw] of [['codex', codexZero], ['opencode', opZero], ['antigravity', agZero]] as const) {
      const parsed = parseLogContent(raw, 1, `${label}.jsonl`);
      expect(parsed.events[0]!.status, label).toBe('ok');
      expect(parsed.events[0]!.statusReason, label).toBe('exit_zero');
      const r04 = evaluateReviewFindings(analyze(parsed.events)).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
      expect(r04.reasonCode, label).toBe('latest_run_passed_exit_zero');
      expect(renderFindingText(r04, 'en').whatIsVisible, label).toContain('exit code 0');
      expect(renderFindingText(r04, 'ru').whatIsVisible, label).toContain('с кодом 0');
    }

    // 2. Non-zero numeric exit code (Codex exit_code: 1)
    const codexFail = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'cx-1', cwd: '/work/example', git: { branch: 'feat/a' } } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: '1 failed', metadata: { exit_code: 1 } }) } }),
    ].join('\n');
    const codexFailParsed = parseLogContent(codexFail, 1, 'codex-fail.jsonl');
    expect(codexFailParsed.events[0]!.status).toBe('error');
    expect(codexFailParsed.events[0]!.statusReason).toBe('exit_nonzero');
    const codexFailR04 = evaluateReviewFindings(analyze(codexFailParsed.events)).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
    expect(codexFailR04.isOpen).toBe(true);
    expect(codexFailR04.status).toBe('observed');
    for (const locale of ['en', 'ru'] as const) {
      const t = renderFindingText(codexFailR04, locale);
      for (const field of [t.title, t.condition, t.whatIsVisible, t.whatIsUnknown, t.whatToCheck]) {
        expectNoExitZeroClaims(field, locale, `codex-fail ${locale}`);
      }
    }

    // 3. Claude Code is_error: false without numeric exit code
    const claudeOkRaw = claudeBash('c-ok', 't0', false, '1 passed', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' }, null);
    const claudeOkParsed = parseLogContent(claudeOkRaw, 1, 'claude-ok.jsonl');
    expect(claudeOkParsed.events[0]!.status).toBe('ok');
    expect(claudeOkParsed.events[0]!.ok).toBe(true);
    expect(claudeOkParsed.events[0]!.statusReason).toBe('tool_ok');
    const claudeOkEv = evaluateReviewFindings(analyze(claudeOkParsed.events));
    const claudeOkR04 = claudeOkEv.findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
    const claudeOkR02 = claudeOkEv.findings.find((f) => f.ruleId === 'LN-R02-commit-applicability')!;
    expect(claudeOkR04.reasonCode).toBe('latest_run_passed');
    expect(claudeOkR02.reasonCode).toBe('version_metadata_missing');
    for (const locale of ['en', 'ru'] as const) {
      for (const finding of [claudeOkR04, claudeOkR02]) {
        const rendered = renderFindingText(finding, locale);
        for (const field of [rendered.title, rendered.condition, rendered.whatIsVisible, rendered.whatIsUnknown, rendered.whatToCheck]) {
          expectNoExitZeroClaims(field, locale, `${finding.ruleId} ${locale}`);
        }
      }
    }

    // 4. Missing status (Claude without is_error, Codex without exit code)
    const claudeMissing = claudeBash('c-miss', 't0', undefined, 'some output', { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' }, 'feat/a');
    const codexMissing = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'cx-miss', cwd: '/work/example' } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'cm', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'cm', output: 'unavailable' } }),
    ].join('\n');
    for (const [label, raw] of [['claude-missing', claudeMissing], ['codex-missing', codexMissing]] as const) {
      const parsed = parseLogContent(raw, 1, `${label}.jsonl`);
      expect(parsed.events[0]!.status, label).toBe('unknown');
      expect(parsed.events[0]!.statusReason, label).toBe('missing_status');
      const r04 = evaluateReviewFindings(analyze(parsed.events)).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
      expect(r04.isOpen, label).toBe(true);
      expect(r04.reasonCode, label).toBe('missing_exit_status');
    }

    // 5. External receipt (mcp__pilot__run with is_error: false and job j1 queued)
    const extRaw = claudePair(
      'ext-s',
      'ext0',
      'mcp__pilot__run',
      { command: ['pytest', '-q'] },
      { is_error: false, content: 'job j1 queued' },
      { start: '2026-12-17T10:00:00Z', end: '2026-12-17T10:00:01Z' },
      { gitBranch: 'feat/a' }
    );
    const extParsed = parseLogContent(extRaw, 1, 'ext.jsonl');
    expect(extParsed.events).toHaveLength(0);
    expect(extParsed.externalCandidates).toHaveLength(1);
    expect(extParsed.externalCandidates[0]!.outcome).toBe('queued');
    const extEv = evaluateReviewFindings(analyze(extParsed.events), { externalCandidates: extParsed.externalCandidates });
    expect(extEv.externalFindings).toHaveLength(1);
    expect(extEv.externalFindings[0]!.ruleId).toBe('LN-R05-external-unconfirmed');
    expect(extEv.externalFindings[0]!.isOpen).toBe(true);
    expect(extEv.externalFindings[0]!.status).toBe('insufficient_data');
  });
});

describe('Claude Code Bash cwd mismatch review findings', () => {
  const mkRaw = (cwd2: string, cmd = 'npm test') =>
    [
      JSON.stringify({
        sessionId: 'demo',
        type: 'assistant',
        cwd: '/project',
        timestamp: '2026-01-01T01:01:01.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a', input: { command: cmd } }] },
      }),
      JSON.stringify({
        sessionId: 'demo',
        type: 'user',
        cwd: '/project',
        timestamp: '2026-01-01T01:01:02.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false, content: 'ok' }] },
      }),
      JSON.stringify({
        sessionId: 'demo',
        type: 'assistant',
        cwd: '/project',
        timestamp: '2026-01-01T01:01:03.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'b', input: { command: cmd } }] },
      }),
      JSON.stringify({
        sessionId: 'demo',
        type: 'user',
        cwd: cwd2,
        timestamp: '2026-01-01T01:01:04.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'CANARY_ERR' }] },
      }),
    ].join('\n');

  it('produces observed LN-R04 on control.jsonl and insufficient_data later_call_cwd_mismatch on mismatch.jsonl', () => {
    const ctrl = parseLogContent(mkRaw('/project'), 1, 'control.jsonl');
    const ctrlRep = analyze(ctrl.events, false, { cwdMismatchCalls: ctrl.cwdMismatchCandidates });
    const ctrlEval = evaluateReviewFindings(ctrlRep);
    const ctrlR04 = ctrlEval.findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
    expect(ctrlR04.status).toBe('observed');
    expect(ctrlR04.reasonCode).toBe('latest_run_failed');
    expect(ctrlR04.tier).toBe(10);

    const mis = parseLogContent(mkRaw('/elsewhere'), 1, 'mismatch.jsonl');
    const misRep = analyze(mis.events, false, { cwdMismatchCalls: mis.cwdMismatchCandidates });
    const misEval = evaluateReviewFindings(misRep);
    const misR04 = misEval.findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
    expect(misR04.status).toBe('insufficient_data');
    expect(misR04.reasonCode).toBe('later_call_cwd_mismatch');
    expect(misR04.tier).toBe(20);
    expect(misR04.isOpen).toBe(true);
    expect(misR04.evidenceRefs.map((r) => [r.kind, r.callRef, r.role])).toEqual([
      ['run', 'Строка 1', 'pass'],
      ['unlinked_call', 'Строка 3', 'unlinked_call'],
    ]);

    const top = selectTopNextAction(misEval, misRep);
    expect(top.kind).toBe('open_finding');
    expect(top.finding?.id).toBe(misR04.id);

    const ruText = renderFindingText(misR04, 'ru');
    const enText = renderFindingText(misR04, 'en');
    expect(ruText.title).toContain('позже запрошена та же проверка');
    expect(enText.title).toContain('same check requested later');
    expect(JSON.stringify(misEval)).not.toContain('/project');
    expect(JSON.stringify(misEval)).not.toContain('/elsewhere');
    expect(JSON.stringify(misEval)).not.toContain('npm test');
    expect(JSON.stringify(misEval)).not.toContain('CANARY_ERR');
  });

  it('uses command wording for non-verifiers, honest wording for ambiguous order, and never hides confirmed errors', () => {
    const t = Date.parse('2026-01-01T01:01:00Z');
    const nonVerify = analyze(
      [makeEvent({ agent: 'Claude Code', sessionId: 'Claude Code/s1', cwd: '/p', cmd: 'echo hello', status: 'ok', ok: true, startedAt: t, completedAt: t + 1000 })],
      false,
      {
        cwdMismatchCalls: [
          { agent: 'Claude Code', sessionId: 'Claude Code/s1', callId: 'b', cwd: '/p', cmd: 'echo hello', startedAt: t + 2000, fileSlot: 1, callRef: 'Строка 3' },
        ],
      }
    );
    const nvR04 = evaluateReviewFindings(nonVerify).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
    expect(nvR04.tier).toBe(40);
    expect(renderFindingText(nvR04, 'ru').title).not.toMatch(/проверк|тест/i);
    expect(renderFindingText(nvR04, 'en').title).not.toMatch(/\bcheck\b|\btest\b/i);

    const amb = analyze(
      [makeEvent({ agent: 'Claude Code', sessionId: 'Claude Code/s1', cwd: '/p', cmd: 'npm test', status: 'ok', ok: true, startedAt: t, completedAt: t + 5000 })],
      false,
      {
        cwdMismatchCalls: [
          { agent: 'Claude Code', sessionId: 'Claude Code/s1', callId: 'b', cwd: '/p', cmd: 'npm test', startedAt: t + 2000, fileSlot: 1, callRef: 'Строка 3' },
        ],
      }
    );
    const ambR04 = evaluateReviewFindings(amb).findings.find((f) => f.ruleId === 'LN-R04-unconfirmed-outcome')!;
    expect(ambR04.reasonCode).toBe('unlinked_cwd_mismatch_ambiguous_order');
    expect(renderFindingText(ambR04, 'ru').title).toContain('порядок неясен');
    expect(renderFindingText(ambR04, 'ru').title).not.toMatch(/позже/i);
    expect(renderFindingText(ambR04, 'en').title).toContain('order ambiguous');
    expect(renderFindingText(ambR04, 'en').title).not.toMatch(/\blater\b/i);

    // Confirmed error (tier 10) always beats cwd mismatch (tier 20)
    const errPlusMismatch = analyze(
      [
        makeEvent({ agent: 'Claude Code', sessionId: 'Claude Code/s1', callId: 'ok1', cwd: '/p', cmd: 'npm test', status: 'ok', ok: true, startedAt: t, completedAt: t + 1000 }),
        makeEvent({ agent: 'Claude Code', sessionId: 'Claude Code/s1', callId: 'err1', cwd: '/p', cmd: 'npm run lint', status: 'error', ok: false, startedAt: t, completedAt: t + 1000 }),
      ],
      false,
      {
        cwdMismatchCalls: [
          { agent: 'Claude Code', sessionId: 'Claude Code/s1', callId: 'm2', cwd: '/p', cmd: 'npm test', startedAt: t + 2000, fileSlot: 1, callRef: 'Строка 5' },
        ],
      }
    );
    const emEval = evaluateReviewFindings(errPlusMismatch);
    const top = selectTopNextAction(emEval, errPlusMismatch);
    expect(top.finding?.status).toBe('observed');
    expect(top.finding?.reasonCode).toBe('single_run_failed');
  });
});

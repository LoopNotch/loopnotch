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

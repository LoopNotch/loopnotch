/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { parseBatch, parseLogContent } from '../src/adapters';
import { isOpenVerificationGroup } from '../src/ccusage/index';
import { analyze, isProvablyAfter, stripRawOutputsForUi } from '../src/core/analyze';
import {
  applyGitStateTracking,
  isBranchInvalidatingEvent,
  isCommitInvalidatingEvent,
} from '../src/core/gitState';
import { LIMITS, type AgentName, type RunEvent, type RunStatus } from '../src/core/types';
import { isVerificationCommand } from '../src/core/verifyCmd';
import { buildCaseHandoff, buildReportHandoff, getDefaultSelection } from '../src/handoff/index';
import {
  getFilterCounts,
  getVerifiedCheckDisplayState,
  isUnconfirmedRecoveryBranch,
  matchesCaseFilter,
} from '../src/ui/utils';

function makeEvent(overrides: Partial<RunEvent> = {}): RunEvent {
  const startedAt = overrides.startedAt ?? 1_700_000_000_000;
  const status: RunStatus = overrides.status ?? 'ok';
  return {
    agent: 'Codex',
    sessionId: 'sess-1',
    callId: `call-${startedAt}-${Math.random().toString(36).slice(2, 7)}`,
    cwd: '/repo/app',
    cmd: 'pytest -q',
    startedAt,
    completedAt: startedAt + 1000,
    t: startedAt,
    status,
    statusReason: status === 'ok' ? 'exit_zero' : status === 'error' ? 'exit_nonzero' : status === 'canceled' ? 'canceled' : 'missing_status',
    ok: status === 'ok' ? true : status === 'error' ? false : null,
    output: status === 'error' ? 'AssertionError: failed' : 'ok',
    outputTruncated: false,
    model: 'gpt-5',
    fileSlot: 1,
    fileName: 'session.jsonl',
    callRef: 'Строка 10',
    resultRef: 'Строка 11',
    ...overrides,
  };
}

describe('analyze', () => {
  it('returns empty report for empty input', () => {
    const report = analyze([]);
    expect(report.groups).toEqual([]);
    expect(report.projects).toEqual([]);
    expect(report.totalRuns).toBe(0);
    expect(report.overallStatus).toBe('empty');
  });

  it('sorts chronologically with tie-breakers and deduplicates exact copies', () => {
    const t = 1_700_000_000_000;
    const e1 = makeEvent({
      agent: 'Codex',
      sessionId: 's1',
      callId: 'c1',
      startedAt: t + 2000,
      completedAt: t + 3000,
      fileSlot: 2,
      callRef: 'Строка 20',
      status: 'ok',
    });
    const e2 = makeEvent({
      agent: 'Codex',
      sessionId: 's1',
      callId: 'c2',
      startedAt: t + 1000,
      completedAt: t + 2000,
      fileSlot: 1,
      callRef: 'Строка 10',
      status: 'error',
      output: 'boom',
    });
    const dupOfE2 = makeEvent({
      ...e2,
      fileSlot: 3,
      callRef: 'Строка 99',
    });

    const report = analyze([e1, dupOfE2, e2]);
    expect(report.duplicateCount).toBe(1);
    expect(report.totalRuns).toBe(2);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]!.runs[0]!.callId).toBe('c2');
    expect(report.groups[0]!.runs[1]!.callId).toBe('c1');
  });

  it('isolates projects by cwd and unknown cwd by sessionId unless join=true', () => {
    const t = 1_700_000_000_000;
    const events = [
      makeEvent({ cwd: '/proj-a', sessionId: 's1', cmd: 'npm test', startedAt: t }),
      makeEvent({ cwd: '/proj-b', sessionId: 's2', cmd: 'npm test', startedAt: t + 1000 }),
      makeEvent({ cwd: '', sessionId: 's3', cmd: 'npm test', startedAt: t + 2000 }),
      makeEvent({ cwd: '', sessionId: 's4', cmd: 'npm test', startedAt: t + 3000 }),
    ];

    const isolated = analyze(events, false);
    expect(isolated.projects).toHaveLength(4);
    expect(isolated.groups).toHaveLength(4);
    expect(isolated.projects[0]!.scopeKind).toBe('cwd');
    expect(isolated.projects[2]!.scopeKind).toBe('session');
    expect(isolated.projects[2]!.cwdDisplay).toBeNull();
    expect(isolated.joinMode).toBe(false);

    const joined = analyze(events, true);
    expect(joined.projects).toHaveLength(1);
    expect(joined.projects[0]!.scopeKind).toBe('joined');
    expect(joined.groups).toHaveLength(1);
    expect(joined.groups[0]!.runs).toHaveLength(4);
    expect(joined.joinMode).toBe(true);
  });

  it('tracks conservative verification checks per project and backfills groupNumber', () => {
    const t = 1_700_000_000_000;
    const events = [
      makeEvent({
        cwd: '/proj',
        sessionId: 's1',
        cmd: 'echo pytest should be ignored',
        status: 'ok',
        startedAt: t,
      }),
      makeEvent({
        cwd: '/proj',
        sessionId: 's1',
        cmd: 'pytest && ls',
        status: 'ok',
        startedAt: t + 1000,
      }),
      makeEvent({
        cwd: '/proj',
        sessionId: 's1',
        cmd: 'cargo clippy --all',
        status: 'ok',
        startedAt: t + 2000,
        agent: 'Claude Code',
      }),
      makeEvent({
        cwd: '/proj',
        sessionId: 's2',
        cmd: 'npm run build',
        status: 'error',
        output: 'Build error',
        startedAt: t + 3000,
      }),
      makeEvent({
        cwd: '/proj',
        sessionId: 's3',
        cmd: 'npm run build',
        status: 'error',
        output: 'Build error',
        startedAt: t + 4000,
      }),
      makeEvent({
        cwd: '/other-proj',
        sessionId: 's4',
        cmd: 'go test ./...',
        status: 'error',
        output: 'fail',
        startedAt: t + 5000,
      }),
    ];

    const report = analyze(events);
    const buildGroup = report.groups.find((g) => g.cmd === 'npm run build')!;
    const clippyGroup = report.groups.find((g) => g.cmd === 'cargo clippy --all')!;
    const otherGroup = report.groups.find((g) => g.cmd === 'go test ./...')!;

    expect(buildGroup.number).toBe(1);
    expect(clippyGroup.number).toBeGreaterThan(1);
    expect(buildGroup.runs[0]!.previousCheck).toBeTruthy();
    expect(buildGroup.runs[0]!.previousCheck!.cmd).toBe('cargo clippy --all');
    expect(buildGroup.runs[0]!.previousCheck!.groupNumber).toBe(clippyGroup.number);
    expect(buildGroup.projectLastVerifiedCheck?.groupNumber).toBe(clippyGroup.number);
    expect(otherGroup.runs[0]!.previousCheck).toBeNull();
    expect(otherGroup.projectLastVerifiedCheck).toBeNull();
  });

  it('recognizes all verification command patterns while rejecting chains and echo', () => {
    const t = 1_700_000_000_000;
    const validCmds = [
      'pytest',
      'npx vitest run',
      'jest',
      'tsc --noEmit',
      'ruff check .',
      'eslint src',
      'mypy src',
      'flake8',
      'python -m unittest',
      'bundle exec rspec',
      'vendor/bin/phpunit',
      'npm test',
      'npm run check',
      'npm run lint',
      'npm run build',
      'npm run typecheck',
      'npm run test:unit-1',
      'cargo test',
      'cargo check',
      'cargo build',
      'go vet ./...',
      'go build ./...',
      'dotnet test',
      'dotnet build',
    ];

    for (let i = 0; i < validCmds.length; i++) {
      const cmd = validCmds[i]!;
      const rep = analyze([
        makeEvent({ cmd, status: 'ok', startedAt: t }),
        makeEvent({ cmd: 'deploy', status: 'error', startedAt: t + 1000 }),
      ]);
      expect(rep.projects[0]!.lastVerifiedCheck?.cmd, cmd).toBe(cmd);
    }

    const rejectedCmds = [
      'echo pytest',
      'pytest; ls',
      'pytest | cat',
      'pytest &',
      'git status',
    ];

    for (const cmd of rejectedCmds) {
      const rep = analyze([
        makeEvent({ cmd, status: 'ok', startedAt: t }),
        makeEvent({ cmd: 'deploy', status: 'error', startedAt: t + 1000 }),
      ]);
      expect(rep.projects[0]!.lastVerifiedCheck, cmd).toBeNull();
    }
  });

  it('assigns errorClusterId only for clusters >= 2 and ignores empty, truncated, or oversized outputs', () => {
    const t = 1_700_000_000_000;
    const big = 'x'.repeat(LIMITS.MAX_ERROR_MATCH_CHARS + 1);
    const report = analyze([
      makeEvent({ sessionId: 's1', cmd: 'cmd1', status: 'error', output: 'ErrA', startedAt: t }),
      makeEvent({ sessionId: 's2', cmd: 'cmd1', status: 'error', output: 'ErrA', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's3', cmd: 'cmd1', status: 'error', output: 'ErrB', startedAt: t + 2000 }),
      makeEvent({ sessionId: 's4', cmd: 'cmd1', status: 'error', output: 'ErrC', startedAt: t + 3000 }),
      makeEvent({ sessionId: 's5', cmd: 'cmd1', status: 'error', output: 'ErrC', startedAt: t + 4000 }),
      makeEvent({ sessionId: 's6', cmd: 'cmd1', status: 'error', output: '', startedAt: t + 5000 }),
      makeEvent({ sessionId: 's7', cmd: 'cmd1', status: 'error', output: 'ErrA', outputTruncated: true, startedAt: t + 6000 }),
      makeEvent({ sessionId: 's8', cmd: 'cmd1', status: 'error', output: big, startedAt: t + 7000 }),
    ]);

    const g = report.groups[0]!;
    expect(g.match).toBe(true);
    expect(g.matchedErrorCount).toBe(4);
    expect(g.distinctErrorCount).toBe(3); // ErrA, ErrB, ErrC
    expect(g.hasEmptyError).toBe(true);
    expect(g.hasTruncatedError).toBe(true);
    expect(g.hasTooLargeError).toBe(true);

    expect(g.runs[0]!.errorClusterId).toBe(1);
    expect(g.runs[1]!.errorClusterId).toBe(1);
    expect(g.runs[2]!.errorClusterId).toBeNull();
    expect(g.runs[3]!.errorClusterId).toBe(2);
    expect(g.runs[4]!.errorClusterId).toBe(2);
    expect(g.runs[5]!.errorClusterId).toBeNull();
    expect(g.runs[6]!.errorClusterId).toBeNull();
    expect(g.runs[7]!.errorClusterId).toBeNull();
    expect(g.runs[7]!.outputPreview!.length).toBe(LIMITS.ERROR_PREVIEW_CHARS);
  });

  it('classifies and sorts all 9 classifications by exact priority order and never flags routine_success as wasted', () => {
    const t = 1_700_000_000_000;
    const events: RunEvent[] = [
      // routine_success (80)
      makeEvent({ cmd: 'git status', sessionId: 's1', status: 'ok', startedAt: t + 100 }),
      makeEvent({ cmd: 'git status', sessionId: 's2', status: 'ok', startedAt: t + 200 }),
      // single_run (90)
      makeEvent({ cmd: 'ls -la', sessionId: 's1', status: 'ok', startedAt: t + 300 }),
      // recovered_after_error without match (65)
      makeEvent({ cmd: 'build-1', sessionId: 's1', status: 'error', output: 'e1', startedAt: t + 400 }),
      makeEvent({ cmd: 'build-1', sessionId: 's1', status: 'ok', startedAt: t + 500 }),
      // recovered_after_error with match (60)
      makeEvent({ cmd: 'build-2', sessionId: 's1', status: 'error', output: 'same', startedAt: t + 600 }),
      makeEvent({ cmd: 'build-2', sessionId: 's1', status: 'error', output: 'same', startedAt: t + 700 }),
      makeEvent({ cmd: 'build-2', sessionId: 's1', status: 'ok', startedAt: t + 800 }),
      // canceled_latest (50)
      makeEvent({ cmd: 'slow-cmd', sessionId: 's1', status: 'ok', startedAt: t + 900 }),
      makeEvent({ cmd: 'slow-cmd', sessionId: 's1', status: 'canceled', startedAt: t + 1000 }),
      // unknown_latest without error (45)
      makeEvent({ cmd: 'bg-ok', sessionId: 's1', status: 'ok', startedAt: t + 1100 }),
      makeEvent({ cmd: 'bg-ok', sessionId: 's1', status: 'unknown', startedAt: t + 1200 }),
      // unknown_latest with prior error (40)
      makeEvent({ cmd: 'bg-err', sessionId: 's1', status: 'error', output: 'e', startedAt: t + 1300 }),
      makeEvent({ cmd: 'bg-err', sessionId: 's1', status: 'unknown', startedAt: t + 1400 }),
      // single_error_repeat (35)
      makeEvent({ cmd: 'one-err', sessionId: 's1', status: 'unknown', startedAt: t + 1500 }),
      makeEvent({ cmd: 'one-err', sessionId: 's1', status: 'error', output: 'fail', startedAt: t + 1600 }),
      // different_errors (30)
      makeEvent({ cmd: 'diff-err', sessionId: 's1', status: 'error', output: 'err1', startedAt: t + 1700 }),
      makeEvent({ cmd: 'diff-err', sessionId: 's1', status: 'error', output: 'err2', startedAt: t + 1800 }),
      // regressed_after_success (20)
      makeEvent({ cmd: 'reg-only', sessionId: 's1', status: 'ok', startedAt: t + 1900 }),
      makeEvent({ cmd: 'reg-only', sessionId: 's1', status: 'error', output: 'new-err', startedAt: t + 2000 }),
      // repeated_error without regression (10)
      makeEvent({ cmd: 'rep-err', sessionId: 's1', status: 'error', output: 'same-e', startedAt: t + 2100 }),
      makeEvent({ cmd: 'rep-err', sessionId: 's1', status: 'error', output: 'same-e', startedAt: t + 2200 }),
      // repeated_error with regression (8)
      makeEvent({ cmd: 'rep-reg', sessionId: 's1', status: 'ok', startedAt: t + 2300 }),
      makeEvent({ cmd: 'rep-reg', sessionId: 's1', status: 'error', output: 'reg-e', startedAt: t + 2400 }),
      makeEvent({ cmd: 'rep-reg', sessionId: 's1', status: 'error', output: 'reg-e', startedAt: t + 2500 }),
    ];

    const report = analyze(events);
    expect(report.groups.map((g) => [g.cmd, g.classification, g.priority])).toEqual([
      ['rep-reg', 'repeated_error', 8],
      ['rep-err', 'repeated_error', 10],
      ['reg-only', 'regressed_after_success', 20],
      ['diff-err', 'different_errors', 30],
      ['one-err', 'single_error_repeat', 35],
      ['bg-err', 'unknown_latest', 40],
      ['bg-ok', 'unknown_latest', 45],
      ['slow-cmd', 'canceled_latest', 50],
      ['build-2', 'recovered_after_error', 60],
      ['build-1', 'recovered_after_error', 65],
      ['git status', 'routine_success', 80],
      ['ls -la', 'single_run', 90],
    ]);

    expect(report.groups.map((g) => g.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const routine = report.groups.find((g) => g.cmd === 'git status')!;
    expect(routine.match).toBe(false);
    expect(routine.failCount).toBe(0);
    expect(routine.passCount).toBe(2);
  });

  it('tracks successBetweenFailures, modelSwitched, cross, and withinSession', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({
        cmd: 'pytest',
        sessionId: 's1',
        agent: 'Codex' as AgentName,
        model: 'gpt-5',
        status: 'error',
        output: 'err',
        startedAt: t,
      }),
      makeEvent({
        cmd: 'pytest',
        sessionId: 's1',
        agent: 'Codex' as AgentName,
        model: 'gpt-5',
        status: 'ok',
        startedAt: t + 1000,
      }),
      makeEvent({
        cmd: 'pytest',
        sessionId: 's2',
        agent: 'Claude Code' as AgentName,
        model: 'claude-sonnet-4',
        status: 'error',
        output: 'err',
        startedAt: t + 2000,
      }),
    ]);

    const g = report.groups[0]!;
    expect(g.successBetweenFailures).toBe(true);
    expect(g.regressedAfterSuccess).toBe(true);
    expect(g.recoveredAfterFailure).toBe(false);
    expect(g.modelsUsed).toEqual(['gpt-5', 'claude-sonnet-4']);
    expect(g.modelSwitched).toBe(true);
    expect(g.cross).toBe(true);
    expect(g.withinSession).toBe(false);
  });

  it('stripRawOutputsForUi clears raw output while preserving outputPreview', () => {
    const report = analyze([
      makeEvent({ status: 'error', output: 'SECRET_RAW_ERROR_BODY' }),
    ]);
    const stripped = stripRawOutputsForUi(report);

    expect(report.groups[0]!.runs[0]!.output).toBe('SECRET_RAW_ERROR_BODY');
    expect(stripped.groups[0]!.runs[0]!.output).toBe('');
    expect(stripped.groups[0]!.last.output).toBe('');
    expect(stripped.groups[0]!.runs[0]!.outputPreview).toBe('SECRET_RAW_ERROR_BODY');
  });

  it('isVerificationCommand handles wrappers, launchers, toolchains, and rejects non-verification commands', () => {
    const allowed = [
      'CI=1 timeout 30 env NODE_ENV=test npx --no-install vitest run',
      'uv run --extra dev pytest -q',
      'poetry run mypy src',
      'pnpm exec tsc --noEmit',
      'yarn lint',
      'bun test',
      'deno check src/main.ts',
      'biome check src',
      'prettier --check .',
      'python3.12 -m ruff check .',
      'node --test tests/unit.mjs',
      'make -j4 test',
      'composer phpstan',
      './node_modules/.bin/vitest run',
    ];
    for (const cmd of allowed) {
      expect(isVerificationCommand(cmd), cmd).toBe(true);
    }

    const rejected = [
      '',
      'cat test',
      'ls build',
      'rm -rf build',
      'git diff test',
      'grep test foo.ts',
      'head test',
      'pytest --version',
      'pytest -h',
      'tsc --help',
      'npm install test',
      'npm run dev',
      'npm run start',
      'biome format --write .',
      'prettier --write .',
      'command -v pytest',
      'pytest > out.txt',
      'pytest `id`',
      'pytest $(pwd)',
      'pytest\nls',
    ];
    for (const cmd of rejected) {
      expect(isVerificationCommand(cmd), cmd).toBe(false);
    }
  });

  it('uses completion-time ordering, detects parallelOverlap, and filters previousCheck by completion time', () => {
    const t = 1_700_000_000_000;
    const slowCheck = makeEvent({
      cmd: 'pytest',
      callId: 'slow-chk',
      status: 'ok',
      startedAt: t + 1000,
      completedAt: t + 6000,
    });
    const fastCheck = makeEvent({
      cmd: 'tsc --noEmit',
      callId: 'fast-chk',
      status: 'ok',
      startedAt: t + 2000,
      completedAt: t + 3000,
    });
    const parallelFailA = makeEvent({
      cmd: 'npm run build',
      callId: 'b1',
      status: 'error',
      output: 'err-a',
      startedAt: t + 1000,
      completedAt: t + 5000,
    });
    const parallelPassB = makeEvent({
      cmd: 'npm run build',
      callId: 'b2',
      status: 'ok',
      startedAt: t + 2000,
      completedAt: t + 3500,
    });
    const earlyFail = makeEvent({
      cmd: 'npm run build',
      callId: 'b0',
      status: 'error',
      output: 'err-0',
      startedAt: t + 500,
      completedAt: t + 800,
    });

    const report = analyze([slowCheck, fastCheck, parallelFailA, parallelPassB, earlyFail]);
    const buildGroup = report.groups.find((g) => g.cmd === 'npm run build')!;

    // runs stay sorted by startedAt (b0, b1, b2)
    expect(buildGroup.runs.map((r) => r.callId)).toEqual(['b0', 'b1', 'b2']);
    expect(buildGroup.hasParallelRuns).toBe(true);
    expect(buildGroup.runs[0]!.parallelOverlap).toBeUndefined();
    expect(buildGroup.runs[1]!.parallelOverlap).toBe(true);
    expect(buildGroup.runs[2]!.parallelOverlap).toBe(true);

    // last by completion time is b1 (completedAt t+5000 > t+3500)
    expect(buildGroup.last.callId).toBe('b1');
    expect(buildGroup.lastSuccessRun?.callId).toBe('b2');
    // completion order: b0 (err @ 800) -> b2 (ok @ 3500) -> b1 (err @ 5000)
    expect(buildGroup.successBetweenFailures).toBe(true);

    // previousCheck for fail at t+1000: neither fastCheck (completed t+3000) nor slowCheck (completed t+6000) finished yet
    expect(buildGroup.runs[1]!.previousCheck).toBeNull();

    // projectLastVerifiedCheck by completion time is slowCheck (completed t+6000)
    expect(buildGroup.projectLastVerifiedCheck?.cmd).toBe('pytest');

    // Check started at t+4000 gets fastCheck (completed t+3000), not slowCheck (completed t+6000)
    const lateReport = analyze([
      slowCheck,
      fastCheck,
      makeEvent({ cmd: 'deploy', callId: 'd1', status: 'error', startedAt: t + 4000, completedAt: t + 4100 }),
    ]);
    expect(lateReport.groups.find((g) => g.cmd === 'deploy')!.runs[0]!.previousCheck?.cmd).toBe(
      'tsc --noEmit'
    );
  });

  it('builds ErrorCluster summaries for multi-cluster failures (A->A->B->B) and strips safely', () => {
    const t = 1_700_000_000_000;
    const longErrA = 'ErrA:' + 'a'.repeat(500);
    const report = analyze([
      makeEvent({ sessionId: 's1', agent: 'Codex', gitBranch: 'main', cmd: 'pytest', status: 'error', output: longErrA, startedAt: t }),
      makeEvent({ sessionId: 's2', agent: 'Claude Code', gitBranch: 'feat', cmd: 'pytest', status: 'error', output: longErrA, startedAt: t + 1000, completedAt: t + 1500 }),
      makeEvent({ sessionId: 's1', agent: 'Codex', gitBranch: 'main', cmd: 'pytest', status: 'error', output: 'ErrB', startedAt: t + 2000 }),
      makeEvent({ sessionId: 's1', agent: 'Codex', gitBranch: 'main', cmd: 'pytest', status: 'error', output: 'ErrB', startedAt: t + 3000 }),
      makeEvent({ sessionId: 's3', agent: 'OpenCode', gitBranch: 'main', cmd: 'pytest', status: 'error', output: 'ErrB', startedAt: t + 4000, completedAt: t + 4500 }),
    ]);

    const g = report.groups[0]!;
    expect(g.clusterCount).toBe(2);
    expect(g.largestClusterCount).toBe(3);
    expect(g.matchedErrorCount).toBe(5);
    expect(g.errorClusters).toHaveLength(2);
    expect(g.errorClusters[0]).toMatchObject({
      id: 1,
      count: 2,
      sessionCount: 2,
      agents: ['Codex', 'Claude Code'],
      branches: ['main', 'feat'],
      firstAt: t,
      lastAt: t + 1500,
    });
    expect(g.errorClusters[0]!.preview.length).toBe(LIMITS.ERROR_PREVIEW_CHARS);
    expect(g.errorClusters[1]).toMatchObject({
      id: 2,
      count: 3,
      sessionCount: 2,
    });

    const stripped = stripRawOutputsForUi(report);
    expect(stripped.groups[0]!.errorClusters[0]!.preview.length).toBe(LIMITS.ERROR_PREVIEW_CHARS);
    expect(stripped.groups[0]!.runs[0]!.output).toBe('');
  });

  it('tracks git state from commands and classifies cross_branch_unconfirmed and branch-aware regression', () => {
    const t = 1_700_000_000_000;
    const events: RunEvent[] = [
      makeEvent({ sessionId: 's1', cmd: 'git status -sb', status: 'ok', output: '## main...origin/main\n M src/app.ts', startedAt: t }),
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'fail-main', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's1', cmd: 'git checkout -b feat/fix', status: 'ok', output: "Switched to a new branch 'feat/fix'", startedAt: t + 2000 }),
      makeEvent({ sessionId: 's1', cmd: 'git commit -m "fix"', status: 'ok', output: '[feat/fix deadbeef] fix', startedAt: t + 3000 }),
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'ok', startedAt: t + 4000 }),
    ];

    applyGitStateTracking(events);
    expect(events[0]!.gitBranch).toBe('main');
    expect(events[0]!.gitDirty).toBe(true);
    expect(events[1]!.gitBranch).toBe('main');
    expect(events[1]!.gitSource).toBe('git_command');
    expect(events[2]!.gitBranch).toBe('feat/fix');
    expect(events[2]!.gitCommit).toBeNull();
    expect(events[3]!.gitCommit).toBe('deadbeef');
    expect(events[4]!.gitBranch).toBe('feat/fix');
    expect(events[4]!.gitCommit).toBe('deadbeef');

    const report = analyze(events);
    const pytestGroup = report.groups.find((g) => g.cmd === 'pytest')!;
    expect(pytestGroup.hasMixedBranches).toBe(true);
    expect(pytestGroup.branches).toEqual(['main', 'feat/fix']);
    expect(pytestGroup.successOnDifferentBranch).toBe(true);
    expect(pytestGroup.recoveredAfterFailure).toBe(false);
    expect(pytestGroup.classification).toBe('cross_branch_unconfirmed');
    expect(pytestGroup.priority).toBe(25);

    // Branch-aware regression: ok on main, then error on feat -> passedOnDifferentBranch, not regressedAfterSuccess
    const regReport = analyze([
      makeEvent({ sessionId: 's1', cmd: 'npm test', status: 'ok', gitBranch: 'main', startedAt: t }),
      makeEvent({ sessionId: 's2', cmd: 'npm test', status: 'error', output: 'fail', gitBranch: 'feat', startedAt: t + 1000 }),
    ]);
    expect(regReport.groups[0]!.passedOnDifferentBranch).toBe(true);
    expect(regReport.groups[0]!.regressedAfterSuccess).toBe(false);
    expect(regReport.groups[0]!.classification).toBe('single_error_repeat');
  });

  it('computes all 6 CheckFreshness states sorted by severity then completion time desc', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      // 1. matches_known_version (main @ bbb2222)
      makeEvent({ sessionId: 's-vitest', cmd: 'vitest', status: 'ok', gitBranch: 'main', gitCommit: 'bbb2222', startedAt: t + 100, completedAt: t + 200 }),
      // 2. version_unknown (session with no git branch/commit)
      makeEvent({ sessionId: 's-eslint', cmd: 'eslint src', status: 'ok', gitBranch: null, gitCommit: null, startedAt: t + 200, completedAt: t + 300 }),
      // 3. same_branch_commit_unknown (session with main @ null, project latest is main @ bbb2222)
      makeEvent({ sessionId: 's-mypy', cmd: 'mypy src', status: 'ok', gitBranch: 'main', gitCommit: null, startedAt: t + 300, completedAt: t + 400 }),
      // 4. different_commit (main @ aaa1111)
      makeEvent({ sessionId: 's-cargo', cmd: 'cargo test', status: 'ok', gitBranch: 'main', gitCommit: 'aaa1111', startedAt: t + 400, completedAt: t + 500 }),
      // 5. different_branch (feat @ ccc3333)
      makeEvent({ sessionId: 's-build', cmd: 'npm run build', status: 'ok', gitBranch: 'feat', gitCommit: 'ccc3333', startedAt: t + 500, completedAt: t + 600 }),
      // 6. needs_attention (error)
      makeEvent({ sessionId: 's-tsc', cmd: 'tsc --noEmit', status: 'error', output: 'TS2322', gitBranch: 'main', gitCommit: 'bbb2222', startedAt: t + 600, completedAt: t + 700 }),
      // Latest event in project sets latestGitBranch='main', latestGitCommit='bbb2222'
      makeEvent({ sessionId: 's-head', cmd: 'git rev-parse --short HEAD', status: 'ok', output: 'bbb2222', gitBranch: 'main', gitCommit: 'bbb2222', startedAt: t + 800, completedAt: t + 900 }),
    ]);

    const proj = report.projects[0]!;
    expect(proj.latestGitBranch).toBe('main');
    expect(proj.latestGitCommit).toBe('bbb2222');
    // git rev-parse is NOT a verification check, so 6 checks total
    expect(proj.checks.map((c) => [c.cmd, c.freshness])).toEqual([
      ['tsc --noEmit', 'needs_attention'],
      ['npm run build', 'different_branch'],
      ['cargo test', 'different_commit'],
      ['mypy src', 'same_branch_commit_unknown'],
      ['eslint src', 'version_unknown'],
      ['vitest', 'matches_known_version'],
    ]);
    expect(proj.checks.every((c) => c.uncommittedCaveat === true)).toBe(true);
  });

  it('preserves dotted Git branch names in git status -sb with and without upstream and detects cross-branch', () => {
    const t = 1_700_000_000_000;
    const withUpstream = analyze([
      makeEvent({ sessionId: 's1', cmd: 'git status -sb', status: 'ok', output: '## release/1.2...origin/release/1.2 [ahead 1]', startedAt: t }),
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'bad', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's2', cmd: 'git status -sb', status: 'ok', output: '## release/1.3...origin/release/1.3', startedAt: t + 2000 }),
      makeEvent({ sessionId: 's2', cmd: 'pytest', status: 'ok', startedAt: t + 3000 }),
    ]);

    const g1 = withUpstream.groups.find((g) => g.cmd === 'pytest')!;
    expect(g1.branches).toEqual(['release/1.2', 'release/1.3']);
    expect(g1.hasMixedBranches).toBe(true);
    expect(g1.successOnDifferentBranch).toBe(true);
    expect(g1.recoveryBranchComparison).toBe('different');
    expect(g1.classification).toBe('cross_branch_unconfirmed');

    const withoutUpstream = analyze([
      makeEvent({ sessionId: 's1', cmd: 'git status -sb', status: 'ok', output: '## release/1.2', startedAt: t }),
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'bad', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's2', cmd: 'git status -s -b', status: 'ok', output: '## release/1.3\n M a.py', startedAt: t + 2000 }),
      makeEvent({ sessionId: 's2', cmd: 'pytest', status: 'ok', startedAt: t + 3000 }),
    ]);

    const g2 = withoutUpstream.groups.find((g) => g.cmd === 'pytest')!;
    expect(g2.branches).toEqual(['release/1.2', 'release/1.3']);
    expect(g2.successOnDifferentBranch).toBe(true);
    expect(g2.classification).toBe('cross_branch_unconfirmed');

    const initialAndDetached: RunEvent[] = [
      makeEvent({ sessionId: 's3', cmd: 'git status -sbu', status: 'ok', output: '## No commits yet on release/2.0.1', startedAt: t }),
      makeEvent({ sessionId: 's3', cmd: 'pytest', status: 'ok', startedAt: t + 100 }),
      makeEvent({ sessionId: 's3', cmd: 'git status -sb', status: 'ok', output: '## HEAD (no branch)', startedAt: t + 200 }),
      makeEvent({ sessionId: 's3', cmd: 'pytest', status: 'ok', startedAt: t + 300 }),
    ];
    applyGitStateTracking(initialAndDetached);
    expect(initialAndDetached[1]!.gitBranch).toBe('release/2.0.1');
    expect(initialAndDetached[2]!.gitBranch).toBeNull();
    expect(initialAndDetached[3]!.gitBranch ?? null).toBeNull();
  });

  it('distinguishes same, different, and unknown branch comparison when branch metadata is missing', () => {
    const t = 1_700_000_000_000;

    // 02-unknown: error on feature, passing run has no branch metadata
    const missingPassBranch = analyze([
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: 'feature', gitCommit: 'bbbb', startedAt: t }),
      makeEvent({ sessionId: 's2', cmd: 'pytest', status: 'ok', gitBranch: null, gitCommit: null, startedAt: t + 1000 }),
    ]);
    const gPassMissing = missingPassBranch.groups[0]!;
    expect(gPassMissing.successOnDifferentBranch).toBe(false);
    expect(gPassMissing.recoveryBranchComparison).toBe('unknown');
    expect(gPassMissing.recoveryBranchMissingSide).toBe('pass');
    expect(gPassMissing.classification).toBe('recovered_after_error');
    expect(gPassMissing.freshness).toBe('version_unknown');

    // Inverse: error has no branch metadata, passing run on main
    const missingErrorBranch = analyze([
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: null, gitCommit: null, startedAt: t }),
      makeEvent({ sessionId: 's2', cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: 'aaaa', startedAt: t + 1000 }),
    ]);
    const gErrMissing = missingErrorBranch.groups[0]!;
    expect(gErrMissing.successOnDifferentBranch).toBe(false);
    expect(gErrMissing.recoveryBranchComparison).toBe('unknown');
    expect(gErrMissing.recoveryBranchMissingSide).toBe('error');
    expect(gErrMissing.classification).toBe('recovered_after_error');

    // Same branch
    const sameBranch = analyze([
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: 'feature', startedAt: t }),
      makeEvent({ sessionId: 's2', cmd: 'pytest', status: 'ok', gitBranch: 'feature', startedAt: t + 1000 }),
    ]);
    expect(sameBranch.groups[0]!.recoveryBranchComparison).toBe('same');
    expect(sameBranch.groups[0]!.recoveryBranchMissingSide).toBeNull();
    expect(sameBranch.groups[0]!.successOnDifferentBranch).toBe(false);

    // 03-known: error on feature, pass on main (latest known state is main)
    const knownDiff = analyze([
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: 'feature', gitCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', startedAt: t }),
      makeEvent({ sessionId: 's2', cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', startedAt: t + 1000 }),
    ]);
    const gDiff = knownDiff.groups[0]!;
    expect(gDiff.recoveryBranchComparison).toBe('different');
    expect(gDiff.recoveryBranchMissingSide).toBeNull();
    expect(gDiff.successOnDifferentBranch).toBe(true);
    expect(gDiff.classification).toBe('cross_branch_unconfirmed');
    expect(gDiff.freshness).toBe('matches_known_version');
  });

  it('matches short vs full SHAs, isolates git -C, overrides stale session_meta, and overlaps unfinished background runs', () => {
    const t = 1_700_000_000_000;

    // Short 7-char SHA matches 40-char SHA
    const shaReport = analyze([
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: 'abcdef1', startedAt: t }),
      makeEvent({ sessionId: 's2', cmd: 'git rev-parse HEAD', status: 'ok', gitBranch: 'main', gitCommit: 'abcdef1234567890abcdef1234567890abcdef12', startedAt: t + 1000 }),
    ]);
    expect(shaReport.projects[0]!.checks[0]!.freshness).toBe('matches_known_version');

    // git -C /other/repo does not contaminate /repo/app, and git status -sb on another branch overrides stale session_meta
    const trackedEvents: RunEvent[] = [
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'git -C /other/repo status -sb', status: 'ok', output: '## other-branch', gitBranch: 'main', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t }),
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'git status -sb', status: 'ok', output: '## feat/new.1...origin/feat/new.1', gitBranch: 'main', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 2000 }),
    ];
    applyGitStateTracking(trackedEvents);
    expect(trackedEvents[0]!.gitBranch).toBe('main');
    expect(trackedEvents[1]!.gitBranch).toBe('feat/new.1');
    expect(trackedEvents[1]!.gitCommit).toBeNull();
    expect(trackedEvents[2]!.gitBranch).toBe('feat/new.1');
    expect(trackedEvents[2]!.gitCommit).toBeNull();

    // Unfinished background_running run overlaps subsequent run
    const bgReport = analyze([
      makeEvent({ sessionId: 's1', cmd: 'npm test', status: 'unknown', statusReason: 'background_running', ok: null, startedAt: t, completedAt: null }),
      makeEvent({ sessionId: 's1', cmd: 'npm test', status: 'ok', startedAt: t + 5000, completedAt: t + 6000 }),
    ]);
    expect(bgReport.groups[0]!.hasParallelRuns).toBe(true);
  });

  it('FAIL -> silent branch switch -> PASS (Codex session_meta) resets branch and commit and keeps check open', () => {
    const codexLog = [
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: 'codex-silent-switch',
          cwd: '/repo/app',
          git: { branch: 'feat/auth', commit_hash: '1111111aaaa' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'c1',
          arguments: '{"cmd":"pytest"}',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:02Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'c1',
          output: 'Process exited with code 1\nOutput:\nAssertionError: auth token expired',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:10Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'c2',
          arguments: '{"cmd":"git switch -q main"}',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:11Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'c2',
          output: 'Process exited with code 0\nOutput:\n',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:20Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'c3',
          arguments: '{"cmd":"pytest"}',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:22Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'c3',
          output: 'Process exited with code 0\nOutput:\n1 passed',
        },
      }),
    ].join('\n');

    const parsed = parseLogContent(codexLog, 1, 'codex-silent.jsonl');
    const report = analyze(parsed.events);
    const project = report.projects[0]!;
    const switchGroup = report.groups.find((g) => g.cmd === 'git switch -q main')!;
    const pytestGroup = report.groups.find((g) => g.cmd === 'pytest')!;

    expect(switchGroup.runs[0]!.gitBranch).toBeNull();
    expect(switchGroup.runs[0]!.gitCommit).toBeNull();
    expect(switchGroup.runs[0]!.gitSource).toBeNull();
    expect(isBranchInvalidatingEvent(switchGroup.runs[0]!)).toBe(true);

    expect(pytestGroup.runs[0]!.gitBranch).toBe('feat/auth');
    expect(pytestGroup.runs[0]!.gitCommit).toBe('1111111aaaa');
    expect(pytestGroup.runs[1]!.gitBranch).toBeNull();
    expect(pytestGroup.runs[1]!.gitCommit).toBeNull();
    expect(pytestGroup.runs[1]!.gitSource).toBeNull();

    expect(project.latestGitBranch).toBeNull();
    expect(project.latestGitCommit).toBeNull();

    expect(pytestGroup.recoveredAfterFailure).toBe(false);
    expect(pytestGroup.successOnDifferentBranch).toBe(false);
    expect(pytestGroup.recoveryBranchComparison).toBe('unknown');
    expect(pytestGroup.recoveryBranchMissingSide).toBe('pass');
    expect(pytestGroup.freshness).toBe('version_unknown');
    expect(isOpenVerificationGroup(pytestGroup)).toBe(true);
    expect(isUnconfirmedRecoveryBranch(pytestGroup)).toBe(true);
    expect(matchesCaseFilter(pytestGroup, 'unresolved')).toBe(true);
    expect(matchesCaseFilter(pytestGroup, 'passedLatest')).toBe(false);

    const counts = getFilterCounts(report.groups);
    expect(counts.unresolved).toBe(1);
    expect(counts.passedLatest).toBe(0);

    const sel = getDefaultSelection(report);
    expect(sel.selectedGroupKeys).toEqual([pytestGroup.key]);
    const briefRu = buildCaseHandoff(pytestGroup, 'brief', { locale: 'ru' }).text;
    const reportEn = buildReportHandoff(report, sel, 'brief', { locale: 'en' }).text;
    expect(briefRu).toContain('ветку успешного запуска установить нельзя');
    expect(briefRu).not.toContain('feat/auth');
    expect(briefRu).not.toContain('на другой ветке');
    expect(reportEn).toMatch(/branch of the passing run could not be determined|passing run branch unknown/i);
    expect(reportEn).not.toContain('feat/auth');
    expect(reportEn).not.toContain('different branch');
  });

  it('resets command-tracked branch and commit on silent checkout/redirected switch and restores cleanly on fresh git output', () => {
    const t = 1_700_000_000_000;

    // Case 1: git checkout -q other -> PASS (both null, open) -> fresh git status -sb + rev-parse restores
    const events: RunEvent[] = [
      makeEvent({ sessionId: 's1', cmd: 'git status -sb', status: 'ok', output: '## feat/api...origin/feat/api', startedAt: t }),
      makeEvent({ sessionId: 's1', cmd: 'git rev-parse HEAD', status: 'ok', output: '1111111', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'error', output: 'AssertionError', startedAt: t + 2000 }),
      makeEvent({ sessionId: 's1', cmd: 'git checkout -q other', status: 'ok', output: '', startedAt: t + 3000 }),
      makeEvent({ sessionId: 's1', cmd: 'pytest', status: 'ok', output: '1 passed', startedAt: t + 4000 }),
    ];

    const midReport = analyze(events);
    const midPytest = midReport.groups.find((g) => g.cmd === 'pytest')!;
    const midSwitch = midReport.groups.find((g) => g.cmd === 'git checkout -q other')!;
    expect(midSwitch.runs[0]!.gitBranch).toBeNull();
    expect(midSwitch.runs[0]!.gitCommit).toBeNull();
    expect(midPytest.runs[0]!.gitBranch).toBe('feat/api');
    expect(midPytest.runs[0]!.gitCommit).toBe('1111111');
    expect(midPytest.runs[1]!.gitBranch).toBeNull();
    expect(midPytest.runs[1]!.gitCommit).toBeNull();
    expect(midReport.projects[0]!.latestGitBranch).toBeNull();
    expect(midReport.projects[0]!.latestGitCommit).toBeNull();
    expect(midPytest.recoveredAfterFailure).toBe(false);
    expect(midPytest.recoveryBranchComparison).toBe('unknown');
    expect(midPytest.recoveryBranchMissingSide).toBe('pass');
    expect(isOpenVerificationGroup(midPytest)).toBe(true);

    // Now fresh git metadata arrives after the silent switch
    const restoredReport = analyze([
      ...events,
      makeEvent({ sessionId: 's1', cmd: 'git status -sb', status: 'ok', output: '## other', startedAt: t + 5000 }),
      makeEvent({ sessionId: 's1', cmd: 'git rev-parse HEAD', status: 'ok', output: '2222222', startedAt: t + 6000 }),
      makeEvent({ sessionId: 's1', cmd: 'npm test', status: 'ok', output: 'ok', startedAt: t + 7000 }),
    ]);
    expect(restoredReport.projects[0]!.latestGitBranch).toBe('other');
    expect(restoredReport.projects[0]!.latestGitCommit).toBe('2222222');
    const npmTestGroup = restoredReport.groups.find((g) => g.cmd === 'npm test')!;
    expect(npmTestGroup.last.gitBranch).toBe('other');
    expect(npmTestGroup.last.gitCommit).toBe('2222222');
    expect(npmTestGroup.freshness).toBe('matches_known_version');
    // Unconfirmed recovery check sorts at open priority tier 1 ahead of matches_known_version
    expect(restoredReport.projects[0]!.checks.map((c) => c.cmd)).toEqual(['pytest', 'npm test']);

    // Case 2: harmless output redirections, &&-chained, and ;-chained silent switches
    const chainedCases = [
      'git checkout other >/dev/null 2>&1',
      'git switch -q other 2>/dev/null',
      'git switch -q other &>/dev/null',
      'git switch -q other 1>/dev/null 2>&1',
      'git switch -q other && echo ok',
      'git switch -q main; echo ok',
      'cd /repo/app && git switch -q other',
      'git checkout -qb new-branch',
      'git checkout -',
    ];
    for (const switchCmd of chainedCases) {
      const chainEvents: RunEvent[] = [
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'git status -sb', status: 'ok', output: '## feat/base', startedAt: t }),
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'git rev-parse HEAD', status: 'ok', output: 'aaaa111', startedAt: t + 100 }),
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'error', output: 'fail', startedAt: t + 200 }),
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: switchCmd, status: 'ok', output: switchCmd.includes('echo ok') ? 'ok' : '', startedAt: t + 300 }),
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'ok', output: 'pass', startedAt: t + 400 }),
      ];
      const rep = analyze(chainEvents);
      const pg = rep.groups.find((g) => g.cmd === 'pytest')!;
      expect(pg.last.gitBranch, switchCmd).toBeNull();
      expect(pg.last.gitCommit, switchCmd).toBeNull();
      expect(rep.projects[0]!.latestGitBranch, switchCmd).toBeNull();
      expect(rep.projects[0]!.latestGitCommit, switchCmd).toBeNull();
      expect(pg.recoveredAfterFailure, switchCmd).toBe(false);
      expect(pg.recoveryBranchComparison, switchCmd).toBe('unknown');
      expect(pg.recoveryBranchMissingSide, switchCmd).toBe('pass');
    }
  });

  it('guards failed switches, file checkouts, cross-repo switches, and handles detached HEAD switches accurately', () => {
    const t = 1_700_000_000_000;

    // 1. Guards that must NOT clear branch or commit
    const nonClearingCases: Array<{ cmd: string; status?: RunStatus; output?: string }> = [
      { cmd: 'git switch -q main', status: 'error', output: 'error: pathspec' },
      { cmd: 'git checkout -- src/app.ts', status: 'ok', output: '' },
      { cmd: 'git checkout .', status: 'ok', output: '' },
      { cmd: 'git checkout ./src/app.ts', status: 'ok', output: '' },
      { cmd: 'git checkout ../other.ts', status: 'ok', output: '' },
      { cmd: 'git checkout /abs/file.ts', status: 'ok', output: '' },
      { cmd: 'git checkout HEAD src/app.ts', status: 'ok', output: '' },
      { cmd: 'git checkout -p main', status: 'ok', output: '' },
      { cmd: 'git checkout --ours src/app.ts', status: 'ok', output: '' },
      { cmd: 'git switch --help', status: 'ok', output: '' },
      { cmd: 'git -C /other/repo switch -q main', status: 'ok', output: '' },
      { cmd: 'git --git-dir=/other/.git switch -q main', status: 'ok', output: '' },
      { cmd: 'git --work-tree=/other switch -q main', status: 'ok', output: '' },
      { cmd: 'cd /other/repo && git switch -q main', status: 'ok', output: '' },
      { cmd: 'git checkout HEAD -- src/app.ts', status: 'ok', output: '' },
      { cmd: 'git checkout --', status: 'ok', output: '' },
      { cmd: 'git switch -q', status: 'ok', output: '' },
    ];

    for (const tc of nonClearingCases) {
      const evs: RunEvent[] = [
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: 'feat/keep', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t }),
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: tc.cmd, status: tc.status ?? 'ok', output: tc.output ?? '', gitBranch: 'feat/keep', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 1000 }),
        makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'ok', output: 'pass', gitBranch: 'feat/keep', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 2000 }),
      ];
      const rep = analyze(evs);
      const pg = rep.groups.find((g) => g.cmd === 'pytest')!;
      expect(pg.last.gitBranch, tc.cmd).toBe('feat/keep');
      expect(pg.last.gitCommit, tc.cmd).toBe('1111111');
      expect(rep.projects[0]!.latestGitBranch, tc.cmd).toBe('feat/keep');
      expect(rep.projects[0]!.latestGitCommit, tc.cmd).toBe('1111111');
      expect(pg.recoveredAfterFailure, tc.cmd).toBe(true);
      expect(pg.recoveryBranchComparison, tc.cmd).toBe('same');
    }

    // 2. Detached HEAD with "HEAD is now at abc1234" clears branch and captures fresh commit
    const detachedLoudReport = analyze([
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t }),
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'git switch --detach abc1234', status: 'ok', output: "Note: switching to 'abc1234'.\nHEAD is now at abc1234 Fix race", gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'ok', output: 'pass', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 2000 }),
    ]);
    const detLoudPytest = detachedLoudReport.groups.find((g) => g.cmd === 'pytest')!;
    expect(detLoudPytest.last.gitBranch).toBeNull();
    expect(detLoudPytest.last.gitCommit).toBe('abc1234');
    expect(detLoudPytest.last.gitSource).toBe('git_command');
    expect(detachedLoudReport.projects[0]!.latestGitBranch).toBeNull();
    expect(detachedLoudReport.projects[0]!.latestGitCommit).toBe('abc1234');
    expect(detLoudPytest.recoveredAfterFailure).toBe(false);
    expect(detLoudPytest.recoveryBranchComparison).toBe('unknown');
    expect(detLoudPytest.recoveryBranchMissingSide).toBe('pass');

    // 3. Silent --detach clears BOTH branch and commit
    const detachedSilentReport = analyze([
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t }),
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'git checkout --detach -q HEAD~1', status: 'ok', output: '', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 1000 }),
      makeEvent({ sessionId: 's1', cwd: '/repo/app', cmd: 'pytest', status: 'ok', output: 'pass', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 2000 }),
    ]);
    const detSilentPytest = detachedSilentReport.groups.find((g) => g.cmd === 'pytest')!;
    expect(detSilentPytest.last.gitBranch).toBeNull();
    expect(detSilentPytest.last.gitCommit).toBeNull();
    expect(detachedSilentReport.projects[0]!.latestGitBranch).toBeNull();
    expect(detachedSilentReport.projects[0]!.latestGitCommit).toBeNull();
    expect(detSilentPytest.recoveredAfterFailure).toBe(false);
    expect(detSilentPytest.recoveryBranchComparison).toBe('unknown');
    expect(detSilentPytest.recoveryBranchMissingSide).toBe('pass');
  });

  it('ignores non-command git switch mentions, isolates projects, preserves Claude per-record branch recovery, and qualifies lastVerifiedCheck', () => {
    const t = 1_700_000_000_000;

    // 1. Extraneous git switch mentions in command args/output/comments must NOT clear branch
    const mentionCases = [
      { cmd: 'echo "git switch -q main"', output: 'git switch -q main' },
      { cmd: '# git switch -q main', output: '' },
      { cmd: 'pytest -k switch_branch', output: 'Running git switch -q main helper test\n1 passed' },
    ];
    for (const mc of mentionCases) {
      const rep = analyze([
        makeEvent({ sessionId: 's-mention', cwd: '/repo/a', cmd: 'pytest', status: 'error', output: 'fail', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t }),
        makeEvent({ sessionId: 's-mention', cwd: '/repo/a', cmd: mc.cmd, status: 'ok', output: mc.output, gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 100 }),
        makeEvent({ sessionId: 's-mention', cwd: '/repo/a', cmd: 'pytest', status: 'ok', output: 'ok', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 200 }),
      ]);
      const pg = rep.groups.find((g) => g.cmd === 'pytest')!;
      expect(pg.last.gitBranch, mc.cmd).toBe('feat/auth');
      expect(pg.recoveredAfterFailure, mc.cmd).toBe(true);
      expect(getVerifiedCheckDisplayState(rep.projects[0]!.lastVerifiedCheck!)).toEqual({
        kind: 'confirmed',
        tone: 'success',
      });
    }

    // 2. Two independent projects in the same session do not mix Git state
    const multiProjectReport = analyze([
      makeEvent({ sessionId: 's-multi', cwd: '/repo/a', cmd: 'pytest -q', status: 'error', output: 'fail', gitBranch: 'feat/a', gitCommit: 'aaa1111', gitSource: 'session_meta', startedAt: t }),
      makeEvent({ sessionId: 's-multi', cwd: '/repo/b', cmd: 'npm test', status: 'error', output: 'fail', gitBranch: 'feat/b', gitCommit: 'bbb2222', gitSource: 'session_meta', startedAt: t + 100 }),
      makeEvent({ sessionId: 's-multi', cwd: '/repo/a', cmd: 'git switch -q main', status: 'ok', output: '', gitBranch: 'feat/a', gitCommit: 'aaa1111', gitSource: 'session_meta', startedAt: t + 200 }),
      makeEvent({ sessionId: 's-multi', cwd: '/repo/a', cmd: 'pytest -q', status: 'ok', output: 'ok', gitBranch: 'feat/a', gitCommit: 'aaa1111', gitSource: 'session_meta', startedAt: t + 300 }),
      makeEvent({ sessionId: 's-multi', cwd: '/repo/b', cmd: 'npm test', status: 'ok', output: 'ok', gitBranch: 'feat/b', gitCommit: 'bbb2222', gitSource: 'session_meta', startedAt: t + 400 }),
    ]);
    const projA = multiProjectReport.projects.find((p) => p.scope === '/repo/a')!;
    const projB = multiProjectReport.projects.find((p) => p.scope === '/repo/b')!;
    const groupA = multiProjectReport.groups.find((g) => g.scope === '/repo/a' && g.cmd === 'pytest -q')!;
    const groupB = multiProjectReport.groups.find((g) => g.scope === '/repo/b' && g.cmd === 'npm test')!;
    expect(projA.latestGitBranch).toBeNull();
    expect(groupA.last.gitBranch).toBeNull();
    expect(groupA.recoveredAfterFailure).toBe(false);
    expect(getVerifiedCheckDisplayState(projA.lastVerifiedCheck!)).toEqual({
      kind: 'branch_unknown',
      tone: 'warning',
    });
    expect(projB.latestGitBranch).toBe('feat/b');
    expect(groupB.last.gitBranch).toBe('feat/b');
    expect(groupB.recoveredAfterFailure).toBe(true);
    expect(getVerifiedCheckDisplayState(projB.lastVerifiedCheck!)).toEqual({
      kind: 'confirmed',
      tone: 'success',
    });

    // 3. Claude Code per-record gitBranch after a silent switch updates later runs without mutating historical pass,
    // and a subsequent confirmed pass on the original branch closes the check.
    const claudeLines = [
      JSON.stringify({ type: 'assistant', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:00Z', gitBranch: 'feat/auth-refresh', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'pytest -q' } }] } }),
      JSON.stringify({ type: 'user', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:01Z', gitBranch: 'feat/auth-refresh', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', is_error: true, content: 'FAILED' }] } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:02Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'git switch -q main' } }] } }),
      JSON.stringify({ type: 'user', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:03Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u2', is_error: false, content: '' }] } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:04Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u3', name: 'Bash', input: { command: 'pytest -q' } }] } }),
      JSON.stringify({ type: 'user', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:05Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u3', is_error: false, content: '1 passed' }] } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:06Z', gitBranch: 'feat/auth-refresh', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u4', name: 'Bash', input: { command: 'pytest -q' } }] } }),
      JSON.stringify({ type: 'user', sessionId: 'claude-silent', cwd: '/repo/c', timestamp: '2026-12-01T10:00:07Z', gitBranch: 'feat/auth-refresh', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u4', is_error: false, content: '1 passed' }] } }),
    ].join('\n');
    const claudeReport = analyze(parseLogContent(claudeLines, 1, 'claude-silent.jsonl').events);
    const claudePytest = claudeReport.groups.find((g) => g.cmd === 'pytest -q')!;
    expect(claudePytest.runs[0]!.gitBranch).toBe('feat/auth-refresh');
    expect(claudePytest.runs[1]!.gitBranch).toBeNull();
    expect(claudePytest.runs[2]!.gitBranch).toBe('feat/auth-refresh');
    expect(claudePytest.recoveredAfterFailure).toBe(true);
    expect(getVerifiedCheckDisplayState(claudeReport.projects[0]!.lastVerifiedCheck!)).toEqual({
      kind: 'confirmed',
      tone: 'success',
    });
  });

  it('handles 0.4.2 compound/semicolon/trailing/wrapped switches, compound-sha, same-branch commits, and late-event protection', () => {
    const t = 1_700_000_000_000;

    // 1. All 15 audit switch scenarios + shell wrapper & checkout -- variants
    const buildAuditLog = (switchCmd: string, exitCode: number, switchOutput = '', commitHash?: string) =>
      [
        JSON.stringify({
          timestamp: '2026-12-01T10:00:00Z',
          type: 'session_meta',
          payload: {
            id: 'atlas-1',
            cwd: '/atlas',
            git: {
              branch: 'feat/auth-refresh',
              ...(commitHash ? { commit_hash: commitHash } : {}),
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-01T10:00:01Z',
          type: 'response_item',
          payload: { type: 'function_call', name: 'exec_command', call_id: 'a', arguments: '{"cmd":"pytest -q"}' },
        }),
        JSON.stringify({
          timestamp: '2026-12-01T10:00:02Z',
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'a', output: 'Process exited with code 1\nOutput:\nFAILED' },
        }),
        JSON.stringify({
          timestamp: '2026-12-01T10:00:03Z',
          type: 'response_item',
          payload: {
            type: 'function_call',
            name: 'exec_command',
            call_id: 'b',
            arguments: JSON.stringify({ cmd: switchCmd }),
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-01T10:00:04Z',
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            call_id: 'b',
            output: `Process exited with code ${exitCode}\nOutput:\n${switchOutput}`,
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-01T10:00:05Z',
          type: 'response_item',
          payload: { type: 'function_call', name: 'exec_command', call_id: 'c', arguments: '{"cmd":"pytest -q"}' },
        }),
        JSON.stringify({
          timestamp: '2026-12-01T10:00:06Z',
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'c', output: 'Process exited with code 0\nOutput:\n1 passed' },
        }),
      ].join('\n');

    const invalidateAuditCases: Array<{
      name: string;
      cmd: string;
      exitCode: number;
      output?: string;
      expectedBranch: string | null;
      commitHash?: string;
    }> = [
      { name: 'original', cmd: 'git switch -q main', exitCode: 0, expectedBranch: null },
      { name: 'cwd', cmd: 'git -C /atlas switch -q main', exitCode: 0, expectedBranch: null },
      { name: 'same-dir', cmd: 'git -C . switch -q main', exitCode: 0, expectedBranch: null },
      { name: 'double-dash', cmd: 'git switch -q -- main', exitCode: 0, expectedBranch: null },
      { name: 'explicit', cmd: 'git switch -q main && git branch --show-current', exitCode: 0, output: 'main', expectedBranch: 'main' },
      { name: 'switch-and-ok', cmd: 'git switch -q main && echo ready', exitCode: 0, output: 'ready', expectedBranch: null },
      { name: 'semicolon', cmd: 'git switch -q main; echo ready', exitCode: 0, output: 'ready', expectedBranch: null },
      { name: 'trailing', cmd: 'git checkout main --', exitCode: 0, expectedBranch: null },
      { name: 'wrapped', cmd: 'bash -lc "git switch -q main"', exitCode: 0, expectedBranch: null },
      { name: 'compound', cmd: 'git switch -q main && false', exitCode: 1, expectedBranch: null },
      { name: 'chained', cmd: 'git switch -q main && pytest -q', exitCode: 1, expectedBranch: null },
      { name: 'compound-semicolon-fail', cmd: 'git switch -q main; false', exitCode: 1, expectedBranch: null },
      { name: 'compound-sha', cmd: 'git switch -q main && false', exitCode: 1, expectedBranch: null, commitHash: '9fb62f671c96c02889428c0a1849287dcdfa3697' },
      { name: 'wrapped-compound-fail', cmd: 'bash -lc "git switch -q main && false"', exitCode: 1, expectedBranch: null },
      { name: 'env-wrapped', cmd: '/usr/bin/env bash -l -c "git switch -q main"', exitCode: 0, expectedBranch: null },
      { name: 'command-sh-wrapped', cmd: 'command /bin/sh -ec "git switch -q main"', exitCode: 0, expectedBranch: null },
      { name: 'lexical-dot-cwd', cmd: 'git -C /atlas/sub/.. switch -q main', exitCode: 0, expectedBranch: null },
    ];

    for (const tc of invalidateAuditCases) {
      const log = buildAuditLog(tc.cmd, tc.exitCode, tc.output ?? '', tc.commitHash);
      const report = analyze(parseLogContent(log, 1, `${tc.name}.jsonl`).events);
      const g = report.groups.find((gr) => gr.cmd === 'pytest -q')!;
      expect(g.runs).toHaveLength(2);
      expect(g.runs[0]!.gitBranch, tc.name).toBe('feat/auth-refresh');
      expect(g.runs[1]!.gitBranch, tc.name).toBe(tc.expectedBranch);
      expect(g.runs[1]!.gitCommit, tc.name).toBeNull();
      expect(report.projects[0]!.latestGitBranch, tc.name).toBe(tc.expectedBranch);
      expect(report.projects[0]!.latestGitCommit, tc.name).toBeNull();
      expect(g.recoveredAfterFailure, tc.name).toBe(false);
      expect(isOpenVerificationGroup(g), tc.name).toBe(true);
      expect(getFilterCounts(report.groups).unresolved, tc.name).toBe(1);
      if (tc.expectedBranch === null) {
        expect(g.freshness, tc.name).toBe('version_unknown');
        const briefRu = buildCaseHandoff(g, 'brief', { locale: 'ru' }).text;
        expect(briefRu, tc.name).not.toContain('совпадает известная версия кода');
        expect(briefRu, tc.name).not.toContain('та же ветка, коммит неизвестен');
      } else {
        expect(g.freshness, tc.name).toBe('same_branch_commit_unknown');
      }
    }

    const preserveAuditCases: Array<{ name: string; cmd: string; exitCode: number; output?: string }> = [
      { name: 'echo', cmd: "echo 'git switch -q main'", exitCode: 0 },
      { name: 'paths', cmd: 'git checkout -- file', exitCode: 0 },
      { name: 'checkout-head-paths', cmd: 'git checkout HEAD -- file', exitCode: 0 },
      { name: 'checkout-bare-dashdash', cmd: 'git checkout --', exitCode: 0 },
      { name: 'failure', cmd: 'git switch -q missing-branch', exitCode: 128 },
      { name: 'failed-before', cmd: 'false && git switch -q main', exitCode: 1 },
      { name: 'wrapped-echo', cmd: 'bash -lc "echo \'git switch -q main\'"', exitCode: 0 },
      { name: 'wrapped-paths', cmd: 'bash -lc "git checkout -- file"', exitCode: 0 },
      { name: 'wrapped-failure', cmd: 'bash -lc "git switch -q missing"', exitCode: 128 },
      { name: 'wrapped-dynamic-var', cmd: "bash -lc 'git switch -q $TARGET_BRANCH'", exitCode: 0 },
      { name: 'wrapped-subshell', cmd: "bash -lc 'git switch -q $(echo main)'", exitCode: 0 },
      { name: 'wrapped-depth-2', cmd: 'bash -lc "bash -lc \'git switch -q main\'"', exitCode: 0 },
      { name: 'non-ok-branch-stdout-untrusted', cmd: 'git branch --show-current', exitCode: 1, output: 'main' },
    ];

    for (const tc of preserveAuditCases) {
      const log = buildAuditLog(tc.cmd, tc.exitCode, tc.output ?? '');
      const report = analyze(parseLogContent(log, 1, `${tc.name}.jsonl`).events);
      const g = report.groups.find((gr) => gr.cmd === 'pytest -q')!;
      expect(g.runs[1]!.gitBranch, tc.name).toBe('feat/auth-refresh');
      expect(g.recoveredAfterFailure, tc.name).toBe(true);
      expect(isOpenVerificationGroup(g), tc.name).toBe(false);
    }

    // 2. Two known commits on the same branch:
    // aaa1111 pass -> bbb2222 project state => different_commit & open
    const sameBranchOlderCommit = analyze([
      makeEvent({ sessionId: 's-sha', cwd: '/repo', cmd: 'pytest -q', status: 'ok', gitBranch: 'main', gitCommit: 'aaa1111', gitSource: 'record', startedAt: t }),
      makeEvent({ sessionId: 's-sha', cwd: '/repo', cmd: 'git rev-parse HEAD', status: 'ok', output: 'bbb2222', gitBranch: 'main', gitCommit: 'bbb2222', gitSource: 'record', startedAt: t + 1000 }),
    ]);
    const sameBranchCheck = sameBranchOlderCommit.groups.find((g) => g.cmd === 'pytest -q')!;
    expect(sameBranchCheck.freshness).toBe('different_commit');
    expect(isOpenVerificationGroup(sameBranchCheck)).toBe(true);

    // fail at aaa1111 -> pass at bbb2222 on same branch => recoveredAfterFailure & matches_known_version
    const sameBranchFix = analyze([
      makeEvent({ sessionId: 's-sha2', cwd: '/repo', cmd: 'pytest -q', status: 'error', output: 'err', gitBranch: 'main', gitCommit: 'aaa1111', gitSource: 'record', startedAt: t }),
      makeEvent({ sessionId: 's-sha2', cwd: '/repo', cmd: 'pytest -q', status: 'ok', output: 'ok', gitBranch: 'main', gitCommit: 'bbb2222', gitSource: 'record', startedAt: t + 1000 }),
    ]);
    const fixedGroup = sameBranchFix.groups.find((g) => g.cmd === 'pytest -q')!;
    expect(fixedGroup.recoveredAfterFailure).toBe(true);
    expect(fixedGroup.freshness).toBe('matches_known_version');
    expect(isOpenVerificationGroup(fixedGroup)).toBe(false);

    // 3. Late-completing pre-switch event must never overwrite post-switch state in applyGitStateTracking or resolveProjectGitState
    const lateReport = analyze([
      makeEvent({
        sessionId: 's-late',
        cwd: '/repo',
        cmd: 'npm run lint',
        status: 'ok',
        gitBranch: 'feat/auth-refresh',
        gitCommit: '1111111',
        gitSource: 'session_meta',
        startedAt: t + 100,
        completedAt: t + 5000, // completes AFTER switch and AFTER explicit post-switch check
      }),
      makeEvent({
        sessionId: 's-late',
        cwd: '/repo',
        cmd: 'git switch -q main && git branch --show-current',
        status: 'ok',
        output: 'main',
        gitBranch: 'feat/auth-refresh',
        gitCommit: '1111111',
        gitSource: 'session_meta',
        startedAt: t + 1000,
        completedAt: t + 1500,
      }),
      makeEvent({
        sessionId: 's-late',
        cwd: '/repo',
        cmd: 'pytest -q',
        status: 'ok',
        gitBranch: 'feat/auth-refresh',
        gitCommit: '1111111',
        gitSource: 'session_meta',
        startedAt: t + 2000,
        completedAt: t + 2500,
      }),
    ]);
    expect(lateReport.projects[0]!.latestGitBranch).toBe('main');
    expect(lateReport.projects[0]!.latestGitCommit).toBeNull();
    expect(lateReport.groups.find((g) => g.cmd === 'pytest -q')!.last.gitBranch).toBe('main');
    expect(lateReport.groups.find((g) => g.cmd === 'pytest -q')!.last.gitCommit).toBeNull();
    expect(lateReport.groups.find((g) => g.cmd === 'npm run lint')!.freshness).toBe('different_branch');

    // Same-startedAt tie: late-completing non-git event must not overwrite switch
    const sameStartTie = [
      makeEvent({ sessionId: 's-tie', cwd: '/repo', cmd: 'git switch -q main', status: 'ok', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t, completedAt: t + 100 }),
      makeEvent({ sessionId: 's-tie', cwd: '/repo', cmd: 'npm run lint', status: 'ok', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t, completedAt: t + 5000 }),
      makeEvent({ sessionId: 's-tie', cwd: '/repo', cmd: 'pytest -q', status: 'ok', gitBranch: 'feat/auth', gitCommit: '1111111', gitSource: 'session_meta', startedAt: t + 200, completedAt: t + 300 }),
    ];
    applyGitStateTracking(sameStartTie);
    expect(sameStartTie[2]!.gitBranch).toBeNull();
    expect(sameStartTie[2]!.gitCommit).toBeNull();
    const tieReport = analyze(sameStartTie);
    expect(tieReport.projects[0]!.latestGitBranch).toBeNull();
    expect(tieReport.projects[0]!.latestGitCommit).toBeNull();

    // Commit invalidation helper matches compound/wrapped/switch rules
    expect(
      isCommitInvalidatingEvent(
        makeEvent({ cmd: 'git switch -q main && git branch --show-current', status: 'ok', gitBranch: 'main', gitCommit: null })
      )
    ).toBe(true);
    expect(
      isCommitInvalidatingEvent(
        makeEvent({ cmd: 'bash -lc "git reset --hard HEAD~1 && false"', status: 'error', gitCommit: null })
      )
    ).toBe(true);
    expect(
      isCommitInvalidatingEvent(
        makeEvent({ cmd: 'echo "git commit -m test"', status: 'ok', gitCommit: null })
      )
    ).toBe(false);

    // 4. Codex turn_context vs session_meta: no stale commit_hash across switch & no stale session_meta override
    const codexTurnLog = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'cx-turn', cwd: '/repo', git: { branch: 'feat/a', commit_hash: '1111111' } } }),
      JSON.stringify({ timestamp: '2026-12-01T10:00:01Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"pytest -q"}' } }),
      JSON.stringify({ timestamp: '2026-12-01T10:00:02Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 1\nOutput:\nFAIL' } }),
      JSON.stringify({ timestamp: '2026-12-01T10:00:03Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c2', arguments: '{"cmd":"git switch -q main"}' } }),
      JSON.stringify({ timestamp: '2026-12-01T10:00:04Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: 'Process exited with code 0\nOutput:\n' } }),
      // turn_context switches to feat/a without commit_hash, followed by repeated stale session_meta
      JSON.stringify({ type: 'turn_context', payload: { cwd: '/repo', git: { branch: 'feat/a' } } }),
      JSON.stringify({ type: 'session_meta', payload: { id: 'cx-turn', cwd: '/repo', git: { branch: 'feat/a', commit_hash: '1111111' } } }),
      JSON.stringify({ timestamp: '2026-12-01T10:00:05Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c3', arguments: '{"cmd":"pytest -q"}' } }),
      JSON.stringify({ timestamp: '2026-12-01T10:00:06Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c3', output: 'Process exited with code 0\nOutput:\n1 passed' } }),
    ].join('\n');
    const codexTurnReport = analyze(parseLogContent(codexTurnLog, 1, 'cx-turn.jsonl').events);
    const codexTurnPytest = codexTurnReport.groups.find((g) => g.cmd === 'pytest -q')!;
    expect(codexTurnPytest.runs[1]!.gitBranch).toBe('feat/a');
    expect(codexTurnPytest.runs[1]!.gitCommit ?? null).toBeNull();
  });

  it('P0.3: detects ambiguous equal-timestamp cross-session order, proves single-session sequential order, and guards git conflicts', () => {
    const t = Date.parse('2026-12-19T12:00:00Z');
    const makeControlPair = (passSession: string, failSession: string) => [
      makeEvent({
        agent: 'Codex',
        sessionId: passSession,
        callId: 'c-pass',
        cwd: '/repo/eq',
        cmd: 'pytest -q',
        status: 'ok',
        output: 'ok',
        gitBranch: 'main',
        gitCommit: '1111111',
        startedAt: t,
        completedAt: t + 1000,
      }),
      makeEvent({
        agent: 'Claude Code',
        sessionId: failSession,
        callId: 'c-fail',
        cwd: '/repo/eq',
        cmd: 'pytest -q',
        status: 'error',
        output: 'FAILED',
        gitBranch: 'feat/x',
        gitCommit: '2222222',
        startedAt: t,
        completedAt: t + 1000,
      }),
    ];

    // control: pass session sorts before fail session; control2: fail session sorts before pass session
    const control = analyze(makeControlPair('a-pass', 'z-fail'));
    const control2 = analyze(makeControlPair('z-pass', 'a-fail'));

    const g1 = control.groups[0]!;
    const g2 = control2.groups[0]!;
    expect(g1.hasAmbiguousOrder).toBe(true);
    expect(g2.hasAmbiguousOrder).toBe(true);
    expect(g1.classification).toBe('ambiguous_order');
    expect(g2.classification).toBe('ambiguous_order');
    expect(g1.priority).toBe(22);
    expect(g2.priority).toBe(22);
    expect(g1.last.status).toBe('error');
    expect(g2.last.status).toBe('error');
    expect(g1.recoveredAfterFailure).toBe(false);
    expect(g1.regressedAfterSuccess).toBe(false);
    expect(g1.successOnDifferentBranch).toBe(false);
    expect(g1.passedOnDifferentBranch).toBe(false);
    expect(g1.freshness).toBe('needs_attention');
    expect(g2.freshness).toBe('needs_attention');
    expect(g1.agents).toEqual(g2.agents);
    expect(g1.agents).toEqual(['Claude Code', 'Codex']);
    expect(isOpenVerificationGroup(g1)).toBe(true);
    expect(isOpenVerificationGroup(g2)).toBe(true);

    // Project summary fields invariant & git conflicts resolved to null
    const p1 = control.projects[0]!;
    const p2 = control2.projects[0]!;
    expect(p1.unresolvedErrorCount).toBe(1);
    expect(p2.unresolvedErrorCount).toBe(1);
    expect(p1.checks[0]!.lastStatus).toBe('unknown');
    expect(p1.checks[0]!.hasAmbiguousOrder).toBe(true);
    expect(p1.lastVerifiedCheck?.ambiguousOrder).toBe(true);
    expect(p1.latestGitBranch).toBeNull();
    expect(p1.latestGitCommit).toBeNull();
    expect(p2.latestGitBranch).toBeNull();
    expect(p2.latestGitCommit).toBeNull();

    // Proven single-session same-file sequential order resolves cleanly even with reversed callIds
    const seqFail = makeEvent({
      sessionId: 'same-sess',
      fileHash: 'hash-abc',
      callId: 'z-first',
      cmd: 'pytest -q',
      status: 'error',
      output: 'err',
      gitBranch: 'main',
      startedAt: t,
      completedAt: t,
      callOrder: 1,
      resultOrder: 2,
    });
    const seqPass = makeEvent({
      sessionId: 'same-sess',
      fileHash: 'hash-abc',
      callId: 'a-second',
      cmd: 'pytest -q',
      status: 'ok',
      output: 'ok',
      gitBranch: 'main',
      startedAt: t,
      completedAt: t,
      callOrder: 3,
      resultOrder: 4,
    });
    expect(isProvablyAfter(seqPass, seqFail)).toBe(true);
    expect(isProvablyAfter(seqFail, seqPass)).toBe(false);
    const seqRep = analyze([seqPass, seqFail]);
    expect(seqRep.groups[0]!.hasAmbiguousOrder).toBe(false);
    expect(seqRep.groups[0]!.last.status).toBe('ok');
    expect(seqRep.groups[0]!.recoveredAfterFailure).toBe(true);
    expect(seqRep.groups[0]!.classification).toBe('recovered_after_error');

    // Parallel single-session same-file calls with overlapping callOrder/resultOrder stay ambiguous
    const parFail = makeEvent({
      sessionId: 'same-sess',
      fileHash: 'hash-par',
      callId: 'c1',
      cmd: 'pytest -q',
      status: 'error',
      output: 'err',
      startedAt: t,
      completedAt: t,
      callOrder: 1,
      resultOrder: 4,
    });
    const parPass = makeEvent({
      sessionId: 'same-sess',
      fileHash: 'hash-par',
      callId: 'c2',
      cmd: 'pytest -q',
      status: 'ok',
      output: 'ok',
      startedAt: t,
      completedAt: t,
      callOrder: 2,
      resultOrder: 3,
    });
    expect(isProvablyAfter(parPass, parFail)).toBe(false);
    expect(isProvablyAfter(parFail, parPass)).toBe(false);
    const parRep = analyze([parFail, parPass]);
    expect(parRep.groups[0]!.hasAmbiguousOrder).toBe(true);
    expect(parRep.groups[0]!.classification).toBe('ambiguous_order');
  });
});

describe('Claude Code Bash cwd mismatch analysis & chronology', () => {
  const mkClaude = (lines: object[]) => lines.map((l) => JSON.stringify(l)).join('\n');
  const useObj = (sid: string, cwd: string, id: string, command: string, ts: string) => ({
    sessionId: sid,
    type: 'assistant',
    cwd,
    timestamp: ts,
    message: { content: [{ type: 'tool_use', name: 'Bash', id, input: { command } }] },
  });
  const resObj = (sid: string, cwd: string, id: string, is_error: boolean, content: string, ts: string) => ({
    sessionId: sid,
    type: 'user',
    cwd,
    timestamp: ts,
    message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content }] },
  });

  it('attaches after_latest unlinkedCwdMismatch on mismatch.jsonl and propagates to checks & verifiedCheck', () => {
    const raw = mkClaude([
      useObj('demo', '/project', 'a', 'npm test', '2026-01-01T01:01:01.000Z'),
      resObj('demo', '/project', 'a', false, 'ok', '2026-01-01T01:01:02.000Z'),
      useObj('demo', '/project', 'b', 'npm test', '2026-01-01T01:01:03.000Z'),
      resObj('demo', '/elsewhere', 'b', true, 'error', '2026-01-01T01:01:04.000Z'),
    ]);
    const parsed = parseLogContent(raw, 1, 'mismatch.jsonl');
    const report = analyze(parsed.events, false, { cwdMismatchCalls: parsed.cwdMismatchCandidates });
    const stripped = stripRawOutputsForUi(report);

    expect(stripped.totalRuns).toBe(1);
    expect(stripped.unconfirmedCwdMismatchCount).toBe(1);
    expect(stripped.unconfirmedCwdMismatchRefs).toEqual([
      { fileSlot: 1, callRef: 'Строка 3', startedAt: Date.parse('2026-01-01T01:01:03.000Z') },
    ]);
    const g = stripped.groups[0]!;
    expect(g.unlinkedCwdMismatch).toEqual({
      count: 1,
      chronology: 'after_latest',
      refs: [
        {
          fileSlot: 1,
          callRef: 'Строка 3',
          startedAt: Date.parse('2026-01-01T01:01:03.000Z'),
          chronology: 'after_latest',
        },
      ],
    });
    expect(stripped.projects[0]!.checks[0]!.unlinkedCwdMismatch).toEqual(g.unlinkedCwdMismatch);
    expect(stripped.projects[0]!.lastVerifiedCheck?.unlinkedCwdMismatch).toEqual(g.unlinkedCwdMismatch);
    expect(isOpenVerificationGroup(g)).toBe(true);
  });

  it('orders checks severity: needs_attention < cwd_mismatch < clean version_unknown', () => {
    const t0 = Date.parse('2026-01-01T01:01:00Z');
    const errEv = makeEvent({ callId: 'e1', cmd: 'npm run lint', cwd: '/p', status: 'error', ok: false, startedAt: t0, completedAt: t0 + 1000 });
    const cleanEv = makeEvent({ callId: 'c1', cmd: 'npm run build', cwd: '/p', status: 'ok', ok: true, startedAt: t0 + 5000, completedAt: t0 + 6000 });
    const passWithMismatchEv = makeEvent({ callId: 'm1', cmd: 'npm test', cwd: '/p', status: 'ok', ok: true, startedAt: t0, completedAt: t0 + 1000 });
    const rep = analyze([cleanEv, passWithMismatchEv, errEv], false, {
      cwdMismatchCalls: [
        {
          agent: 'Claude Code',
          sessionId: 'sess-1',
          callId: 'm2',
          cwd: '/p',
          cmd: 'npm test',
          startedAt: t0 + 2000,
          fileSlot: 1,
          callRef: 'Строка 3',
          callOrder: 3,
        },
      ],
    });
    expect(rep.projects[0]!.checks.map((c) => c.cmd)).toEqual([
      'npm run lint',
      'npm test',
      'npm run build',
    ]);
  });

  it('distinguishes after_latest, ambiguous, and superseded before_latest chronology', () => {
    const t = Date.parse('2026-01-01T01:01:00Z');
    // Same-timestamp same-session sequential resultOrder < callOrder -> after_latest
    const seqRep = analyze(
      [
        makeEvent({
          agent: 'Claude Code',
          sessionId: 'Claude Code/s1',
          fileHash: 'h1',
          callId: 'a',
          cwd: '/p',
          cmd: 'npm test',
          startedAt: t,
          completedAt: t,
          callOrder: 1,
          resultOrder: 2,
        }),
      ],
      false,
      {
        cwdMismatchCalls: [
          {
            agent: 'Claude Code',
            sessionId: 'Claude Code/s1',
            fileHash: 'h1',
            callId: 'b',
            cwd: '/p',
            cmd: 'npm test',
            startedAt: t,
            fileSlot: 1,
            callRef: 'Строка 3',
            callOrder: 3,
          },
        ],
      }
    );
    expect(seqRep.groups[0]!.unlinkedCwdMismatch?.chronology).toBe('after_latest');

    // Equal timestamp across different sessions -> ambiguous
    const crossEqRep = analyze(
      [
        makeEvent({
          agent: 'Claude Code',
          sessionId: 'Claude Code/s1',
          fileHash: 'h1',
          callId: 'a',
          cwd: '/p',
          cmd: 'npm test',
          startedAt: t,
          completedAt: t,
        }),
      ],
      false,
      {
        cwdMismatchCalls: [
          {
            agent: 'Claude Code',
            sessionId: 'Claude Code/s2',
            fileHash: 'h2',
            callId: 'b',
            cwd: '/p',
            cmd: 'npm test',
            startedAt: t,
            fileSlot: 2,
            callRef: 'Строка 1',
          },
        ],
      }
    );
    expect(crossEqRep.groups[0]!.unlinkedCwdMismatch?.chronology).toBe('ambiguous');

    // Overlapping [startedAt..completedAt] -> ambiguous
    const overlapRep = analyze(
      [
        makeEvent({
          agent: 'Claude Code',
          sessionId: 'Claude Code/s1',
          callId: 'a',
          cwd: '/p',
          cmd: 'npm test',
          startedAt: t,
          completedAt: t + 5000,
        }),
      ],
      false,
      {
        cwdMismatchCalls: [
          {
            agent: 'Claude Code',
            sessionId: 'Claude Code/s1',
            callId: 'b',
            cwd: '/p',
            cmd: 'npm test',
            startedAt: t + 2000,
            fileSlot: 1,
            callRef: 'Строка 3',
          },
        ],
      }
    );
    expect(overlapRep.groups[0]!.unlinkedCwdMismatch?.chronology).toBe('ambiguous');

    // Missing completedAt without line-order proof -> ambiguous
    const noCompRep = analyze(
      [
        makeEvent({
          agent: 'Claude Code',
          sessionId: 'Claude Code/s1',
          fileHash: 'h1',
          callId: 'a',
          cwd: '/p',
          cmd: 'npm test',
          startedAt: t,
          completedAt: null,
        }),
      ],
      false,
      {
        cwdMismatchCalls: [
          {
            agent: 'Claude Code',
            sessionId: 'Claude Code/s2',
            fileHash: 'h2',
            callId: 'b',
            cwd: '/p',
            cmd: 'npm test',
            startedAt: t + 1000,
            fileSlot: 2,
            callRef: 'Строка 1',
          },
        ],
      }
    );
    expect(noCompRep.groups[0]!.unlinkedCwdMismatch?.chronology).toBe('ambiguous');

    // Strictly earlier mismatch superseded by later confirmed pass -> null
    const earlierRep = analyze(
      [
        makeEvent({
          agent: 'Claude Code',
          sessionId: 'Claude Code/s1',
          callId: 'a',
          cwd: '/p',
          cmd: 'npm test',
          startedAt: t + 5000,
          completedAt: t + 6000,
        }),
      ],
      false,
      {
        cwdMismatchCalls: [
          {
            agent: 'Claude Code',
            sessionId: 'Claude Code/s1',
            callId: 'old',
            cwd: '/p',
            cmd: 'npm test',
            startedAt: t,
            fileSlot: 1,
            callRef: 'Строка 1',
          },
        ],
      }
    );
    expect(earlierRep.groups[0]!.unlinkedCwdMismatch).toBeNull();
  });

  it('isolates scope/command, deduplicates duplicates, suppresses confirmed call, and leaks zero canaries', () => {
    const canaries = ['CANARY_DIR_X', 'CANARY_CMD_Y', 'CANARY_SID_Z', 'CANARY_OUT_W', 'CANARY_FILE_Q'] as const;
    const raw = mkClaude([
      useObj(canaries[2], `/repo/${canaries[0]}`, 'a', `pytest --tag=${canaries[1]}`, '2026-01-01T01:01:01Z'),
      resObj(canaries[2], `/repo/${canaries[0]}`, 'a', false, canaries[3], '2026-01-01T01:01:02Z'),
      useObj(canaries[2], `/repo/${canaries[0]}`, 'b', `pytest --tag=${canaries[1]}`, '2026-01-01T01:01:03Z'),
      resObj(canaries[2], '/other/secret', 'b', true, 'secret-err', '2026-01-01T01:01:04Z'),
      // Unrelated command in same dir & same command in other dir
      useObj('s2', `/repo/${canaries[0]}`, 'u1', 'npm run lint', '2026-01-01T01:01:05Z'),
      resObj('s2', `/repo/${canaries[0]}`, 'u1', false, 'ok', '2026-01-01T01:01:06Z'),
      useObj('s3', '/unrelated/proj', 'u2', `pytest --tag=${canaries[1]}`, '2026-01-01T01:01:05Z'),
      resObj('s3', '/unrelated/proj', 'u2', false, 'ok', '2026-01-01T01:01:06Z'),
    ]);
    // Duplicate file in batch -> still count 1
    const dupBatch = parseBatch([
      { name: `${canaries[4]}-1.jsonl`, size: raw.length, text: raw },
      { name: `${canaries[4]}-2.jsonl`, size: raw.length, text: raw },
    ]);
    const rep = analyze(dupBatch.events, false, { cwdMismatchCalls: dupBatch.cwdMismatchCandidates });
    expect(rep.unconfirmedCwdMismatchCount).toBe(1);
    const affected = rep.groups.find((g) => g.scope === `/repo/${canaries[0]}` && g.cmd.startsWith('pytest'))!;
    const otherCmd = rep.groups.find((g) => g.cmd === 'npm run lint')!;
    const otherProj = rep.groups.find((g) => g.scope === '/unrelated/proj')!;
    expect(affected.unlinkedCwdMismatch?.count).toBe(1);
    expect(otherCmd.unlinkedCwdMismatch).toBeNull();
    expect(otherProj.unlinkedCwdMismatch).toBeNull();

    // Confirmed copy of call 'b' in file 2 suppresses mismatch
    const rawConfirmedB = mkClaude([
      useObj(canaries[2], `/repo/${canaries[0]}`, 'b', `pytest --tag=${canaries[1]}`, '2026-01-01T01:01:03Z'),
      resObj(canaries[2], `/repo/${canaries[0]}`, 'b', false, 'ok', '2026-01-01T01:01:04Z'),
    ]);
    const resolvedBatch = parseBatch([
      { name: 'f1.jsonl', size: raw.length, text: raw },
      { name: 'f2.jsonl', size: rawConfirmedB.length, text: rawConfirmedB },
    ]);
    const resolvedRep = analyze(resolvedBatch.events, false, {
      cwdMismatchCalls: resolvedBatch.cwdMismatchCandidates,
    });
    expect(resolvedRep.unconfirmedCwdMismatchCount).toBe(0);
    expect(resolvedRep.groups.every((g) => g.unlinkedCwdMismatch === null)).toBe(true);

    // Privacy check on safe refs & GroupCwdMismatchInfo
    const safeJson = JSON.stringify({
      refs: rep.unconfirmedCwdMismatchRefs,
      info: affected.unlinkedCwdMismatch,
    });
    for (const c of canaries) {
      expect(safeJson).not.toContain(c);
    }
  });
});

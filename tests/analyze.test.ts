/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { analyze, stripRawOutputsForUi } from '../src/core/analyze';
import { applyGitStateTracking } from '../src/core/gitState';
import { LIMITS, type AgentName, type RunEvent, type RunStatus } from '../src/core/types';
import { isVerificationCommand } from '../src/core/verifyCmd';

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
});

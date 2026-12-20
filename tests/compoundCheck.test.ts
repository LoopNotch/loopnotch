/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { parseBatch, parseLogContent } from '../src/adapters/index';
import {
  isOpenVerificationGroup,
  matchCcusageToReport,
  parseCcusageContent,
} from '../src/ccusage/index';
import { analyze, stripRawOutputsForUi } from '../src/core/analyze';
import {
  detectCompoundCheckHint,
  isCompoundCheckHint,
} from '../src/core/compoundCheck';
import { evaluateReviewFindings } from '../src/core/findings';
import type { RunEvent } from '../src/core/types';
import { isVerificationCommand } from '../src/core/verifyCmd';
import {
  buildCaseHandoff,
  buildReportFactBundle,
  buildReportHandoff,
  toSafeCompoundCheckHintSummary,
} from '../src/handoff/index';

const CONTROLS_COMMANDS = [
  'npm test',
  'pytest -q',
  'cargo test',
  'go test ./...',
  'npx vitest run',
  'npm run build',
  'npm run typecheck',
  'pnpm lint',
  'npm run lint',
  'dotnet test',
  'tsc --noEmit',
  'python -m pytest',
  './gradlew test',
] as const;

function makeEvent(overrides: Partial<RunEvent> & Pick<RunEvent, 'cmd' | 'startedAt'>): RunEvent {
  const status = overrides.status ?? 'ok';
  const ok =
    overrides.ok !== undefined
      ? overrides.ok
      : status === 'ok'
        ? true
        : status === 'error'
          ? false
          : null;
  const statusReason =
    overrides.statusReason ??
    (status === 'ok'
      ? 'exit_zero'
      : status === 'error'
        ? 'exit_nonzero'
        : status === 'canceled'
          ? 'canceled'
          : 'missing_status');
  return {
    agent: 'Codex',
    sessionId: 'sess-1',
    sessionIdSource: 'explicit',
    callId: `call-${overrides.startedAt}`,
    cwd: '/demo/proj',
    completedAt: status === 'unknown' ? null : overrides.startedAt + 1000,
    t: overrides.startedAt,
    status,
    statusReason,
    ok,
    output: status === 'error' ? 'FAIL: assertion error' : 'ok',
    outputTruncated: false,
    model: 'gpt-5',
    fileSlot: 1,
    fileName: 'session.jsonl',
    callRef: 'line 1',
    resultRef: status === 'unknown' ? null : 'line 2',
    ...overrides,
  };
}

describe('strict isVerificationCommand characterization (controls.cjs)', () => {
  it('accepts all 13 standalone commands and rejects compound/piped/chained variants', () => {
    for (const cmd of CONTROLS_COMMANDS) {
      expect(isVerificationCommand(cmd), `standalone: ${cmd}`).toBe(true);
      expect(isVerificationCommand(`cd src && ${cmd}`), `cd &&: ${cmd}`).toBe(false);
      expect(isVerificationCommand(`${cmd} | tail -n 10`), `pipe: ${cmd}`).toBe(false);
      expect(isVerificationCommand(`${cmd} && echo done`), `chain: ${cmd}`).toBe(false);
    }

    for (const neg of ['git status', 'false', 'true']) {
      expect(isVerificationCommand(neg), `neg standalone: ${neg}`).toBe(false);
      expect(isVerificationCommand(`cd src && ${neg}`), `neg cd &&: ${neg}`).toBe(false);
    }
  });
});

describe('detectCompoundCheckHint narrow grammar', () => {
  it('accepts all 13 controls commands with cd src && and benign formatting variations', () => {
    for (const cmd of CONTROLS_COMMANDS) {
      expect(detectCompoundCheckHint(`cd src && ${cmd}`), `cd src && ${cmd}`).toEqual({
        kind: 'cd_and_check',
      });
      expect(isCompoundCheckHint(`cd src && ${cmd}`)).toBe(true);
    }

    const variations = [
      'cd my-pkg/sub_dir.1 && npm test',
      'cd ./src && npm test --runInBand',
      'cd src/ && pytest -q -k unit-test',
      'cd ./packages/web-app/ && npx vitest run --reporter=verbose',
      '  cd\t\tapp-core\t&&\tnpm   test  ',
      'cd .hidden && cargo test',
      'cd packages/a/b/c && go test ./...',
      'cd api && npm run test:unit',
    ];
    for (const cmd of variations) {
      expect(detectCompoundCheckHint(cmd), cmd).toEqual({ kind: 'cd_and_check' });
      expect(Object.keys(detectCompoundCheckHint(cmd)!)).toEqual(['kind']);
    }
  });

  it('rejects standalone checks, unsafe cd forms, shell operators, and non-verification RHS', () => {
    const negatives = [
      '',
      ...CONTROLS_COMMANDS,
      'cd - && npm test',
      'cd -P src && npm test',
      'cd -- src && npm test',
      'cd /abs/path && npm test',
      'cd ~/src && npm test',
      'cd .. && npm test',
      'cd ../src && npm test',
      'cd a/../b && npm test',
      'cd . && npm test',
      'cd ./ && npm test',
      'cd ... && npm test',
      'cd src//sub && npm test',
      'cd src// && npm test',
      'cd C:/proj && npm test',
      'cd $DIR && npm test',
      'cd $(pwd) && npm test',
      'cd `pwd` && npm test',
      'cd "src" && npm test',
      "cd 'src' && npm test",
      'cd src\\ sub && npm test',
      'cd src && npm test\necho done',
      'cd src && npm test\r\n',
      'cd src && npm test # comment',
      '(cd src && npm test)',
      '{ cd src && npm test; }',
      'cd src && npm test | tail -n 10',
      'cd src && npm test > out.log',
      'cd src && npm test < in.txt',
      'cd src && npm test && echo ok',
      'cd a && cd b && npm test',
      'cd src && npm test; echo ok',
      'cd src || npm test',
      'cd src & npm test',
      'cd src &&& npm test',
      'cd src && npm test &&',
      '&& npm test',
      "printf '%s\\n' 'cd src && npm test'",
      'git status',
      'cd src && git status',
      'cd src && echo npm test',
      'cd src && npm test --help',
      'cd src && true',
      'cd src && false',
      'cd src && npm run dev',
      'npm test && echo done',
      'cd src && npm test *',
      'cd src && npm test ?',
      'cd src && npm test [a]',
      'cd src && npm test !foo',
      'cd src && npm test ~',
      'cd папка && npm test',
      'cd src && npm\x00test',
    ];

    for (const cmd of negatives) {
      expect(detectCompoundCheckHint(cmd), JSON.stringify(cmd)).toBeNull();
      expect(isCompoundCheckHint(cmd), JSON.stringify(cmd)).toBe(false);
    }

    expect(detectCompoundCheckHint(null as unknown as string)).toBeNull();
    expect(detectCompoundCheckHint(undefined as unknown as string)).toBeNull();
    expect(detectCompoundCheckHint(123 as unknown as string)).toBeNull();
  });

  it('handles 100,000-character input in under 20ms', () => {
    const longStr = `cd ${'a'.repeat(50_000)} && ${'b'.repeat(50_000)}`;
    const start = performance.now();
    const res = detectCompoundCheckHint(longStr);
    const elapsed = performance.now() - start;
    expect(res).toBeNull();
    expect(elapsed).toBeLessThan(20);
  });
});

describe('analyze integration and strict invariance', () => {
  it('records hints for all 4 statuses without promoting them to verified checks', () => {
    const events: RunEvent[] = [
      makeEvent({ callId: 'c1', cmd: 'cd src && npm test', startedAt: 1000, status: 'ok' }),
      makeEvent({ callId: 'c2', cmd: 'cd src && npm test', startedAt: 3000, status: 'error' }),
      makeEvent({ callId: 'c3', cmd: 'cd src && npm test', startedAt: 5000, status: 'unknown' }),
      makeEvent({ callId: 'c4', cmd: 'cd src && npm test', startedAt: 7000, status: 'canceled' }),
    ];

    const report = analyze(events);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]!.isVerificationCheck).toBe(false);

    const project = report.projects[0]!;
    expect(project.checks).toHaveLength(0);
    expect(project.lastVerifiedCheck).toBeNull();
    expect(project.compoundCheckHints).toHaveLength(4);
    expect(project.compoundCheckHints.map((h) => h.status)).toEqual([
      'canceled',
      'unknown',
      'error',
      'ok',
    ]);

    const stripped = stripRawOutputsForUi(report);
    expect(stripped.projects[0]!.compoundCheckHints).toEqual(project.compoundCheckHints);
    stripped.projects[0]!.compoundCheckHints[0]!.callRef = 'mutated';
    expect(project.compoundCheckHints[0]!.callRef).not.toBe('mutated');

    const canceledOnly = analyze([
      makeEvent({ callId: 'cx', cmd: 'cd src && npm test', startedAt: 9000, status: 'canceled' }),
    ]);
    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const { text } = buildReportHandoff(
          canceledOnly,
          { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] },
          preset,
          { locale }
        );
        if (locale === 'en') {
          expect(text).toContain('the whole command was canceled and check execution is not confirmed');
          expect(text).not.toContain('## Recent passing checks');
        } else {
          expect(text).toContain('вся команда была отменена, запуск проверки не подтверждён');
          expect(text).not.toContain('## Последние успешные проверки');
        }
      }
    }
  });

  it('sorts hints by outcome time desc, then groupNumber asc, then runIndex desc', () => {
    const events: RunEvent[] = [
      makeEvent({
        callId: 'g1-0',
        cmd: 'cd a && npm test',
        startedAt: 1000,
        completedAt: 5000,
        status: 'ok',
      }),
      makeEvent({
        callId: 'g1-1',
        cmd: 'cd a && npm test',
        startedAt: 2000,
        completedAt: 5000,
        status: 'ok',
      }),
      makeEvent({
        callId: 'g2-0',
        cmd: 'cd b && pytest -q',
        startedAt: 1000,
        completedAt: 5000,
        status: 'error',
      }),
      makeEvent({
        callId: 'g2-1',
        cmd: 'cd b && pytest -q',
        startedAt: 6000,
        completedAt: 9000,
        status: 'ok',
      }),
    ];
    const report = analyze(events);
    const hints = report.projects[0]!.compoundCheckHints;
    expect(hints).toHaveLength(4);
    expect(hints[0]!.completedAt).toBe(9000);
    // Remaining three share completedAt 5000: lower groupNumber first, then higher runIndex first
    const tie = hints.slice(1);
    expect(tie[0]!.groupNumber).toBeLessThanOrEqual(tie[1]!.groupNumber);
    expect(tie[1]!.groupNumber).toBeLessThanOrEqual(tie[2]!.groupNumber);
    const sameGroupTie = tie.filter((h) => h.groupNumber === tie[0]!.groupNumber);
    if (sameGroupTie.length === 2) {
      expect(sameGroupTie[0]!.runIndex).toBeGreaterThan(sameGroupTie[1]!.runIndex);
    }
  });

  it('preserves strict invariance across classifications, findings, checks, and ccusage matching', () => {
    const events: RunEvent[] = [
      makeEvent({
        sessionId: 'sess-a',
        callId: 'a1',
        cmd: 'npm test',
        startedAt: 1000,
        status: 'error',
        output: 'AssertionError: boom',
        gitBranch: 'feat/main',
      }),
      makeEvent({
        sessionId: 'sess-a',
        callId: 'a2',
        cmd: 'npm test',
        startedAt: 3000,
        status: 'error',
        output: 'AssertionError: boom',
        gitBranch: 'feat/main',
      }),
      makeEvent({
        sessionId: 'sess-a',
        callId: 'a3',
        cmd: 'cd packages/web && pytest -q',
        startedAt: 5000,
        status: 'ok',
        gitBranch: 'feat/main',
      }),
      makeEvent({
        sessionId: 'sess-a',
        callId: 'a4',
        cmd: 'git status',
        startedAt: 7000,
        status: 'ok',
        gitBranch: 'feat/main',
      }),
      makeEvent({
        sessionId: 'sess-b',
        callId: 'b1',
        cmd: 'npm test',
        startedAt: 9000,
        status: 'ok',
        gitBranch: 'main',
      }),
    ];

    const report = analyze(events);
    const npmGroup = report.groups.find((g) => g.cmd === 'npm test')!;
    const compoundGroup = report.groups.find((g) => g.cmd === 'cd packages/web && pytest -q')!;
    const gitGroup = report.groups.find((g) => g.cmd === 'git status')!;

    expect(npmGroup.isVerificationCheck).toBe(true);
    expect(npmGroup.classification).toBe('cross_branch_unconfirmed');
    expect(npmGroup.priority).toBe(25);
    expect(npmGroup.failCount).toBe(2);
    expect(npmGroup.passCount).toBe(1);
    expect(npmGroup.freshness).toBe('same_branch_commit_unknown');
    expect(isOpenVerificationGroup(npmGroup)).toBe(true);

    expect(compoundGroup.isVerificationCheck).toBe(false);
    expect(compoundGroup.classification).toBe('single_run');
    expect(compoundGroup.priority).toBe(90);
    expect(compoundGroup.freshness).toBeNull();
    expect(isOpenVerificationGroup(compoundGroup)).toBe(false);

    expect(gitGroup.isVerificationCheck).toBe(false);
    expect(report.projects[0]!.checks.map((c) => c.cmd)).toEqual(['npm test']);
    expect(report.projects[0]!.compoundCheckHints).toHaveLength(1);

    const findings = evaluateReviewFindings(report);
    expect(findings.findings.some((f) => f.ruleId === 'LN-R01-branch-verification')).toBe(true);
    expect(findings.findings.some((f) => f.ruleId === 'LN-R05-external-unconfirmed')).toBe(false);

    const ccusage = parseCcusageContent(
      JSON.stringify({
        session: [
          {
            agent: 'codex',
            period: '2026/12/15/rollout-2026-12-15T08-04-00-00000002-1111-4000-8000-111111111112',
            totalCost: 1.25,
            totalTokens: 1000,
            inputTokens: 800,
            outputTokens: 200,
          },
        ],
      })
    );
    expect(ccusage.ok).toBe(true);
    const match = matchCcusageToReport(report, ccusage);
    expect(match.reportMatchedRowCount).toBe(0);
    // Strict invariance: verify matching with an explicit matching Codex UUID session ID
    const codexId = '00000002-1111-4000-8000-111111111112';
    const reportWithUuid = analyze([
      ...events.map((e) =>
        e.sessionId === 'sess-a' ? { ...e, sessionId: codexId, rawSessionId: codexId } : e
      ),
    ]);
    const reportWithoutCompound = analyze([
      ...events
        .filter((e) => e.cmd !== 'cd packages/web && pytest -q')
        .map((e) =>
          e.sessionId === 'sess-a' ? { ...e, sessionId: codexId, rawSessionId: codexId } : e
        ),
    ]);
    const matchWith = matchCcusageToReport(reportWithUuid, ccusage);
    const matchWithout = matchCcusageToReport(reportWithoutCompound, ccusage);
    expect(matchWith.matchedSessions.length).toBe(1);
    expect(matchWith.matchedSessions.length).toBe(matchWithout.matchedSessions.length);
    expect(matchWith.totalTokens).toBe(matchWithout.totalTokens);
  });

  it('keeps direct FAIL open across silent branch switch and compound exit 0', () => {
    const baseEvents: RunEvent[] = [
      makeEvent({
        callId: 'e1',
        cmd: 'npm test',
        startedAt: 1000,
        status: 'error',
        gitBranch: 'feat/work',
      }),
      makeEvent({
        callId: 'e2',
        cmd: 'git switch main',
        startedAt: 3000,
        status: 'ok',
        gitBranch: 'main',
        gitSource: 'git_command',
      }),
      makeEvent({
        callId: 'e3',
        cmd: 'cd src && npm test',
        startedAt: 5000,
        status: 'ok',
      }),
    ];

    const report1 = analyze(baseEvents);
    const npm1 = report1.groups.find((g) => g.cmd === 'npm test')!;
    expect(npm1.last.status).toBe('error');
    expect(isOpenVerificationGroup(npm1)).toBe(true);
    expect(report1.projects[0]!.lastVerifiedCheck).toBeNull();
    expect(report1.projects[0]!.compoundCheckHints).toHaveLength(1);

    // Subsequent direct pass on different branch stays open (LN-R01)
    const reportDiff = analyze([
      ...baseEvents,
      makeEvent({
        callId: 'e4',
        cmd: 'npm test',
        startedAt: 7000,
        status: 'ok',
        gitBranch: 'main',
      }),
    ]);
    const npmDiff = reportDiff.groups.find((g) => g.cmd === 'npm test')!;
    expect(npmDiff.classification).toBe('cross_branch_unconfirmed');
    expect(isOpenVerificationGroup(npmDiff)).toBe(true);
    const diffFindings = evaluateReviewFindings(reportDiff);
    expect(diffFindings.findings.some((f) => f.ruleId === 'LN-R01-branch-verification')).toBe(true);

    // Subsequent direct pass on same branch closes normally
    const reportSame = analyze([
      ...baseEvents,
      makeEvent({
        callId: 'e4',
        cmd: 'npm test',
        startedAt: 7000,
        status: 'ok',
        gitBranch: 'feat/work',
      }),
    ]);
    const npmSame = reportSame.groups.find((g) => g.cmd === 'npm test')!;
    expect(npmSame.classification).toBe('recovered_after_error');
    expect(isOpenVerificationGroup(npmSame)).toBe(false);
  });

  it('isolates multi-directory projects and avoids double-counting duplicate files', () => {
    const fileA = [
      JSON.stringify({ type: 'session_meta', payload: { id: 's-a', cwd: '/proj-a' } }),
      JSON.stringify({
        timestamp: '2026-12-15T08:01:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'r1',
          arguments: JSON.stringify({ cmd: 'cd src && npm test' }),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T08:02:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'r1',
          output: 'Process exited with code 0\nOutput:\nok',
        },
      }),
    ].join('\n');

    const fileB = [
      JSON.stringify({ type: 'session_meta', payload: { id: 's-b', cwd: '/proj-b' } }),
      JSON.stringify({
        timestamp: '2026-12-15T08:03:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'r2',
          arguments: JSON.stringify({ cmd: 'cd src && npm test' }),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T08:04:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'r2',
          output: 'Process exited with code 0\nOutput:\nok',
        },
      }),
    ].join('\n');

    const batch = parseBatch([
      { name: 'a.jsonl', size: fileA.length, text: fileA },
      { name: 'a-dup.jsonl', size: fileA.length, text: fileA },
      { name: 'b.jsonl', size: fileB.length, text: fileB },
    ]);
    const report = analyze(batch.events);
    expect(report.projects).toHaveLength(2);
    expect(report.projects[0]!.compoundCheckHints).toHaveLength(1);
    expect(report.projects[1]!.compoundCheckHints).toHaveLength(1);
  });
});

describe('all 4 agent formats via parseLogContent (with and without cwd)', () => {
  const formats: Array<{ name: string; withCwd: string; withoutCwd: string }> = [
    {
      name: 'Codex',
      withCwd: [
        JSON.stringify({ type: 'session_meta', payload: { id: 'codex-1', cwd: '/demo/app' } }),
        JSON.stringify({
          timestamp: '2026-12-15T08:01:00Z',
          type: 'response_item',
          payload: {
            type: 'function_call',
            name: 'exec_command',
            call_id: 'c1',
            arguments: JSON.stringify({ cmd: 'cd src && npm test' }),
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-15T08:02:00Z',
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            call_id: 'c1',
            output: 'Process exited with code 0\nOutput:\npassed',
          },
        }),
      ].join('\n'),
      withoutCwd: [
        JSON.stringify({ type: 'session_meta', payload: { id: 'codex-2' } }),
        JSON.stringify({
          timestamp: '2026-12-15T08:01:00Z',
          type: 'response_item',
          payload: {
            type: 'function_call',
            name: 'exec_command',
            call_id: 'c2',
            arguments: JSON.stringify({ cmd: 'cd src && npm test' }),
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-15T08:02:00Z',
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            call_id: 'c2',
            output: 'Process exited with code 0\nOutput:\npassed',
          },
        }),
      ].join('\n'),
    },
    {
      name: 'Claude Code',
      withCwd: [
        JSON.stringify({
          type: 'assistant',
          sessionId: 'claude-1',
          cwd: '/demo/app',
          timestamp: '2026-12-15T08:01:00Z',
          message: {
            content: [
              { type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'cd packages/api && pytest -q' } },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: 'claude-1',
          timestamp: '2026-12-15T08:02:00Z',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'u1', is_error: false, content: '3 passed' }],
          },
        }),
      ].join('\n'),
      withoutCwd: [
        JSON.stringify({
          type: 'assistant',
          sessionId: 'claude-2',
          timestamp: '2026-12-15T08:01:00Z',
          message: {
            content: [
              { type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'cd packages/api && pytest -q' } },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: 'claude-2',
          timestamp: '2026-12-15T08:02:00Z',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'u2', is_error: false, content: '3 passed' }],
          },
        }),
      ].join('\n'),
    },
    {
      name: 'OpenCode',
      withCwd: JSON.stringify({
        info: { id: 'oc-1', directory: '/demo/app' },
        messages: [
          {
            info: { role: 'assistant' },
            parts: [
              {
                type: 'tool',
                tool: 'bash',
                callID: 'oc-c1',
                state: {
                  status: 'completed',
                  metadata: { exit: 0 },
                  output: 'test result: ok',
                  input: { command: 'cd crates/core && cargo test' },
                  time: { start: '2026-12-15T08:01:00Z' },
                },
              },
            ],
          },
        ],
      }),
      withoutCwd: JSON.stringify({
        info: { id: 'oc-2' },
        messages: [
          {
            info: { role: 'assistant' },
            parts: [
              {
                type: 'tool',
                tool: 'bash',
                callID: 'oc-c2',
                state: {
                  status: 'completed',
                  metadata: { exit: 0 },
                  output: 'test result: ok',
                  input: { command: 'cd crates/core && cargo test' },
                  time: { start: '2026-12-15T08:01:00Z' },
                },
              },
            ],
          },
        ],
      }),
    },
    {
      name: 'Antigravity',
      withCwd: [
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-15T08:01:00Z',
          tool_calls: [
            { name: 'run_command', args: { CommandLine: 'cd services/web && go test ./...', Cwd: '/demo/app' } },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-12-15T08:02:00Z',
          content: 'Command exited with code 0.\n\nCommand output:\nok  pkg',
        }),
      ].join('\n'),
      withoutCwd: [
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-15T08:01:00Z',
          tool_calls: [
            { name: 'run_command', args: { CommandLine: 'cd services/web && go test ./...' } },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-12-15T08:02:00Z',
          content: 'Command exited with code 0.\n\nCommand output:\nok  pkg',
        }),
      ].join('\n'),
    },
  ];

  for (const fmt of formats) {
    it(`detects compound check hint for ${fmt.name} with and without cwd`, () => {
      for (const variant of [
        { label: 'with cwd', raw: fmt.withCwd, expectedScope: 'cwd' as const },
        { label: 'without cwd', raw: fmt.withoutCwd, expectedScope: 'session' as const },
      ]) {
        const parsed = parseLogContent(variant.raw, 1);
        expect(parsed.events.length, `${fmt.name} ${variant.label}`).toBe(1);
        const report = analyze(parsed.events);
        expect(report.projects[0]!.scopeKind).toBe(variant.expectedScope);
        expect(report.projects[0]!.checks).toHaveLength(0);
        expect(report.projects[0]!.lastVerifiedCheck).toBeNull();
        expect(report.projects[0]!.compoundCheckHints).toHaveLength(1);
        expect(report.projects[0]!.compoundCheckHints[0]!.kind).toBe('cd_and_check');
      }
    });
  }
});

describe('handoff templates and canary privacy guarantees', () => {
  it('leaks no canary values in hints, safe summaries, case handoffs, or report handoffs', () => {
    const canaries = [
      'CANARY_CWD_101',
      'CANARY_SUBDIR_202',
      'CANARY_CMD_ARG_303',
      'CANARY_OUTPUT_404',
      'CANARY_SESSION_505',
      'CANARY_FILE_606',
    ];

    const report = analyze([
      makeEvent({
        cwd: `/demo/${canaries[0]}`,
        cmd: `cd ${canaries[1]} && pytest -q --tag=${canaries[2]}`,
        output: `stderr ${canaries[3]}`,
        sessionId: canaries[4]!,
        fileName: `${canaries[5]}.jsonl`,
        startedAt: 1000,
        status: 'ok',
      }),
      makeEvent({
        cwd: `/demo/${canaries[0]}`,
        cmd: `cd ${canaries[1]} && pytest -q --tag=${canaries[2]}`,
        output: `stderr ${canaries[3]}`,
        sessionId: canaries[4]!,
        fileName: `${canaries[5]}.jsonl`,
        startedAt: 3000,
        status: 'canceled',
      }),
    ]);

    const hints = report.projects[0]!.compoundCheckHints;
    const hintsJson = JSON.stringify(hints);
    for (const c of canaries) {
      expect(hintsJson).not.toContain(c);
    }

    const group = report.groups[0]!;
    const summary = toSafeCompoundCheckHintSummary(
      hints,
      {},
      new Map([[group.number, group.key]]),
      'en'
    );
    const summaryJson = JSON.stringify(summary);
    for (const c of canaries) {
      expect(summaryJson).not.toContain(c);
    }

    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const caseOut = buildCaseHandoff(group, preset, { locale });
        const reportOut = buildReportHandoff(
          report,
          { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] },
          preset,
          { locale }
        );
        for (const c of canaries) {
          expect(caseOut.text).not.toContain(c);
          expect(JSON.stringify(caseOut.bundle.compoundCheckHints)).not.toContain(c);
          expect(JSON.stringify(caseOut.bundle.checks)).not.toContain(c);
          expect(JSON.stringify(caseOut.bundle.verifiedChecks)).not.toContain(c);
          expect(reportOut.text).not.toContain(c);
          expect(JSON.stringify(reportOut.bundle.compoundCheckHints)).not.toContain(c);
          expect(JSON.stringify(reportOut.bundle.checks)).not.toContain(c);
          expect(JSON.stringify(reportOut.bundle.verifiedChecks)).not.toContain(c);
        }
      }
    }
  });

  it('places compound hint notes in the right sections across all presets and locales', () => {
    const report = analyze([
      makeEvent({
        callId: 'h1',
        cmd: 'cd src && npm test',
        startedAt: 1000,
        status: 'ok',
      }),
      makeEvent({
        callId: 'h2',
        cmd: 'cd api && pytest -q',
        startedAt: 3000,
        status: 'canceled',
      }),
    ]);

    // Empty selected cases with selectedProjectId still surfaces compound hints
    const emptyBundle = buildReportFactBundle(
      report,
      { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] },
      { locale: 'en' }
    );
    expect(emptyBundle.compoundCheckHints?.recordCount).toBe(2);
    expect(emptyBundle.compoundCheckHints?.canceledCount).toBe(1);

    const briefEn = buildReportHandoff(
      report,
      { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] },
      'brief',
      { locale: 'en' }
    ).text;
    expect(briefEn).toContain('Possible checks in compound commands (2 records:');
    expect(briefEn).toContain('including 1 canceled — canceled commands do not confirm check execution');

    const checklistRu = buildReportHandoff(
      report,
      { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] },
      'checklist',
      { locale: 'ru' }
    ).text;
    expect(checklistRu).toContain('Риски и проблемы:');
    expect(checklistRu).toContain('Возможные проверки в составных командах (2 записи:');
    expect(checklistRu).toContain('из них отменено: 1 — при отмене запуск проверки не подтверждён');

    const promptEn = buildReportHandoff(
      report,
      { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] },
      'continuation_prompt',
      { locale: 'en' }
    ).text;
    const unconfirmedIdx = promptEn.indexOf('## Unconfirmed results');
    const hintIdx = promptEn.indexOf('Possible checks in compound commands');
    expect(unconfirmedIdx).toBeGreaterThan(-1);
    expect(hintIdx).toBeGreaterThan(unconfirmedIdx);

    const passingIdx = promptEn.indexOf('## Recent passing checks');
    if (passingIdx !== -1) {
      expect(hintIdx).toBeGreaterThan(passingIdx);
      const passingSection = promptEn.slice(passingIdx, unconfirmedIdx);
      expect(passingSection).not.toContain('Possible checks in compound commands');
    }

    // Single-case normal brief with custom label
    const singleGroup = report.groups[0]!;
    const singleNormalBrief = buildCaseHandoff(singleGroup, 'brief', {
      locale: 'en',
      customLabel: 'web unit check',
    }).text;
    expect(singleNormalBrief).toContain('Possible checks in compound commands (1 record: web unit check (command');

    // Multi-case report brief
    const multiBrief = buildReportHandoff(
      report,
      {
        selectedProjectId: 1,
        allowMixProjects: false,
        selectedGroupKeys: report.groups.map((g) => g.key),
      },
      'brief',
      { locale: 'ru' }
    ).text;
    expect(multiBrief).toContain('Возможные проверки в составных командах (2 записи:');

    // Single-case cross-branch brief also surfaces project compound hints
    const crossReport = analyze([
      makeEvent({
        callId: 'cb1',
        cmd: 'npm test',
        startedAt: 1000,
        status: 'error',
        gitBranch: 'feat/a',
      }),
      makeEvent({
        callId: 'cb2',
        cmd: 'npm test',
        startedAt: 3000,
        status: 'ok',
        gitBranch: 'main',
      }),
      makeEvent({
        callId: 'cb3',
        cmd: 'cd src && npm test',
        startedAt: 5000,
        status: 'ok',
      }),
    ]);
    const crossGroup = crossReport.groups.find((g) => g.cmd === 'npm test')!;
    const crossBrief = buildReportHandoff(
      crossReport,
      { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [crossGroup.key] },
      'brief',
      { locale: 'en' }
    ).text;
    expect(crossBrief).toContain('Possible checks in compound commands (1 record:');
  });

  it('omits compound hint text completely when there are no hints', () => {
    const report = analyze([
      makeEvent({ callId: 's1', cmd: 'npm test', startedAt: 1000, status: 'ok' }),
    ]);
    expect(report.projects[0]!.compoundCheckHints).toEqual([]);
    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const { bundle, text } = buildReportHandoff(
          report,
          { selectedProjectId: 1, allowMixProjects: false, selectedGroupKeys: [] },
          preset,
          { locale }
        );
        expect(bundle.compoundCheckHints).toBeNull();
        expect(text).not.toContain('compound commands');
        expect(text).not.toContain('составных командах');
      }
    }
  });
});

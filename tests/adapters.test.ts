/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { parseBatch, parseLogContent } from '../src/adapters';
import { isOpenVerificationGroup } from '../src/ccusage/index';
import { analyze } from '../src/core/analyze';
import {
  fnv1aHash,
  normalizeErrorOutput,
  parseAntigravityOutput,
  parseCodexOutput,
  parseTimestamp,
} from '../src/core/normalize';
import { LIMITS } from '../src/core/types';

const nodeProcess = (
  globalThis as unknown as {
    process?: {
      getBuiltinModule?: (name: string) => {
        readFileSync(path: URL, encoding: 'utf8'): string;
      };
    };
  }
).process;

const fsBuiltin = nodeProcess?.getBuiltinModule?.('node:fs');
const readExample = (name: string): string => {
  if (!fsBuiltin) {
    throw new Error('node:fs builtin unavailable');
  }
  return fsBuiltin.readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8');
};

describe('normalize helpers', () => {
  it('computes deterministic fnv1aHash fingerprints', () => {
    const a = fnv1aHash('hello world');
    const b = fnv1aHash('hello world');
    const c = fnv1aHash('hello world!');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });

  it('validates timestamps and rejects out-of-range or invalid values', () => {
    expect(parseTimestamp(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(parseTimestamp(0)).toBe(0);
    expect(parseTimestamp('2026-12-15T08:01:00Z')).toBe(Date.parse('2026-12-15T08:01:00Z'));
    expect(Number.isNaN(parseTimestamp('not-a-date'))).toBe(true);
    expect(Number.isNaN(parseTimestamp(''))).toBe(true);
    expect(Number.isNaN(parseTimestamp(null))).toBe(true);
    expect(Number.isNaN(parseTimestamp(Number.POSITIVE_INFINITY))).toBe(true);
    expect(Number.isNaN(parseTimestamp(8.64e15 + 1))).toBe(true);
    expect(Number.isNaN(parseTimestamp(-8.64e15 - 1))).toBe(true);
  });

  it('normalizes CRLF and trims outer whitespace only', () => {
    expect(normalizeErrorOutput('  line 1\r\n  line 2  \r\n')).toBe('line 1\n  line 2');
    expect(normalizeErrorOutput('\n\tError: ENOENT  foo  bar\t\n')).toBe(
      'Error: ENOENT  foo  bar'
    );
  });

  it('parseCodexOutput preserves empty string output from JSON without falling back to raw JSON', () => {
    const emptyOk = parseCodexOutput(
      JSON.stringify({ output: '', metadata: { exit_code: 0 } })
    );
    expect(emptyOk).toEqual({
      ok: true,
      status: 'ok',
      statusReason: 'exit_zero',
      output: '',
    });

    const emptyFail = parseCodexOutput({ output: '', exit_code: 2 });
    expect(emptyFail).toEqual({
      ok: false,
      status: 'error',
      statusReason: 'exit_nonzero',
      output: '',
    });
  });

  it('parseCodexOutput parses exit code headers and strips Output wrapper within 512 chars', () => {
    const res1 = parseCodexOutput(
      'Exit code: 1\r\nOutput:\r\nAssertionError: expected 1 to be 2\r\n'
    );
    expect(res1).toEqual({
      ok: false,
      status: 'error',
      statusReason: 'exit_nonzero',
      output: 'AssertionError: expected 1 to be 2',
    });

    const res2 = parseCodexOutput('Command exited with code -1.\nOutput:\nKilled');
    expect(res2).toEqual({
      ok: false,
      status: 'error',
      statusReason: 'exit_nonzero',
      output: 'Killed',
    });

    const longPrefix = 'x'.repeat(600) + '\nOutput:\nkept';
    const res3 = parseCodexOutput(longPrefix);
    expect(res3.output).toBe(longPrefix);
    expect(res3.status).toBe('unknown');
    expect(res3.statusReason).toBe('missing_status');
  });

  it('parseAntigravityOutput returns empty string when Command output: is absent', () => {
    expect(
      parseAntigravityOutput('Command exited with code 1.\n\nNo output from the command.', '')
    ).toEqual({
      exitCode: 1,
      output: '',
    });

    expect(
      parseAntigravityOutput(
        'Command exited with code 0.\n\nCommand output:\nfirst\nCommand output:\nsecond',
        null
      )
    ).toEqual({
      exitCode: 0,
      output: 'first\nCommand output:\nsecond',
    });

    expect(
      parseAntigravityOutput(
        'Command exited with code 1.\n\nCommand output:\nignored',
        'Permission denied\r\n'
      )
    ).toEqual({
      exitCode: 1,
      output: 'Permission denied',
    });
  });
});

describe('examples/ compatibility and Tests.cjs parity', () => {
  it('parses all 4 example files accurately', () => {
    const cod = readExample('01-codex.jsonl');
    const cla = readExample('02-claude.jsonl');
    const op = readExample('03-opencode.json');
    const ag = readExample('04-antigravity.jsonl');

    const rCod = parseLogContent(cod, 1, '01-codex.jsonl');
    expect(rCod.diagnostic.status).toBe('ok');
    expect(rCod.diagnostic.formats).toEqual(['Codex']);
    expect(rCod.events).toHaveLength(1);
    expect(rCod.events[0]).toMatchObject({
      agent: 'Codex',
      sessionId: 'Codex/session-1',
      callId: 'run1',
      cwd: '/demo/sample',
      cmd: 'pytest -q tests/test_prices.py',
      startedAt: Date.parse('2026-12-15T08:01:00Z'),
      completedAt: Date.parse('2026-12-15T08:02:00Z'),
      status: 'error',
      statusReason: 'exit_nonzero',
      ok: false,
      output: 'FileNotFoundError: fixture.csv',
      callRef: 'Строка 2',
      resultRef: 'Строка 3',
    });

    const rCla = parseLogContent(cla, 2, '02-claude.jsonl');
    expect(rCla.diagnostic.status).toBe('ok');
    expect(rCla.diagnostic.formats).toEqual(['Claude Code']);
    expect(rCla.events).toHaveLength(1);
    expect(rCla.events[0]).toMatchObject({
      agent: 'Claude Code',
      sessionId: 'Claude Code/session2',
      callId: 'run2',
      cwd: '/demo/sample',
      cmd: 'pytest -q tests/test_prices.py',
      startedAt: Date.parse('2026-12-15T08:04:00Z'),
      completedAt: Date.parse('2026-12-15T08:05:00Z'),
      status: 'error',
      statusReason: 'tool_error',
      ok: false,
      output: 'FileNotFoundError: fixture.csv',
      callRef: 'Строка 1',
      resultRef: 'Строка 2',
    });

    const rOp = parseLogContent(op, 3, '03-opencode.json');
    expect(rOp.diagnostic.status).toBe('ok');
    expect(rOp.diagnostic.formats).toEqual(['OpenCode']);
    expect(rOp.events).toHaveLength(1);
    expect(rOp.events[0]).toMatchObject({
      agent: 'OpenCode',
      sessionId: 'OpenCode/session3',
      callId: 'run3',
      cwd: '/demo/sample',
      cmd: 'pytest -q tests/test_prices.py',
      startedAt: Date.parse('2026-12-15T08:06:00Z'),
      completedAt: null,
      status: 'error',
      statusReason: 'exit_nonzero',
      ok: false,
      output: 'FileNotFoundError: fixture.csv',
      callRef: 'Сообщение 1 · часть 1',
      resultRef: 'Сообщение 1 · часть 1',
    });

    const rAg = parseLogContent(ag, 4, '04-antigravity.jsonl');
    expect(rAg.diagnostic.status).toBe('ok');
    expect(rAg.diagnostic.formats).toEqual(['Antigravity']);
    expect(rAg.diagnostic.experimental).toBe(true);
    expect(rAg.events).toHaveLength(1);
    expect(rAg.events[0]).toMatchObject({
      agent: 'Antigravity',
      sessionId: `Antigravity/${fnv1aHash(ag)}`,
      cwd: '/demo/sample',
      cmd: 'pytest -q tests/test_prices.py',
      startedAt: Date.parse('2026-12-15T08:09:00Z'),
      completedAt: Date.parse('2026-12-15T08:10:00Z'),
      status: 'ok',
      statusReason: 'exit_zero',
      ok: true,
      output: '4 passed',
      callRef: 'Строка 1',
      resultRef: 'Строка 2',
    });
  });

  it('matches Tests.cjs edge-case mutations', () => {
    const cod = readExample('01-codex.jsonl');
    const cla = readExample('02-claude.jsonl');
    const op = readExample('03-opencode.json');
    const ag = readExample('04-antigravity.jsonl');

    expect(
      parseLogContent(cod.replace('Process exited with code 1', 'unavailable'), 1).events[0]?.ok
    ).toBeNull();
    expect(
      parseLogContent(ag.replace('Command exited with code 0.', ''), 1).events[0]?.ok
    ).toBeNull();

    const nonAdj = parseLogContent(ag.replace('"step_index": 2', '"step_index": 3'), 1);
    expect(nonAdj.events).toHaveLength(0);
    expect(nonAdj.skip).toBe(1);

    expect(
      parseLogContent(cla.replace('"is_error": true', '"is_error": false'), 1).events[0]?.ok
    ).toBe(true);
    expect(parseLogContent(cod.replace('code 1', 'code 0'), 1).events[0]?.ok).toBe(true);
    expect(parseLogContent(op.replace('"exit": 1', '"exitCode": 0'), 1).events[0]?.ok).toBe(
      true
    );

    const malformed = parseLogContent('not-json\n' + cod, 1);
    expect(malformed.bad).toBe(1);
    expect(malformed.events).toHaveLength(1);
    expect(malformed.diagnostic.status).toBe('partial');

    const unpaired = parseLogContent(cod.split('\n').slice(0, 2).join('\n'), 1);
    expect(unpaired.events).toHaveLength(0);
    expect(unpaired.skip).toBe(1);
    expect(unpaired.diagnostic.status).toBe('no_commands');
  });
});

describe('Codex adapter edge cases', () => {
  it('extracts model, turn_context overrides, array commands, and preserves arguments/whitespace', () => {
    const lines = [
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-1', cwd: '/repo', model_provider: 'openai' },
      }),
      JSON.stringify({
        type: 'turn_context',
        payload: { cwd: '/repo/sub', model: 'gpt-5.4' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:00:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'shell_command',
          call_id: 'c1',
          arguments: { command: ['/bin/bash', '-lc', '  echo  "a  b" --flag=1  '] },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:00:02Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'c1',
          output: JSON.stringify({ output: '', metadata: { exit_code: 0 } }),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:01:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'functions.exec_command',
          call_id: 'c2',
          arguments: { cmd: ['pytest', '-q'] },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:01:05Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'c2',
          output: 'Process exited with code 1\nOutput:\nfailed',
        },
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'rollout.jsonl');
    expect(res.diagnostic.status).toBe('ok');
    expect(res.events).toHaveLength(2);

    expect(res.events[0]).toMatchObject({
      cwd: '/repo/sub',
      model: 'gpt-5.4',
      cmd: 'echo  "a  b" --flag=1',
      status: 'ok',
      statusReason: 'exit_zero',
      ok: true,
      output: '',
    });

    expect(res.events[1]).toMatchObject({
      cmd: '["pytest","-q"]',
      model: 'gpt-5.4',
      status: 'error',
      statusReason: 'exit_nonzero',
      ok: false,
      output: 'failed',
    });
  });
});

describe('Claude Code adapter edge cases', () => {
  it('extracts model and handles ok, backgroundTaskId, interrupted, and missing status', () => {
    const lines = [
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-1',
        cwd: '/app',
        timestamp: '2026-12-15T10:00:00Z',
        message: {
          model: 'claude-sonnet-4-5',
          content: [
            { type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'npm run dev &' } },
            { type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'sleep 30' } },
            { type: 'tool_use', id: 'u3', name: 'Bash', input: { command: 'echo hi' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-1',
        timestamp: '2026-12-15T10:00:01Z',
        toolUseResult: { backgroundTaskId: 'bg-99' },
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'u1',
              is_error: false,
              content: [{ type: 'text', text: 'Started in background' }],
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-1',
        timestamp: '2026-12-15T10:00:03Z',
        toolUseResult: { interrupted: true },
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'u2',
              is_error: false,
              content: 'Interrupted',
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-1',
        timestamp: '2026-12-15T10:00:04Z',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'u3', content: 'hi' }],
        },
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'claude.jsonl');
    expect(res.events).toHaveLength(3);
    expect(res.events[0]).toMatchObject({
      model: 'claude-sonnet-4-5',
      status: 'unknown',
      statusReason: 'background_running',
      ok: null,
      output: 'Started in background',
    });
    expect(res.events[1]).toMatchObject({
      status: 'canceled',
      statusReason: 'canceled',
      ok: null,
    });
    expect(res.events[2]).toMatchObject({
      status: 'unknown',
      statusReason: 'missing_status',
      ok: null,
    });
  });
});

describe('OpenCode adapter edge cases', () => {
  it('extracts modelID, time fallback, running/error/truncated states', () => {
    const doc = {
      info: { id: 'oc-1', directory: '/proj' },
      messages: [
        {
          info: {
            role: 'assistant',
            modelID: 'anthropic/claude-opus',
            time: { created: 1_700_000_000_000 },
          },
          parts: [
            {
              type: 'tool',
              tool: 'shell',
              callID: 'p1',
              state: {
                status: 'completed',
                metadata: { exit: 0, truncated: true },
                output: 'ok',
                input: { command: 'npm test' },
                time: { start: 1_700_000_001_000, end: 1_700_000_005_000 },
              },
            },
            {
              type: 'tool',
              tool: 'bash',
              callID: 'p2',
              state: {
                status: 'running',
                input: { command: 'vite' },
              },
            },
            {
              type: 'tool',
              tool: 'bash',
              callID: 'p3',
              state: {
                status: 'error',
                error: 'spawn ENOENT',
                input: { command: 'missing-bin' },
                time: { start: 1_700_000_010_000, end: 1_700_000_010_500 },
              },
            },
          ],
        },
      ],
    };

    const res = parseLogContent(JSON.stringify(doc), 1, 'opencode.json');
    expect(res.diagnostic.status).toBe('partial');
    expect(res.diagnostic.truncatedOutputs).toBe(1);
    expect(res.events).toHaveLength(3);

    expect(res.events[0]).toMatchObject({
      model: 'anthropic/claude-opus',
      startedAt: 1_700_000_001_000,
      completedAt: 1_700_000_005_000,
      status: 'ok',
      statusReason: 'exit_zero',
      ok: true,
      outputTruncated: true,
      callRef: 'Сообщение 1 · часть 1',
      resultRef: 'Сообщение 1 · часть 1',
    });

    expect(res.events[1]).toMatchObject({
      startedAt: 1_700_000_000_000,
      completedAt: null,
      status: 'unknown',
      statusReason: 'background_running',
      ok: null,
      resultRef: null,
    });

    expect(res.events[2]).toMatchObject({
      status: 'error',
      statusReason: 'tool_error',
      ok: false,
      output: 'spawn ENOENT',
    });
  });
});

describe('Antigravity adapter edge cases', () => {
  it('handles model extraction, multi-tool skip, /rewind callId uniqueness, truncated_fields, and CANCELED', () => {
    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T11:00:00Z',
        model: 'gemini-3-pro',
        conversation_id: 'ag-conv-1',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', Cwd: '/app' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'RUN_COMMAND',
        status: 'DONE',
        created_at: '2026-12-15T11:00:05Z',
        content: 'Command exited with code 1.\n\nCommand output:\nfail',
        truncated_fields: ['content'],
      }),
      // /rewind back to step_index 1 at a later line
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T11:01:00Z',
        model: 'gemini-3-flash',
        conversation_id: 'ag-conv-1',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', Cwd: '/app' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        status: 'CANCELED',
        created_at: '2026-12-15T11:01:02Z',
        content: 'Command exited with code 0.\n\nCommand output:\npartial',
      }),
      // Multi-tool turn should safely skip without mis-attributing
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T11:02:00Z',
        tool_calls: [
          { name: 'run_command', args: { CommandLine: 'ls', Cwd: '/app' } },
          { name: 'view_file', args: { path: 'a.ts' } },
        ],
      }),
      JSON.stringify({
        step_index: 4,
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-15T11:02:01Z',
        content: 'Command exited with code 0.\n\nCommand output:\nfile content',
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'transcript.jsonl');
    expect(res.diagnostic.experimental).toBe(true);
    expect(res.diagnostic.status).toBe('partial');
    expect(res.diagnostic.truncatedOutputs).toBe(1);
    expect(res.diagnostic.skippedCalls).toBe(1);
    expect(res.diagnostic.reasons.some((r) => r.includes('transcript_full.jsonl'))).toBe(true);

    expect(res.events).toHaveLength(2);
    expect(res.events[0]).toMatchObject({
      callId: 'step1@L1',
      model: 'gemini-3-pro',
      outputTruncated: true,
      status: 'error',
      ok: false,
      output: 'fail',
    });
    expect(res.events[1]).toMatchObject({
      callId: 'step1@L3',
      model: 'gemini-3-flash',
      status: 'canceled',
      statusReason: 'canceled',
      ok: null,
    });
    expect(res.events[0]?.callId).not.toBe(res.events[1]?.callId);
  });

  it('resolves finished background tasks via SYSTEM_MESSAGE and emits unfinished ones at EOF', () => {
    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T12:00:00Z',
        conversation_id: 'ag-bg',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run build', Cwd: '/app' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'RUN_COMMAND',
        status: 'RUNNING',
        created_at: '2026-12-15T12:00:01Z',
        content: 'Background command started. Task id: task-101\n',
      }),
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T12:00:05Z',
        conversation_id: 'ag-bg',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run watch', Cwd: '/app' } }],
      }),
      JSON.stringify({
        step_index: 4,
        type: 'RUN_COMMAND',
        status: 'RUNNING',
        created_at: '2026-12-15T12:00:06Z',
        content: 'Running with task id: task-202',
      }),
      JSON.stringify({
        step_index: 5,
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-12-15T12:00:20Z',
        content:
          'Task id "task-101" finished with result:\nCommand exited with code 0.\n\nCommand output:\nBuilt dist/',
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'transcript.jsonl');
    expect(res.events).toHaveLength(2);

    const resolved = res.events.find((e) => e.cmd === 'npm run build');
    expect(resolved).toMatchObject({
      status: 'ok',
      statusReason: 'exit_zero',
      ok: true,
      output: 'Built dist/',
      completedAt: Date.parse('2026-12-15T12:00:20Z'),
      callRef: 'Строка 1',
      resultRef: 'Строка 5',
    });

    const unfinished = res.events.find((e) => e.cmd === 'npm run watch');
    expect(unfinished).toMatchObject({
      status: 'unknown',
      statusReason: 'background_running',
      ok: null,
      completedAt: null,
      callRef: 'Строка 3',
      resultRef: 'Строка 4',
    });
  });
});

describe('Batch diagnostics and limits', () => {
  it('distinguishes recognized no_commands from unreadable and oversized files', () => {
    const codexNoCmds = JSON.stringify({
      type: 'session_meta',
      payload: { id: 's-empty', cwd: '/app' },
    });
    const rNoCmd = parseLogContent(codexNoCmds, 1, 'no-cmds.jsonl');
    expect(rNoCmd.diagnostic.status).toBe('no_commands');
    expect(rNoCmd.diagnostic.formats).toEqual(['Codex']);

    const rUnrecognized = parseLogContent('{"unrelated": true}', 2, 'other.json');
    expect(rUnrecognized.diagnostic.status).toBe('unreadable');
    expect(rUnrecognized.diagnostic.formats).toEqual([]);

    const rTooBig = parseLogContent('', 3, 'huge.jsonl', LIMITS.MAX_FILE_BYTES + 1);
    expect(rTooBig.diagnostic.status).toBe('unreadable');
    expect(rTooBig.diagnostic.reasons[0]).toContain('32 МиБ');
  });

  it('enforces batch limits, flags duplicates, and produces identical fallback sessionIds for copied files', () => {
    const ag = readExample('04-antigravity.jsonl');
    const batch = parseBatch([
      { name: 'copy1.jsonl', size: ag.length, text: ag },
      { name: 'copy2.jsonl', size: ag.length, text: ag },
    ]);

    expect(batch.rejectedReason).toBeNull();
    expect(batch.diagnostics[0]?.duplicateFile).toBe(false);
    expect(batch.diagnostics[1]?.duplicateFile).toBe(true);
    expect(batch.events[0]?.sessionId).toBe(batch.events[1]?.sessionId);

    const tooManyFiles = Array.from({ length: LIMITS.MAX_FILES + 1 }, (_, i) => ({
      name: `f${i}.jsonl`,
      size: 10,
      text: ag,
    }));
    const rejectedCount = parseBatch(tooManyFiles);
    expect(rejectedCount.rejectedReason).toBeTruthy();
    expect(rejectedCount.events).toHaveLength(0);

    const rejectedBytes = parseBatch([
      { name: 'a.jsonl', size: 50 * 1024 * 1024, text: '' },
      { name: 'b.jsonl', size: 50 * 1024 * 1024, text: '' },
    ]);
    expect(rejectedBytes.rejectedReason).toBeTruthy();
    expect(rejectedBytes.events).toHaveLength(0);
  });

  it('supports English diagnostic locale for parseLogContent and parseBatch', () => {
    const emptyRes = parseLogContent('', 1, 'empty.jsonl', 0, 'en');
    expect(emptyRes.format).toBe('Format not recognized');
    expect(emptyRes.diagnostic.reasons).toEqual(['File is empty.']);

    const batch = parseBatch(
      [{ name: 'dup.json', size: 20, text: '{"unknown":1}' }],
      'en'
    );
    expect(batch.diagnostics[0]?.reasons[0]).toContain('Log format not recognized');

    const tooMany = Array.from({ length: LIMITS.MAX_FILES + 1 }, (_, i) => ({
      name: `f${i}.jsonl`,
      size: 1,
      text: '',
    }));
    const rejected = parseBatch(tooMany, 'en');
    expect(rejected.rejectedReason).toContain('File limit exceeded');
  });
});

describe('0.3 adapter upgrades', () => {
  it('unwraps Codex array outputs and parses Antigravity Created At / Completed At headers', () => {
    const arrRes = parseCodexOutput([
      { type: 'output_text', text: 'Exit code: 1\nOutput:\nfailed step' },
    ]);
    expect(arrRes).toEqual({
      ok: false,
      status: 'error',
      statusReason: 'exit_nonzero',
      output: 'failed step',
    });

    const jsonArrRes = parseCodexOutput(
      JSON.stringify([{ type: 'text', text: '{"output":"ok\\n","metadata":{"exit_code":0}}' }])
    );
    expect(jsonArrRes).toEqual({
      ok: true,
      status: 'ok',
      statusReason: 'exit_zero',
      output: 'ok',
    });

    const agRes = parseAntigravityOutput(
      'Created At: 2026-12-15T10:00:00Z\nCompleted At: 2026-12-15T10:00:05Z\nCommand exited with code 0.\n\nCommand output:\ndone',
      ''
    );
    expect(agRes).toEqual({
      exitCode: 0,
      output: 'done',
      createdAt: Date.parse('2026-12-15T10:00:00Z'),
      completedAt: Date.parse('2026-12-15T10:00:05Z'),
    });
  });

  it('parses Codex CommandExecution, local_shell_call, container.exec, git metadata, and deduplicates pairs', () => {
    const lines = [
      JSON.stringify({
        type: 'session_meta',
        payload: {
          session_id: 'cx-meta-1',
          cwd: '/repo',
          git: { branch: 'main', commit_hash: 'abc1234' },
        },
      }),
      JSON.stringify({
        type: 'world_state',
        payload: { state: { model: 'gpt-5-codex' } },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:00:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'container.exec',
          call_id: 'c1',
          arguments: { command: 'npm test' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:00:05Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'c1',
          output: JSON.stringify({ output: 'all pass', metadata: { exit_code: 0 } }),
        },
      }),
      // Duplicate CommandExecution for c1 -> should be ignored
      JSON.stringify({
        timestamp: '2026-12-15T09:00:05Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            id: 'c1',
            type: 'CommandExecution',
            command: ['/usr/bin/bash', '-lc', 'npm test'],
            cwd: '/repo',
            duration: { secs: 5, nanos: 0 },
            exit_code: 0,
            aggregated_output: 'all pass',
          },
        },
      }),
      // Standalone CommandExecution without response_item
      JSON.stringify({
        timestamp: '2026-12-15T09:01:10Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            id: 'ce-2',
            type: 'CommandExecution',
            command: ['/usr/bin/bash', '-lc', 'tsc --noEmit'],
            duration: { secs: 2, nanos: 500_000_000 },
            exit_code: 1,
            aggregated_output: 'TS2322',
          },
        },
      }),
      // local_shell_call + local_shell_call_output with turn_context git override
      JSON.stringify({
        type: 'turn_context',
        payload: { git: { branch: 'feat/x', commit: 'def5678' } },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:02:00Z',
        type: 'response_item',
        payload: {
          type: 'local_shell_call',
          call_id: 'ls-1',
          action: { command: ['/bin/bash', '-lc', 'ruff check .'], working_directory: '/repo/py' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T09:02:01Z',
        type: 'response_item',
        payload: {
          type: 'local_shell_call_output',
          call_id: 'ls-1',
          output: 'Exit code: 0\nOutput:\n',
        },
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'rollout.jsonl');
    expect(res.events).toHaveLength(3);
    expect(res.events[0]).toMatchObject({
      sessionId: 'Codex/cx-meta-1',
      callId: 'c1',
      cmd: 'npm test',
      model: 'gpt-5-codex',
      gitBranch: 'main',
      gitCommit: 'abc1234',
      gitSource: 'session_meta',
    });
    expect(res.events[1]).toMatchObject({
      callId: 'ce-2',
      cmd: 'tsc --noEmit',
      startedAt: Date.parse('2026-12-15T09:01:10Z') - 2500,
      completedAt: Date.parse('2026-12-15T09:01:10Z'),
      status: 'error',
      output: 'TS2322',
    });
    expect(res.events[2]).toMatchObject({
      callId: 'ls-1',
      cwd: '/repo/py',
      cmd: 'ruff check .',
      gitBranch: 'feat/x',
      gitCommit: 'def5678',
    });
  });

  it('parses Antigravity multi-tool PLANNER_RESPONSE turns and guards mismatched steps', () => {
    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T11:00:00Z',
        conversation_id: 'ag-multi',
        tool_calls: [
          { name: 'view_file', args: { path: 'a.ts' } },
          { name: 'run_command', args: { CommandLine: 'npm test', Cwd: '/app' } },
          { name: 'run_command', args: { CommandLine: 'tsc --noEmit', Cwd: '/app' } },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-15T11:00:01Z',
        content: 'file contents',
      }),
      JSON.stringify({
        step_index: 3,
        type: 'RUN_COMMAND',
        status: 'DONE',
        created_at: '2026-12-15T11:00:06Z',
        content:
          'Created At: 2026-12-15T11:00:02Z\nCompleted At: 2026-12-15T11:00:05Z\nCommand exited with code 0.\n\nCommand output:\npassed',
      }),
      // Step 4 does NOT look like a command response -> guarded and skipped!
      JSON.stringify({
        step_index: 4,
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-15T11:00:07Z',
        content: 'Just some generic note',
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'transcript.jsonl');
    expect(res.events).toHaveLength(1);
    expect(res.diagnostic.skippedCalls).toBe(1);
    expect(res.events[0]).toMatchObject({
      cmd: 'npm test',
      callId: 'step1@L1#1',
      startedAt: Date.parse('2026-12-15T11:00:02Z'),
      completedAt: Date.parse('2026-12-15T11:00:05Z'),
      status: 'ok',
      output: 'passed',
    });
  });

  it('tracks Claude Code gitBranch, recognizes metadata-only files, and extracts OpenCode git metadata', () => {
    const claudeMetaOnly = [
      JSON.stringify({ type: 'session-owner', sessionId: 'cl-meta' }),
      JSON.stringify({ type: 'permission-mode', mode: 'default' }),
      JSON.stringify({ type: 'system', sessionId: 'cl-meta', cwd: '/app', gitBranch: 'main' }),
    ].join('\n');
    const metaRes = parseLogContent(claudeMetaOnly, 1, 'claude-meta.jsonl');
    expect(metaRes.diagnostic.formats).toEqual(['Claude Code']);
    expect(metaRes.diagnostic.status).toBe('no_commands');

    const claudeCmd = [
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-2',
        cwd: '/app',
        gitBranch: 'feat/git-aware',
        timestamp: '2026-12-15T10:00:00Z',
        message: {
          content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'pytest' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-2',
        timestamp: '2026-12-15T10:00:02Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: false, content: 'ok' }] },
      }),
    ].join('\n');
    const cmdRes = parseLogContent(claudeCmd, 1, 'claude.jsonl');
    expect(cmdRes.events[0]).toMatchObject({
      gitBranch: 'feat/git-aware',
      gitSource: 'record',
    });

    const opDoc = {
      info: { id: 'oc-git', directory: '/app', git: { branch: 'main', commit: '111aaaa' } },
      messages: [
        {
          info: { time: { created: 1_700_000_000_000 } },
          parts: [
            {
              type: 'tool',
              tool: 'bash',
              callID: 'oc1',
              state: {
                status: 'completed',
                metadata: { exit: 0 },
                output: 'ok',
                input: { command: 'vitest run' },
                time: { start: 1_700_000_000_000, end: 1_700_000_001_000 },
              },
            },
          ],
        },
      ],
    };
    const opRes = parseLogContent(JSON.stringify(opDoc), 1, 'opencode.json');
    expect(opRes.events[0]).toMatchObject({
      gitBranch: 'main',
      gitCommit: '111aaaa',
      gitSource: 'session_meta',
    });
  });

  it('handles unfinished background commands and interrupted/canceled runs across adapters', () => {
    const codexBgLines = [
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-bg', cwd: '/app' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'bg-1',
          arguments: { cmd: 'npm run dev' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:01Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'bg-1',
          output: 'Process running with session ID 12345\nOutput:\nlistening',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:01:00Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            id: 'ce-bg',
            type: 'CommandExecution',
            command: ['/bin/bash', '-lc', 'npm test'],
            status: 'inProgress',
            aggregated_output: 'running...',
          },
        },
      }),
    ].join('\n');

    const codexRes = parseLogContent(codexBgLines, 1, 'codex-bg.jsonl');
    expect(codexRes.events).toHaveLength(2);
    expect(codexRes.events[0]).toMatchObject({
      status: 'unknown',
      statusReason: 'background_running',
      completedAt: null,
    });
    expect(codexRes.events[1]).toMatchObject({
      status: 'unknown',
      statusReason: 'background_running',
      completedAt: null,
      resultRef: null,
    });

    const claudeLines = [
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-int',
        cwd: '/app',
        timestamp: '2026-12-15T10:00:00Z',
        message: {
          content: [
            { type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'pytest' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-int',
        timestamp: '2026-12-15T10:00:02Z',
        toolUseResult: { interrupted: true },
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'c1', is_error: true, content: 'Interrupted' },
          ],
        },
      }),
    ].join('\n');

    const claudeRes = parseLogContent(claudeLines, 1, 'claude-int.jsonl');
    expect(claudeRes.events[0]).toMatchObject({
      status: 'canceled',
      statusReason: 'canceled',
      ok: null,
    });

    const openCodeCanceled = {
      info: { id: 'oc-can', directory: '/app' },
      messages: [
        {
          info: { time: { created: 1_700_000_000_000 } },
          parts: [
            {
              type: 'tool',
              tool: 'bash',
              callID: 'oc-c1',
              state: {
                status: 'canceled',
                input: { command: 'pytest' },
                time: { start: 1_700_000_000_000, end: 1_700_000_001_000 },
              },
            },
          ],
        },
      ],
    };
    const ocRes = parseLogContent(JSON.stringify(openCodeCanceled), 1, 'oc-can.json');
    expect(ocRes.events[0]).toMatchObject({
      status: 'canceled',
      statusReason: 'canceled',
      ok: null,
    });
  });

  it('records explicit sessionIdSource and fileHash provenance across all four adapters', () => {
    // 1. Claude Code explicit vs fallback file_hash
    const claudeExplicit = [
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-explicit-1',
        cwd: '/proj',
        timestamp: '2026-12-15T10:00:00Z',
        message: {
          content: [{ type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'pytest' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-explicit-1',
        timestamp: '2026-12-15T10:00:02Z',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: false, content: 'ok' }],
        },
      }),
    ].join('\n');
    const claudeExplicitRes = parseLogContent(claudeExplicit, 1, 'cl.jsonl');
    expect(claudeExplicitRes.events[0]).toMatchObject({
      sessionId: 'Claude Code/cl-explicit-1',
      rawSessionId: 'cl-explicit-1',
      sessionIdSource: 'explicit',
      fileHash: claudeExplicitRes.fileHash,
    });

    const claudeFallback = claudeExplicit.replace(/"sessionId":"cl-explicit-1",/g, '');
    const claudeFallbackRes = parseLogContent(claudeFallback, 1, 'cl-no-id.jsonl');
    expect(claudeFallbackRes.events[0]).toMatchObject({
      sessionId: `Claude Code/${claudeFallbackRes.fileHash}`,
      rawSessionId: null,
      sessionIdSource: 'file_hash',
      fileHash: claudeFallbackRes.fileHash,
    });

    // 2. Codex across all 3 call sites (function_call, local_shell_call, CommandExecution) + multi session_meta + fallback
    const codexAllSites = [
      // Call before any session_meta -> file_hash fallback
      JSON.stringify({
        timestamp: '2026-12-15T10:00:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'pre-meta',
          arguments: '{"cmd":"echo pre"}',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:01Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'pre-meta',
          output: 'Process exited with code 0\nOutput:\npre',
        },
      }),
      // First session_meta -> function_call + local_shell_call
      JSON.stringify({
        type: 'session_meta',
        payload: { id: '00000002-1111-4000-8000-111111111112', cwd: '/proj' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:01:00Z',
        type: 'response_item',
        payload: {
          type: 'local_shell_call',
          call_id: 'lsc-1',
          action: { command: ['/bin/bash', '-lc', 'echo lsc'], working_directory: '/proj' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:01:01Z',
        type: 'response_item',
        payload: {
          type: 'local_shell_call_output',
          call_id: 'lsc-1',
          output: 'Process exited with code 0\nOutput:\nlsc',
        },
      }),
      // Second session_meta -> CommandExecution
      JSON.stringify({
        type: 'session_meta',
        payload: { session_id: '00000004-1111-4000-8000-111111111114', cwd: '/proj' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:02:05Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            id: 'ce-1',
            type: 'CommandExecution',
            command: ['/bin/bash', '-lc', 'npm test'],
            cwd: '/proj',
            duration: { secs: 1, nanos: 0 },
            exit_code: 0,
            aggregated_output: 'ok',
          },
        },
      }),
    ].join('\n');
    const codexRes = parseLogContent(codexAllSites, 2, 'codex-multi.jsonl');
    expect(codexRes.events).toHaveLength(3);
    expect(codexRes.events[0]).toMatchObject({
      rawSessionId: null,
      sessionIdSource: 'file_hash',
      fileHash: codexRes.fileHash,
    });
    expect(codexRes.events[1]).toMatchObject({
      sessionId: 'Codex/00000002-1111-4000-8000-111111111112',
      rawSessionId: '00000002-1111-4000-8000-111111111112',
      sessionIdSource: 'explicit',
      fileHash: codexRes.fileHash,
    });
    expect(codexRes.events[2]).toMatchObject({
      sessionId: 'Codex/00000004-1111-4000-8000-111111111114',
      rawSessionId: '00000004-1111-4000-8000-111111111114',
      sessionIdSource: 'explicit',
      fileHash: codexRes.fileHash,
    });

    // 3. OpenCode explicit vs fallback
    const ocExplicitPayload = {
      info: { id: 'oc-explicit-1', directory: '/proj' },
      messages: [
        {
          info: { time: { created: 1_700_000_000_000 } },
          parts: [
            {
              type: 'tool',
              tool: 'bash',
              callID: 'oc-f1',
              state: {
                status: 'completed',
                input: { command: 'pytest' },
                metadata: { exit: 0 },
                time: { start: 1_700_000_000_000, end: 1_700_000_001_000 },
              },
            },
          ],
        },
      ],
    };
    const ocExplicit = parseLogContent(JSON.stringify(ocExplicitPayload), 3, 'oc-explicit.json');
    const ocFallback = parseLogContent(
      JSON.stringify({
        ...ocExplicitPayload,
        info: { directory: '/proj' },
      }),
      3,
      'oc-fallback.json'
    );
    expect(ocExplicit.events[0]).toMatchObject({
      sessionId: 'OpenCode/oc-explicit-1',
      rawSessionId: 'oc-explicit-1',
      sessionIdSource: 'explicit',
      fileHash: ocExplicit.fileHash,
    });
    expect(ocFallback.events[0]).toMatchObject({
      rawSessionId: null,
      sessionIdSource: 'file_hash',
      fileHash: ocFallback.fileHash,
    });

    // 4. Antigravity explicit vs fallback
    const agExplicit = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        conversation_id: 'ag-conv-explicit',
        created_at: '2026-12-15T10:00:00Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'pytest', Cwd: '/proj' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-15T10:00:02Z',
        content: 'Command exited with code 0.\n\nCommand output:\nok',
      }),
    ].join('\n');
    const agExplicitRes = parseLogContent(agExplicit, 4, 'ag.jsonl');
    expect(agExplicitRes.events[0]).toMatchObject({
      sessionId: 'Antigravity/ag-conv-explicit',
      rawSessionId: 'ag-conv-explicit',
      sessionIdSource: 'explicit',
      fileHash: agExplicitRes.fileHash,
    });
    const agFallbackRes = parseLogContent(
      agExplicit.replace('"conversation_id":"ag-conv-explicit",', ''),
      4,
      'ag-fallback.jsonl'
    );
    expect(agFallbackRes.events[0]).toMatchObject({
      rawSessionId: null,
      sessionIdSource: 'file_hash',
      fileHash: agFallbackRes.fileHash,
    });
  });

  it('distinguishes explicit vs carried-over Claude gitBranch and resets branch on silent switch', () => {
    const claudeSilentSwitch = [
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-silent-1',
        cwd: '/repo/app',
        gitBranch: 'feat/auth',
        timestamp: '2026-12-15T10:00:00Z',
        message: {
          content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'pytest' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-silent-1',
        timestamp: '2026-12-15T10:00:02Z',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'AssertionError' }],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-silent-1',
        cwd: '/repo/app',
        timestamp: '2026-12-15T10:00:10Z',
        message: {
          content: [{ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'git switch -q other' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-silent-1',
        timestamp: '2026-12-15T10:00:11Z',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'b2', is_error: false, content: '' }],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-silent-1',
        cwd: '/repo/app',
        timestamp: '2026-12-15T10:00:20Z',
        message: {
          content: [{ type: 'tool_use', id: 'b3', name: 'Bash', input: { command: 'pytest' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-silent-1',
        timestamp: '2026-12-15T10:00:22Z',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'b3', is_error: false, content: '1 passed' }],
        },
      }),
    ].join('\n');

    const parsed = parseLogContent(claudeSilentSwitch, 1, 'claude-silent.jsonl');
    expect(parsed.events).toHaveLength(3);
    expect(parsed.events[0]).toMatchObject({ gitBranch: 'feat/auth', gitSource: 'record' });
    expect(parsed.events[1]).toMatchObject({ gitBranch: 'feat/auth', gitSource: 'session_meta' });
    expect(parsed.events[2]).toMatchObject({ gitBranch: 'feat/auth', gitSource: 'session_meta' });

    const report = analyze(parsed.events);
    const pytestGroup = report.groups.find((g) => g.cmd === 'pytest')!;
    const switchGroup = report.groups.find((g) => g.cmd === 'git switch -q other')!;
    expect(switchGroup.runs[0]!.gitBranch).toBeNull();
    expect(switchGroup.runs[0]!.gitCommit).toBeNull();
    expect(pytestGroup.runs[0]!.gitBranch).toBe('feat/auth');
    expect(pytestGroup.runs[1]!.gitBranch).toBeNull();
    expect(pytestGroup.runs[1]!.gitCommit).toBeNull();
    expect(report.projects[0]!.latestGitBranch).toBeNull();
    expect(report.projects[0]!.latestGitCommit).toBeNull();
    expect(pytestGroup.recoveredAfterFailure).toBe(false);
    expect(pytestGroup.recoveryBranchComparison).toBe('unknown');
    expect(pytestGroup.recoveryBranchMissingSide).toBe('pass');
    expect(isOpenVerificationGroup(pytestGroup)).toBe(true);

    // Later record with explicit gitBranch restores branch cleanly
    const withFreshRecord = [
      claudeSilentSwitch,
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cl-silent-1',
        cwd: '/repo/app',
        gitBranch: 'other',
        timestamp: '2026-12-15T10:00:30Z',
        message: {
          content: [{ type: 'tool_use', id: 'b4', name: 'Bash', input: { command: 'npm test' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'cl-silent-1',
        timestamp: '2026-12-15T10:00:32Z',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'b4', is_error: false, content: 'ok' }],
        },
      }),
    ].join('\n');

    const restored = analyze(parseLogContent(withFreshRecord, 1, 'claude-restored.jsonl').events);
    expect(restored.projects[0]!.latestGitBranch).toBe('other');
    expect(restored.groups.find((g) => g.cmd === 'npm test')!.last.gitBranch).toBe('other');
  });
});

describe('OpenCode V2 session export adapter', () => {
  it('extracts assistant content shell/bash tool calls, top-level shell messages, location switches, empty outputs, and canceled/running states', () => {
    const v2Export = JSON.stringify({
      info: {
        id: 'ses_v2_demo',
        projectID: 'proj_1',
        location: { directory: '/workspace/app' },
        time: { created: 1767036000000, updated: 1767036060000 },
      },
      messages: [
        {
          id: 'msg_1',
          type: 'assistant',
          model: { providerID: 'anthropic', id: 'claude-sonnet-4-5' },
          time: { created: 1767036010000 },
          content: [
            {
              type: 'tool',
              id: 'call_v2_fail',
              name: 'shell',
              state: {
                status: 'completed',
                input: { command: 'pytest -q' },
                content: [
                  { type: 'text', text: 'AssertionError: token mismatch' },
                  { type: 'text', text: 'Exit code: 1' },
                ],
                metadata: { status: 'completed', exit: 1, truncated: false },
              },
              time: { created: 1767036010000, ran: 1767036010100, completed: 1767036011500 },
            },
            {
              type: 'tool',
              id: 'call_v2_empty_fail',
              name: 'bash',
              state: {
                status: 'completed',
                input: { command: 'npm run lint', workdir: '/workspace/app/web' },
                content: [
                  { type: 'text', text: '(no output)' },
                  { type: 'text', text: 'Exit code: 2' },
                ],
                metadata: { exitCode: 2, truncated: true },
              },
              time: { created: 1767036012000, completed: 1767036013000 },
            },
            {
              type: 'tool',
              id: 'call_v2_canceled',
              name: 'shell',
              state: {
                status: 'error',
                input: { command: 'npm test' },
                error: { type: 'aborted', message: 'Command interrupted by the user (shell ID: sh_1).' },
              },
              time: { created: 1767036014000, completed: 1767036015000 },
            },
            {
              type: 'tool',
              id: 'call_v2_running',
              name: 'shell',
              state: {
                status: 'completed',
                input: { command: 'npm run dev' },
                content: [{ type: 'text', text: 'Command moved to the background (shell ID: sh_bg).' }],
                metadata: { status: 'running', shellID: 'sh_bg', truncated: false },
              },
              time: { created: 1767036016000 },
            },
            {
              type: 'tool',
              id: 'call_v2_streaming',
              name: 'shell',
              state: { status: 'streaming', input: '{"command":"partial' },
              time: { created: 1767036017000 },
            },
          ],
        },
        {
          id: 'msg_loc',
          type: 'location-switched',
          location: { directory: '/workspace/app-sub' },
          time: { created: 1767036020000 },
        },
        {
          id: 'msg_shell_user',
          type: 'shell',
          shellID: 'sh_user_1',
          command: 'pytest -q',
          status: 'exited',
          exit: 0,
          output: { output: '1 passed\n', cursor: 9, size: 9, truncated: false },
          time: { created: 1767036025000, completed: 1767036026000 },
        },
      ],
    });

    const res = parseLogContent(v2Export, 1, 'opencode-v2.json');
    expect(res.diagnostic.formats).toEqual(['OpenCode']);
    expect(res.diagnostic.status).toBe('partial');
    expect(res.diagnostic.skippedCalls).toBe(1);
    expect(res.diagnostic.truncatedOutputs).toBe(1);
    expect(res.events).toHaveLength(5);

    expect(res.events[0]).toMatchObject({
      agent: 'OpenCode',
      sessionId: 'OpenCode/ses_v2_demo',
      callId: 'call_v2_fail',
      cwd: '/workspace/app',
      cmd: 'pytest -q',
      model: 'claude-sonnet-4-5',
      status: 'error',
      statusReason: 'exit_nonzero',
      ok: false,
      output: 'AssertionError: token mismatch',
      startedAt: 1767036010100,
      completedAt: 1767036011500,
    });

    expect(res.events[1]).toMatchObject({
      callId: 'call_v2_empty_fail',
      cwd: '/workspace/app/web',
      cmd: 'npm run lint',
      status: 'error',
      statusReason: 'exit_nonzero',
      output: '',
      outputTruncated: true,
    });

    expect(res.events[2]).toMatchObject({
      callId: 'call_v2_canceled',
      cmd: 'npm test',
      status: 'canceled',
      statusReason: 'canceled',
      ok: null,
    });

    expect(res.events[3]).toMatchObject({
      callId: 'call_v2_running',
      cmd: 'npm run dev',
      status: 'unknown',
      statusReason: 'background_running',
      completedAt: null,
      resultRef: null,
    });

    expect(res.events[4]).toMatchObject({
      callId: 'sh_user_1',
      cwd: '/workspace/app-sub',
      cmd: 'pytest -q',
      status: 'ok',
      statusReason: 'exit_zero',
      ok: true,
      output: '1 passed',
      callOrder: 3,
      resultOrder: 3,
    });
  });
});

describe('Codex review 0.5.0 regression tests', () => {
  const bashUse = (
    sessionId: string,
    cwd: string,
    id: string,
    command: string,
    ts: string,
    extra: Record<string, unknown> = {}
  ) =>
    JSON.stringify({
      sessionId,
      cwd,
      timestamp: ts,
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }],
      },
      ...extra,
    });

  const extUse = (
    sessionId: string,
    cwd: string,
    id: string,
    command: string[],
    inputCwd: string,
    ts: string,
    extra: Record<string, unknown> = {}
  ) =>
    JSON.stringify({
      sessionId,
      cwd,
      timestamp: ts,
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id,
            name: 'mcp__pilot__run',
            input: { command, cwd: inputCwd },
          },
        ],
      },
      ...extra,
    });

  const toolResult = (
    sessionId: string,
    cwd: string,
    toolUseId: string,
    isError: boolean,
    content: string,
    ts: string,
    extra: Record<string, unknown> = {}
  ) =>
    JSON.stringify({
      sessionId,
      cwd,
      timestamp: ts,
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError, content }],
      },
      ...extra,
    });

  it('Claude P0.1: isolates race, race2, cwd, and normal tool_use/tool_result pairing', () => {
    // race: two sessions share callId 'tool0'
    const race = [
      bashUse('02-other-branch', '/work/example', 'tool0', 'dotnet test --project Example.Tests', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      extUse('04-mcp-only', '/work/example', 'tool0', ['dotnet', 'test', '--project', 'Example.Tests'], 'src', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      toolResult('04-mcp-only', '/work/example', 'tool0', false, 'job j0 queued', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
      toolResult('02-other-branch', '/work/example', 'tool0', true, '2 tests failed', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
    ].join('\n');
    const raceRes = parseLogContent(race, 1, 'race.jsonl');
    expect(raceRes.events).toHaveLength(1);
    expect(raceRes.events[0]).toMatchObject({
      sessionId: 'Claude Code/02-other-branch',
      status: 'error',
      ok: false,
      output: '2 tests failed',
      callOrder: 1,
      resultOrder: 4,
    });
    expect(raceRes.externalCandidates).toHaveLength(1);
    expect(raceRes.externalCandidates[0]).toMatchObject({
      outcome: 'queued',
      resultRef: 'Строка 3',
    });

    // race2: Bash call never receives its own result; external receipt must not close it
    const race2 = [
      bashUse('02-other-branch', '/work/example', 'tool0', 'dotnet test --project Example.Tests', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      extUse('04-mcp-only', '/work/example', 'tool0', ['dotnet', 'test', '--project', 'Example.Tests'], 'src', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      toolResult('04-mcp-only', '/work/example', 'tool0', false, 'job j0 queued', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
    ].join('\n');
    const race2Res = parseLogContent(race2, 1, 'race2.jsonl');
    expect(race2Res.events).toHaveLength(0);
    expect(race2Res.skip).toBe(1);
    expect(race2Res.externalCandidates).toHaveLength(1);
    expect(race2Res.externalCandidates[0]?.outcome).toBe('queued');

    // cwd: same session, different cwds, colliding callId
    const cwdLog = [
      bashUse('02-other-branch', '/work/example', 'tool0', 'dotnet test --project Example.Tests', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      extUse('02-other-branch', '/work/other', 'tool0', ['dotnet', 'test', '--project', 'Example.Tests'], 'src', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      toolResult('02-other-branch', '/work/other', 'tool0', false, 'job j0 queued', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
      toolResult('02-other-branch', '/work/example', 'tool0', true, '2 tests failed', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
    ].join('\n');
    const cwdRes = parseLogContent(cwdLog, 1, 'cwd.jsonl');
    expect(cwdRes.events).toHaveLength(1);
    expect(cwdRes.events[0]).toMatchObject({
      cwd: '/work/example',
      status: 'error',
      ok: false,
      output: '2 tests failed',
    });
    expect(cwdRes.externalCandidates).toHaveLength(1);
    expect(cwdRes.externalCandidates[0]).toMatchObject({
      outcome: 'queued',
      resultRef: 'Строка 3',
    });

    // normal: non-colliding Bash + external
    const normalLog = [
      bashUse('02-other-branch', '/work/example', 'tool0', 'dotnet test --project Example.Tests', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      toolResult('02-other-branch', '/work/example', 'tool0', true, '2 tests failed', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
      extUse('04-mcp-only', '/work/example', 'tool1', ['dotnet', 'test', '--project', 'Example.Tests'], 'src', '2026-12-17T10:01:00Z', { gitBranch: 'feat/demo' }),
      toolResult('04-mcp-only', '/work/example', 'tool1', false, 'job j1 queued', '2026-12-17T10:01:01Z', { gitBranch: 'feat/demo' }),
    ].join('\n');
    const normalRes = parseLogContent(normalLog, 1, 'normal.jsonl');
    expect(normalRes.events).toHaveLength(1);
    expect(normalRes.events[0]).toMatchObject({ status: 'error', ok: false });
    expect(normalRes.externalCandidates).toHaveLength(1);
    expect(normalRes.externalCandidates[0]?.outcome).toBe('queued');
  });

  it('Claude P0.1: handles Bash colliding callIds across sessions/cwds, Bash+Read collision, genuine ambiguity, and exact duplicates', () => {
    // Two Bash calls sharing callId across different sessions & cwds (reversed receipts)
    const crossReversed = [
      bashUse('sA', '/p1', 'c1', 'echo A', '2026-12-17T10:00:00Z'),
      bashUse('sB', '/p2', 'c1', 'echo B', '2026-12-17T10:00:00Z'),
      toolResult('sB', '/p2', 'c1', false, 'out B', '2026-12-17T10:00:01Z'),
      toolResult('sA', '/p1', 'c1', true, 'err A', '2026-12-17T10:00:02Z'),
    ].join('\n');
    const crossRes = parseLogContent(crossReversed, 1, 'cross.jsonl');
    expect(crossRes.events).toHaveLength(2);
    expect(crossRes.events.find((e) => e.cmd === 'echo B')).toMatchObject({ ok: true, output: 'out B', cwd: '/p2' });
    expect(crossRes.events.find((e) => e.cmd === 'echo A')).toMatchObject({ ok: false, output: 'err A', cwd: '/p1' });

    // Same session, different cwds, forward receipts
    const sameSessionCwds = [
      bashUse('sA', '/p1', 'c1', 'echo 1', '2026-12-17T10:00:00Z'),
      bashUse('sA', '/p2', 'c1', 'echo 2', '2026-12-17T10:00:00Z'),
      toolResult('sA', '/p1', 'c1', true, 'err 1', '2026-12-17T10:00:01Z'),
      toolResult('sA', '/p2', 'c1', false, 'ok 2', '2026-12-17T10:00:02Z'),
    ].join('\n');
    const cwdForwardRes = parseLogContent(sameSessionCwds, 1, 'cwd-fwd.jsonl');
    expect(cwdForwardRes.events).toHaveLength(2);
    expect(cwdForwardRes.events.find((e) => e.cmd === 'echo 1')).toMatchObject({ ok: false, cwd: '/p1' });
    expect(cwdForwardRes.events.find((e) => e.cmd === 'echo 2')).toMatchObject({ ok: true, cwd: '/p2' });

    // Bash + Read colliding callId in same session & cwd must NOT close Bash as PASS
    const bashReadCollision = [
      bashUse('sA', '/p1', 'r1', 'pytest', '2026-12-17T10:00:00Z'),
      JSON.stringify({
        sessionId: 'sA',
        cwd: '/p1',
        timestamp: '2026-12-17T10:00:00Z',
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/p1/a.ts' } }],
        },
      }),
      toolResult('sA', '/p1', 'r1', false, 'file contents', '2026-12-17T10:00:01Z'),
    ].join('\n');
    const brRes = parseLogContent(bashReadCollision, 1, 'br.jsonl');
    expect(brRes.events).toHaveLength(1);
    expect(brRes.events[0]).toMatchObject({
      cmd: 'pytest',
      status: 'unknown',
      statusReason: 'ambiguous',
      ok: null,
      resultRef: null,
      resultOrder: null,
      output: '',
    });

    // Two distinct Bash calls colliding in same session & cwd -> both unknown/ambiguous, never PASS
    const ambiguous = [
      bashUse('sA', '/p1', 'dup1', 'pytest a', '2026-12-17T10:00:00Z'),
      bashUse('sA', '/p1', 'dup1', 'pytest b', '2026-12-17T10:00:00Z'),
      toolResult('sA', '/p1', 'dup1', false, 'all passed', '2026-12-17T10:00:01Z'),
    ].join('\n');
    const ambRes = parseLogContent(ambiguous, 1, 'amb.jsonl');
    expect(ambRes.events).toHaveLength(2);
    for (const ev of ambRes.events) {
      expect(ev.status).toBe('unknown');
      expect(ev.statusReason).toBe('ambiguous');
      expect(ev.ok).toBeNull();
      expect(ev.resultRef).toBeNull();
    }

    // Exact duplicate tool_use + duplicate tool_result deduplicates cleanly to 1 event
    const exactDup = [
      bashUse('sA', '/p1', 'u1', 'pytest', '2026-12-17T10:00:00Z'),
      bashUse('sA', '/p1', 'u1', 'pytest', '2026-12-17T10:00:00Z'),
      toolResult('sA', '/p1', 'u1', false, '1 passed', '2026-12-17T10:00:01Z'),
      toolResult('sA', '/p1', 'u1', false, '1 passed', '2026-12-17T10:00:01Z'),
    ].join('\n');
    const dupRes = parseLogContent(exactDup, 1, 'dup.jsonl');
    expect(dupRes.events).toHaveLength(1);
    expect(dupRes.events[0]).toMatchObject({ ok: true, output: '1 passed' });
    expect(dupRes.skip).toBe(0);
  });

  it('Claude P0.2: isolates session gitBranch/cwd/model across A -> B -> A and cwd switches within one session', () => {
    // nobranch fixture pattern
    const nobranch = [
      bashUse('02-other-branch', '/work/example', 'tool0', 'dotnet test --project Example.Tests', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      toolResult('02-other-branch', '/work/example', 'tool0', true, '2 tests failed', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
      bashUse('isolated-new-session', '/work/example', 'tool1', 'dotnet test --project Example.Tests', '2026-12-17T10:01:00Z'),
      toolResult('isolated-new-session', '/work/example', 'tool1', false, '38 tests passed', '2026-12-17T10:01:01Z'),
    ].join('\n');
    const nbRes = parseLogContent(nobranch, 1, 'nobranch.jsonl');
    expect(nbRes.events).toHaveLength(2);
    expect(nbRes.events[0]?.gitBranch).toBe('feat/demo');
    expect(nbRes.events[1]?.gitBranch).toBeUndefined();

    // A -> B -> A return without bleeding cwd, gitBranch, or model
    const aba = [
      JSON.stringify({
        sessionId: 'A',
        cwd: '/projA',
        gitBranch: 'branchA',
        timestamp: '2026-12-17T10:00:00Z',
        type: 'assistant',
        message: {
          role: 'assistant',
          model: 'model-A',
          content: [{ type: 'tool_use', id: 'a1', name: 'Bash', input: { command: 'testA1' } }],
        },
      }),
      toolResult('A', '/projA', 'a1', false, 'ok', '2026-12-17T10:00:01Z'),
      // Switch to B with no cwd, branch, or model
      bashUse('B', '', 'b1', 'testB', '2026-12-17T10:00:02Z'),
      toolResult('B', '', 'b1', false, 'ok', '2026-12-17T10:00:03Z'),
      // Return to A with no cwd, branch, or model -> restores A's state
      bashUse('A', '', 'a2', 'testA2', '2026-12-17T10:00:04Z'),
      toolResult('A', '', 'a2', false, 'ok', '2026-12-17T10:00:05Z'),
    ].join('\n');
    const abaRes = parseLogContent(aba, 1, 'aba.jsonl');
    expect(abaRes.events).toHaveLength(3);
    expect(abaRes.events[0]).toMatchObject({ cwd: '/projA', gitBranch: 'branchA', model: 'model-A' });
    expect(abaRes.events[1]).toMatchObject({ cwd: '', model: null });
    expect(abaRes.events[1]?.gitBranch).toBeUndefined();
    expect(abaRes.events[2]).toMatchObject({ cwd: '/projA', gitBranch: 'branchA', model: 'model-A' });

    // Same session switching cwd1 -> cwd2 without branch bleed
    const cwdSwitch = [
      bashUse('S1', '/proj1', 'c1', 'test1', '2026-12-17T10:00:00Z', { gitBranch: 'main' }),
      toolResult('S1', '/proj1', 'c1', false, 'ok', '2026-12-17T10:00:01Z'),
      bashUse('S1', '/proj2', 'c2', 'test2', '2026-12-17T10:00:02Z'),
      toolResult('S1', '/proj2', 'c2', false, 'ok', '2026-12-17T10:00:03Z'),
    ].join('\n');
    const csRes = parseLogContent(cwdSwitch, 1, 'cwd-switch.jsonl');
    expect(csRes.events[0]?.gitBranch).toBe('main');
    expect(csRes.events[1]?.cwd).toBe('/proj2');
    expect(csRes.events[1]?.gitBranch).toBeUndefined();
  });

  it('Claude P1.1 & P1.3: separates external dedupeKey/scopeHash by parent cwd and counts externalDispatchErrors', () => {
    const ext1 = [
      extUse('04-mcp-only', '/work/example', 'tool0', ['dotnet', 'test', '--project', 'Example.Tests'], 'src', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      toolResult('04-mcp-only', '/work/example', 'tool0', false, 'job j0 queued', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
    ].join('\n');
    const ext2 = [
      extUse('04-mcp-only', '/work/other', 'tool0', ['dotnet', 'test', '--project', 'Example.Tests'], 'src', '2026-12-17T10:00:00Z', { gitBranch: 'feat/demo' }),
      toolResult('04-mcp-only', '/work/other', 'tool0', false, 'job j0 queued', '2026-12-17T10:00:01Z', { gitBranch: 'feat/demo' }),
    ].join('\n');

    const distinctBatch = parseBatch([
      { name: 'ext-1.jsonl', size: ext1.length, text: ext1 },
      { name: 'ext-2.jsonl', size: ext2.length, text: ext2 },
    ]);
    expect(distinctBatch.externalCandidates).toHaveLength(2);
    expect(distinctBatch.externalCandidates[0]?.dedupeKey).not.toBe(
      distinctBatch.externalCandidates[1]?.dedupeKey
    );
    expect(distinctBatch.externalCandidates[0]?.scopeHash).not.toBe(
      distinctBatch.externalCandidates[1]?.scopeHash
    );

    const dupBatch = parseBatch([
      { name: 'ext-1a.jsonl', size: ext1.length, text: ext1 },
      { name: 'ext-1b.jsonl', size: ext1.length, text: ext1 },
    ]);
    expect(dupBatch.externalCandidates[0]?.dedupeKey).toBe(
      dupBatch.externalCandidates[1]?.dedupeKey
    );

    // mixedreceipt: queued + dispatch_error
    const mixed = [
      extUse('04-mcp-only', '/work/example', 'tool0', ['dotnet', 'test'], 'src', '2026-12-17T10:00:00Z'),
      toolResult('04-mcp-only', '/work/example', 'tool0', false, 'job j0 queued', '2026-12-17T10:00:01Z'),
      extUse('04-mcp-only', '/work/example', 'tool1', ['dotnet', 'test'], 'src', '2026-12-17T10:01:00Z'),
      toolResult('04-mcp-only', '/work/example', 'tool1', true, 'dispatch rejected', '2026-12-17T10:01:01Z'),
    ].join('\n');
    const mixedRes = parseLogContent(mixed, 1, 'mixedreceipt.jsonl', 0, 'en');
    expect(mixedRes.diagnostic.unconfirmedExternalCalls).toBe(2);
    expect(mixedRes.diagnostic.externalDispatchErrors).toBe(1);
    expect(mixedRes.diagnostic.reasons[0]).toContain('external run request');
    expect(mixedRes.diagnostic.reasons[0]).toContain('dispatch error');
    expect(mixedRes.diagnostic.reasons[0]).toContain('queued/unconfirmed');
  });

  it('Codex: isolates multi-session state (A -> B -> A), cwd git lookup, call_id collisions, CommandExecution, and external tool calls', () => {
    const lines = [
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-A', cwd: '/repoA', model: 'model-A', git: { branch: 'branchA', commit: 'aaa111' } },
      }),
      // Call in cx-A with workdir /repoOther -> must NOT leak branchA/aaa111
      JSON.stringify({
        timestamp: '2026-12-17T10:00:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'shared-id',
          arguments: { cmd: 'test-other', workdir: '/repoOther' },
        },
      }),
      // Switch to cx-B with NO cwd/model/git
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-B' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:00:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'shared-id',
          arguments: { cmd: 'test-B' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:00:01Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'shared-id',
          output: 'Exit code: 0\nOutput:\nok B',
        },
      }),
      // Return to cx-A -> completes cx-A's shared-id and restores model-A/branchA for /repoA
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-A' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:00:02Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'shared-id',
          output: 'Exit code: 1\nOutput:\nfail A',
        },
      }),
      // Switch back to cx-B: CommandExecution with same cmd/cwd/timestamp as cx-A must NOT dedupe against cx-A
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-B' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:00:02Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            id: 'ce-b-1',
            type: 'CommandExecution',
            command: ['/bin/bash', '-lc', 'test-other'],
            cwd: '/repoOther',
            exit_code: 0,
            aggregated_output: 'ce B',
          },
        },
      }),
      // Third session cx-C sharing call_id 'shared-id' must NOT dedupe against cx-A or cx-B
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-C' },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:00:02Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            id: 'shared-id',
            type: 'CommandExecution',
            command: ['/bin/bash', '-lc', 'test-C'],
            cwd: '/repoC',
            exit_code: 0,
            aggregated_output: 'ce C',
          },
        },
      }),
      // Switch back to cx-A for remaining collision & external checks
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'cx-A' },
      }),
      // Non-shell function_call colliding with shell call_id in cx-A -> ambiguous, never PASS
      JSON.stringify({
        timestamp: '2026-12-17T10:01:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'col-1',
          arguments: { cmd: 'pytest' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:01:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'read_file',
          call_id: 'col-1',
          arguments: { path: 'a.ts' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:01:01Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'col-1',
          output: 'Exit code: 0\nOutput:\nfile text',
        },
      }),
      // mcp__pilot__run external candidate in cx-A
      JSON.stringify({
        timestamp: '2026-12-17T10:02:00Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'mcp__pilot__run',
          call_id: 'ext-cx-1',
          arguments: { command: ['pytest', '-q'], cwd: 'sub' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-17T10:02:01Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'ext-cx-1',
          output: 'job cx1 queued',
        },
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'codex-reg.jsonl');
    const evB = res.events.find((e) => e.cmd === 'test-B')!;
    expect(evB).toMatchObject({ sessionId: 'Codex/cx-B', cwd: '', model: null, ok: true, callOrder: 4, resultOrder: 5 });
    expect(evB.gitBranch).toBeUndefined();

    const evAOther = res.events.find((e) => e.sessionId === 'Codex/cx-A' && e.cmd === 'test-other')!;
    expect(evAOther).toMatchObject({ cwd: '/repoOther', model: 'model-A', ok: false, callOrder: 2, resultOrder: 7 });
    expect(evAOther.gitBranch).toBeUndefined();

    const ceOther = res.events.find((e) => e.output === 'ce B')!;
    expect(ceOther).toMatchObject({ sessionId: 'Codex/cx-B', callOrder: 9, resultOrder: 9 });

    const ceC = res.events.find((e) => e.output === 'ce C')!;
    expect(ceC).toMatchObject({ sessionId: 'Codex/cx-C', callId: 'shared-id', callOrder: 11, resultOrder: 11 });

    const col = res.events.find((e) => e.callId === 'col-1')!;
    expect(col).toMatchObject({ status: 'unknown', statusReason: 'ambiguous', ok: null, resultRef: null });

    expect(res.externalCandidates).toHaveLength(1);
    expect(res.externalCandidates[0]).toMatchObject({
      agent: 'Codex',
      outcome: 'queued',
      hasParentCwd: true,
      hasExplicitCwdOverride: true,
      hasKnownParentBranch: true,
    });
  });

  it('OpenCode: isolates git metadata per directory on location-switched/workdir and emits mcp__pilot__run as ExternalRunCandidate', () => {
    const doc = {
      info: {
        id: 'oc-iso',
        directory: '/root',
        git: { branch: 'main', commit: '111aaa' },
      },
      messages: [
        {
          id: 'm1',
          type: 'assistant',
          time: { created: 1767036000000 },
          content: [
            {
              type: 'tool',
              id: 't1',
              name: 'bash',
              state: {
                status: 'completed',
                input: { command: 'test-sub', workdir: '/other-repo' },
                metadata: { exit: 0 },
                output: 'ok',
              },
              time: { created: 1767036000000, completed: 1767036001000 },
            },
            {
              type: 'tool',
              id: 'ext-oc-1',
              name: 'mcp__pilot__run',
              state: {
                status: 'completed',
                input: { command: ['pytest'], cwd: 'sub' },
                output: 'job oc1 queued',
              },
              time: { created: 1767036002000, completed: 1767036003000 },
            },
            {
              type: 'tool',
              id: 'ext-oc-2',
              name: 'mcp__pilot__run',
              state: {
                status: 'error',
                input: { command: ['pytest'], cwd: 'sub' },
                error: 'dispatch failed',
              },
              time: { created: 1767036004000, completed: 1767036005000 },
            },
          ],
        },
        {
          id: 'm2',
          type: 'location-switched',
          location: { directory: '/switched-no-git' },
          time: { created: 1767036006000 },
        },
        {
          id: 'm3',
          type: 'shell',
          shellID: 'sh-1',
          command: 'test-switched',
          status: 'exited',
          exit: 0,
          output: { output: 'ok' },
          time: { created: 1767036007000, completed: 1767036008000 },
        },
      ],
    };

    const res = parseLogContent(JSON.stringify(doc), 1, 'oc-iso.json');
    expect(res.events).toHaveLength(2);
    expect(res.events[0]).toMatchObject({ cwd: '/other-repo', callOrder: 1, resultOrder: 1 });
    expect(res.events[0]?.gitBranch).toBeUndefined();
    expect(res.events[1]).toMatchObject({ cwd: '/switched-no-git', callOrder: 3, resultOrder: 3 });
    expect(res.events[1]?.gitBranch).toBeUndefined();

    expect(res.externalCandidates).toHaveLength(2);
    expect(res.externalCandidates[0]).toMatchObject({
      agent: 'OpenCode',
      outcome: 'queued',
      hasParentCwd: true,
      hasExplicitCwdOverride: true,
      hasKnownParentBranch: true,
    });
    expect(res.externalCandidates[1]).toMatchObject({
      agent: 'OpenCode',
      outcome: 'dispatch_error',
    });
    expect(res.diagnostic.externalDispatchErrors).toBe(1);
  });

  it('Antigravity: isolates model, pending batches, and bgTasks by conversation_id and emits mcp__pilot__run as ExternalRunCandidate', () => {
    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        conversation_id: 'conv-A',
        model: 'model-A',
        created_at: '2026-12-17T10:00:00Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'cmd-A', Cwd: '/a' } }],
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        conversation_id: 'conv-B',
        model: 'model-B',
        created_at: '2026-12-17T10:00:01Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'cmd-B', Cwd: '/b' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'RUN_COMMAND',
        conversation_id: 'conv-B',
        status: 'DONE',
        created_at: '2026-12-17T10:00:02Z',
        content: 'Command exited with code 0.\n\nCommand output:\nok B',
      }),
      JSON.stringify({
        step_index: 2,
        type: 'RUN_COMMAND',
        conversation_id: 'conv-A',
        status: 'RUNNING',
        created_at: '2026-12-17T10:00:03Z',
        content: 'Background command started. Task id: shared-task\n',
      }),
      // SYSTEM_MESSAGE for conv-B must NOT resolve conv-A's bg task!
      JSON.stringify({
        step_index: 3,
        type: 'SYSTEM_MESSAGE',
        conversation_id: 'conv-B',
        created_at: '2026-12-17T10:00:05Z',
        content: 'Task id "shared-task" finished with result:\nCommand exited with code 0.\n\nCommand output:\nwrong',
      }),
      // External mcp__pilot__run call in conv-A
      JSON.stringify({
        step_index: 4,
        type: 'PLANNER_RESPONSE',
        conversation_id: 'conv-A',
        created_at: '2026-12-17T10:00:10Z',
        tool_calls: [{ name: 'mcp__pilot__run', args: { command: ['pytest'], cwd: 'sub' } }],
      }),
      JSON.stringify({
        step_index: 5,
        type: 'GENERIC',
        conversation_id: 'conv-A',
        status: 'DONE',
        created_at: '2026-12-17T10:00:11Z',
        content: 'job ag1 queued',
      }),
    ].join('\n');

    const res = parseLogContent(lines, 1, 'ag-iso.jsonl');
    const evB = res.events.find((e) => e.cmd === 'cmd-B')!;
    expect(evB).toMatchObject({
      sessionId: 'Antigravity/conv-B',
      model: 'model-B',
      ok: true,
      callOrder: 2,
      resultOrder: 3,
    });

    const evA = res.events.find((e) => e.cmd === 'cmd-A')!;
    expect(evA).toMatchObject({
      sessionId: 'Antigravity/conv-A',
      model: 'model-A',
      status: 'unknown',
      statusReason: 'background_running',
      ok: null,
      callOrder: 1,
      resultOrder: null,
    });

    expect(res.externalCandidates).toHaveLength(1);
    expect(res.externalCandidates[0]).toMatchObject({
      agent: 'Antigravity',
      outcome: 'queued',
      hasParentCwd: false,
      hasExplicitCwdOverride: true,
      resultRef: 'Строка 7',
    });
  });

  it('distinguishes Claude tool_ok (is_error: false) from explicit numeric exit_zero in Codex/OpenCode/Antigravity', () => {
    const claudeOk = [
      JSON.stringify({
        sessionId: 'cl-ok',
        cwd: '/repo',
        timestamp: '2026-12-17T10:00:00Z',
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'pytest -q' } }] },
      }),
      JSON.stringify({
        sessionId: 'cl-ok',
        cwd: '/repo',
        timestamp: '2026-12-17T10:00:01Z',
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: false, content: '3 passed' }] },
      }),
    ].join('\n');
    const clParsed = parseLogContent(claudeOk, 1, 'claude-ok.jsonl');
    expect(clParsed.events[0]).toMatchObject({
      status: 'ok',
      ok: true,
      statusReason: 'tool_ok',
    });
    expect(clParsed.events[0]?.statusReason).not.toBe('exit_zero');

    const codexZero = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'cx-0', cwd: '/repo' } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c0', name: 'exec_command', arguments: '{"cmd":"pytest -q"}' } }),
      JSON.stringify({ timestamp: '2026-12-17T10:00:01Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c0', output: JSON.stringify({ output: 'ok', metadata: { exit_code: 0 } }) } }),
    ].join('\n');
    expect(parseLogContent(codexZero, 1, 'codex-0.jsonl').events[0]?.statusReason).toBe('exit_zero');

    const opZero = JSON.stringify({
      info: { id: 'op-0', directory: '/repo' },
      messages: [
        {
          info: { role: 'assistant', time: { created: 1_700_000_000_000 } },
          parts: [
            { type: 'tool', tool: 'shell', callID: 'p0', state: { status: 'completed', metadata: { exit: 0 }, output: 'ok', input: { command: 'pytest -q' } } },
          ],
        },
      ],
    });
    expect(parseLogContent(opZero, 1, 'op-0.json').events[0]?.statusReason).toBe('exit_zero');

    const agZero = [
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-17T10:00:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'pytest -q', Cwd: '/repo' } }] }),
      JSON.stringify({ step_index: 2, type: 'RUN_COMMAND', status: 'DONE', created_at: '2026-12-17T10:00:01Z', content: 'Command exited with code 0.\n\nCommand output:\nok' }),
    ].join('\n');
    expect(parseLogContent(agZero, 1, 'ag-0.jsonl').events[0]?.statusReason).toBe('exit_zero');
  });
});

describe('Claude Code Bash cwd mismatch regression tests', () => {
  const bashUseLine = (
    sessionId: string,
    cwd: string,
    id: string,
    command: string,
    ts: string,
    extra: Record<string, unknown> = {}
  ) =>
    JSON.stringify({
      sessionId,
      type: 'assistant',
      ...(cwd !== '' ? { cwd } : {}),
      timestamp: ts,
      message: {
        content: [{ type: 'tool_use', name: 'Bash', id, input: { command } }],
      },
      ...extra,
    });

  const extUseLine = (
    sessionId: string,
    cwd: string,
    id: string,
    command: string[],
    ts: string
  ) =>
    JSON.stringify({
      sessionId,
      type: 'assistant',
      ...(cwd !== '' ? { cwd } : {}),
      timestamp: ts,
      message: {
        content: [{ type: 'tool_use', name: 'mcp__pilot__run', id, input: { command, cwd: 'sub' } }],
      },
    });

  const readUseLine = (sessionId: string, cwd: string, id: string, ts: string) =>
    JSON.stringify({
      sessionId,
      type: 'assistant',
      ...(cwd !== '' ? { cwd } : {}),
      timestamp: ts,
      message: {
        content: [{ type: 'tool_use', name: 'Read', id, input: { file_path: '/f.txt' } }],
      },
    });

  const resultLine = (
    sessionId: string,
    cwd: string,
    toolUseId: string,
    isError: boolean,
    content: string,
    ts: string
  ) =>
    JSON.stringify({
      sessionId,
      type: 'user',
      ...(cwd !== '' ? { cwd } : {}),
      timestamp: ts,
      message: {
        content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError, content }],
      },
    });

  it('matches control.jsonl and isolates mismatch.jsonl without merging different cwds', () => {
    const controlRaw = [
      bashUseLine('demo', '/project', 'a', 'npm test', '2026-01-01T01:01:01.000Z'),
      resultLine('demo', '/project', 'a', false, 'ok', '2026-01-01T01:01:02.000Z'),
      bashUseLine('demo', '/project', 'b', 'npm test', '2026-01-01T01:01:03.000Z'),
      resultLine('demo', '/project', 'b', true, 'error', '2026-01-01T01:01:04.000Z'),
    ].join('\n');
    const controlRes = parseLogContent(controlRaw, 1, 'control.jsonl', 0, 'ru');
    expect(controlRes.diagnostic.status).toBe('ok');
    expect(controlRes.events).toHaveLength(2);
    expect(controlRes.skip).toBe(0);
    expect(controlRes.cwdMismatchCalls).toBe(0);
    expect(controlRes.cwdMismatchCandidates).toEqual([]);

    const mismatchRaw = [
      bashUseLine('demo', '/project', 'a', 'npm test', '2026-01-01T01:01:01.000Z'),
      resultLine('demo', '/project', 'a', false, 'ok', '2026-01-01T01:01:02.000Z'),
      bashUseLine('demo', '/project', 'b', 'npm test', '2026-01-01T01:01:03.000Z'),
      resultLine('demo', '/elsewhere', 'b', true, 'error', '2026-01-01T01:01:04.000Z'),
    ].join('\n');
    const mismatchRu = parseLogContent(mismatchRaw, 1, 'mismatch.jsonl', 0, 'ru');
    expect(mismatchRu.diagnostic.status).toBe('partial');
    expect(mismatchRu.events).toHaveLength(1);
    expect(mismatchRu.events[0]).toMatchObject({ ok: true, cwd: '/project', callRef: 'Строка 1' });
    expect(mismatchRu.skip).toBe(1);
    expect(mismatchRu.cwdMismatchCalls).toBe(1);
    expect(mismatchRu.diagnostic.cwdMismatchCalls).toBe(1);
    expect(mismatchRu.cwdMismatchCandidates).toHaveLength(1);
    expect(mismatchRu.cwdMismatchCandidates![0]).toMatchObject({
      agent: 'Claude Code',
      sessionId: 'Claude Code/demo',
      callId: 'b',
      cwd: '/project',
      cmd: 'npm test',
      fileSlot: 1,
      callRef: 'Строка 3',
      callOrder: 3,
    });
    expect(mismatchRu.diagnostic.reasons.join(' ')).toContain('разной рабочей папки');
    expect(mismatchRu.diagnostic.reasons.join(' ')).not.toMatch(/потерянн\w*\s+тест/i);

    const mismatchEn = parseLogContent(mismatchRaw, 1, 'mismatch.jsonl', 0, 'en');
    expect(mismatchEn.diagnostic.reasons.join(' ')).toContain('differing working directory');
    expect(mismatchEn.diagnostic.reasons.join(' ')).not.toMatch(/lost\s+test/i);
  });

  it('handles late compatible result, other session, and sequential callId reuse without false mismatches', () => {
    // Late compatible result resolves pending call -> 0 skip, 0 mismatch
    const lateCompat = [
      bashUseLine('s1', '/A', 'c1', 'npm test', '2026-01-01T01:01:01Z'),
      resultLine('s1', '/B', 'c1', true, 'wrong dir error', '2026-01-01T01:01:02Z'),
      resultLine('s1', '/A', 'c1', false, 'right dir ok', '2026-01-01T01:01:03Z'),
    ].join('\n');
    const lateRes = parseLogContent(lateCompat, 1, 'late.jsonl');
    expect(lateRes.events).toHaveLength(1);
    expect(lateRes.events[0]).toMatchObject({ ok: true, cwd: '/A', output: 'right dir ok' });
    expect(lateRes.skip).toBe(0);
    expect(lateRes.cwdMismatchCalls).toBe(0);

    // Other session with same callId & different cwd -> plain unpaired skip, NOT cwd mismatch
    const otherSession = [
      bashUseLine('s1', '/A', 'c1', 'npm test', '2026-01-01T01:01:01Z'),
      resultLine('s2', '/B', 'c1', true, 'other sess', '2026-01-01T01:01:02Z'),
    ].join('\n');
    const otherRes = parseLogContent(otherSession, 1, 'other.jsonl');
    expect(otherRes.events).toHaveLength(0);
    expect(otherRes.skip).toBe(1);
    expect(otherRes.cwdMismatchCalls).toBe(0);

    // Sequential reuse: success then mismatch
    const reuseMismatch = [
      bashUseLine('s1', '/A', 'x', 'npm test', '2026-01-01T01:01:01Z'),
      resultLine('s1', '/A', 'x', false, 'ok', '2026-01-01T01:01:02Z'),
      bashUseLine('s1', '/A', 'x', 'npm test', '2026-01-01T01:01:03Z'),
      resultLine('s1', '/B', 'x', true, 'err', '2026-01-01T01:01:04Z'),
    ].join('\n');
    const rmRes = parseLogContent(reuseMismatch, 1, 'reuse-mismatch.jsonl');
    expect(rmRes.events).toHaveLength(1);
    expect(rmRes.skip).toBe(1);
    expect(rmRes.cwdMismatchCalls).toBe(1);

    // Sequential reuse: success then plain unpaired (no false mismatch)
    const reuseUnpaired = [
      bashUseLine('s1', '/A', 'x', 'npm test', '2026-01-01T01:01:01Z'),
      resultLine('s1', '/A', 'x', false, 'ok', '2026-01-01T01:01:02Z'),
      bashUseLine('s1', '/A', 'x', 'npm test', '2026-01-01T01:01:03Z'),
    ].join('\n');
    const ruRes = parseLogContent(reuseUnpaired, 1, 'reuse-unpaired.jsonl');
    expect(ruRes.events).toHaveLength(1);
    expect(ruRes.skip).toBe(1);
    expect(ruRes.cwdMismatchCalls).toBe(0);

    // Sequential reuse: success + dup result + reused ID in other dir (no false mismatch)
    const reuseDupOtherDir = [
      bashUseLine('s1', '/A', 'x', 'npm test', '2026-01-01T01:01:01Z'),
      resultLine('s1', '/A', 'x', false, 'ok', '2026-01-01T01:01:02Z'),
      resultLine('s1', '/A', 'x', false, 'ok', '2026-01-01T01:01:02Z'),
      bashUseLine('s1', '/B', 'x', 'npm test', '2026-01-01T01:01:03Z'),
    ].join('\n');
    const rdRes = parseLogContent(reuseDupOtherDir, 1, 'reuse-dup.jsonl');
    expect(rdRes.events).toHaveLength(1);
    expect(rdRes.skip).toBe(1);
    expect(rdRes.cwdMismatchCalls).toBe(0);

    // Late compatible result then reused ID unpaired (no false mismatch)
    const lateThenUnpaired = [
      bashUseLine('s1', '/A', 'x', 'npm test', '2026-01-01T01:01:01Z'),
      resultLine('s1', '/B', 'x', true, 'err', '2026-01-01T01:01:02Z'),
      resultLine('s1', '/A', 'x', false, 'ok', '2026-01-01T01:01:03Z'),
      bashUseLine('s1', '/A', 'x', 'npm test', '2026-01-01T01:01:04Z'),
    ].join('\n');
    const ltuRes = parseLogContent(lateThenUnpaired, 1, 'late-unpaired.jsonl');
    expect(ltuRes.events).toHaveLength(1);
    expect(ltuRes.skip).toBe(1);
    expect(ltuRes.cwdMismatchCalls).toBe(0);
  });

  it('handles competing directories and reordered records cleanly without false mismatches or merging', () => {
    // Competing dirs: [Bash(/A), Ext(/B), Result(/B)] and Read(/B) -> no false mismatch for /A
    for (const otherKind of ['ext', 'bash', 'read'] as const) {
      const forward = [
        bashUseLine('s1', '/A', 'k', 'npm test', '2026-01-01T01:01:01Z'),
        otherKind === 'ext'
          ? extUseLine('s1', '/B', 'k', ['npm', 'test'], '2026-01-01T01:01:01Z')
          : otherKind === 'bash'
            ? bashUseLine('s1', '/B', 'k', 'echo B', '2026-01-01T01:01:01Z')
            : readUseLine('s1', '/B', 'k', '2026-01-01T01:01:01Z'),
        resultLine('s1', '/B', 'k', false, 'ok B', '2026-01-01T01:01:02Z'),
      ].join('\n');
      const fRes = parseLogContent(forward, 1, `comp-fwd-${otherKind}.jsonl`);
      expect(fRes.cwdMismatchCalls, `fwd ${otherKind}`).toBe(0);

      const reordered = [
        bashUseLine('s1', '/A', 'k', 'npm test', '2026-01-01T01:01:01Z'),
        resultLine('s1', '/B', 'k', false, 'ok B', '2026-01-01T01:01:02Z'),
        otherKind === 'ext'
          ? extUseLine('s1', '/B', 'k', ['npm', 'test'], '2026-01-01T01:01:01Z')
          : otherKind === 'bash'
            ? bashUseLine('s1', '/B', 'k', 'echo B', '2026-01-01T01:01:01Z')
            : readUseLine('s1', '/B', 'k', '2026-01-01T01:01:01Z'),
      ].join('\n');
      const rRes = parseLogContent(reordered, 1, `comp-reord-${otherKind}.jsonl`);
      expect(rRes.cwdMismatchCalls, `reordered ${otherKind}`).toBe(0);
    }

    // [Bash(/A), Bash(/B), Result(/C)] -> isolated, never merged
    const abc = [
      bashUseLine('s1', '/A', 'k', 'npm test', '2026-01-01T01:01:01Z'),
      bashUseLine('s1', '/B', 'k', 'npm test', '2026-01-01T01:01:01Z'),
      resultLine('s1', '/C', 'k', true, 'err C', '2026-01-01T01:01:02Z'),
    ].join('\n');
    const abcRes = parseLogContent(abc, 1, 'abc.jsonl');
    expect(abcRes.events).toHaveLength(0);
    expect(abcRes.skip).toBe(2);
    expect(abcRes.cwdMismatchCalls).toBe(2);

    // Reordered: [result(/elsewhere), use(/project)] -> detected as mismatch
    const reordMismatch = [
      resultLine('s1', '/elsewhere', 'k', true, 'err', '2026-01-01T01:01:02Z'),
      bashUseLine('s1', '/project', 'k', 'npm test', '2026-01-01T01:01:01Z'),
    ].join('\n');
    const rm = parseLogContent(reordMismatch, 1, 'reord-mismatch.jsonl');
    expect(rm.events).toHaveLength(0);
    expect(rm.skip).toBe(1);
    expect(rm.cwdMismatchCalls).toBe(1);

    // Reordered: [result(/project), use(/project)] -> NOT cwdMismatch
    const reordSame = [
      resultLine('s1', '/project', 'k', false, 'ok', '2026-01-01T01:01:02Z'),
      bashUseLine('s1', '/project', 'k', 'npm test', '2026-01-01T01:01:01Z'),
    ].join('\n');
    expect(parseLogContent(reordSame, 1, 'reord-same.jsonl').cwdMismatchCalls).toBe(0);

    // Reordered: [result(/elsewhere), result(/project), use(/project)] -> NOT cwdMismatch
    const reordBoth = [
      resultLine('s1', '/elsewhere', 'k', true, 'err', '2026-01-01T01:01:02Z'),
      resultLine('s1', '/project', 'k', false, 'ok', '2026-01-01T01:01:02Z'),
      bashUseLine('s1', '/project', 'k', 'npm test', '2026-01-01T01:01:01Z'),
    ].join('\n');
    expect(parseLogContent(reordBoth, 1, 'reord-both.jsonl').cwdMismatchCalls).toBe(0);
  });

  it('prevents double counting, reports empty all-mismatch diagnostics, and avoids calling non-verifiers lost tests', () => {
    // 1 pending Bash + 2 incompatible results + duplicate tool_use -> skippedCalls=1, cwdMismatchCalls=1
    const dupAndMulti = [
      bashUseLine('s1', '/project', 'dup', 'echo hi', '2026-01-01T01:01:01Z'),
      bashUseLine('s1', '/project', 'dup', 'echo hi', '2026-01-01T01:01:01Z'),
      resultLine('s1', '/other1', 'dup', true, 'e1', '2026-01-01T01:01:02Z'),
      resultLine('s1', '/other2', 'dup', true, 'e2', '2026-01-01T01:01:03Z'),
    ].join('\n');
    const dmRu = parseLogContent(dupAndMulti, 1, 'only-mismatch.jsonl', 0, 'ru');
    expect(dmRu.diagnostic.status).toBe('no_commands');
    expect(dmRu.events).toHaveLength(0);
    expect(dmRu.skip).toBe(1);
    expect(dmRu.cwdMismatchCalls).toBe(1);
    expect(dmRu.diagnostic.reasons).toHaveLength(1);
    expect(dmRu.diagnostic.reasons[0]).toContain('не удалось сопоставить ни одного вызова команды оболочки');
    expect(dmRu.diagnostic.reasons[0]).not.toMatch(/потерянн\w*\s+тест/i);

    const dmEn = parseLogContent(dupAndMulti, 1, 'only-mismatch.jsonl', 0, 'en');
    expect(dmEn.diagnostic.reasons).toHaveLength(1);
    expect(dmEn.diagnostic.reasons[0]).toContain('0 confirmed shell commands paired');
    expect(dmEn.diagnostic.reasons[0]).not.toMatch(/lost\s+test/i);
  });
});

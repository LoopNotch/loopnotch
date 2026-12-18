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
    });
  });
});

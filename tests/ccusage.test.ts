/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { parseBatch, parseLogContent } from '../src/adapters/index';
import {
  CCUSAGE_VERIFIED_VERSION,
  detectCcusageCandidate,
  formatTokenCount,
  formatUsd,
  isOpenVerificationGroup,
  matchCcusageToReport,
  normalizeCcusageAgent,
  normalizeClaudeSessionId,
  normalizeCodexSessionId,
  parseCcusageContent,
  sortGroupsWithCcusage,
} from '../src/ccusage/index';
import { analyze, stripRawOutputsForUi } from '../src/core/analyze';
import { LIMITS, type RunEvent } from '../src/core/types';
import {
  createAtlasDemoEvents,
  createPriorityTutorialDemo,
} from '../src/demo/sampleData';

// Minimal synthetic fixtures matching the ccusage 20.1.3 study ground truth
const CLAUDE_1_ID = '00000001-1111-4000-8000-111111111111';
const CODEX_2_ID = '00000002-1111-4000-8000-111111111112';
const CLAUDE_3_ID = '00000003-1111-4000-8000-111111111113';
const CODEX_4_ID = '00000004-1111-4000-8000-111111111114';

const AUTH_CMD = 'pytest tests/test_auth.py -q';
const AUTH_ERR =
  'FAILED tests/test_auth.py::test_login - FileNotFoundError: fixtures/auth.json\n1 failed in 0.42s';

function makeClaudeLog(params: {
  sessionId?: string;
  tsBase: string;
  callId: string;
  branch?: string | null;
  cmd?: string;
  isError?: boolean;
  output?: string;
}): string {
  const baseFields: Record<string, unknown> = { cwd: '/demo/atlas' };
  if (params.sessionId !== undefined) baseFields.sessionId = params.sessionId;
  if (params.branch) baseFields.gitBranch = params.branch;

  return [
    JSON.stringify({
      ...baseFields,
      timestamp: `${params.tsBase}:01Z`,
      type: 'user',
      message: { role: 'user', content: 'Check login in Atlas' },
    }),
    JSON.stringify({
      ...baseFields,
      timestamp: `${params.tsBase}:02Z`,
      type: 'assistant',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-20250514',
        content: [
          {
            type: 'tool_use',
            id: params.callId,
            name: 'Bash',
            input: { command: params.cmd ?? AUTH_CMD },
          },
        ],
      },
    }),
    JSON.stringify({
      ...baseFields,
      timestamp: `${params.tsBase}:03Z`,
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: params.callId,
            is_error: params.isError ?? true,
            content: params.output ?? AUTH_ERR,
          },
        ],
      },
    }),
  ].join('\n');
}

function makeCodexLog(params: {
  sessionId?: string;
  tsBase: string;
  branch?: string | null;
  commit?: string | null;
  model?: string;
  calls: Array<{ callId: string; cmd: string; exitCode: number; output: string }>;
}): string {
  const payload: Record<string, unknown> = { cwd: '/demo/atlas' };
  if (params.sessionId !== undefined) {
    payload.id = params.sessionId;
    payload.session_id = params.sessionId;
  }
  if (params.branch || params.commit) {
    payload.git = {
      ...(params.branch ? { branch: params.branch } : {}),
      ...(params.commit ? { commit_hash: params.commit } : {}),
    };
  }

  const lines = [
    JSON.stringify({
      timestamp: `${params.tsBase}:00Z`,
      type: 'session_meta',
      payload,
    }),
    JSON.stringify({
      timestamp: `${params.tsBase}:00Z`,
      type: 'turn_context',
      payload: { model: params.model ?? 'gpt-5', cwd: '/demo/atlas' },
    }),
  ];

  for (const c of params.calls) {
    lines.push(
      JSON.stringify({
        timestamp: `${params.tsBase}:02Z`,
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: c.callId,
          arguments: JSON.stringify({ cmd: c.cmd }),
        },
      }),
      JSON.stringify({
        timestamp: `${params.tsBase}:03Z`,
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: c.callId,
          output: `Process exited with code ${c.exitCode}\nOutput:\n${c.output}`,
        },
      })
    );
  }

  return lines.join('\n');
}

function makeStudyLogs(codex4Override?: string) {
  const log1 = makeClaudeLog({
    sessionId: CLAUDE_1_ID,
    tsBase: '2026-12-15T08:01',
    callId: 'run1',
    branch: 'feat/auth-refresh',
  });
  const log2 = makeCodexLog({
    sessionId: CODEX_2_ID,
    tsBase: '2026-12-15T08:02',
    branch: 'feat/auth-refresh',
    commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    calls: [{ callId: 'run2', cmd: AUTH_CMD, exitCode: 1, output: AUTH_ERR }],
  });
  const log3 = makeClaudeLog({
    sessionId: CLAUDE_3_ID,
    tsBase: '2026-12-15T08:03',
    callId: 'run3',
    branch: 'feat/auth-refresh',
  });
  const log4 =
    codex4Override ??
    makeCodexLog({
      sessionId: CODEX_4_ID,
      tsBase: '2026-12-15T08:04',
      branch: 'main',
      commit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      calls: [{ callId: 'run4', cmd: AUTH_CMD, exitCode: 0, output: '1 passed in 0.21s' }],
    });

  return [
    { name: `${CLAUDE_1_ID}.jsonl`, size: log1.length, text: log1 },
    {
      name: `rollout-2026-12-15T08-02-00-${CODEX_2_ID}.jsonl`,
      size: log2.length,
      text: log2,
    },
    { name: `${CLAUDE_3_ID}.jsonl`, size: log3.length, text: log3 },
    {
      name: `rollout-2026-12-15T08-04-00-${CODEX_4_ID}.jsonl`,
      size: log4.length,
      text: log4,
    },
  ];
}

function makeStudyAllReport(overrides?: {
  mode?: 'all' | 'tokens' | 'show' | 'calculated' | 'renamed' | 'unpriced' | 'partial_full' | 'partial_filtered';
}): string {
  const mode = overrides?.mode ?? 'all';

  if (mode === 'partial_filtered') {
    return JSON.stringify({
      session: [
        {
          agent: 'codex',
          period: `2026/12/15/rollout-2026-12-15T08-04-00-${CODEX_4_ID}`,
          inputTokens: 14000,
          outputTokens: 1000,
          cacheCreationTokens: 0,
          cacheReadTokens: 2000,
          totalTokens: 17000,
          totalCost: 0.027750000000000004,
          modelsUsed: ['gpt-5'],
          metadata: { lastActivity: '2026-12-16T08:04:05Z', reasoningOutputTokens: 360 },
          modelBreakdowns: [
            {
              modelName: 'gpt-5',
              inputTokens: 14000,
              outputTokens: 1000,
              cacheCreationTokens: 0,
              cacheReadTokens: 2000,
              cost: 0.027750000000000004,
            },
          ],
        },
      ],
      totals: { totalTokens: 17000, totalCost: 0.027750000000000004 },
    });
  }

  const codex4Tokens = mode === 'partial_full' ? 34000 : 17000;
  const codex4Cost =
    mode === 'tokens'
      ? undefined
      : mode === 'show' || mode === 'unpriced'
        ? 0
        : mode === 'partial_full'
          ? 0.05550000000000001
          : 0.027750000000000004;

  const makeRow = (row: Record<string, unknown>) => {
    if (mode === 'tokens') {
      const copy = { ...row };
      delete copy.totalCost;
      if (Array.isArray(copy.modelBreakdowns)) {
        copy.modelBreakdowns = (copy.modelBreakdowns as Record<string, unknown>[]).map((b) => {
          const bc = { ...b };
          delete bc.cost;
          delete bc.storedCost;
          return bc;
        });
      }
      return copy;
    }
    return row;
  };

  const rows = [
    makeRow({
      agent: 'claude',
      period: CLAUDE_3_ID,
      inputTokens: 6300,
      outputTokens: 1080,
      cacheCreationTokens: 0,
      cacheReadTokens: 3900,
      totalTokens: 11280,
      totalCost: mode === 'show' ? 0 : 0.03627,
      modelsUsed: ['claude-sonnet-4-20250514'],
      metadata: { lastActivity: '2026-12-15T08:03:02.000Z' },
      modelBreakdowns: [
        {
          modelName: 'claude-sonnet-4-20250514',
          inputTokens: 6300,
          outputTokens: 1080,
          cacheCreationTokens: 0,
          cacheReadTokens: 3900,
          cost: mode === 'show' ? 0 : 0.03627,
        },
      ],
    }),
    makeRow({
      agent: 'codex',
      period: `2026/12/15/rollout-2026-12-15T08-04-00-${CODEX_4_ID}`,
      inputTokens: mode === 'partial_full' ? 28000 : 14000,
      outputTokens: mode === 'partial_full' ? 2000 : 1000,
      cacheCreationTokens: 0,
      cacheReadTokens: mode === 'partial_full' ? 4000 : 2000,
      totalTokens: codex4Tokens,
      ...(codex4Cost !== undefined ? { totalCost: codex4Cost } : {}),
      modelsUsed: [mode === 'unpriced' ? 'loopnotch-fixture-unlisted-042' : 'gpt-5'],
      metadata: {
        lastActivity: mode === 'partial_full' ? '2026-12-16T08:04:05Z' : '2026-12-15T08:04:05Z',
        reasoningOutputTokens: mode === 'partial_full' ? 720 : 360,
      },
      modelBreakdowns: [
        {
          modelName: mode === 'unpriced' ? 'loopnotch-fixture-unlisted-042' : 'gpt-5',
          inputTokens: mode === 'partial_full' ? 28000 : 14000,
          outputTokens: mode === 'partial_full' ? 2000 : 1000,
          cacheCreationTokens: 0,
          cacheReadTokens: mode === 'partial_full' ? 4000 : 2000,
          ...(codex4Cost !== undefined ? { cost: codex4Cost } : {}),
          ...(mode === 'unpriced' ? { missingPricing: true } : {}),
        },
      ],
    }),
    makeRow({
      agent: 'opencode',
      period: 'session3',
      inputTokens: 1000,
      outputTokens: 250,
      cacheCreationTokens: 0,
      cacheReadTokens: 120,
      totalTokens: 1370,
      totalCost: mode === 'calculated' ? 0.0037649999999999997 : 0.019,
      modelsUsed: ['gpt-5'],
      metadata: { lastActivity: '2026-12-15T08:06:00.000Z' },
      modelBreakdowns: [
        {
          modelName: 'gpt-5',
          inputTokens: 1000,
          outputTokens: 250,
          cacheCreationTokens: 0,
          cacheReadTokens: 120,
          cost: mode === 'calculated' ? 0.0037649999999999997 : 0.019,
          ...(mode === 'all' || mode === 'renamed' || mode === 'unpriced' || mode === 'partial_full'
            ? { storedCost: 0.019 }
            : {}),
        },
      ],
    }),
    makeRow({
      agent: 'codex',
      period: `2026/12/15/rollout-2026-12-15T08-02-00-${CODEX_2_ID}`,
      inputTokens: 7000,
      outputTokens: 500,
      cacheCreationTokens: 0,
      cacheReadTokens: 1000,
      totalTokens: 8500,
      totalCost: mode === 'show' ? 0 : 0.013875000000000002,
      modelsUsed: ['gpt-5'],
      metadata: { lastActivity: '2026-12-15T08:02:05Z', reasoningOutputTokens: 180 },
      modelBreakdowns: [
        {
          modelName: 'gpt-5',
          inputTokens: 7000,
          outputTokens: 500,
          cacheCreationTokens: 0,
          cacheReadTokens: 1000,
          cost: mode === 'show' ? 0 : 0.013875000000000002,
        },
      ],
    }),
    makeRow({
      agent: 'claude',
      period: mode === 'renamed' ? 'my-saved-session' : CLAUDE_1_ID,
      inputTokens: 2100,
      outputTokens: 360,
      cacheCreationTokens: 0,
      cacheReadTokens: 1300,
      totalTokens: 3760,
      totalCost: mode === 'show' ? 0 : 0.01209,
      modelsUsed: ['claude-sonnet-4-20250514'],
      metadata: { lastActivity: '2026-12-15T08:01:02.000Z' },
      modelBreakdowns: [
        {
          modelName: 'claude-sonnet-4-20250514',
          inputTokens: 2100,
          outputTokens: 360,
          cacheCreationTokens: 0,
          cacheReadTokens: 1300,
          cost: mode === 'show' ? 0 : 0.01209,
        },
      ],
    }),
    makeRow({
      agent: 'antigravity',
      period: '00000006-1111-4000-8000-111111111116',
      inputTokens: 500,
      outputTokens: 120,
      cacheCreationTokens: 0,
      cacheReadTokens: 200,
      totalTokens: 820,
      totalCost: mode === 'show' ? 0 : 0.00084,
      modelsUsed: ['gemini-2.5-pro'],
      metadata: { lastActivity: '2026-12-15T08:09:00.000Z' },
      modelBreakdowns: [
        {
          modelName: 'gemini-2.5-pro',
          inputTokens: 500,
          outputTokens: 120,
          cacheCreationTokens: 0,
          cacheReadTokens: 200,
          cost: mode === 'show' ? 0 : 0.00084,
        },
      ],
    }),
  ];

  return JSON.stringify({
    session: rows,
    totals: {
      totalTokens: mode === 'partial_full' ? 59730 : 42730,
      ...(mode === 'tokens'
        ? {}
        : {
            totalCost:
              mode === 'show'
                ? 0.019
                : mode === 'calculated'
                  ? 0.09459000000000001
                  : mode === 'unpriced'
                    ? 0.082075
                    : mode === 'partial_full'
                      ? 0.137575
                      : 0.109825,
          }),
      ...(mode === 'unpriced'
        ? { unpricedModels: ['loopnotch-fixture-unlisted-042'] }
        : {}),
    },
  });
}

describe('ccusage normalization & strict ID rules', () => {
  it('exports verified ccusage version 20.1.3 and normalizes agents strictly', () => {
    expect(CCUSAGE_VERIFIED_VERSION).toBe('20.1.3');
    expect(normalizeCcusageAgent('claude')).toBe('claude');
    expect(normalizeCcusageAgent('  Codex ')).toBe('codex');
    expect(normalizeCcusageAgent('opencode')).toBeNull();
    expect(normalizeCcusageAgent('antigravity')).toBeNull();
    expect(normalizeCcusageAgent('')).toBeNull();
    expect(normalizeCcusageAgent(null)).toBeNull();
  });

  it('normalizes Claude IDs exactly and rejects separators or control characters', () => {
    expect(normalizeClaudeSessionId(CLAUDE_1_ID)).toBe(CLAUDE_1_ID);
    expect(normalizeClaudeSessionId('  my-session_01  ')).toBe('my-session_01');
    expect(normalizeClaudeSessionId('dir/session')).toBeNull();
    expect(normalizeClaudeSessionId('dir\\session')).toBeNull();
    expect(normalizeClaudeSessionId('bad\u0000id')).toBeNull();
    expect(normalizeClaudeSessionId('')).toBeNull();
  });

  it('normalizes Codex IDs strictly (exact UUID or known rollout path only)', () => {
    expect(normalizeCodexSessionId(CODEX_2_ID.toUpperCase())).toBe(CODEX_2_ID);
    expect(
      normalizeCodexSessionId(`2026/12/15/rollout-2026-12-15T08-02-00-${CODEX_2_ID}`)
    ).toBe(CODEX_2_ID);
    expect(
      normalizeCodexSessionId(`archived_sessions/rollout-2026-12-15T08-02-00-${CODEX_2_ID}.jsonl.zst`)
    ).toBe(CODEX_2_ID);
    expect(
      normalizeCodexSessionId(`2026\\12\\15\\rollout-2026-12-15T08-02-00-${CODEX_2_ID}.jsonl`)
    ).toBe(CODEX_2_ID);
    expect(
      normalizeCodexSessionId(`rollout-2026-12-15T08-02-00-${CODEX_2_ID}`)
    ).toBe(CODEX_2_ID);

    // Must reject arbitrary prefixes, truncated UUIDs, and unknown directories
    expect(normalizeCodexSessionId(`foo-${CODEX_2_ID}`)).toBeNull();
    expect(normalizeCodexSessionId(`custom/dir/rollout-2026-12-15T08-02-00-${CODEX_2_ID}`)).toBeNull();
    expect(normalizeCodexSessionId('00000002-1111-4000-8000')).toBeNull();
    expect(normalizeCodexSessionId('00000002-1111-4000-8000-11111111111')).toBeNull();
    expect(normalizeCodexSessionId('session-2')).toBeNull();
  });

  it('formats small non-zero USD values without rounding to false zero', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.08998500000000001)).toBe('$0.089985');
    expect(formatUsd(0.062235)).toBe('$0.062235');
    expect(formatUsd(0.00084)).toBe('$0.00084');
    expect(formatUsd(0.00001)).toBe('$0.00001');
    expect(formatUsd(0.0000002)).toBe('<$0.000001');
    expect(formatUsd(1.5)).toBe('$1.50');
    expect(formatUsd(12.345)).toBe('$12.35');
    expect(formatUsd(-1)).toBe('—');
    expect(formatUsd(Number.NaN)).toBe('—');
    expect(formatTokenCount(40540, 'en')).toBe('40,540');
    expect(formatTokenCount(40540, 'ru')).toContain('40');
  });
});

describe('ccusage candidate detection, validation, and error isolation', () => {
  it('detects unified and non-unified ccusage shapes without hijacking OpenCode or JSONL logs', () => {
    expect(detectCcusageCandidate(makeStudyAllReport(), 'all.json')).toEqual({
      isCandidate: true,
      shape: 'unified_session',
      oversized: false,
    });

    expect(
      detectCcusageCandidate(JSON.stringify({ sessions: [], totals: {} }), 'claude.json')
    ).toEqual({
      isCandidate: true,
      shape: 'focused_sessions',
      oversized: false,
    });

    expect(
      detectCcusageCandidate(
        JSON.stringify({ sessionId: CLAUDE_1_ID, entries: [], totalTokens: 3760 }),
        'claude-detail.json'
      )
    ).toEqual({
      isCandidate: true,
      shape: 'session_detail_entries',
      oversized: false,
    });

    expect(
      detectCcusageCandidate(
        JSON.stringify({ sessionId: CODEX_4_ID, models: { 'gpt-5': {} }, totalTokens: 17000 }),
        'codex-detail.json'
      )
    ).toEqual({
      isCandidate: true,
      shape: 'codex_detail',
      oversized: false,
    });

    for (const key of ['daily', 'weekly', 'monthly', 'blocks']) {
      expect(
        detectCcusageCandidate(JSON.stringify({ [key]: [], totals: {} }), `${key}.json`)
      ).toEqual({
        isCandidate: true,
        shape: 'time_report',
        oversized: false,
      });
    }

    // Valid OpenCode export MUST NOT be classified as ccusage
    const openCodeJson = JSON.stringify({
      info: { id: 'oc-1', directory: '/demo' },
      messages: [],
    });
    expect(detectCcusageCandidate(openCodeJson, 'opencode.json')).toEqual({
      isCandidate: false,
      shape: null,
      oversized: false,
    });

    // Multi-line JSONL log MUST NOT be classified as ccusage
    const logs = makeStudyLogs();
    expect(detectCcusageCandidate(logs[0]!.text, logs[0]!.name).isCandidate).toBe(false);
    expect(detectCcusageCandidate(logs[1]!.text, logs[1]!.name).isCandidate).toBe(false);
  });

  it('rejects non-unified report shapes, empty/BOM/corrupt/oversized/bad-encoding inputs cleanly', () => {
    // Reject non-unified shapes with explicit detectedShape
    const focused = parseCcusageContent(
      JSON.stringify({ sessions: [{ sessionId: CLAUDE_1_ID, totalTokens: 100 }] }),
      'claude.json'
    );
    expect(focused.ok).toBe(false);
    expect(focused.errorCode).toBe('unsupported_shape');
    expect(focused.detectedShape).toBe('focused_sessions');

    const entries = parseCcusageContent(
      JSON.stringify({ sessionId: CLAUDE_1_ID, entries: [{ costUSD: 0 }] }),
      'claude-detail.json'
    );
    expect(entries.ok).toBe(false);
    expect(entries.errorCode).toBe('unsupported_shape');
    expect(entries.detectedShape).toBe('session_detail_entries');

    const daily = parseCcusageContent(JSON.stringify({ daily: [] }), 'daily.json');
    expect(daily.ok).toBe(false);
    expect(daily.errorCode).toBe('unsupported_shape');
    expect(daily.detectedShape).toBe('time_report');

    // UTF-8 BOM parses cleanly
    const withBom = parseCcusageContent(`\uFEFF${makeStudyAllReport()}`, 'bom.json');
    expect(withBom.ok).toBe(true);
    expect(withBom.validSupportedRows).toHaveLength(4);

    // Empty file
    const empty = parseCcusageContent('   \n  ', 'empty.json');
    expect(empty.ok).toBe(false);
    expect(empty.errorCode).toBe('empty_file');

    // Oversized file checked before parse
    const oversized = parseCcusageContent('{}', 'huge.json', LIMITS.MAX_FILE_BYTES + 1);
    expect(oversized.ok).toBe(false);
    expect(oversized.errorCode).toBe('file_too_large');
    expect(oversized.fileHash).toBe('');

    // Binary / null byte encoding error
    const badEnc = parseCcusageContent('{"session":\u0000[]}', 'utf16.json');
    expect(badEnc.ok).toBe(false);
    expect(badEnc.errorCode).toBe('invalid_encoding');

    // Corrupted JSON leaks no raw data snippets
    const secretMarker = 'PRIVATE_CANARY_TOKEN_999';
    const corrupt = parseCcusageContent(`{"session": [{"period": "${secretMarker}`, 'bad.json');
    expect(corrupt.ok).toBe(false);
    expect(corrupt.errorCode).toBe('invalid_json');
    expect(JSON.stringify(corrupt)).not.toContain(secretMarker);

    // Non-object root
    const arrRoot = parseCcusageContent('[]', 'array.json');
    expect(arrRoot.ok).toBe(false);
    expect(arrRoot.errorCode).toBe('not_an_object');
  });

  it('isolates malformed rows without null/empty coercion and tolerates extra fields & untrusted HTML', () => {
    const htmlModel = '<img src=x onerror=alert(1)>';
    const htmlPeriod = '<script>alert(1)</script>';
    const raw = JSON.stringify({
      extraRootField: { ignored: true },
      session: [
        null,
        { period: CLAUDE_1_ID, totalTokens: 100 }, // missing agent
        { agent: 'claude', totalTokens: 100 }, // missing period
        { agent: 'claude', period: 's-null-tok', totalTokens: null },
        { agent: 'claude', period: 's-empty-tok', totalTokens: '' },
        { agent: 'claude', period: 's-str-tok', totalTokens: '500' },
        { agent: 'claude', period: 's-neg-tok', totalTokens: -5 },
        { agent: 'claude', period: 's-float-tok', totalTokens: 12.5 },
        { agent: 'claude', period: 's-unsafe-tok', totalTokens: 9007199254741000 },
        { agent: 'claude', period: 's-null-cost', totalTokens: 100, totalCost: null },
        { agent: 'claude', period: 's-empty-cost', totalTokens: 100, totalCost: '' },
        { agent: 'claude', period: 's-neg-cost', totalTokens: 100, totalCost: -0.01 },
        { agent: 'codex', period: '00000002-1111-4000-8000', totalTokens: 100 }, // truncated UUID
        {
          agent: 'claude',
          period: htmlPeriod,
          totalTokens: 100,
          totalCost: 0.001,
        }, // contains '/' so rejected as invalid_period_id
        {
          agent: '<script>alert(2)</script>',
          period: 'evil-other-source',
          totalTokens: 250,
          totalCost: 0.001,
        }, // inert other-source row
        {
          agent: 'claude',
          period: '<img src=x onerror=alert(3)>',
          totalTokens: 500,
          totalCost: 0.002,
          modelsUsed: [htmlModel],
        }, // inert text period with HTML chars (no slash)
        {
          agent: 'claude',
          period: CLAUDE_1_ID,
          totalTokens: 3760,
          totalCost: 0.01209,
          extraField: 'ignored',
          modelsUsed: [htmlModel],
          modelBreakdowns: [
            {
              modelName: htmlModel,
              inputTokens: 2100,
              outputTokens: 360,
              cost: 0.01209,
              estimatedPricing: true,
              isFallback: true,
              storedCost: 0.01209,
            },
          ],
        },
      ],
    });

    const parsed = parseCcusageContent(raw, 'mixed-invalid.json');
    expect(parsed.ok).toBe(true);
    expect(parsed.invalidRows).toHaveLength(14);
    expect(parsed.ignoredOtherSourceRows).toHaveLength(1);
    expect(parsed.ignoredOtherSourceRows[0]!.rawAgent).toBe('<script>alert(2)</script>');
    expect(parsed.validSupportedRows).toHaveLength(2);
    expect(parsed.validSupportedRows[0]!.period).toBe('<img src=x onerror=alert(3)>');
    const valid = parsed.validSupportedRows[1]!;
    expect(valid.normalizedId).toBe(CLAUDE_1_ID);
    expect(valid.totalTokens).toBe(3760);
    expect(valid.modelsUsed).toEqual([htmlModel]);
    expect(valid.hasEstimatedPricing).toBe(true);
    expect(valid.hasFallbackModel).toBe(true);
    expect(valid.hasStoredCost).toBe(true);
    expect(parsed.estimatedModels).toEqual([htmlModel]);
  });
});

describe('ccusage Section 9 acceptance scenarios (study ground truth & controls)', () => {
  it('Scenario 1: matches all 4 Atlas Claude/Codex sessions (40,540 tok, $0.089985) and ignores 2 other-source rows', () => {
    const batch = parseBatch(makeStudyLogs(), 'en');
    const report = stripRawOutputsForUi(analyze(batch.events, false));
    const ccusage = parseCcusageContent(makeStudyAllReport({ mode: 'all' }), 'all.json');

    expect(ccusage.ok).toBe(true);
    expect(ccusage.totalRowCount).toBe(6);
    expect(ccusage.reportTotals?.totalTokens).toBe(42730);
    expect(ccusage.ignoredOtherSourceRows).toHaveLength(2);
    expect(ccusage.ignoredOtherSourceCounts).toEqual({ opencode: 1, antigravity: 1 });

    const summary = matchCcusageToReport(report, ccusage);
    expect(summary.selectedSessionCount).toBe(4);
    expect(summary.matchedSessionCount).toBe(4);
    expect(summary.unmatchedSessionCount).toBe(0);
    expect(summary.totalTokens).toBe(40540);
    expect(summary.usdTotal).toBeCloseTo(0.089985, 6);
    expect(summary.usdCoverage).toBe('full');
    expect(summary.ignoredOtherSourceRowCount).toBe(2);
    expect(summary.reportUnmatchedSupportedRowCount).toBe(0);
    expect(formatUsd(summary.usdTotal!)).toBe('$0.089985');

    // Global totals (42,730) must NOT replace selected-sessions total (40,540)
    expect(summary.totalTokens).not.toBe(ccusage.reportTotals?.totalTokens);
  });

  it('Scenario 2: controls same, missing, and multi distinguish Git branch outcomes while preserving spend and single-counting multi', () => {
    const ccusage = parseCcusageContent(makeStudyAllReport({ mode: 'all' }), 'all.json');

    // Baseline: different branch
    const baseReport = analyze(parseBatch(makeStudyLogs(), 'en').events, false);
    const baseAuth = baseReport.groups.find((g) => g.cmd === AUTH_CMD)!;
    const baseSummary = matchCcusageToReport(baseReport, ccusage);
    expect(baseAuth.classification).toBe('cross_branch_unconfirmed');
    expect(baseAuth.recoveryBranchComparison).toBe('different');
    expect(baseSummary.totalTokens).toBe(40540);
    expect(baseSummary.usdTotal).toBeCloseTo(0.089985, 6);

    // controls/same: Codex #4 passes on feat/auth-refresh
    const sameCodex4 = makeCodexLog({
      sessionId: CODEX_4_ID,
      tsBase: '2026-12-15T08:04',
      branch: 'feat/auth-refresh',
      commit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      calls: [{ callId: 'run4', cmd: AUTH_CMD, exitCode: 0, output: '1 passed in 0.21s' }],
    });
    const sameReport = analyze(parseBatch(makeStudyLogs(sameCodex4), 'en').events, false);
    const sameAuth = sameReport.groups.find((g) => g.cmd === AUTH_CMD)!;
    const sameSummary = matchCcusageToReport(sameReport, ccusage);
    expect(sameAuth.classification).toBe('recovered_after_error');
    expect(sameAuth.recoveryBranchComparison).toBe('same');
    expect(sameSummary.totalTokens).toBe(40540);
    expect(sameSummary.usdTotal).toBeCloseTo(0.089985, 6);

    // controls/missing: Codex #4 has no git metadata
    const missingCodex4 = makeCodexLog({
      sessionId: CODEX_4_ID,
      tsBase: '2026-12-15T08:04',
      branch: null,
      commit: null,
      calls: [{ callId: 'run4', cmd: AUTH_CMD, exitCode: 0, output: '1 passed in 0.21s' }],
    });
    const missingReport = analyze(parseBatch(makeStudyLogs(missingCodex4), 'en').events, false);
    const missingAuth = missingReport.groups.find((g) => g.cmd === AUTH_CMD)!;
    const missingSummary = matchCcusageToReport(missingReport, ccusage);
    expect(missingAuth.classification).toBe('recovered_after_error');
    expect(missingAuth.recoveryBranchComparison).toBe('unknown');
    expect(missingAuth.recoveryBranchMissingSide).toBe('pass');
    expect(missingSummary.totalTokens).toBe(40540);
    expect(missingSummary.usdTotal).toBeCloseTo(0.089985, 6);

    // controls/multi: Codex #4 runs both test_auth and test_cart -> 17,000 tok counted ONCE
    const multiCodex4 = makeCodexLog({
      sessionId: CODEX_4_ID,
      tsBase: '2026-12-15T08:04',
      branch: 'main',
      commit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      calls: [
        { callId: 'run4', cmd: AUTH_CMD, exitCode: 0, output: '1 passed in 0.21s' },
        { callId: 'run5', cmd: 'pytest tests/test_cart.py -q', exitCode: 0, output: '1 passed in 0.21s' },
      ],
    });
    const multiReport = analyze(parseBatch(makeStudyLogs(multiCodex4), 'en').events, false);
    const multiAuth = multiReport.groups.find((g) => g.cmd === AUTH_CMD)!;
    const multiCart = multiReport.groups.find((g) => g.cmd === 'pytest tests/test_cart.py -q')!;
    const multiSummary = matchCcusageToReport(multiReport, ccusage);

    expect(multiAuth.classification).toBe('cross_branch_unconfirmed');
    expect(multiAuth.recoveryBranchComparison).toBe('different');
    expect(multiSummary.matchedSessionCount).toBe(4);
    expect(multiSummary.totalTokens).toBe(40540);
    expect(multiSummary.usdTotal).toBeCloseTo(0.089985, 6);
    expect(multiSummary.hasSharedSessions).toBe(true);

    const authLink = multiSummary.byGroupKey[multiAuth.key]!;
    const cartLink = multiSummary.byGroupKey[multiCart.key]!;
    expect(authLink.totalTokens).toBe(40540);
    expect(authLink.hasSharedSession).toBe(true);
    expect(authLink.sharedAcrossGroups).toBe(true);
    expect(cartLink.totalTokens).toBe(17000);
    expect(cartLink.hasSharedSession).toBe(true);
    expect(cartLink.sharedAcrossGroups).toBe(true);
    // Project unique total must NOT equal authLink + cartLink (57,540)
    expect(multiSummary.byProjectId[multiAuth.projectId]!.totalTokens).toBe(40540);
  });

  it('Scenario 3: handles duplicate copies, conflicting distinct files, duplicate export rows, cross-provider IDs, renamed Claude, fallback hash, unpriced, partial reports, and cost modes', () => {
    const ccusageAll = parseCcusageContent(makeStudyAllReport({ mode: 'all' }), 'all.json');
    const baseLogs = makeStudyLogs();

    // 3a. Duplicate file copy & re-import must NOT double spend or trigger conflict
    const withCopy = [
      ...baseLogs,
      { name: 'copy-of-claude-1.jsonl', size: baseLogs[0]!.size, text: baseLogs[0]!.text },
    ];
    const copySummary = matchCcusageToReport(
      analyze(parseBatch(withCopy, 'en').events, false),
      ccusageAll
    );
    expect(copySummary.matchedSessionCount).toBe(4);
    expect(copySummary.totalTokens).toBe(40540);
    expect(copySummary.unmatchedReasonCounts.conflicting_log_files).toBe(0);

    // 3b. Two DISTINCT files with different content claiming the same explicit session ID -> conflict
    const forgedClaude1 = makeClaudeLog({
      sessionId: CLAUDE_1_ID,
      tsBase: '2026-12-15T08:09',
      callId: 'run-forged',
      branch: 'feat/other',
      cmd: 'pytest tests/test_other.py -q',
    });
    const conflictSummary = matchCcusageToReport(
      analyze(
        parseBatch(
          [...baseLogs, { name: 'conflict.jsonl', size: forgedClaude1.length, text: forgedClaude1 }],
          'en'
        ).events,
        false
      ),
      ccusageAll
    );
    expect(conflictSummary.unmatchedReasonCounts.conflicting_log_files).toBe(1);
    expect(conflictSummary.matchedSessionCount).toBe(3);
    expect(conflictSummary.totalTokens).toBe(36780);

    // 3c. Duplicate export row in session[] is flagged ambiguous and NOT auto-assigned
    const dupJson = JSON.parse(makeStudyAllReport({ mode: 'all' })) as {
      session: Record<string, unknown>[];
    };
    dupJson.session.push({ ...dupJson.session[4]! }); // duplicate Claude #1
    const dupCcusage = parseCcusageContent(JSON.stringify(dupJson), 'dup.json');
    expect(dupCcusage.duplicateExportKeys).toEqual([`claude:${CLAUDE_1_ID}`]);
    const dupSummary = matchCcusageToReport(
      analyze(parseBatch(baseLogs, 'en').events, false),
      dupCcusage
    );
    expect(dupSummary.unmatchedReasonCounts.duplicate_export_row).toBe(1);
    expect(dupSummary.matchedSessionCount).toBe(3);
    expect(dupSummary.totalTokens).toBe(36780);

    // 3d. Same UUID across Claude Code and Codex never collides
    const codexWithClaude1Uuid = makeCodexLog({
      sessionId: CLAUDE_1_ID,
      tsBase: '2026-12-15T08:05',
      branch: 'main',
      calls: [{ callId: 'run-same-uuid', cmd: AUTH_CMD, exitCode: 0, output: 'ok' }],
    });
    const crossProviderReport = analyze(
      parseBatch(
        [
          baseLogs[0]!,
          { name: `rollout-2026-12-15T08-05-00-${CLAUDE_1_ID}.jsonl`, size: codexWithClaude1Uuid.length, text: codexWithClaude1Uuid },
        ],
        'en'
      ).events,
      false
    );
    const crossProviderSummary = matchCcusageToReport(crossProviderReport, ccusageAll);
    expect(crossProviderSummary.matchedSessionCount).toBe(1);
    expect(crossProviderSummary.matchedSessions[0]!.agent).toBe('claude');
    expect(crossProviderSummary.unmatchedReasonCounts.not_in_report).toBe(1);

    // 3e. controls/renamed: Claude #1 period is "my-saved-session", log sessionId is UUID -> 3/4 matched
    const renamedCcusage = parseCcusageContent(
      makeStudyAllReport({ mode: 'renamed' }),
      'renamed.json'
    );
    const renamedSummary = matchCcusageToReport(
      analyze(parseBatch(baseLogs, 'en').events, false),
      renamedCcusage
    );
    expect(renamedSummary.matchedSessionCount).toBe(3);
    expect(renamedSummary.totalTokens).toBe(36780);
    expect(renamedSummary.usdTotal).toBeCloseTo(0.077895, 6);
    expect(renamedSummary.unmatchedReasonCounts.not_in_report).toBe(1);

    // 3f. Fallback fileHash MUST NEVER match even if ccusage period equals the fileHash
    const noSidClaude = makeClaudeLog({
      tsBase: '2026-12-15T08:01',
      callId: 'run-no-sid',
      branch: 'feat/auth-refresh',
    });
    const parsedNoSid = parseLogContent(noSidClaude, 1, 'no-sid.jsonl', noSidClaude.length, 'en');
    expect(parsedNoSid.events[0]!.sessionIdSource).toBe('file_hash');
    expect(parsedNoSid.events[0]!.rawSessionId).toBeNull();
    const fakeHashReport = parseCcusageContent(
      JSON.stringify({
        session: [
          {
            agent: 'claude',
            period: parsedNoSid.fileHash,
            totalTokens: 9999,
            totalCost: 0.5,
          },
        ],
      }),
      'hash-match-attempt.json'
    );
    const hashSummary = matchCcusageToReport(analyze(parsedNoSid.events, false), fakeHashReport);
    expect(hashSummary.matchedSessionCount).toBe(0);
    expect(hashSummary.unmatchedReasonCounts.fallback_file_hash).toBe(1);

    // 3g. controls/unpriced: 4 matched, 40,540 tok, partial USD $0.062235 (3/4 priced)
    const unpricedCcusage = parseCcusageContent(
      makeStudyAllReport({ mode: 'unpriced' }),
      'unpriced.json'
    );
    const unpricedSummary = matchCcusageToReport(
      analyze(parseBatch(baseLogs, 'en').events, false),
      unpricedCcusage
    );
    expect(unpricedSummary.matchedSessionCount).toBe(4);
    expect(unpricedSummary.totalTokens).toBe(40540);
    expect(unpricedSummary.usdCoverage).toBe('partial');
    expect(unpricedSummary.pricedSessionCount).toBe(3);
    expect(unpricedSummary.unpricedSessionCount).toBe(1);
    expect(unpricedSummary.usdTotal).toBeCloseTo(0.062235, 6);
    expect(unpricedSummary.unpricedModels).toEqual(['loopnotch-fixture-unlisted-042']);

    // Partial unpriced within a SINGLE session (one priced model + one unpriced model)
    const mixedModelReport = parseCcusageContent(
      JSON.stringify({
        session: [
          {
            agent: 'claude',
            period: CLAUDE_1_ID,
            totalTokens: 5000,
            totalCost: 0.015,
            modelsUsed: ['claude-sonnet-4-20250514', 'custom-local-model'],
            modelBreakdowns: [
              { modelName: 'claude-sonnet-4-20250514', cost: 0.015 },
              { modelName: 'custom-local-model', cost: 0, missingPricing: true },
            ],
          },
        ],
      }),
      'mixed-model.json'
    );
    expect(mixedModelReport.validSupportedRows[0]!.costState).toBe('partial_unpriced');
    const mixedSummary = matchCcusageToReport(
      analyze(parseBatch([baseLogs[0]!], 'en').events, false),
      mixedModelReport
    );
    expect(mixedSummary.usdCoverage).toBe('partial');
    expect(mixedSummary.partialUnpricedSessionCount).toBe(1);
    expect(mixedSummary.usdTotal).toBeCloseTo(0.015, 6);

    // 3h. controls/partial: full report (34,000) vs filtered report (17,000) — replaced, never summed
    const atlasReport = analyze(parseBatch(baseLogs, 'en').events, false);
    const partialFull = parseCcusageContent(
      makeStudyAllReport({ mode: 'partial_full' }),
      'partial-full.json'
    );
    const partialFiltered = parseCcusageContent(
      makeStudyAllReport({ mode: 'partial_filtered' }),
      'partial-filtered.json'
    );
    const sumFull = matchCcusageToReport(atlasReport, partialFull);
    const sumFiltered = matchCcusageToReport(atlasReport, partialFiltered);
    expect(sumFull.totalTokens).toBe(57540);
    expect(sumFull.usdTotal).toBeCloseTo(0.117735, 6);
    expect(sumFiltered.matchedSessionCount).toBe(1);
    expect(sumFiltered.totalTokens).toBe(17000);
    expect(sumFiltered.usdTotal).toBeCloseTo(0.02775, 6);

    // 3i. reports/tokens.json (--no-cost) -> usdTotal === null, usdCoverage === 'none'
    const tokensReport = parseCcusageContent(
      makeStudyAllReport({ mode: 'tokens' }),
      'tokens.json'
    );
    const tokensSummary = matchCcusageToReport(atlasReport, tokensReport);
    expect(tokensSummary.matchedSessionCount).toBe(4);
    expect(tokensSummary.totalTokens).toBe(40540);
    expect(tokensSummary.usdTotal).toBeNull();
    expect(tokensSummary.usdCoverage).toBe('none');
    expect(tokensSummary.omittedCostSessionCount).toBe(4);

    // 3j. reports/show.json (--mode display) -> zero_with_tokens caveat
    const showReport = parseCcusageContent(
      makeStudyAllReport({ mode: 'show' }),
      'show.json'
    );
    const showSummary = matchCcusageToReport(atlasReport, showReport);
    expect(showSummary.matchedSessionCount).toBe(4);
    expect(showSummary.totalTokens).toBe(40540);
    expect(showSummary.usdTotal).toBe(0);
    expect(showSummary.usdCoverage).toBe('zero_with_tokens');
    expect(showSummary.zeroCostWithTokensSessionCount).toBe(4);

    // 3k. reports/calculated.json (--mode calculate)
    const calcReport = parseCcusageContent(
      makeStudyAllReport({ mode: 'calculated' }),
      'calculated.json'
    );
    const calcSummary = matchCcusageToReport(atlasReport, calcReport);
    expect(calcSummary.totalTokens).toBe(40540);
    expect(calcSummary.usdTotal).toBeCloseTo(0.089985, 6);
    expect(calcSummary.storedCostSessionCount).toBe(0);
  });

  it('Scenario 4: preserves OpenCode/Antigravity, classic Atlas, priority tutorial flip, and never alters severity', () => {
    // OpenCode & Antigravity still work and stay unsupported for ccusage linking
    const openCodeRaw = JSON.stringify({
      info: { id: 'oc-sess-1', directory: '/demo/atlas' },
      messages: [
        {
          info: { time: { created: 1_765_785_600_000 } },
          parts: [
            {
              type: 'tool',
              tool: 'bash',
              callID: 'oc-1',
              state: {
                status: 'completed',
                input: { command: AUTH_CMD },
                metadata: { exit: 1 },
                output: AUTH_ERR,
                time: { start: 1_765_785_600_000, end: 1_765_785_601_000 },
              },
            },
          ],
        },
      ],
    });
    const agRaw = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        conversation_id: 'ag-conv-1',
        created_at: '2026-12-15T08:10:00Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: AUTH_CMD, Cwd: '/demo/atlas' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-15T08:10:03Z',
        content: 'Command exited with code 0.\n\nCommand output:\n1 passed',
      }),
    ].join('\n');

    const mixedBatch = parseBatch(
      [
        ...makeStudyLogs(),
        { name: 'opencode.json', size: openCodeRaw.length, text: openCodeRaw },
        { name: 'transcript.jsonl', size: agRaw.length, text: agRaw },
      ],
      'en'
    );
    expect(mixedBatch.diagnostics.every((d) => d.status === 'ok')).toBe(true);
    const mixedReport = analyze(mixedBatch.events, false);
    const ccusage = parseCcusageContent(makeStudyAllReport({ mode: 'all' }), 'all.json');
    const mixedSummary = matchCcusageToReport(mixedReport, ccusage);
    expect(mixedSummary.selectedSessionCount).toBe(6);
    expect(mixedSummary.matchedSessionCount).toBe(4);
    expect(mixedSummary.unmatchedReasonCounts.unsupported_agent).toBe(2);

    // Classic Atlas demo remains intact without ccusage
    const atlasDemo = analyze(createAtlasDemoEvents(), false);
    expect(atlasDemo.groups.length).toBeGreaterThanOrEqual(5);
    expect(
      atlasDemo.groups.find((g) => g.cmd === AUTH_CMD)?.classification
    ).toBe('cross_branch_unconfirmed');

    // Priority tutorial scenario flips priority when ccusage + open_checks_first is enabled
    const tutorial = createPriorityTutorialDemo();
    expect(tutorial.isFictional).toBe(true);
    expect(tutorial.ccusageReport.ok).toBe(true);
    expect(tutorial.ccusageReport.isFictionalDemo).toBe(true);

    const tutReport = stripRawOutputsForUi(analyze(tutorial.events, false));
    const defaultOrder = tutReport.groups.map((g) => g.cmd);
    expect(defaultOrder[0]).toBe('pytest tests/test_csv_export.py -q');
    expect(defaultOrder[1]).toBe('pytest tests/test_checkout_auth.py -q');
    expect(defaultOrder[2]).toBe('npm run typecheck');

    const tutSummary = matchCcusageToReport(tutReport, tutorial.ccusageReport);
    expect(tutSummary.selectedSessionCount).toBe(4);
    expect(tutSummary.matchedSessionCount).toBe(4);
    expect(tutSummary.totalTokens).toBe(75300);
    expect(tutSummary.usdTotal).toBeCloseTo(0.1749, 6);
    expect(tutSummary.ignoredOtherSourceRowCount).toBe(1);
    expect(tutSummary.hasSharedSessions).toBe(true);

    const openPrioritiesBefore = tutReport.groups.map((g) => ({
      cmd: g.cmd,
      classification: g.classification,
      priority: g.priority,
    }));

    const sortedOpenFirst = sortGroupsWithCcusage(
      tutReport.groups,
      tutSummary,
      'open_checks_first'
    );
    expect(sortedOpenFirst.map((g) => g.cmd)).toEqual([
      'pytest tests/test_checkout_auth.py -q', // open + 69,800 tok -> flips to #1
      'pytest tests/test_csv_export.py -q', // open + 5,500 tok -> #2
      'npm run typecheck', // closed + 41,200 tok shared -> stays #3 below open tasks
    ]);
    expect(isOpenVerificationGroup(sortedOpenFirst[0]!)).toBe(true);
    expect(isOpenVerificationGroup(sortedOpenFirst[1]!)).toBe(true);
    expect(isOpenVerificationGroup(sortedOpenFirst[2]!)).toBe(false);

    // Sorting must NEVER mutate classification or priority
    expect(
      tutReport.groups.map((g) => ({
        cmd: g.cmd,
        classification: g.classification,
        priority: g.priority,
      }))
    ).toEqual(openPrioritiesBefore);

    // Unmatched open groups remain accessible after matched open groups
    const extraUnmatchedOpen: RunEvent = {
      ...tutorial.events[0]!,
      sessionId: 'Claude Code/unmatched-open-session',
      rawSessionId: 'unmatched-open-session',
      sessionIdSource: 'explicit',
      fileHash: 'f1c09999',
      callId: 'unmatched-call-1',
      cmd: 'pytest tests/test_unmatched.py -q',
    };
    const withUnmatchedReport = analyze([...tutorial.events, extraUnmatchedOpen], false);
    const withUnmatchedSummary = matchCcusageToReport(
      withUnmatchedReport,
      tutorial.ccusageReport
    );
    const withUnmatchedSorted = sortGroupsWithCcusage(
      withUnmatchedReport.groups,
      withUnmatchedSummary,
      'open_checks_first'
    );
    expect(withUnmatchedSorted.map((g) => g.cmd)).toEqual([
      'pytest tests/test_checkout_auth.py -q',
      'pytest tests/test_csv_export.py -q',
      'pytest tests/test_unmatched.py -q',
      'npm run typecheck',
    ]);
  });
});

/* SPDX-License-Identifier: MPL-2.0 */
import { parseCcusageContent, type CcusageParsedReport } from '../ccusage/index';
import type {
  AgentName,
  GitMetadataSource,
  RunEvent,
  RunStatus,
  SessionIdSource,
  StatusReason,
} from '../core/types';

function makeDemoEvent(params: {
  agent: AgentName;
  slot: number;
  fileName: string;
  sessionId: string;
  rawSessionId?: string | null;
  sessionIdSource?: SessionIdSource;
  fileHash?: string;
  cwd?: string;
  startMin: number;
  durationSec: number;
  cmd: string;
  status: RunStatus;
  statusReason: StatusReason;
  model: string;
  callLine: number;
  output?: string;
  gitBranch?: string | null;
  gitCommit?: string | null;
  gitDirty?: boolean | null;
  gitSource?: GitMetadataSource;
}): RunEvent {
  const startedAt = new Date(2026, 11, 15, 9, params.startMin, 10).getTime();
  const completedAt = startedAt + params.durationSec * 1000;
  const ok =
    params.status === 'ok' ? true : params.status === 'error' ? false : null;

  const ev: RunEvent = {
    agent: params.agent,
    sessionId: params.sessionId,
    callId: `demo-${params.slot}-${params.startMin}`,
    cwd: params.cwd ?? '/atlas',
    cmd: params.cmd,
    startedAt,
    completedAt,
    t: startedAt,
    status: params.status,
    statusReason: params.statusReason,
    ok,
    output: params.output ?? '',
    outputTruncated: false,
    model: params.model,
    fileSlot: params.slot,
    fileName: params.fileName,
    callRef: `Line ${params.callLine}`,
    resultRef: `Line ${params.callLine + 3}`,
    gitBranch: params.gitBranch ?? null,
    gitCommit: params.gitCommit ?? null,
    gitDirty: params.gitDirty ?? null,
    gitSource: params.gitSource ?? null,
  };
  if (params.rawSessionId !== undefined) {
    ev.rawSessionId = params.rawSessionId;
  }
  if (params.sessionIdSource !== undefined) {
    ev.sessionIdSource = params.sessionIdSource;
  }
  if (params.fileHash !== undefined) {
    ev.fileHash = params.fileHash;
  }
  return ev;
}

export function createAtlasDemoEvents(): RunEvent[] {
  const authTestCmd = 'pytest tests/test_auth.py -q';
  const authTestError =
    "ERROR tests/test_auth.py\nFileNotFoundError: [Errno 2] No such file or directory: 'fixtures/oauth_keys.json'\n1 failed in 0.42s";

  const tscErrorA =
    "src/auth/refresh.ts(42,11): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.";
  const tscErrorB =
    "src/billing/webhook.ts(18,5): error TS2322: Type 'number' is not assignable to type 'string'.";

  return [
    // 1. pytest tests/test_auth.py -q: 3 identical errors on feat/auth-refresh, 1 pass on main -> cross_branch_unconfirmed
    makeDemoEvent({
      agent: 'Codex',
      slot: 1,
      fileName: 'codex-atlas-01.jsonl',
      sessionId: 'demo-atlas-codex-1',
      startMin: 4,
      durationSec: 4,
      cmd: authTestCmd,
      status: 'error',
      statusReason: 'exit_nonzero',
      model: 'gpt-5-codex',
      callLine: 18,
      output: authTestError,
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'Codex',
      slot: 1,
      fileName: 'codex-atlas-01.jsonl',
      sessionId: 'demo-atlas-codex-1',
      startMin: 6,
      durationSec: 1,
      cmd: 'git status -sb',
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'gpt-5-codex',
      callLine: 34,
      output: '## feat/auth-refresh...origin/feat/auth-refresh\n M src/auth/refresh.ts',
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'Codex',
      slot: 1,
      fileName: 'codex-atlas-01.jsonl',
      sessionId: 'demo-atlas-codex-1',
      startMin: 8,
      durationSec: 3,
      cmd: 'tsc --noEmit',
      status: 'error',
      statusReason: 'exit_nonzero',
      model: 'gpt-5-codex',
      callLine: 48,
      output: tscErrorA,
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'Claude Code',
      slot: 2,
      fileName: 'claude-atlas-02.jsonl',
      sessionId: 'demo-atlas-claude-2',
      startMin: 14,
      durationSec: 3,
      cmd: authTestCmd,
      status: 'error',
      statusReason: 'tool_error',
      model: 'claude-sonnet-4-5',
      callLine: 26,
      output: authTestError,
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'record',
    }),
    makeDemoEvent({
      agent: 'Claude Code',
      slot: 2,
      fileName: 'claude-atlas-02.jsonl',
      sessionId: 'demo-atlas-claude-2',
      startMin: 16,
      durationSec: 3,
      cmd: 'tsc --noEmit',
      status: 'error',
      statusReason: 'tool_error',
      model: 'claude-sonnet-4-5',
      callLine: 42,
      output: tscErrorA,
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'record',
    }),
    makeDemoEvent({
      agent: 'OpenCode',
      slot: 3,
      fileName: 'opencode-atlas-03.json',
      sessionId: 'demo-atlas-opencode-3',
      startMin: 22,
      durationSec: 3,
      cmd: authTestCmd,
      status: 'error',
      statusReason: 'exit_nonzero',
      model: 'openai/gpt-5-codex',
      callLine: 28,
      output: authTestError,
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'OpenCode',
      slot: 3,
      fileName: 'opencode-atlas-03.json',
      sessionId: 'demo-atlas-opencode-3',
      startMin: 24,
      durationSec: 4,
      cmd: 'tsc --noEmit',
      status: 'error',
      statusReason: 'exit_nonzero',
      model: 'anthropic/claude-sonnet-4',
      callLine: 46,
      output: tscErrorB,
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'Antigravity',
      slot: 4,
      fileName: 'antigravity-atlas-04.jsonl',
      sessionId: 'demo-atlas-ag-4',
      startMin: 28,
      durationSec: 3,
      cmd: authTestCmd,
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'gemini-4-neon-high',
      callLine: 19,
      output: '4 passed in 0.31s',
      gitBranch: 'main',
      gitCommit: '9a8b7c6',
      gitDirty: false,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'Antigravity',
      slot: 4,
      fileName: 'antigravity-atlas-04.jsonl',
      sessionId: 'demo-atlas-ag-4',
      startMin: 30,
      durationSec: 6,
      cmd: 'npm run build',
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'gemini-4-neon-high',
      callLine: 41,
      output: 'dist/index.html 42.10 kB | built in 1.41s',
      gitBranch: 'main',
      gitCommit: '9a8b7c6',
      gitDirty: false,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'Codex',
      slot: 5,
      fileName: 'codex-atlas-05.jsonl',
      sessionId: 'demo-atlas-codex-5',
      startMin: 32,
      durationSec: 3,
      cmd: 'tsc --noEmit',
      status: 'error',
      statusReason: 'exit_nonzero',
      model: 'gpt-5-codex',
      callLine: 14,
      output: tscErrorB,
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'OpenCode',
      slot: 6,
      fileName: 'opencode-atlas-06.json',
      sessionId: 'demo-atlas-opencode-6',
      startMin: 33,
      durationSec: 4,
      cmd: 'vitest run tests/import.spec.ts',
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'openai/gpt-5-codex',
      callLine: 22,
      output: '12 passed in 0.94s',
      gitBranch: null,
      gitCommit: null,
      gitDirty: null,
      gitSource: null,
    }),
    makeDemoEvent({
      agent: 'Codex',
      slot: 5,
      fileName: 'codex-atlas-05.jsonl',
      sessionId: 'demo-atlas-codex-5',
      startMin: 36,
      durationSec: 4,
      cmd: 'pytest tests/test_payments.py -q',
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'gpt-5-codex',
      callLine: 30,
      output: '14 passed in 0.88s',
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
    makeDemoEvent({
      agent: 'Codex',
      slot: 5,
      fileName: 'codex-atlas-05.jsonl',
      sessionId: 'demo-atlas-codex-5',
      startMin: 38,
      durationSec: 1,
      cmd: 'git status -sb',
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'gpt-5-codex',
      callLine: 44,
      output: '## feat/auth-refresh...origin/feat/auth-refresh\n M src/auth/refresh.ts',
      gitBranch: 'feat/auth-refresh',
      gitCommit: 'f4e3d2c',
      gitDirty: true,
      gitSource: 'session_meta',
    }),
  ];
}

export interface PriorityTutorialDemo {
  id: 'priority_tutorial';
  isFictional: true;
  events: RunEvent[];
  ccusageFileName: string;
  ccusageJson: string;
  ccusageReport: CcusageParsedReport;
}

/**
 * Reproducible fictional tutorial scenario with two independent open tasks
 * (low-spend repeated CSV error vs high-spend cross-branch unconfirmed checkout auth check)
 * plus a closed verification check sharing the high-spend Codex session.
 */
export function createPriorityTutorialDemo(): PriorityTutorialDemo {
  const cwd = '/demo/atlas-sprint';
  const csvCmd = 'pytest tests/test_csv_export.py -q';
  const csvErr =
    "ERROR tests/test_csv_export.py\nValueError: delimiter mismatch in fictional fixture 'fixtures/sample.csv'\n1 failed in 0.28s";

  const checkoutCmd = 'pytest tests/test_checkout_auth.py -q';
  const checkoutErr =
    "ERROR tests/test_checkout_auth.py\nFileNotFoundError: [Errno 2] No such file or directory: 'fixtures/oauth_keys.json'\n1 failed in 0.54s";

  const claudeCsvId = 'demo-sprint-claude-csv-1';
  const codexCsvId = '00000011-2222-4000-8000-222222222211';
  const claudeCheckoutId = 'demo-sprint-claude-chk-2';
  const codexCheckoutId = '00000012-2222-4000-8000-222222222212';

  const events: RunEvent[] = [
    // Task A (default #1: repeated_error, priority 10, low spend: 5,500 tok / $0.0135)
    makeDemoEvent({
      agent: 'Claude Code',
      slot: 1,
      fileName: `${claudeCsvId}.jsonl`,
      sessionId: `Claude Code/${claudeCsvId}`,
      rawSessionId: claudeCsvId,
      sessionIdSource: 'explicit',
      fileHash: 'f1c00001',
      cwd,
      startMin: 10,
      durationSec: 2,
      cmd: csvCmd,
      status: 'error',
      statusReason: 'tool_error',
      model: 'claude-sonnet-4-20250514',
      callLine: 14,
      output: csvErr,
      gitBranch: 'feat/csv-export',
      gitCommit: 'a1b2c3d',
      gitDirty: true,
      gitSource: 'record',
    }),
    makeDemoEvent({
      agent: 'Claude Code',
      slot: 1,
      fileName: `${claudeCsvId}.jsonl`,
      sessionId: `Claude Code/${claudeCsvId}`,
      rawSessionId: claudeCsvId,
      sessionIdSource: 'explicit',
      fileHash: 'f1c00001',
      cwd,
      startMin: 14,
      durationSec: 2,
      cmd: csvCmd,
      status: 'error',
      statusReason: 'tool_error',
      model: 'claude-sonnet-4-20250514',
      callLine: 28,
      output: csvErr,
      gitBranch: 'feat/csv-export',
      gitCommit: 'a1b2c3d',
      gitDirty: true,
      gitSource: 'record',
    }),
    makeDemoEvent({
      agent: 'Codex',
      slot: 2,
      fileName: `rollout-2026-12-15T09-18-00-${codexCsvId}.jsonl`,
      sessionId: `Codex/${codexCsvId}`,
      rawSessionId: codexCsvId,
      sessionIdSource: 'explicit',
      fileHash: 'f1c00002',
      cwd,
      startMin: 18,
      durationSec: 2,
      cmd: csvCmd,
      status: 'error',
      statusReason: 'exit_nonzero',
      model: 'gpt-5',
      callLine: 19,
      output: csvErr,
      gitBranch: 'feat/csv-export',
      gitCommit: 'a1b2c3d',
      gitDirty: true,
      gitSource: 'session_meta',
    }),

    // Task B (default #2: cross_branch_unconfirmed, priority 25, high spend: 69,800 tok / $0.1614)
    makeDemoEvent({
      agent: 'Claude Code',
      slot: 3,
      fileName: `${claudeCheckoutId}.jsonl`,
      sessionId: `Claude Code/${claudeCheckoutId}`,
      rawSessionId: claudeCheckoutId,
      sessionIdSource: 'explicit',
      fileHash: 'f1c00003',
      cwd,
      startMin: 22,
      durationSec: 4,
      cmd: checkoutCmd,
      status: 'error',
      statusReason: 'tool_error',
      model: 'claude-sonnet-4-20250514',
      callLine: 18,
      output: checkoutErr,
      gitBranch: 'feat/checkout-v2',
      gitCommit: 'd4e5f6a',
      gitDirty: true,
      gitSource: 'record',
    }),
    makeDemoEvent({
      agent: 'Claude Code',
      slot: 3,
      fileName: `${claudeCheckoutId}.jsonl`,
      sessionId: `Claude Code/${claudeCheckoutId}`,
      rawSessionId: claudeCheckoutId,
      sessionIdSource: 'explicit',
      fileHash: 'f1c00003',
      cwd,
      startMin: 26,
      durationSec: 4,
      cmd: checkoutCmd,
      status: 'error',
      statusReason: 'tool_error',
      model: 'claude-sonnet-4-20250514',
      callLine: 44,
      output: checkoutErr,
      gitBranch: 'feat/checkout-v2',
      gitCommit: 'd4e5f6a',
      gitDirty: true,
      gitSource: 'record',
    }),
    makeDemoEvent({
      agent: 'Codex',
      slot: 4,
      fileName: `rollout-2026-12-15T09-42-00-${codexCheckoutId}.jsonl`,
      sessionId: `Codex/${codexCheckoutId}`,
      rawSessionId: codexCheckoutId,
      sessionIdSource: 'explicit',
      fileHash: 'f1c00004',
      cwd,
      startMin: 42,
      durationSec: 5,
      cmd: checkoutCmd,
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'gpt-5',
      callLine: 22,
      output: '6 passed in 0.41s',
      gitBranch: 'main',
      gitCommit: 'b7c8d9e',
      gitDirty: false,
      gitSource: 'session_meta',
    }),

    // Closed check sharing Codex session #4 (must stay below both open tasks; tokens not double-counted)
    makeDemoEvent({
      agent: 'Codex',
      slot: 4,
      fileName: `rollout-2026-12-15T09-42-00-${codexCheckoutId}.jsonl`,
      sessionId: `Codex/${codexCheckoutId}`,
      rawSessionId: codexCheckoutId,
      sessionIdSource: 'explicit',
      fileHash: 'f1c00004',
      cwd,
      startMin: 44,
      durationSec: 3,
      cmd: 'npm run typecheck',
      status: 'ok',
      statusReason: 'exit_zero',
      model: 'gpt-5',
      callLine: 39,
      output: 'tsc --noEmit exited with code 0',
      gitBranch: 'main',
      gitCommit: 'b7c8d9e',
      gitDirty: false,
      gitSource: 'session_meta',
    }),
  ];

  const ccusagePayload = {
    session: [
      {
        agent: 'claude',
        period: claudeCsvId,
        inputTokens: 1500,
        outputTokens: 300,
        cacheCreationTokens: 0,
        cacheReadTokens: 600,
        totalTokens: 2400,
        totalCost: 0.0084,
        modelsUsed: ['claude-sonnet-4-20250514'],
        metadata: { lastActivity: '2026-12-15T09:14:12.000Z' },
        modelBreakdowns: [
          {
            modelName: 'claude-sonnet-4-20250514',
            inputTokens: 1500,
            outputTokens: 300,
            cacheCreationTokens: 0,
            cacheReadTokens: 600,
            cost: 0.0084,
          },
        ],
      },
      {
        agent: 'codex',
        period: `2026/12/15/rollout-2026-12-15T09-18-00-${codexCsvId}`,
        inputTokens: 2400,
        outputTokens: 300,
        cacheCreationTokens: 0,
        cacheReadTokens: 400,
        totalTokens: 3100,
        totalCost: 0.0051,
        modelsUsed: ['gpt-5'],
        metadata: { lastActivity: '2026-12-15T09:18:12Z', reasoningOutputTokens: 90 },
        modelBreakdowns: [
          {
            modelName: 'gpt-5',
            inputTokens: 2400,
            outputTokens: 300,
            cacheCreationTokens: 0,
            cacheReadTokens: 400,
            cost: 0.0051,
          },
        ],
      },
      {
        agent: 'claude',
        period: claudeCheckoutId,
        inputTokens: 16200,
        outputTokens: 2800,
        cacheCreationTokens: 0,
        cacheReadTokens: 9600,
        totalTokens: 28600,
        totalCost: 0.0942,
        modelsUsed: ['claude-sonnet-4-20250514'],
        metadata: { lastActivity: '2026-12-15T09:26:14.000Z' },
        modelBreakdowns: [
          {
            modelName: 'claude-sonnet-4-20250514',
            inputTokens: 16200,
            outputTokens: 2800,
            cacheCreationTokens: 0,
            cacheReadTokens: 9600,
            cost: 0.0942,
          },
        ],
      },
      {
        agent: 'codex',
        period: `2026/12/15/rollout-2026-12-15T09-42-00-${codexCheckoutId}`,
        inputTokens: 33200,
        outputTokens: 2600,
        cacheCreationTokens: 0,
        cacheReadTokens: 5400,
        totalTokens: 41200,
        totalCost: 0.0672,
        modelsUsed: ['gpt-5'],
        metadata: { lastActivity: '2026-12-15T09:44:13Z', reasoningOutputTokens: 840 },
        modelBreakdowns: [
          {
            modelName: 'gpt-5',
            inputTokens: 33200,
            outputTokens: 2600,
            cacheCreationTokens: 0,
            cacheReadTokens: 5400,
            cost: 0.0672,
          },
        ],
      },
      {
        agent: 'opencode',
        period: 'demo-sprint-opencode-side',
        inputTokens: 3100,
        outputTokens: 600,
        cacheCreationTokens: 0,
        cacheReadTokens: 500,
        totalTokens: 4200,
        totalCost: 0.0095,
        modelsUsed: ['gpt-5'],
        metadata: { lastActivity: '2026-12-15T09:50:00.000Z' },
        modelBreakdowns: [
          {
            modelName: 'gpt-5',
            inputTokens: 3100,
            outputTokens: 600,
            cacheCreationTokens: 0,
            cacheReadTokens: 500,
            cost: 0.0095,
            storedCost: 0.0095,
          },
        ],
      },
    ],
    totals: {
      inputTokens: 56400,
      outputTokens: 6600,
      cacheCreationTokens: 0,
      cacheReadTokens: 16500,
      totalTokens: 79500,
      totalCost: 0.1844,
    },
  };

  const ccusageFileName = 'demo-sprint-ccusage-fictional.json';
  const ccusageJson = JSON.stringify(ccusagePayload, null, 2);
  const ccusageReport = parseCcusageContent(
    ccusageJson,
    ccusageFileName,
    ccusageJson.length,
    { isFictionalDemo: true }
  );

  return {
    id: 'priority_tutorial',
    isFictional: true,
    events,
    ccusageFileName,
    ccusageJson,
    ccusageReport,
  };
}

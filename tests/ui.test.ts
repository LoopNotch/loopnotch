/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import type {
  CommandGroup,
  FileDiagnostic,
  RunEvent,
  VerifiedCheckRef,
} from '../src/core/types';
import { en, ru } from '../src/i18n/index';
import { localizeDiagnosticReasons } from '../src/ui/components/DiagnosticsBar';
import {
  buildNextStepSummary,
  buildWhyInReport,
  classificationToBadge,
  formatLogRef,
  getFilterCounts,
  getVerifiedCheckDisplayState,
  matchesCaseFilter,
} from '../src/ui/utils';

function makeRun(overrides: Partial<RunEvent> = {}): RunEvent {
  return {
    agent: 'Codex',
    sessionId: 's1',
    callId: 'c1',
    cwd: '/repo',
    cmd: 'npm test',
    startedAt: 1000,
    completedAt: 1000,
    t: 1000,
    status: 'ok',
    statusReason: 'exit_zero',
    ok: true,
    output: '',
    outputTruncated: false,
    model: 'gpt-5',
    fileSlot: 1,
    fileName: 'a.jsonl',
    callRef: 'Line 1',
    resultRef: 'Line 2',
    ...overrides,
  };
}

function makeGroup(overrides: Partial<CommandGroup> = {}): CommandGroup {
  const run1 = makeRun({ callId: 'c1', status: 'error', statusReason: 'exit_nonzero', ok: false });
  const run2 = makeRun({ callId: 'c2', status: 'ok', statusReason: 'exit_zero', ok: true });
  return {
    key: 'g1',
    number: 1,
    projectId: 1,
    scope: '/repo',
    scopeKind: 'cwd',
    cmd: 'npm test',
    runs: [run1, run2],
    last: run2,
    classification: 'ambiguous_order',
    priority: 10,
    match: false,
    matchedErrorCount: 0,
    distinctErrorCount: 1,
    errorClusters: [],
    clusterCount: 0,
    largestClusterCount: 0,
    failCount: 1,
    passCount: 1,
    unknownCount: 0,
    canceledCount: 0,
    cross: false,
    withinSession: true,
    sessionCount: 1,
    agents: ['Codex'],
    modelsUsed: ['gpt-5'],
    modelSwitched: false,
    branches: ['main'],
    commits: ['abc123'],
    hasMixedBranches: false,
    successBetweenFailures: false,
    regressedAfterSuccess: false,
    recoveredAfterFailure: false,
    successOnDifferentBranch: false,
    passedOnDifferentBranch: false,
    recoveryBranchComparison: null,
    recoveryBranchMissingSide: null,
    regressionBranchComparison: null,
    regressionBranchMissingSide: null,
    isVerificationCheck: true,
    freshness: 'matches_known_version',
    hasParallelRuns: false,
    hasAmbiguousOrder: true,
    hasTruncatedError: false,
    hasEmptyError: false,
    hasTooLargeError: false,
    lastSuccessRun: run2,
    projectLastVerifiedCheck: null,
    ...overrides,
  };
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectStrings(v, out);
  }
  return out;
}

describe('formatLogRef', () => {
  it('converts RU refs to EN', () => {
    expect(formatLogRef('Строка 42', 'en')).toBe('Line 42');
    expect(formatLogRef('Сообщение 3 · часть 2', 'en')).toBe('Message 3 · part 2');
    expect(formatLogRef('Сообщение 7', 'en')).toBe('Message 7');
    expect(formatLogRef('Строка 1 → Строка 2', 'en')).toBe('Line 1 → Line 2');
  });

  it('converts EN refs to RU', () => {
    expect(formatLogRef('Line 42', 'ru')).toBe('Строка 42');
    expect(formatLogRef('Message 3 · part 2', 'ru')).toBe('Сообщение 3 · часть 2');
    expect(formatLogRef('Message 7', 'ru')).toBe('Сообщение 7');
    expect(formatLogRef('Line 1 → Line 2', 'ru')).toBe('Строка 1 → Строка 2');
  });

  it('leaves already-localized and unknown strings untouched', () => {
    expect(formatLogRef('Line 10', 'en')).toBe('Line 10');
    expect(formatLogRef('Строка 10', 'ru')).toBe('Строка 10');
    expect(formatLogRef('custom-ref-xyz', 'en')).toBe('custom-ref-xyz');
    expect(formatLogRef('custom-ref-xyz', 'ru')).toBe('custom-ref-xyz');
    expect(formatLogRef('', 'en')).toBe('');
  });
});

describe('ambiguous_order filtering and display helpers', () => {
  it('counts ambiguous_order under unresolved and NOT passedLatest even when last.ok is true', () => {
    const ambByClass = makeGroup({
      key: 'amb1',
      classification: 'ambiguous_order',
      hasAmbiguousOrder: false,
    });
    const ambByFlag = makeGroup({
      key: 'amb2',
      classification: 'recovered_after_error',
      hasAmbiguousOrder: true,
    });
    const normalPass = makeGroup({
      key: 'ok1',
      classification: 'recovered_after_error',
      hasAmbiguousOrder: false,
    });

    expect(matchesCaseFilter(ambByClass, 'unresolved')).toBe(true);
    expect(matchesCaseFilter(ambByClass, 'passedLatest')).toBe(false);
    expect(matchesCaseFilter(ambByFlag, 'unresolved')).toBe(true);
    expect(matchesCaseFilter(ambByFlag, 'passedLatest')).toBe(false);
    expect(matchesCaseFilter(normalPass, 'passedLatest')).toBe(true);

    const counts = getFilterCounts([ambByClass, ambByFlag, normalPass]);
    expect(counts.allRepeats).toBe(3);
    expect(counts.unresolved).toBe(2);
    expect(counts.passedLatest).toBe(1);
    expect(counts.allCommands).toBe(3);
  });

  it('maps ambiguous_order classification to ambiguous_order badge', () => {
    expect(classificationToBadge('ambiguous_order')).toBe('ambiguous_order');
  });

  it('returns warning/unconfirmed for ambiguousOrder verified checks', () => {
    const check: VerifiedCheckRef = {
      groupKey: 'g1',
      groupNumber: 1,
      projectId: 1,
      agent: 'Codex',
      cmd: 'npm test',
      startedAt: 1000,
      completedAt: 1000,
      fileSlot: 1,
      callRef: 'Line 1',
      resultRef: 'Line 2',
      gitBranch: 'main',
      gitCommit: 'abc123',
      freshness: 'matches_known_version',
      ambiguousOrder: true,
    };
    expect(getVerifiedCheckDisplayState(check)).toEqual({
      kind: 'unconfirmed',
      tone: 'warning',
    });
  });

  it('describes ambiguous_order and different_commit without ancestry claims', () => {
    const amb = makeGroup();
    expect(buildWhyInReport(amb, 'en')).toMatch(/equal timestamps/i);
    expect(buildWhyInReport(amb, 'ru')).toMatch(/одинаковых временных меток/i);
    expect(buildNextStepSummary(amb, 'en')).toMatch(/neither recovery nor regression/i);
    expect(buildNextStepSummary(amb, 'ru')).toMatch(/ни исправление, ни регрессия/i);

    const diffCommit = makeGroup({
      classification: 'routine_success',
      hasAmbiguousOrder: false,
      freshness: 'different_commit',
    });
    const nextEn = buildNextStepSummary(diffCommit, 'en');
    expect(nextEn).not.toMatch(/older/i);
    expect(nextEn).not.toMatch(/newer/i);
    expect(nextEn).toMatch(/different branch or commit/i);
  });
});

describe('i18n commit ancestry wording', () => {
  it('contains no older/newer commit wording in EN or RU dictionaries', () => {
    const enStrings = collectStrings(en);
    const ruStrings = collectStrings(ru);

    for (const s of enStrings) {
      expect(s).not.toMatch(/\bolder commit\b/i);
      expect(s).not.toMatch(/\bnewer commit\b/i);
    }
    for (const s of ruStrings) {
      expect(s).not.toMatch(/более старому/i);
      expect(s).not.toMatch(/более новый/i);
      expect(s).not.toMatch(/более старого/i);
      expect(s).not.toMatch(/более нового/i);
    }
  });
});

describe('localizeDiagnosticReasons', () => {
  it('separates dispatch errors from queued requests and switches EN/RU dynamically', () => {
    const diag: FileDiagnostic = {
      slot: 1,
      fileName: 'mixedreceipt.jsonl',
      sizeBytes: 512,
      status: 'no_commands',
      formats: ['Claude Code'],
      formatLabel: 'Claude Code',
      experimental: false,
      eventCount: 0,
      badLines: 0,
      skippedCalls: 0,
      truncatedOutputs: 0,
      unconfirmedExternalCalls: 2,
      externalDispatchErrors: 1,
      duplicateFile: false,
      reasons: ['stale'],
    };

    const enReasons = localizeDiagnosticReasons(diag, 'en').join(' ');
    expect(enReasons).toContain('1 external dispatch error(s)');
    expect(enReasons).toMatch(/not dispatched/i);
    expect(enReasons).toContain('1 queued/unconfirmed external request(s)');

    const ruReasons = localizeDiagnosticReasons(diag, 'ru').join(' ');
    expect(ruReasons).toContain('ошибок отправки внешних запросов: 1');
    expect(ruReasons).toMatch(/не отправлены/i);
    expect(ruReasons).toContain('без подтверждённого результата: 1');
  });

  it('localizes unrecognized format cleanly in both languages', () => {
    const diag: FileDiagnostic = {
      slot: 1,
      fileName: 'unknown.log',
      sizeBytes: 120,
      status: 'unreadable',
      formats: [],
      formatLabel: 'Формат не распознан',
      experimental: false,
      eventCount: 0,
      badLines: 0,
      skippedCalls: 0,
      truncatedOutputs: 0,
      unconfirmedExternalCalls: 0,
      duplicateFile: false,
      reasons: ['Формат журнала не распознан'],
    };
    expect(localizeDiagnosticReasons(diag, 'en')[0]).toMatch(/not recognized/i);
    expect(localizeDiagnosticReasons(diag, 'ru')[0]).toMatch(/не распознан/i);
  });
});

describe('i18n tool_ok and verifiedCheckUnconfirmedNote wording', () => {
  it('defines tool_ok without numeric 0 and omits exit-0 claims from verifiedCheckUnconfirmedNote', () => {
    expect(en.statusReasons.tool_ok).toBeTruthy();
    expect(ru.statusReasons.tool_ok).toBeTruthy();
    expect(en.statusReasons.tool_ok).not.toContain('0');
    expect(ru.statusReasons.tool_ok).not.toContain('0');

    expect(en.caseDetail.verifiedCheckUnconfirmedNote).not.toMatch(/exited\s*0|exit\s*(?:code\s*)?0/i);
    expect(ru.caseDetail.verifiedCheckUnconfirmedNote).not.toMatch(/с кодом 0|код(?:ом)?(?:\s+завершения)?\s*0/i);
  });
});

describe('buildWhyInReport intermediate unknown passing branch', () => {
  it('attributes missing branch to a subsequent passing run instead of the latest run when passCount > 1 or latest branch is known', () => {
    const midUnknownGroup = makeGroup({
      classification: 'recovered_after_error',
      hasAmbiguousOrder: false,
      passCount: 2,
      freshness: 'same_branch_commit_unknown',
      recoveryBranchComparison: 'unknown',
      recoveryBranchMissingSide: 'pass',
      last: makeRun({
        callId: 'c3',
        status: 'ok',
        statusReason: 'tool_ok',
        ok: true,
        gitBranch: 'feat/b',
      }),
    });

    const enWhy = buildWhyInReport(midUnknownGroup, 'en');
    const ruWhy = buildWhyInReport(midUnknownGroup, 'ru');

    expect(enWhy).toContain('A subsequent passing run has no recorded Git branch');
    expect(enWhy).not.toMatch(/latest run passed,\s*but its Git branch is unknown/i);
    expect(ruWhy).toContain('У одного из последующих успешных запусков ветка Git не записана');
    expect(ruWhy).not.toMatch(/Последний запуск прошёл успешно,\s*но ветка неизвестна/i);
  });
});

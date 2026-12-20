/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { parseLogContent } from '../src/adapters';
import { isOpenVerificationGroup, matchCcusageToReport } from '../src/ccusage/index';
import { analyze } from '../src/core/analyze';
import { evaluateReviewFindings } from '../src/core/findings';
import type { AgentName, RunEvent, RunStatus } from '../src/core/types';
import { createAtlasDemoEvents, createPriorityTutorialDemo } from '../src/demo/sampleData';
import { detectInitialLocale, getDictionary } from '../src/i18n/index';
import { APP_VERSION } from '../src/version';
import {
  buildProInterestText,
  PRO_FEEDBACK_EMAIL,
  type ProWillingnessKey,
  type ProWorkflowKey,
} from '../src/ui/utils';
import {
  buildCaseFactBundle,
  buildCaseHandoff,
  buildReportFactBundle,
  buildReportHandoff,
  copyTextExplicitly,
  createDraftStore,
  getDefaultSelection,
  sanitizeAgentName,
  toSafeCaseFact,
  toSafeCheckRow,
} from '../src/handoff/index';

function makeEvent(overrides: Partial<RunEvent> = {}): RunEvent {
  const startedAt = overrides.startedAt ?? 1_700_000_000_000;
  const status: RunStatus = overrides.status ?? 'ok';
  return {
    agent: 'Codex',
    sessionId: 'sess-secret-id',
    callId: `call-secret-${startedAt}`,
    cwd: '/Users/dev/secret-project-path',
    cmd: 'pytest -q tests/secret_file.py --token=supersecret',
    startedAt,
    completedAt: startedAt + 1000,
    t: startedAt,
    status,
    statusReason: status === 'ok' ? 'exit_zero' : 'exit_nonzero',
    ok: status === 'ok' ? true : status === 'error' ? false : null,
    output: status === 'error' ? 'RAW_LOG_TRACEBACK_SECRET_VALUE' : '4 passed',
    outputTruncated: false,
    model: 'secret-internal-model-v9',
    fileSlot: 1,
    fileName: 'secret-rollout-log.jsonl',
    callRef: 'Строка 42',
    resultRef: 'Строка 43',
    ...overrides,
  };
}

describe('handoff safety, selection, templates, draftStore, and clipboard', () => {
  it('sanitizes agent names against ALLOWED_AGENTS', () => {
    expect(sanitizeAgentName('Codex')).toBe('Codex');
    expect(sanitizeAgentName('Claude Code')).toBe('Claude Code');
    expect(sanitizeAgentName('OpenCode')).toBe('OpenCode');
    expect(sanitizeAgentName('Antigravity')).toBe('Antigravity');
    expect(sanitizeAgentName('CustomAgent')).toBe('другой инструмент');
  });

  it('toSafeCaseFact never leaks raw cmd, cwd, fileName, sessionId, callId, model, or log output', () => {
    const report = analyze([
      makeEvent({ sessionId: 'CANARY_SID_1', callId: 'CANARY_CID_1', status: 'error', startedAt: 1000 }),
      makeEvent({ sessionId: 'CANARY_SID_2', callId: 'CANARY_CID_2', status: 'error', startedAt: 2000 }),
    ]);
    const group = report.groups[0]!;
    const factDefault = toSafeCaseFact(group);
    expect(factDefault.safeLabel).toBe('команда 1');

    const factCustom = toSafeCaseFact(group, 'проверка цен');
    expect(factCustom.safeLabel).toBe('проверка цен (команда 1)');

    const { groupKey: _opaqueKey, ...factWithoutKey } = factDefault;
    const serialized = JSON.stringify(factWithoutKey);
    for (const forbidden of [
      'pytest',
      'secret_file.py',
      'supersecret',
      '/Users/dev/secret-project-path',
      'secret-rollout-log.jsonl',
      'CANARY_SID_1',
      'CANARY_CID_1',
      'secret-internal-model-v9',
      'RAW_LOG_TRACEBACK_SECRET_VALUE',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('getDefaultSelection selects project with highest-priority unresolved error and excludes non-error cases', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      // Project 1: only recovered + routine success + unknown + canceled
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-rec', sessionId: 's1', status: 'error', startedAt: t }),
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-rec', sessionId: 's2', status: 'ok', startedAt: t + 100 }),
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-ok', sessionId: 's1', status: 'ok', startedAt: t + 200 }),
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-ok', sessionId: 's2', status: 'ok', startedAt: t + 300 }),
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-unk', sessionId: 's1', status: 'ok', startedAt: t + 400 }),
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-unk', sessionId: 's2', status: 'unknown', startedAt: t + 500 }),
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-can', sessionId: 's1', status: 'ok', startedAt: t + 600 }),
      makeEvent({ cwd: '/proj-1', cmd: 'cmd-can', sessionId: 's2', status: 'canceled', startedAt: t + 700 }),
      // Project 2: unresolved repeated error + routine success
      makeEvent({ cwd: '/proj-2', cmd: 'cmd-fail', sessionId: 's3', status: 'error', output: 'boom', startedAt: t + 800 }),
      makeEvent({ cwd: '/proj-2', cmd: 'cmd-fail', sessionId: 's4', status: 'error', output: 'boom', startedAt: t + 900 }),
      makeEvent({ cwd: '/proj-2', cmd: 'cmd-pass', sessionId: 's3', status: 'ok', startedAt: t + 1000 }),
      makeEvent({ cwd: '/proj-2', cmd: 'cmd-pass', sessionId: 's4', status: 'ok', startedAt: t + 1100 }),
    ]);

    const sel = getDefaultSelection(report);
    expect(sel.allowMixProjects).toBe(false);
    expect(sel.selectedProjectId).toBe(2);
    expect(sel.selectedGroupKeys).toEqual([JSON.stringify(['/proj-2', 'cmd-fail'])]);

    // If preferredProjectId=1 is requested (no unresolved error), selectedGroupKeys must be empty
    const selProj1 = getDefaultSelection(report, 1);
    expect(selProj1.selectedProjectId).toBe(1);
    expect(selProj1.selectedGroupKeys).toEqual([]);
  });

  it('enforces project isolation in buildReportFactBundle when allowMixProjects is false', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({ cwd: '/p1', cmd: 'c1', sessionId: 's1', status: 'error', startedAt: t }),
      makeEvent({ cwd: '/p2', cmd: 'c2', sessionId: 's2', status: 'error', startedAt: t + 100 }),
    ]);

    const bundleIsolated = buildReportFactBundle(report, {
      selectedProjectId: 1,
      allowMixProjects: false,
      selectedGroupKeys: report.groups.map((g) => g.key),
    });
    expect(bundleIsolated.cases).toHaveLength(1);
    expect(bundleIsolated.cases[0]!.projectId).toBe(1);
    expect(bundleIsolated.multipleProjectsMixed).toBe(false);

    const bundleMixed = buildReportFactBundle(report, {
      selectedProjectId: 'all',
      allowMixProjects: true,
      selectedGroupKeys: report.groups.map((g) => g.key),
    });
    expect(bundleMixed.cases).toHaveLength(2);
    expect(bundleMixed.multipleProjectsMixed).toBe(true);
  });

  it('generates brief, checklist, and continuation_prompt without leaking raw fields or forbidding reruns', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({ agent: 'Codex', sessionId: 's1', status: 'error', output: 'RAW_ERR', startedAt: t }),
      makeEvent({ agent: 'Claude Code', sessionId: 's2', status: 'error', output: 'RAW_ERR', startedAt: t + 100 }),
      makeEvent({ agent: 'OpenCode', sessionId: 's3', status: 'error', output: 'RAW_ERR', startedAt: t + 200 }),
      makeEvent({ agent: 'Antigravity' as AgentName, sessionId: 's4', status: 'ok', startedAt: t + 300 }),
    ]);
    const group = report.groups[0]!;

    for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
      const { text } = buildCaseHandoff(group, preset, {
        taskGoal: 'Проверить расчёт цен',
      });

      expect(text).toContain('команда 1');
      expect(text).toContain('Antigravity');
      expect(text).not.toContain('pytest');
      expect(text).not.toContain('secret_file.py');
      expect(text).not.toContain('/Users/dev/secret-project-path');
      expect(text).not.toContain('RAW_ERR');
      expect(text).not.toContain('secret-internal-model-v9');
      expect(text).not.toContain('запрещено');
      expect(text).not.toContain('нельзя запускать');
    }

    const { text: briefText } = buildCaseHandoff(group, 'brief', {
      customLabel: 'проверка цен',
    });
    expect(briefText).toContain('проверка цен (команда 1)');
    expect(briefText).toContain('4 раза в 4 сессиях');
    expect(briefText).toContain('3 неудачных запуска с одинаковым выводом ошибки');
    expect(briefText).toContain('Последний запуск в Antigravity прошёл успешно');
  });

  it('continuation_prompt emits ONLY non-empty sections in exact order', () => {
    const t = 1_700_000_000_000;
    // Case with no taskGoal, no matched errors, no verifiedChecks/passed runs, no unknown/truncated
    const reportSimple = analyze([
      makeEvent({ cwd: '/p', cmd: 'run-x', sessionId: 's1', status: 'error', output: 'errA', startedAt: t }),
      makeEvent({ cwd: '/p', cmd: 'run-x', sessionId: 's2', status: 'error', output: 'errB', startedAt: t + 100 }),
    ]);

    const simpleOut = buildReportHandoff(
      reportSimple,
      getDefaultSelection(reportSimple),
      'continuation_prompt'
    ).text;

    expect(simpleOut).not.toContain('## Цель задачи (пояснение пользователя)');
    expect(simpleOut).toContain('## Подтверждённые результаты предыдущих запусков');
    expect(simpleOut).not.toContain('## Обнаруженные повторяющиеся ошибки');
    expect(simpleOut).not.toContain('## Последние успешные проверки');
    expect(simpleOut).toContain('## Актуальные проблемы');
    expect(simpleOut).not.toContain('## Результаты, которые не удалось подтвердить');
    expect(simpleOut).toContain('## Рекомендуемые следующие действия');
    expect(simpleOut).toContain('## Ограничения достоверности');

    // Case with ALL 8 sections present
    const reportFull = analyze([
      makeEvent({ cwd: '/p', cmd: 'npm test', sessionId: 's1', status: 'ok', startedAt: t }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's1', status: 'error', output: 'same', startedAt: t + 100 }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's2', status: 'error', output: 'same', startedAt: t + 200 }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's3', status: 'error', output: '', startedAt: t + 300 }),
    ]);

    const fullOut = buildReportHandoff(
      reportFull,
      getDefaultSelection(reportFull),
      'continuation_prompt',
      { taskGoal: 'Стабилизировать тесты' }
    ).text;

    const expectedHeaders = [
      '## Цель задачи (пояснение пользователя)',
      '## Подтверждённые результаты предыдущих запусков',
      '## Обнаруженные повторяющиеся ошибки',
      '## Последние успешные проверки',
      '## Актуальные проблемы',
      '## Результаты, которые не удалось подтвердить',
      '## Рекомендуемые следующие действия',
      '## Ограничения достоверности',
    ];

    let lastIdx = -1;
    for (const h of expectedHeaders) {
      const idx = fullOut.indexOf(h);
      expect(idx, `missing header: ${h}`).toBeGreaterThan(lastIdx);
      lastIdx = idx;
    }
  });

  it('buildCaseFactBundle flags incomplete and truncated error data', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({ sessionId: 's1', status: 'error', output: 'trunc', outputTruncated: true, startedAt: t }),
      makeEvent({ sessionId: 's2', status: 'canceled', output: '', startedAt: t + 100 }),
    ]);
    const bundle = buildCaseFactBundle(report.groups[0]!);
    expect(bundle.hasTruncatedData).toBe(true);
    expect(bundle.hasIncompleteData).toBe(true);
  });

  it('draftStore protects manual edits and handles regeneration lifecycle', () => {
    const store = createDraftStore();
    store.setTaskGoal('Исправить тест');
    expect(store.getTaskGoal()).toBe('Исправить тест');

    store.setCustomLabel('k1', 'тесты цен');
    expect(store.getCustomLabel('k1')).toBe('тесты цен');
    expect(store.getCustomLabelsRecord()).toEqual({ k1: 'тесты цен' });

    const initial = store.syncGenerated('case:k1', 'brief', 'Generated v1');
    expect(initial.pendingRegeneration).toBe(false);
    expect(initial.entry.text).toBe('Generated v1');
    expect(initial.entry.isDirty).toBe(false);

    // Non-dirty draft updates silently
    const cleanUpdate = store.syncGenerated('case:k1', 'brief', 'Generated v2');
    expect(cleanUpdate.pendingRegeneration).toBe(false);
    expect(cleanUpdate.entry.text).toBe('Generated v2');

    // Manual edit marks dirty
    const edited = store.updateManualText('case:k1', 'brief', 'My manual text');
    expect(edited.isDirty).toBe(true);

    // Changed generation on dirty draft must NOT overwrite manual edits
    const blocked = store.syncGenerated('case:k1', 'checklist', 'Generated checklist v3');
    expect(blocked.pendingRegeneration).toBe(true);
    expect(blocked.pendingText).toBe('Generated checklist v3');
    expect(blocked.entry.text).toBe('My manual text');
    expect(store.hasPendingRegeneration('case:k1')).toBe(true);

    // Keep manual edits clears pending without discarding user text
    store.keepManualEdits('case:k1');
    expect(store.hasPendingRegeneration('case:k1')).toBe(false);
    expect(store.getDraft('case:k1')?.text).toBe('My manual text');

    // Another regeneration change triggers pending again, then applyRegeneration updates it
    const pending2 = store.syncGenerated('case:k1', 'continuation_prompt', 'Generated prompt v4');
    expect(pending2.pendingRegeneration).toBe(true);
    const applied = store.applyRegeneration('case:k1');
    expect(applied?.text).toBe('Generated prompt v4');
    expect(applied?.isDirty).toBe(false);

    // resetToGenerated restores baseText
    store.updateManualText('case:k1', 'continuation_prompt', 'Temp edit');
    const reset = store.resetToGenerated('case:k1');
    expect(reset?.text).toBe('Generated prompt v4');
    expect(reset?.isDirty).toBe(false);

    store.clearAll();
    expect(store.getTaskGoal()).toBe('');
    expect(store.getCustomLabelsRecord()).toEqual({});
    expect(store.getDraft('case:k1')).toBeNull();
  });

  it('copyTextExplicitly supports clipboard API, execCommand fallback, and manual_select fallback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const r1 = await copyTextExplicitly('hello');
    expect(r1.ok).toBe(true);
    expect(r1.method).toBe('clipboard_api');
    expect(writeText).toHaveBeenCalledWith('hello');

    // Fallback to execCommand when clipboard API rejects
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const execCommand = vi.fn().mockReturnValue(true);
    vi.stubGlobal('document', { execCommand });

    const textareaMock = {
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    } as unknown as HTMLTextAreaElement;

    const r2 = await copyTextExplicitly('hello', textareaMock);
    expect(r2.ok).toBe(true);
    expect(r2.method).toBe('exec_command');
    expect(textareaMock.select).toHaveBeenCalled();

    // Final manual_select fallback when execCommand fails
    vi.stubGlobal('document', { execCommand: vi.fn().mockReturnValue(false) });
    const r3 = await copyTextExplicitly('hello', textareaMock);
    expect(r3.ok).toBe(false);
    expect(r3.method).toBe('manual_select');
    expect(textareaMock.setSelectionRange).toHaveBeenCalledWith(0, 5);

    const rEn = await copyTextExplicitly('hello', textareaMock, 'en');
    expect(rEn.ok).toBe(false);
    expect(rEn.message).toContain('Clipboard'.toLowerCase());

    vi.unstubAllGlobals();
  });

  it('supports RU and EN dictionaries and initial locale detection', () => {
    vi.stubGlobal('navigator', { language: 'ru-RU' });
    expect(detectInitialLocale()).toBe('ru');

    vi.stubGlobal('navigator', { language: 'en-US' });
    expect(detectInitialLocale()).toBe('en');

    vi.unstubAllGlobals();

    const ruDict = getDictionary('ru');
    const enDict = getDictionary('en');
    expect(ruDict.classifications.cross_branch_unconfirmed).toBeTruthy();
    expect(enDict.classifications.cross_branch_unconfirmed).toBeTruthy();
    expect(Object.keys(ruDict.freshness.labels)).toHaveLength(6);
    expect(Object.keys(enDict.freshness.labels)).toHaveLength(6);
  });

  it('never leaks gitBranch or gitCommit in SafeCaseFact, SafeCheckRow, or default generated handoff text', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's1',
        status: 'error',
        output: 'Auth failure secret trace',
        gitBranch: 'feat/secret-branch-name',
        gitCommit: 'deadbeef1234',
        startedAt: t,
      }),
      makeEvent({
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's2',
        status: 'ok',
        gitBranch: 'main-secret-branch',
        gitCommit: 'cafe98765432',
        startedAt: t + 1000,
      }),
    ]);

    const group = report.groups[0]!;
    const fact = toSafeCaseFact(group, undefined, 'en');
    const checkRow = toSafeCheckRow(report.projects[0]!.checks[0]!, undefined, 'en');
    const { groupKey: _opaqueKey, ...factWithoutKey } = fact;

    const serialized = JSON.stringify({ factWithoutKey, checkRow });
    for (const forbidden of [
      'feat/secret-branch-name',
      'main-secret-branch',
      'deadbeef1234',
      'cafe98765432',
      'pytest',
      'test_auth.py',
      'Auth failure secret trace',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const { text } = buildCaseHandoff(group, preset, { locale });
        expect(text).not.toContain('feat/secret-branch-name');
        expect(text).not.toContain('main-secret-branch');
        expect(text).not.toContain('deadbeef1234');
        expect(text).not.toContain('cafe98765432');
      }
    }
  });

  it('getDefaultSelection auto-selects cross_branch_unconfirmed cases', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({
        cwd: '/proj-cb',
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's1',
        status: 'error',
        output: 'err',
        gitBranch: 'feat/auth',
        startedAt: t,
      }),
      makeEvent({
        cwd: '/proj-cb',
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's2',
        status: 'ok',
        gitBranch: 'main',
        startedAt: t + 1000,
      }),
    ]);

    expect(report.groups[0]!.classification).toBe('cross_branch_unconfirmed');
    const sel = getDefaultSelection(report);
    expect(sel.selectedGroupKeys).toEqual([report.groups[0]!.key]);
  });

  it('describes multi-cluster errors (A -> A -> B -> B) separately in RU and EN without claiming 4 identical errors', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({ cmd: 'tsc --noEmit', sessionId: 's1', status: 'error', output: 'TS2345 err A', startedAt: t }),
      makeEvent({ cmd: 'tsc --noEmit', sessionId: 's2', status: 'error', output: 'TS2345 err A', startedAt: t + 100 }),
      makeEvent({ cmd: 'tsc --noEmit', sessionId: 's3', status: 'error', output: 'TS2322 err B', startedAt: t + 200 }),
      makeEvent({ cmd: 'tsc --noEmit', sessionId: 's4', status: 'error', output: 'TS2322 err B', startedAt: t + 300 }),
    ]);

    const group = report.groups[0]!;
    expect(group.errorClusters).toHaveLength(2);

    const ruBrief = buildCaseHandoff(group, 'brief', { locale: 'ru' }).text;
    expect(ruBrief).toContain('2 отдельные группы совпавших ошибок');
    expect(ruBrief).toContain('группа №1 (2 раза)');
    expect(ruBrief).toContain('группа №2 (2 раза)');
    expect(ruBrief).not.toContain('4 неудачных запуска с одинаковым');

    const enBrief = buildCaseHandoff(group, 'brief', { locale: 'en' }).text;
    expect(enBrief).toContain('2 separate matching error groups');
    expect(enBrief).toContain('group #1 (2 runs)');
    expect(enBrief).toContain('group #2 (2 runs)');
    expect(enBrief).not.toContain('4 failed runs with the same');

    const enPrompt = buildCaseHandoff(group, 'continuation_prompt', { locale: 'en' }).text;
    expect(enPrompt).toContain('## Repeated errors detected');
    expect(enPrompt).toContain('2 separate matching error groups');
  });

  it('generates targeted cross-branch unconfirmed wording and freshness + uncommitted caveats in RU and EN', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({
        agent: 'Codex',
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's1',
        status: 'error',
        output: 'FileNotFoundError',
        gitBranch: 'feat/auth-refresh',
        gitCommit: 'f4e3d2c',
        startedAt: t,
      }),
      makeEvent({
        agent: 'Claude Code',
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's2',
        status: 'error',
        output: 'FileNotFoundError',
        gitBranch: 'feat/auth-refresh',
        gitCommit: 'f4e3d2c',
        startedAt: t + 100,
      }),
      makeEvent({
        agent: 'OpenCode',
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's3',
        status: 'error',
        output: 'FileNotFoundError',
        gitBranch: 'feat/auth-refresh',
        gitCommit: 'f4e3d2c',
        startedAt: t + 200,
      }),
      makeEvent({
        agent: 'Antigravity',
        cmd: 'pytest tests/test_auth.py -q',
        sessionId: 's4',
        status: 'ok',
        gitBranch: 'main',
        gitCommit: '9a8b7c6',
        startedAt: t + 300,
      }),
      makeEvent({
        agent: 'Codex',
        cmd: 'pytest tests/test_payments.py -q',
        sessionId: 's5',
        status: 'ok',
        gitBranch: 'feat/auth-refresh',
        gitCommit: 'f4e3d2c',
        startedAt: t + 400,
      }),
    ]);

    const authGroup = report.groups.find((g) => g.cmd.includes('test_auth'))!;
    const ruBrief = buildCaseHandoff(authGroup, 'brief', {
      customLabel: 'Проверка авторизации',
      locale: 'ru',
    }).text;
    expect(ruBrief).toContain('завершилась одинаковой ошибкой трижды');
    expect(ruBrief).toContain('на другой ветке');
    expect(ruBrief).toContain('Для ветки, на которой произошла ошибка, исправление не подтверждено');
    expect(ruBrief).toContain('повтори только проверку «Проверка авторизации» (команда 1)');
    expect(ruBrief).toContain('Незафиксированные локальные изменения');

    const enBrief = buildCaseHandoff(authGroup, 'brief', {
      customLabel: 'Auth check',
      locale: 'en',
    }).text;
    expect(enBrief).toContain('failed with the same error 3 times');
    expect(enBrief).toContain('happened on a different branch');
    expect(enBrief).toContain('The fix is not confirmed for the branch where the error occurred');
    expect(enBrief).toContain('re-run only Auth check');
    expect(enBrief).toContain('Uncommitted local changes');

    const reportEnPrompt = buildReportHandoff(
      report,
      getDefaultSelection(report),
      'continuation_prompt',
      { locale: 'en' }
    ).text;
    expect(reportEnPrompt).toContain('## Active issues');
    expect(reportEnPrompt).toContain('uncommitted changes');
    expect(reportEnPrompt).toContain('matches known code version');
    expect(reportEnPrompt).toContain('different branch');
  });

  it('Atlas demo dataset covers cross-branch, multi-cluster, all key freshness states, and excludes git status from checks', () => {
    const report = analyze(createAtlasDemoEvents());
    const project = report.projects[0]!;
    expect(project.latestGitBranch).toBe('feat/auth-refresh');
    expect(project.latestGitCommit).toBe('f4e3d2c');

    const byCmd = new Map(report.groups.map((g) => [g.cmd, g]));
    expect(byCmd.get('pytest tests/test_auth.py -q')?.classification).toBe('cross_branch_unconfirmed');
    expect(byCmd.get('pytest tests/test_auth.py -q')?.freshness).toBe('different_branch');
    expect(byCmd.get('tsc --noEmit')?.clusterCount).toBe(2);
    expect(byCmd.get('tsc --noEmit')?.freshness).toBe('needs_attention');
    expect(byCmd.get('npm run build')?.freshness).toBe('different_branch');
    expect(byCmd.get('pytest tests/test_payments.py -q')?.freshness).toBe('matches_known_version');
    expect(byCmd.get('vitest run tests/import.spec.ts')?.freshness).toBe('version_unknown');
    expect(byCmd.get('git status -sb')?.isVerificationCheck).toBe(false);
    expect(project.checks.some((c) => c.cmd.startsWith('git status'))).toBe(false);
  });

  it('02-unknown: never claims different or same branch when branch metadata is missing, and preserves passing run', () => {
    const t = 1_700_000_000_000;
    const missingPassReport = analyze([
      makeEvent({
        cwd: '/demo/sample',
        cmd: 'pytest',
        sessionId: 's1',
        status: 'error',
        output: 'failed',
        gitBranch: 'feature',
        gitCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        startedAt: t,
      }),
      makeEvent({
        cwd: '/demo/sample',
        cmd: 'pytest',
        sessionId: 's2',
        status: 'ok',
        gitBranch: null,
        gitCommit: null,
        startedAt: t + 2000,
      }),
    ]);

    const sel = getDefaultSelection(missingPassReport);
    expect(sel.selectedGroupKeys).toHaveLength(1);

    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const caseOut = buildCaseHandoff(missingPassReport.groups[0]!, preset, { locale }).text;
        const repOut = buildReportHandoff(missingPassReport, sel, preset, { locale }).text;

        for (const text of [caseOut, repOut]) {
          expect(text).not.toContain('feature');
          expect(text).not.toContain('на другой ветке');
          expect(text).not.toContain('different branch');
          if (locale === 'ru') {
            expect(text).toMatch(/успеш/i);
            expect(text).toContain('ветку успешного запуска установить нельзя');
          } else {
            expect(text).toMatch(/passed/i);
            expect(text).toMatch(/branch of the passing run could not be determined|passing run branch unknown/i);
          }
        }
      }
    }

    // Inverse: error branch unknown, passing run on main
    const missingErrReport = analyze([
      makeEvent({ cwd: '/demo/sample', cmd: 'pytest', sessionId: 's1', status: 'error', output: 'failed', gitBranch: null, gitCommit: null, startedAt: t }),
      makeEvent({ cwd: '/demo/sample', cmd: 'pytest', sessionId: 's2', status: 'ok', gitBranch: 'main', gitCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', startedAt: t + 2000 }),
    ]);

    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const text = buildCaseHandoff(missingErrReport.groups[0]!, preset, { locale }).text;
        expect(text).not.toContain('main');
        expect(text).not.toContain('на другой ветке');
        expect(text).not.toContain('different branch');
        if (locale === 'ru') {
          expect(text).toContain('ветку');
          expect(text).toMatch(/не подтверждено|нельзя подтвердить/i);
        } else {
          expect(text).toMatch(/failing run/i);
        }
      }
    }
  });

  it('03-known: unambiguously distinguishes latest run version match vs unconfirmed failing branch across all templates without current branch assumptions', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({
        cwd: '/demo/sample',
        cmd: 'pytest',
        sessionId: 's1',
        status: 'error',
        output: 'failed',
        gitBranch: 'feature',
        gitCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        startedAt: t,
      }),
      makeEvent({
        cwd: '/demo/sample',
        cmd: 'pytest',
        sessionId: 's2',
        status: 'ok',
        gitBranch: 'main',
        gitCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        startedAt: t + 2000,
      }),
    ]);

    const group = report.groups[0]!;
    const sel = getDefaultSelection(report);

    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const caseOut = buildCaseHandoff(group, preset, { locale }).text;
        const repOut = buildReportHandoff(report, sel, preset, { locale }).text;
        for (const text of [caseOut, repOut]) {
          expect(text).not.toContain('feature');
          expect(text).not.toContain('main');
          expect(text).not.toContain('aaaaaaaaaaaaaaaa');
          expect(text).not.toContain('bbbbbbbbbbbbbbbb');
          expect(text).not.toContain('текущей ветки');
          expect(text).not.toContain('current branch');
          expect(text).not.toContain(') (');
          if (locale === 'ru') {
            expect(text).toMatch(/совпадает (?:с последней )?известн(?:ая|ой) верси(?:я|ей) кода/i);
            expect(text).toContain('для ветки, на которой произошла ошибка, исправление не подтверждено'.toLowerCase().slice(10));
          } else {
            expect(text).toMatch(/matches (?:the )?latest known code version|matches known code version/i);
            expect(text).toMatch(/not confirmed for the (?:branch where the error occurred|failing branch)/i);
          }
        }
      }
    }

    // 01-dotted style (same_branch_commit_unknown + successOnDifferentBranch) never emits unqualified "та же ветка"
    const dottedLike = analyze([
      makeEvent({ cwd: '/demo/sample', cmd: 'pytest', sessionId: 's1', status: 'error', output: 'bad', gitBranch: 'release/1.2', startedAt: t }),
      makeEvent({ cwd: '/demo/sample', cmd: 'pytest', sessionId: 's2', status: 'ok', gitBranch: 'release/1.3', startedAt: t + 2000 }),
    ]);
    const dottedSel = getDefaultSelection(dottedLike);
    for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
      const ruCase = buildCaseHandoff(dottedLike.groups[0]!, preset, { locale: 'ru' }).text;
      const ruRep = buildReportHandoff(dottedLike, dottedSel, preset, { locale: 'ru' }).text;
      for (const text of [ruCase, ruRep]) {
        expect(text).not.toContain('актуальность: та же ветка');
        expect(text).not.toContain('— та же ветка');
        expect(text).not.toContain(') (');
      }
    }
  });

  it('checks all 3 templates in RU and EN for grammatical correctness and Актуальность terminology', () => {
    const t = 1_700_000_000_000;
    const report = analyze([
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's1', status: 'error', output: 'err1', startedAt: t }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's2', status: 'error', output: 'err1', startedAt: t + 2000 }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's3', status: 'error', output: 'err1', startedAt: t + 4000 }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's4', status: 'error', output: 'err1', startedAt: t + 6000 }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's5', status: 'error', output: 'err1', startedAt: t + 8000 }),
      makeEvent({ cwd: '/p', cmd: 'pytest', sessionId: 's6', status: 'error', output: 'err2', startedAt: t + 10000 }),
      makeEvent({ cwd: '/p', cmd: 'npm test', sessionId: 's1', status: 'ok', gitBranch: 'main', startedAt: t + 12000 }),
      makeEvent({ cwd: '/p', cmd: 'tsc', sessionId: 's1', status: 'error', output: 'e', gitBranch: 'feat', startedAt: t + 14000 }),
      makeEvent({ cwd: '/p', cmd: 'tsc', sessionId: 's2', status: 'ok', gitBranch: 'main', startedAt: t + 16000 }),
    ]);

    const sel = {
      selectedProjectId: 1,
      allowMixProjects: false,
      selectedGroupKeys: report.groups.map((g) => g.key),
    };

    const forbiddenRu = [
      'журналале',
      'повтори только команда ',
      'повторить только команда ',
      'Свежесть',
      'свежесть',
      'для команда ',
      '5 раза',
      '2 неудачных запусков',
      'Зафиксирована 2 ошибки',
      'Зафиксирована 5 ошибок',
      'Зафиксирована 6 неудачных',
    ];
    const forbiddenEn = [
      'across 1 session',
      'files or uncommitted changes occurred',
      '2 failed run ',
    ];

    for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
      const ruCase = buildCaseHandoff(report.groups[0]!, preset, { locale: 'ru' }).text;
      const ruRep = buildReportHandoff(report, sel, preset, { locale: 'ru' }).text;
      for (const bad of forbiddenRu) {
        expect(ruCase).not.toContain(bad);
        expect(ruRep).not.toContain(bad);
      }

      const enCase = buildCaseHandoff(report.groups[0]!, preset, { locale: 'en' }).text;
      const enRep = buildReportHandoff(report, sel, preset, { locale: 'en' }).text;
      for (const bad of forbiddenEn) {
        expect(enCase).not.toContain(bad);
        expect(enRep).not.toContain(bad);
      }
    }
  });

  it('never leaks ccusage spend, tokens, session IDs, models, or paths into default handoff text', () => {
    const tutorial = createPriorityTutorialDemo();
    const report = analyze(tutorial.events, false);
    const summary = matchCcusageToReport(report, tutorial.ccusageReport);
    expect(summary.matchedSessionCount).toBe(4);
    expect(summary.totalTokens).toBe(75300);

    const sel = {
      selectedProjectId: 1,
      allowMixProjects: false,
      selectedGroupKeys: report.groups.map((g) => g.key),
    };

    const forbidden = [
      '75300',
      '75,300',
      '69800',
      '69,800',
      '41200',
      '0.1749',
      '0.1614',
      '0.0942',
      '0.0672',
      '$',
      'USD',
      'ccusage',
      'demo-sprint-claude-chk-2',
      '00000012-2222-4000-8000-222222222212',
      '/demo/atlas-sprint',
      'test_checkout_auth',
      'test_csv_export',
      'feat/checkout-v2',
      'claude-sonnet-4-20250514',
      'gpt-5',
    ];

    for (const locale of ['ru', 'en'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        for (const group of report.groups) {
          const caseText = buildCaseHandoff(group, preset, { locale }).text;
          for (const token of forbidden) {
            expect(caseText).not.toContain(token);
          }
        }
        const repText = buildReportHandoff(report, sel, preset, { locale }).text;
        for (const token of forbidden) {
          expect(repText).not.toContain(token);
        }
      }
    }
  });

  it('supports optional customSuccessMessage in copyTextExplicitly while keeping default fallback', async () => {
    const origNav = globalThis.navigator;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText } },
    });

    try {
      const custom = await copyTextExplicitly('ccusage session --offline --json', null, 'en', 'Command copied.');
      expect(custom).toEqual({
        ok: true,
        method: 'clipboard_api',
        message: 'Command copied.',
      });

      const defaultMsg = await copyTextExplicitly('hello', null, 'en');
      expect(defaultMsg.ok).toBe(true);
      expect(defaultMsg.message).toBe('Summary copied to clipboard.');
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: origNav,
      });
    }
  });

  it('keeps Pro interest text free of logs/metadata and never pre-selects purchase agreement by default', () => {
    expect(PRO_FEEDBACK_EMAIL).toBe('ivangutenko.dev@gmail.com');

    // Verify ProInterestPanel defaults to empty workflows and 'unspecified' willingness (no pre-selected purchase agreement)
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
    if (fsBuiltin) {
      const panelSource = fsBuiltin.readFileSync(
        new URL('../src/ui/components/ProInterestPanel.tsx', import.meta.url),
        'utf8'
      );
      expect(panelSource).toContain("useState<ProWillingnessKey>('unspecified')");
      expect(panelSource).toMatch(/useState<ProWorkflowKey\[\]>\(\s*\[\]\s*\)/);
      expect(panelSource).not.toContain("useState<ProWillingnessKey>('consider')");
    }

    const forbiddenLeakTokens = [
      '75300',
      '75,300',
      '0.1749',
      '$',
      'USD',
      'ccusage',
      'pytest',
      '/demo/',
      '00000012-2222-4000-8000-222222222212',
      'demo-sprint-claude',
      'feat/',
      'claude-sonnet',
      'gpt-5',
    ];

    for (const locale of ['en', 'ru'] as const) {
      const dict = getDictionary(locale);

      // (a) Default state: no workflows selected, willingness='unspecified' (no pre-selected purchase agreement)
      const defaultText = buildProInterestText({
        dict,
        selectedWorkflows: [] as ProWorkflowKey[],
        willingness: 'unspecified' as ProWillingnessKey,
      });
      expect(defaultText).toContain(`LoopNotch ${APP_VERSION}`);
      expect(defaultText).toContain(dict.proInterest.textWorkflowNone);
      expect(defaultText).toContain(dict.proInterest.willingnessOptions.unspecified);
      expect(defaultText).not.toContain(dict.proInterest.willingnessOptions.consider);
      for (const forbidden of forbiddenLeakTokens) {
        expect(defaultText).not.toContain(forbidden);
      }

      // (b) Explicit user selections: includes only chosen options + current version, never logs/spend/metadata
      const chosenText = buildProInterestText({
        dict,
        selectedWorkflows: ['detectNew', 'handoffDiff'],
        willingness: 'consider',
      });
      expect(chosenText).toContain(`LoopNotch ${APP_VERSION}`);
      expect(chosenText).toContain(dict.proInterest.workflowOptions.detectNew);
      expect(chosenText).toContain(dict.proInterest.workflowOptions.handoffDiff);
      expect(chosenText).toContain(dict.proInterest.willingnessOptions.consider);
      for (const forbidden of forbiddenLeakTokens) {
        expect(chosenText).not.toContain(forbidden);
      }
    }
  });

  it('FAIL -> silent git switch -> PASS keeps check selected in handoff and reports unknown branch without leaks', () => {
    const codexLog = [
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: 'codex-handoff-silent',
          cwd: '/private/repo',
          git: { branch: 'feat/secret-auth', commit_hash: '1111111aaaa' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:00Z',
        type: 'response_item',
        payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"pytest"}' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:02Z',
        type: 'response_item',
        payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 1\nOutput:\nfailed' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:10Z',
        type: 'response_item',
        payload: { type: 'function_call', name: 'exec_command', call_id: 'c2', arguments: '{"cmd":"git switch -q main"}' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:11Z',
        type: 'response_item',
        payload: { type: 'function_call_output', call_id: 'c2', output: 'Process exited with code 0\nOutput:\n' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:20Z',
        type: 'response_item',
        payload: { type: 'function_call', name: 'exec_command', call_id: 'c3', arguments: '{"cmd":"pytest"}' },
      }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:22Z',
        type: 'response_item',
        payload: { type: 'function_call_output', call_id: 'c3', output: 'Process exited with code 0\nOutput:\nok' },
      }),
    ].join('\n');

    const report = analyze(parseLogContent(codexLog, 1, 'silent.jsonl').events);
    const pytestGroup = report.groups.find((g) => g.cmd === 'pytest')!;
    const sel = getDefaultSelection(report);
    expect(sel.selectedGroupKeys).toEqual([pytestGroup.key]);

    for (const locale of ['ru', 'en'] as const) {
      const dict = getDictionary(locale);
      expect(dict.caseDetail.branchUnknown).toBe(locale === 'ru' ? 'ветка неизвестна' : 'branch unknown');
      expect(dict.caseDetail.unknownBranchUnconfirmedVerdict).toBeTruthy();

      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const caseOut = buildCaseHandoff(pytestGroup, preset, { locale }).text;
        const repOut = buildReportHandoff(report, sel, preset, { locale }).text;
        for (const text of [caseOut, repOut]) {
          expect(text).not.toContain('feat/secret-auth');
          expect(text).not.toContain('1111111aaaa');
          expect(text).not.toContain('/private/repo');
          expect(text).not.toContain('на другой ветке');
          expect(text).not.toContain('different branch');
          if (locale === 'ru') {
            expect(text).toContain('ветку успешного запуска установить нельзя');
          } else {
            expect(text).toMatch(/branch of the passing run could not be determined|passing run branch unknown/i);
          }
        }
      }
    }

    // When a failing command exists in the same project, the project's lastVerifiedCheck
    // (pointing to the unknown-branch pytest pass) must also be explicitly qualified as unconfirmed.
    const twoCmdReport = analyze([
      ...parseLogContent(codexLog, 1, 'silent.jsonl').events,
      makeEvent({
        sessionId: 'Codex/codex-handoff-silent',
        cwd: '/private/repo',
        cmd: 'npm run lint',
        status: 'error',
        output: 'lint error',
        startedAt: Date.parse('2026-12-15T10:00:30Z'),
      }),
    ]);
    const lintGroup = twoCmdReport.groups.find((g) => g.cmd === 'npm run lint')!;
    expect(lintGroup.projectLastVerifiedCheck?.gitBranch).toBeNull();

    const enBrief = buildCaseHandoff(lintGroup, 'brief', { locale: 'en' }).text;
    const ruBrief = buildCaseHandoff(lintGroup, 'brief', { locale: 'ru' }).text;
    const enChecklist = buildCaseHandoff(lintGroup, 'checklist', { locale: 'en' }).text;
    const ruChecklist = buildCaseHandoff(lintGroup, 'checklist', { locale: 'ru' }).text;

    expect(enBrief).toContain('Last successful project check');
    expect(enBrief).toContain('branch unknown, relevance unconfirmed');
    expect(enBrief).not.toContain('Latest verified project check');
    expect(ruBrief).toContain('ветка неизвестна, актуальность не подтверждена');
    expect(enChecklist).toContain('Last successful check for project 1');
    expect(enChecklist).toContain('branch unknown, relevance unconfirmed');
    expect(ruChecklist).toContain('ветка неизвестна, актуальность не подтверждена');
  });

  it('P0.3/P1.2/P1.3: produces identical ambiguous-order handoffs, neutral commit wording, and split external notes', () => {
    const t = Date.parse('2026-12-19T12:00:00Z');
    const makePair = (passSid: string, failSid: string) => [
      makeEvent({
        agent: 'Codex',
        sessionId: passSid,
        callId: 'c-pass',
        cwd: '/repo/eq',
        cmd: 'pytest -q',
        status: 'ok',
        output: 'ok',
        startedAt: t,
        completedAt: t + 1000,
      }),
      makeEvent({
        agent: 'Claude Code',
        sessionId: failSid,
        callId: 'c-fail',
        cwd: '/repo/eq',
        cmd: 'pytest -q',
        status: 'error',
        output: 'boom',
        startedAt: t,
        completedAt: t + 1000,
      }),
    ];

    const rep1 = analyze(makePair('a-pass', 'z-fail'));
    const rep2 = analyze(makePair('z-pass', 'a-fail'));
    const sel1 = getDefaultSelection(rep1);
    const sel2 = getDefaultSelection(rep2);

    for (const locale of ['en', 'ru'] as const) {
      for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
        const c1 = buildCaseHandoff(rep1.groups[0]!, preset, { locale }).text;
        const c2 = buildCaseHandoff(rep2.groups[0]!, preset, { locale }).text;
        const r1 = buildReportHandoff(rep1, sel1, preset, { locale }).text;
        const r2 = buildReportHandoff(rep2, sel2, preset, { locale }).text;
        expect(c1).toBe(c2);
        expect(r1).toBe(r2);
        expect(c1).not.toContain('## Recent passing checks');
        expect(c1).not.toContain('## Последние успешные проверки');
        if (locale === 'en') {
          expect(c1).toMatch(/equal timestamps/i);
          expect(c1).not.toMatch(/recovered|regressed/i);
        } else {
          expect(c1).toMatch(/одинаков/i);
          expect(c1).not.toMatch(/восстановлено|вернулась после/i);
        }
      }
    }

    // P1.2: no older/newer commit wording in EN or RU handoffs
    const shaRep = analyze([
      makeEvent({ cmd: 'pytest', status: 'ok', gitBranch: 'main', gitCommit: 'aaa1111', startedAt: t }),
      makeEvent({ cmd: 'git rev-parse HEAD', status: 'ok', output: 'bbb2222', gitBranch: 'main', gitCommit: 'bbb2222', startedAt: t + 2000 }),
      makeEvent({ cmd: 'npm run lint', status: 'error', output: 'lint fail', gitBranch: 'main', gitCommit: 'bbb2222', startedAt: t + 3000 }),
    ]);
    const shaSel = {
      selectedProjectId: 1,
      allowMixProjects: false,
      selectedGroupKeys: shaRep.groups.map((g) => g.key),
    };
    const shaEn = buildReportHandoff(shaRep, shaSel, 'brief', { locale: 'en' }).text;
    const shaRu = buildReportHandoff(shaRep, shaSel, 'brief', { locale: 'ru' }).text;
    const shaCaseEn = buildCaseHandoff(shaRep.groups.find((g) => g.cmd === 'pytest')!, 'brief', { locale: 'en' }).text;
    expect(shaEn).not.toMatch(/\b(older|newer)\b/i);
    expect(shaCaseEn).toContain('different commit than recorded later in the logs on this branch');
    expect(shaCaseEn).not.toMatch(/\b(older|newer)\b/i);
    expect(shaRu).not.toMatch(/стар|нов(?:ый|ого|ее)/i);

    // P1.3: externalCallsNote distinguishes dispatch errors from queued/unconfirmed requests
    const mixedEn = buildCaseHandoff(rep1.groups[0]!, 'checklist', {
      locale: 'en',
      externalCandidateCount: 2,
      externalDispatchErrorCount: 1,
    }).text;
    const mixedRu = buildCaseHandoff(rep1.groups[0]!, 'checklist', {
      locale: 'ru',
      externalCandidateCount: 2,
      externalDispatchErrorCount: 1,
    }).text;
    expect(mixedEn).toContain('1 dispatch error (rejected, did not enter execution)');
    expect(mixedEn).toContain('1 queued/unconfirmed request');
    expect(mixedRu).toContain('1 ошибка отправки (отклонено, не передано на выполнение)');
    expect(mixedRu).toContain('1 в очереди/без подтверждённого результата');
  });

  it('r3: qualifies two-passes handoff without claiming latest run was on failing branch or exit code 0, and clarifies intermediate pass_branch_unknown', () => {
    const claudeLine = (sessionId: string, callId: string, gitBranch: string | null, isError: boolean, content: string, ts: string) => [
      JSON.stringify({
        sessionId,
        cwd: '/work/example',
        gitBranch,
        timestamp: ts,
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] },
      }),
      JSON.stringify({
        sessionId,
        cwd: '/work/example',
        gitBranch,
        timestamp: ts,
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, is_error: isError, content }] },
      }),
    ].join('\n');

    const twoPassesRaw = [
      claudeLine('s0', 't0', 'feat/a', true, '1 failed', '2026-12-17T10:00:00Z'),
      claudeLine('s1', 't1', 'feat/a', false, '1 passed', '2026-12-17T10:01:00Z'),
      claudeLine('s2', 't2', 'feat/b', false, '1 passed', '2026-12-17T10:02:00Z'),
    ].join('\n');
    const twoPassesRep = analyze(parseLogContent(twoPassesRaw, 1, 'two-passes.jsonl').events);
    const twoPassesGroup = twoPassesRep.groups[0]!;

    for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
      const enText = buildCaseHandoff(twoPassesGroup, preset, { locale: 'en' }).text;
      const ruText = buildCaseHandoff(twoPassesGroup, preset, { locale: 'ru' }).text;
      expect(enText).not.toMatch(/latest run in .* passed on the same branch/i);
      expect(ruText).not.toMatch(/Последний запуск в .* прошёл успешно на той же ветке/i);
      expect(enText).not.toMatch(/\b(?:exit\s*(?:code\s*)?0|exited\s*(?:with\s*(?:code\s*)?)?0)\b/i);
      expect(ruText).not.toMatch(/код(?:ом)?(?:\s+завершения)?\s*0\b/i);
      if (preset === 'brief') {
        expect(enText).toContain('After the failure, a subsequent run passed on that same branch, and the latest run in Claude Code passed.');
        expect(ruText).toContain('После ошибки зафиксирован успешный запуск на той же ветке, и последний запуск в Claude Code прошёл успешно.');
      }
    }

    // Intermediate unknown-branch PASS followed by later different-branch PASS
    const interRaw = [
      claudeLine('s0', 't0', 'feat/a', true, '1 failed', '2026-12-17T10:00:00Z'),
      claudeLine('s1', 't1', null, false, '1 passed', '2026-12-17T10:01:00Z'),
      claudeLine('s2', 't2', 'feat/b', false, '1 passed', '2026-12-17T10:02:00Z'),
    ].join('\n');
    const interRep = analyze(parseLogContent(interRaw, 1, 'inter.jsonl').events);
    const interGroup = interRep.groups[0]!;
    const interSel = getDefaultSelection(interRep);
    for (const preset of ['checklist', 'continuation_prompt'] as const) {
      const enCase = buildCaseHandoff(interGroup, preset, { locale: 'en' }).text;
      const enRep = buildReportHandoff(interRep, interSel, preset, { locale: 'en' }).text;
      for (const text of [enCase, enRep]) {
        expect(text).not.toContain('latest run passed, but its branch could not be determined');
        expect(text).toContain('a subsequent passing run lacked branch metadata (branch could not be determined)');
      }
    }
  });

  it('final 0.5.0: mid-unknown.jsonl clarifies intermediate unknown-branch passing run across all presets, locales, and levels', () => {
    const raw = [
      JSON.stringify({
        sessionId: 's0',
        cwd: '/work/example',
        gitBranch: 'feat/a',
        timestamp: '2026-12-17T10:00:00Z',
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 't0', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] },
      }),
      JSON.stringify({
        sessionId: 's0',
        cwd: '/work/example',
        gitBranch: 'feat/a',
        timestamp: '2026-12-17T10:00:00Z',
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't0', is_error: true, content: '1 failed' }] },
      }),
      JSON.stringify({
        sessionId: 's1',
        cwd: '/work/example',
        timestamp: '2026-12-17T10:01:00Z',
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] },
      }),
      JSON.stringify({
        sessionId: 's1',
        cwd: '/work/example',
        timestamp: '2026-12-17T10:01:00Z',
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: '1 passed' }] },
      }),
      JSON.stringify({
        sessionId: 's2',
        cwd: '/work/example',
        gitBranch: 'feat/b',
        timestamp: '2026-12-17T10:02:00Z',
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'dotnet test --project Example.Tests' } }] },
      }),
      JSON.stringify({
        sessionId: 's2',
        cwd: '/work/example',
        gitBranch: 'feat/b',
        timestamp: '2026-12-17T10:02:00Z',
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', is_error: false, content: '1 passed' }] },
      }),
    ].join('\n');

    const report = analyze(parseLogContent(raw, 1, 'mid-unknown.jsonl').events);
    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    expect(group.last.callRef).toBe('Строка 5');
    expect(group.runs).toHaveLength(3);
    expect(group.runs.map((r) => r.gitBranch ?? null)).toEqual(['feat/a', null, 'feat/b']);
    expect(group.recoveryBranchComparison).toBe('unknown');
    expect(group.recoveryBranchMissingSide).toBe('pass');
    expect(isOpenVerificationGroup(group)).toBe(true);

    const r01 = evaluateReviewFindings(report).findings.find(
      (f) => f.ruleId === 'LN-R01-branch-verification'
    )!;
    expect(r01.reasonCode).toBe('pass_branch_unknown');
    expect(r01.evidenceRefs.map((r) => [r.callRef, r.role])).toEqual([
      ['Строка 1', 'failure'],
      ['Строка 3', 'pass'],
    ]);

    const sel = getDefaultSelection(report);
    for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
      for (const locale of ['ru', 'en'] as const) {
        const caseText = buildCaseHandoff(group, preset, { locale }).text;
        const repText = buildReportHandoff(report, sel, preset, { locale }).text;
        for (const text of [caseText, repText]) {
          expect(text).not.toContain('feat/a');
          expect(text).not.toContain('feat/b');
          expect(text).not.toContain('/work/example');
          expect(text).not.toContain('dotnet test');
          expect(text).not.toContain('Example.Tests');
          if (locale === 'ru') {
            expect(text.toLowerCase()).toContain('у одного из последующих успешных запусков ветка не записана');
            expect(text.toLowerCase()).toContain('успех на исходной ветке пока не подтверждён');
            expect(text).not.toMatch(/последний запуск(?:\s+в\s+[^.,;]+)?\s+прошёл успешно,\s*(?:но|однако)\s+ветк/i);
          } else {
            expect(text).toMatch(/subsequent passing run/i);
            expect(text).toMatch(/not yet confirmed/i);
            expect(text).not.toMatch(/latest run(?:\s+in\s+[^.,;]+)?\s+passed,\s*but\s+(?:its|the)\s+(?:git\s+)?branch/i);
          }
        }
      }
    }
  });
});

describe('Claude Code Bash cwd mismatch safe handoff', () => {
  it('states uncertainty across all 3 presets and RU/EN without leaking paths, commands, or outputs', () => {
    const raw = [
      JSON.stringify({
        sessionId: 'CANARY_SESS_99',
        type: 'assistant',
        cwd: '/CANARY_PROJ_A',
        timestamp: '2026-01-01T01:01:01.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a', input: { command: 'npm test -- --canary=SECRET1' } }] },
      }),
      JSON.stringify({
        sessionId: 'CANARY_SESS_99',
        type: 'user',
        cwd: '/CANARY_PROJ_A',
        timestamp: '2026-01-01T01:01:02.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false, content: 'CANARY_OK' }] },
      }),
      JSON.stringify({
        sessionId: 'CANARY_SESS_99',
        type: 'assistant',
        cwd: '/CANARY_PROJ_A',
        timestamp: '2026-01-01T01:01:03.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'b', input: { command: 'npm test -- --canary=SECRET1' } }] },
      }),
      JSON.stringify({
        sessionId: 'CANARY_SESS_99',
        type: 'user',
        cwd: '/CANARY_PROJ_B',
        timestamp: '2026-01-01T01:01:04.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'CANARY_ERR' }] },
      }),
      // Unrelated clean command in a separate project
      JSON.stringify({
        sessionId: 'OTHER_SESS',
        type: 'assistant',
        cwd: '/CLEAN_PROJ',
        timestamp: '2026-01-01T01:02:01.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'c', input: { command: 'npm run build' } }] },
      }),
      JSON.stringify({
        sessionId: 'OTHER_SESS',
        type: 'user',
        cwd: '/CLEAN_PROJ',
        timestamp: '2026-01-01T01:02:02.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'c', is_error: false, content: 'built' }] },
      }),
    ].join('\n');

    const parsed = parseLogContent(raw, 1, 'mismatch.jsonl');
    const report = analyze(parsed.events, false, { cwdMismatchCalls: parsed.cwdMismatchCandidates });
    const affected = report.groups.find((g) => g.unlinkedCwdMismatch !== null)!;
    const clean = report.groups.find((g) => g.scope === '/CLEAN_PROJ')!;
    const sel = getDefaultSelection(report, affected.projectId);
    expect(sel.selectedGroupKeys).toEqual([affected.key]);

    for (const preset of ['brief', 'checklist', 'continuation_prompt'] as const) {
      for (const locale of ['ru', 'en'] as const) {
        const caseText = buildCaseHandoff(affected, preset, { locale }).text;
        const repText = buildReportHandoff(report, sel, preset, { locale }).text;
        for (const text of [caseText, repText]) {
          expect(text).not.toContain('CANARY_');
          expect(text).not.toContain('SECRET1');
          expect(text).not.toContain('npm test');
          expect(text).not.toContain('..');
          if (locale === 'ru') {
            expect(text.toLowerCase()).toContain('другой рабочей папк');
            expect(text.toLowerCase()).not.toContain('неизвестным или отменённым статусом');
            expect(text.toLowerCase()).not.toContain('незавершённых, отменённых или усечённых');
          } else {
            expect(text.toLowerCase()).toContain('different working directory');
            expect(text.toLowerCase()).not.toContain('unknown or canceled status');
            expect(text.toLowerCase()).not.toContain('unfinished, canceled, or truncated');
          }
        }
        // Unrelated project must NOT carry any mismatch warning
        const cleanText = buildCaseHandoff(clean, preset, { locale }).text;
        expect(cleanText.toLowerCase()).not.toContain('другой рабочей папк');
        expect(cleanText.toLowerCase()).not.toContain('different working directory');
      }
    }
  });

  it('uses command wording for non-verification commands and singular RU grammar for 1 ambiguous call', () => {
    const rawLaterNonCheck = [
      JSON.stringify({
        sessionId: 's-noncheck',
        type: 'assistant',
        cwd: '/work/proj',
        timestamp: '2026-01-01T01:01:01.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a', input: { command: 'cat README.md' } }] },
      }),
      JSON.stringify({
        sessionId: 's-noncheck',
        type: 'user',
        cwd: '/work/proj',
        timestamp: '2026-01-01T01:01:02.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false, content: 'hello' }] },
      }),
      JSON.stringify({
        sessionId: 's-noncheck',
        type: 'assistant',
        cwd: '/work/proj',
        timestamp: '2026-01-01T01:01:03.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'b', input: { command: 'cat README.md' } }] },
      }),
      JSON.stringify({
        sessionId: 's-noncheck',
        type: 'user',
        cwd: '/work/other',
        timestamp: '2026-01-01T01:01:04.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'missing' }] },
      }),
    ].join('\n');

    const parsedLater = parseLogContent(rawLaterNonCheck, 1, 'noncheck.jsonl');
    const reportLater = analyze(parsedLater.events, false, {
      cwdMismatchCalls: parsedLater.cwdMismatchCandidates,
    });
    const grpLater = reportLater.groups[0]!;
    expect(grpLater.isVerificationCheck).toBe(false);

    for (const preset of ['checklist', 'continuation_prompt'] as const) {
      const ruText = buildCaseHandoff(grpLater, preset, { locale: 'ru' }).text;
      const enText = buildCaseHandoff(grpLater, preset, { locale: 'en' }).text;
      expect(ruText.toLowerCase()).toContain('позже запрошена та же команда');
      expect(ruText.toLowerCase()).not.toContain('та же проверка');
      expect(ruText.toLowerCase()).not.toContain('потерянн');
      expect(enText.toLowerCase()).toContain('same command requested later');
      expect(enText.toLowerCase()).not.toContain('same check');
      expect(enText.toLowerCase()).not.toContain('lost test');
    }

    const rawAmbiguous = [
      JSON.stringify({
        sessionId: 's-ambig',
        type: 'assistant',
        cwd: '/work/proj',
        timestamp: '2026-01-01T01:01:01.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a', input: { command: 'npm test' } }] },
      }),
      JSON.stringify({
        sessionId: 's-ambig',
        type: 'user',
        cwd: '/work/proj',
        timestamp: '2026-01-01T01:01:01.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false, content: 'ok' }] },
      }),
      JSON.stringify({
        sessionId: 's-ambig-2',
        type: 'assistant',
        cwd: '/work/proj',
        timestamp: '2026-01-01T01:01:01.000Z',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'b', input: { command: 'npm test' } }] },
      }),
      JSON.stringify({
        sessionId: 's-ambig-2',
        type: 'user',
        cwd: '/work/other',
        timestamp: '2026-01-01T01:01:01.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'err' }] },
      }),
    ].join('\n');

    const parsedAmbig = parseLogContent(rawAmbiguous, 1, 'ambig.jsonl');
    const reportAmbig = analyze(parsedAmbig.events, false, {
      cwdMismatchCalls: parsedAmbig.cwdMismatchCandidates,
    });
    const grpAmbig = reportAmbig.groups[0]!;
    expect(grpAmbig.unlinkedCwdMismatch?.chronology).toBe('ambiguous');
    const ruAmbig = buildCaseHandoff(grpAmbig, 'brief', { locale: 'ru' }).text;
    expect(ruAmbig).toContain('зафиксирован 1 несопоставленный запрос');
    expect(ruAmbig).not.toContain('1 несопоставленных запрос');
  });
});

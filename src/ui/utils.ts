/* SPDX-License-Identifier: MPL-2.0 */
import type {
  CaseClassification,
  CheckFreshness,
  CommandGroup,
  RunEvent,
  RunStatus,
} from '../core/types';
import type { HandoffCaseBadge } from '../handoff/types';
import type { Dictionary, Locale } from '../i18n/index';

export type ThemeMode = 'light' | 'dark' | 'system';

export type CaseFilterId =
  | 'allRepeats'
  | 'crossSession'
  | 'unresolved'
  | 'passedLatest'
  | 'allCommands';

export const CASE_FILTER_ORDER: readonly CaseFilterId[] = [
  'allRepeats',
  'crossSession',
  'unresolved',
  'passedLatest',
  'allCommands',
] as const;

export function matchesCaseFilter(
  group: CommandGroup,
  filter: CaseFilterId
): boolean {
  if (filter === 'allCommands') {
    return true;
  }
  if (group.runs.length <= 1) {
    return false;
  }
  switch (filter) {
    case 'allRepeats':
      return true;
    case 'crossSession':
      return group.cross;
    case 'unresolved':
      return (
        group.last.ok !== true ||
        group.classification === 'cross_branch_unconfirmed'
      );
    case 'passedLatest':
      return (
        group.last.ok === true &&
        group.classification !== 'cross_branch_unconfirmed'
      );
  }
}

export function getFilterCounts(
  groups: readonly CommandGroup[]
): Record<CaseFilterId, number> {
  let allRepeats = 0;
  let crossSession = 0;
  let unresolved = 0;
  let passedLatest = 0;

  for (const g of groups) {
    if (g.runs.length > 1) {
      allRepeats++;
      if (g.cross) crossSession++;
      if (
        g.last.ok !== true ||
        g.classification === 'cross_branch_unconfirmed'
      ) {
        unresolved++;
      } else {
        passedLatest++;
      }
    }
  }

  return {
    allRepeats,
    crossSession,
    unresolved,
    passedLatest,
    allCommands: groups.length,
  };
}

export function getIntlLocale(locale: Locale): string {
  return locale === 'ru' ? 'ru-RU' : 'en-US';
}

export function formatTimestamp(
  ts: number,
  locale: Locale,
  dict: Dictionary
): string {
  if (!Number.isFinite(ts)) return dict.units.unknownTime;
  return new Date(ts).toLocaleString(getIntlLocale(locale), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatTimeShort(ts: number, locale: Locale): string {
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toLocaleTimeString(getIntlLocale(locale), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDateLong(ts: number, locale: Locale): string {
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toLocaleDateString(getIntlLocale(locale), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export function formatDuration(
  startedAt: number,
  completedAt: number | null,
  dict: Dictionary
): string | null {
  if (
    completedAt === null ||
    !Number.isFinite(startedAt) ||
    !Number.isFinite(completedAt)
  ) {
    return null;
  }
  const diff = completedAt - startedAt;
  if (diff < 0) return null;
  if (diff < 1000) return `${diff} ${dict.units.ms}`;
  const sec = diff / 1000;
  if (sec < 60) {
    const formatted =
      sec < 10 ? sec.toFixed(1).replace(/\.0$/, '') : sec.toFixed(0);
    return `${formatted} ${dict.units.sec}`;
  }
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec
    ? `${mins} ${dict.units.min} ${remSec} ${dict.units.sec}`
    : `${mins} ${dict.units.min}`;
}

export function formatBytes(bytes: number, dict: Dictionary): string {
  if (bytes < 1024) return `${bytes} ${dict.units.bytes}`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} ${dict.units.kib}`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2).replace(/\.00$/, '')} ${dict.units.mib}`;
}

export function getCaseSafeTitle(
  group: Pick<CommandGroup, 'cmd' | 'number'>,
  customLabel: string,
  isDemo: boolean,
  dict: Dictionary
): string {
  const trimmed = customLabel.trim();
  if (isDemo) {
    return trimmed ? `${group.cmd} (${trimmed})` : group.cmd;
  }
  return trimmed
    ? `${dict.units.commandPrefix} ${group.number} · ${trimmed}`
    : `${dict.units.commandPrefix} ${group.number}`;
}

export function classificationToBadge(
  classification: CaseClassification
): HandoffCaseBadge {
  switch (classification) {
    case 'repeated_error':
    case 'single_error_repeat':
      return 'repeated_error';
    case 'regressed_after_success':
      return 'regressed_after_success';
    case 'cross_branch_unconfirmed':
      return 'cross_branch_unconfirmed';
    case 'different_errors':
      return 'different_errors';
    case 'recovered_after_error':
      return 'recovered_after_error';
    case 'unknown_latest':
      return 'unknown_latest';
    case 'canceled_latest':
      return 'canceled_latest';
    case 'routine_success':
      return 'routine_success';
    case 'single_run':
      return 'single_run';
  }
}

export type SemanticTone = 'success' | 'error' | 'warning' | 'neutral';

export function getStatusTone(status: RunStatus): SemanticTone {
  switch (status) {
    case 'ok':
      return 'success';
    case 'error':
      return 'error';
    case 'unknown':
      return 'warning';
    case 'canceled':
      return 'neutral';
  }
}

export function getFreshnessTone(freshness: CheckFreshness): SemanticTone {
  switch (freshness) {
    case 'needs_attention':
      return 'error';
    case 'different_branch':
    case 'different_commit':
      return 'warning';
    case 'matches_known_version':
      return 'success';
    case 'same_branch_commit_unknown':
    case 'version_unknown':
      return 'neutral';
  }
}

function pluralRuWord(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const d = abs % 10;
  if (abs >= 11 && abs <= 14) return many;
  if (d === 1) return one;
  if (d >= 2 && d <= 4) return few;
  return many;
}

export function buildWhyInReport(
  group: CommandGroup,
  locale: Locale,
  includeMatches = true
): string {
  const parts: string[] = [];
  if (group.errorClusters.length >= 2) {
    parts.push(
      locale === 'en'
        ? `Recorded ${group.clusterCount} separate matching error groups.`
        : `В журнале ${group.clusterCount} ${pluralRuWord(group.clusterCount, 'отдельная группа', 'отдельные группы', 'отдельных групп')} совпавших ошибок.`
    );
  } else if (group.match && includeMatches) {
    parts.push(
      locale === 'en'
        ? `Matching error output across ${group.matchedErrorCount} runs.`
        : `Совпадение текста ошибки в ${group.matchedErrorCount} запусках.`
    );
  } else if (group.distinctErrorCount > 1) {
    parts.push(
      locale === 'en'
        ? 'Multiple differing error outputs recorded.'
        : 'В журнале несколько разных ошибок.'
    );
  }
  if (group.classification === 'cross_branch_unconfirmed') {
    parts.push(
      locale === 'en'
        ? 'The passing run happened on a different Git branch and does not confirm a fix on the branch where this command failed.'
        : 'Успешный запуск прошёл на другой ветке Git и не подтверждает исправление для ветки, на которой произошла ошибка.'
    );
  } else if (
    group.recoveryBranchComparison === 'unknown' &&
    group.recoveryBranchMissingSide === 'pass'
  ) {
    parts.push(
      locale === 'en'
        ? 'The latest run passed, but its Git branch is missing in the logs — neither branch match nor difference with the failing run can be confirmed.'
        : 'Последний запуск прошёл успешно, но его ветка не указана в журнале — нельзя подтвердить ни совпадение, ни различие с веткой ошибки.'
    );
  } else if (
    group.recoveryBranchComparison === 'unknown' &&
    group.recoveryBranchMissingSide === 'error'
  ) {
    parts.push(
      locale === 'en'
        ? 'The latest run passed, but the Git branch of the earlier failing run is missing in the logs — neither branch match nor difference can be confirmed.'
        : 'Последний запуск прошёл успешно, но ветка более ранней ошибки не указана в журнале — нельзя подтвердить ни совпадение, ни различие веток.'
    );
  }
  if (group.hasParallelRuns) {
    parts.push(
      locale === 'en'
        ? 'Some runs overlapped in time.'
        : 'Часть запусков выполнялась параллельно.'
    );
  }
  if (group.hasTruncatedError || group.hasTooLargeError) {
    parts.push(
      locale === 'en'
        ? 'Some error output was truncated and excluded from matching.'
        : 'Часть вывода усечена и исключена из сравнения.'
    );
  }
  if (group.hasEmptyError) {
    parts.push(
      locale === 'en'
        ? 'Some failed runs have empty error output.'
        : 'Для части ошибок нет текста вывода.'
    );
  }
  if (group.successBetweenFailures) {
    parts.push(
      locale === 'en'
        ? 'A passing run occurred between failures.'
        : 'Между ошибками был успешный запуск.'
    );
  }
  return parts.join(' ');
}

export function buildNextStepSummary(
  group: CommandGroup,
  locale: Locale
): string {
  if (
    group.classification === 'cross_branch_unconfirmed' ||
    group.successOnDifferentBranch
  ) {
    return locale === 'en'
      ? 'Confirm the target branch and re-run only this command if needed — passing on a different branch does not confirm a fix for the failing branch.'
      : 'Уточните целевую ветку и при необходимости повторите только эту команду — успех на другой ветке не подтверждает исправление для ветки, где была ошибка.';
  }
  if (
    group.recoveryBranchComparison === 'unknown' &&
    (group.recoveryBranchMissingSide === 'pass' ||
      group.recoveryBranchMissingSide === 'error')
  ) {
    return locale === 'en'
      ? 'Confirm the target branch and verify whether the passing run applies to it before relying on this result.'
      : 'Уточните целевую ветку и проверьте, относится ли успешный запуск к нужной ветке, прежде чем опираться на этот результат.';
  }
  switch (group.last.status) {
    case 'error':
      return group.regressedAfterSuccess
        ? locale === 'en'
          ? 'Compare changes made since the last passing run.'
          : 'Сравните изменения с момента последнего успешного запуска.'
        : group.match
          ? locale === 'en'
            ? 'Inspect the root cause and file changes between attempts before re-running.'
            : 'Проверьте причину ошибки и изменения между попытками, прежде чем запускать команду снова.'
          : locale === 'en'
            ? 'Inspect the latest failure output and check which files changed.'
            : 'Изучите ошибку последнего запуска и проверьте, какие файлы изменились.';
    case 'unknown':
      return locale === 'en'
        ? 'Verify the actual outcome in the logs; the process may still be running in the background.'
        : 'Проверьте результат в журнале. Процесс мог остаться в фоне.';
    case 'canceled':
      return locale === 'en'
        ? 'The latest run was canceled. Confirm whether the command needs to be re-run.'
        : 'Последний запуск отменён. Уточните, нужно ли повторить команду.';
    case 'ok':
      if (
        group.freshness === 'different_branch' ||
        group.freshness === 'different_commit'
      ) {
        return locale === 'en'
          ? 'This check passed on an older branch or commit. Re-run it on the current code version if needed.'
          : 'Проверка устарела относительно последнего известного состояния кода. При необходимости повторите её на текущей версии.';
      }
      return locale === 'en'
        ? 'The command passed. Verify it covers the target scenario and check for uncommitted changes.'
        : 'Команда прошла успешно. Проверьте, охватывает ли она всю задачу и нет ли незафиксированных правок.';
  }
}

export function getRunModelChanges(runs: readonly RunEvent[]): boolean[] {
  let prevModel: string | null = null;
  return runs.map((run) => {
    if (!run.model) return false;
    const changed = prevModel !== null && prevModel !== run.model;
    prevModel = run.model;
    return changed;
  });
}

export function quantity(
  n: number,
  locale: Locale,
  one: string,
  few: string,
  many: string
): string {
  if (locale === 'en') {
    return `${n} ${n === 1 ? one : many}`;
  }
  const abs = Math.abs(n);
  const d = abs % 10;
  const word =
    abs % 100 >= 11 && abs % 100 <= 14
      ? many
      : d === 1
        ? one
        : d >= 2 && d <= 4
          ? few
          : many;
  return `${n} ${word}`;
}

export function formatSessions(
  n: number,
  dict: Dictionary,
  locale: Locale
): string {
  return quantity(
    n,
    locale,
    dict.units.sessionOne,
    dict.units.sessionFew,
    dict.units.sessionMany
  );
}

export function formatRuns(
  n: number,
  dict: Dictionary,
  locale: Locale
): string {
  return quantity(
    n,
    locale,
    dict.units.runOne,
    dict.units.runFew,
    dict.units.runMany
  );
}

export function formatAgents(
  n: number,
  dict: Dictionary,
  locale: Locale
): string {
  return quantity(
    n,
    locale,
    dict.units.agentOne,
    dict.units.agentFew,
    dict.units.agentMany
  );
}

export function formatFiles(
  n: number,
  dict: Dictionary,
  locale: Locale
): string {
  return quantity(
    n,
    locale,
    dict.units.fileOne,
    dict.units.fileFew,
    dict.units.fileMany
  );
}

export function formatErrorClusters(
  n: number,
  dict: Dictionary,
  locale: Locale
): string {
  return quantity(
    n,
    locale,
    dict.units.errorClusterOne,
    dict.units.errorClusterFew,
    dict.units.errorClusterMany
  );
}

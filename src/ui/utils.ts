/* SPDX-License-Identifier: MPL-2.0 */
import {
  formatUsd,
  type CcusageAggregateMetrics,
  type CcusageDetectedShape,
  type CcusageParseErrorCode,
  type CcusageSessionRow,
} from '../ccusage/index';
import type {
  CaseClassification,
  CheckFreshness,
  CommandGroup,
  RunEvent,
  RunStatus,
  VerifiedCheckRef,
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

export function isUnconfirmedRecoveryBranch(
  group: Pick<
    CommandGroup,
    'recoveryBranchComparison' | 'recoveryBranchMissingSide'
  >
): boolean {
  return (
    group.recoveryBranchComparison === 'unknown' &&
    (group.recoveryBranchMissingSide === 'pass' ||
      group.recoveryBranchMissingSide === 'error')
  );
}

export function isAmbiguousOrderGroup(
  group: Pick<CommandGroup, 'hasAmbiguousOrder' | 'classification'>
): boolean {
  return (
    Boolean(group.hasAmbiguousOrder) ||
    group.classification === 'ambiguous_order'
  );
}

export function hasUnlinkedCwdMismatch(
  item: Pick<CommandGroup, 'unlinkedCwdMismatch'>
): boolean {
  return Boolean(item.unlinkedCwdMismatch && item.unlinkedCwdMismatch.count > 0);
}

/**
 * Bidirectionally localizes structured adapter log references between RU and EN,
 * including arrow-joined ranges such as "Line 1 → Line 2".
 */
export function formatLogRef(ref: string, locale: Locale): string {
  if (!ref) return ref;
  const formatPart = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    if (locale === 'en') {
      const lineRu = /^Строка\s+(\d+)$/i.exec(trimmed);
      if (lineRu) return `Line ${lineRu[1]}`;
      const msgPartRu = /^Сообщение\s+(\d+)\s*·\s*часть\s+(\d+)$/i.exec(trimmed);
      if (msgPartRu) return `Message ${msgPartRu[1]} · part ${msgPartRu[2]}`;
      const msgRu = /^Сообщение\s+(\d+)$/i.exec(trimmed);
      if (msgRu) return `Message ${msgRu[1]}`;
      return raw;
    }
    const lineEn = /^Line\s+(\d+)$/i.exec(trimmed);
    if (lineEn) return `Строка ${lineEn[1]}`;
    const msgPartEn = /^Message\s+(\d+)\s*·\s*part\s+(\d+)$/i.exec(trimmed);
    if (msgPartEn) return `Сообщение ${msgPartEn[1]} · часть ${msgPartEn[2]}`;
    const msgEn = /^Message\s+(\d+)$/i.exec(trimmed);
    if (msgEn) return `Сообщение ${msgEn[1]}`;
    return raw;
  };
  if (ref.includes('→')) {
    return ref.split(/\s*→\s*/).map(formatPart).join(' → ');
  }
  return formatPart(ref);
}

export type VerifiedCheckDisplayKind =
  | 'confirmed'
  | 'branch_unknown'
  | 'different_branch'
  | 'different_commit'
  | 'cwd_mismatch_later'
  | 'cwd_mismatch_ambiguous'
  | 'unconfirmed';

export interface VerifiedCheckDisplayState {
  kind: VerifiedCheckDisplayKind;
  tone: 'success' | 'warning';
}

/**
 * Classifies how the project's last successful check should be displayed so
 * an unknown-branch, cross-branch, or cwd-mismatch pass is never shown as a confirmed fix.
 */
export function getVerifiedCheckDisplayState(
  check: VerifiedCheckRef
): VerifiedCheckDisplayState {
  if (check.ambiguousOrder) {
    return { kind: 'unconfirmed', tone: 'warning' };
  }
  if (check.unlinkedCwdMismatch && check.unlinkedCwdMismatch.count > 0) {
    return {
      kind:
        check.unlinkedCwdMismatch.chronology === 'after_latest'
          ? 'cwd_mismatch_later'
          : 'cwd_mismatch_ambiguous',
      tone: 'warning',
    };
  }
  const hasBranch =
    typeof check.gitBranch === 'string' && check.gitBranch.trim() !== '';
  if (!hasBranch) {
    return { kind: 'branch_unknown', tone: 'warning' };
  }
  if (
    check.successOnDifferentBranch ||
    check.freshness === 'different_branch'
  ) {
    return { kind: 'different_branch', tone: 'warning' };
  }
  if (check.freshness === 'different_commit') {
    return { kind: 'different_commit', tone: 'warning' };
  }
  if (
    isUnconfirmedRecoveryBranch({
      recoveryBranchComparison: check.recoveryBranchComparison ?? null,
      recoveryBranchMissingSide: check.recoveryBranchMissingSide ?? null,
    }) ||
    check.freshness === 'version_unknown'
  ) {
    return { kind: 'unconfirmed', tone: 'warning' };
  }
  return { kind: 'confirmed', tone: 'success' };
}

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
        isAmbiguousOrderGroup(group) ||
        group.classification === 'cross_branch_unconfirmed' ||
        isUnconfirmedRecoveryBranch(group) ||
        hasUnlinkedCwdMismatch(group)
      );
    case 'passedLatest':
      return (
        group.last.ok === true &&
        !isAmbiguousOrderGroup(group) &&
        group.classification !== 'cross_branch_unconfirmed' &&
        !isUnconfirmedRecoveryBranch(group) &&
        !hasUnlinkedCwdMismatch(group)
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
        isAmbiguousOrderGroup(g) ||
        g.classification === 'cross_branch_unconfirmed' ||
        isUnconfirmedRecoveryBranch(g) ||
        hasUnlinkedCwdMismatch(g)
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

export function formatHintTime(
  startedAt: number,
  locale: Locale,
  dict: Dictionary
): string {
  if (!Number.isFinite(startedAt) || startedAt <= 0) {
    return dict.units.unknownTime;
  }
  return formatTimeShort(startedAt, locale);
}

export function formatCompoundHintStatus(
  status: RunStatus,
  dict: Dictionary
): string {
  return `${dict.freshness.compoundHints.commandStatusPrefix} ${dict.statuses[status]}`;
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
    case 'ambiguous_order':
      return 'ambiguous_order';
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
  if (isAmbiguousOrderGroup(group)) {
    parts.push(
      locale === 'en'
        ? 'Equal timestamps prevent confirming whether the passing run or the failing run finished later — neither recovery nor regression is proven.'
        : 'Из-за одинаковых временных меток нельзя подтвердить, завершился ли успешный или ошибочный запуск позже — ни исправление, ни регрессия не доказаны.'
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
    if (group.passCount > 1 || Boolean(group.last.gitBranch?.trim())) {
      parts.push(
        locale === 'en'
          ? 'A subsequent passing run has no recorded Git branch in the logs — neither branch match nor difference with the failing run can be confirmed, so recovery on the original branch stays unconfirmed.'
          : 'У одного из последующих успешных запусков ветка Git не записана — нельзя подтвердить ни совпадение, ни различие с веткой ошибки, успех на исходной ветке пока не подтверждён.'
      );
    } else {
      parts.push(
        locale === 'en'
          ? 'The latest run passed, but its Git branch is unknown in the logs — neither branch match nor difference with the failing run can be confirmed, so the original check stays open.'
          : 'Последний запуск прошёл успешно, но ветка неизвестна — нельзя подтвердить ни совпадение, ни различие с веткой ошибки, исходная проверка не закрыта.'
      );
    }
  } else if (
    group.recoveryBranchComparison === 'unknown' &&
    group.recoveryBranchMissingSide === 'error'
  ) {
    parts.push(
      locale === 'en'
        ? 'The latest run passed, but the Git branch of the earlier failing run is unknown in the logs — neither branch match nor difference can be confirmed, so the original check stays open.'
        : 'Последний запуск прошёл успешно, но ветка более ранней ошибки неизвестна — нельзя подтвердить ни совпадение, ни различие веток, исходная проверка не закрыта.'
    );
  }
  if (group.unlinkedCwdMismatch && group.unlinkedCwdMismatch.count > 0) {
    const mismatch = group.unlinkedCwdMismatch;
    const isCheck = group.isVerificationCheck;
    const refsText = mismatch.refs
      .map((ref) =>
        locale === 'en'
          ? `File ${ref.fileSlot} · ${formatLogRef(ref.callRef, 'en')}`
          : `Файл ${ref.fileSlot} · ${formatLogRef(ref.callRef, 'ru')}`
      )
      .join(', ');
    if (locale === 'en') {
      const noun = isCheck ? 'check' : 'command';
      if (mismatch.chronology === 'after_latest') {
        parts.push(
          `Only the previous confirmed run is known in this directory. Later request(s) for the same ${noun} (${refsText}) only matched response(s) under a different working directory and cannot be linked here.`
        );
      } else {
        parts.push(
          `Unlinked request(s) for the same ${noun} (${refsText}) only matched response(s) under a different working directory; chronology is ambiguous, so it is unknown which call ran later.`
        );
      }
    } else {
      const nounGen = isCheck ? 'той же проверки' : 'той же команды';
      const nounAcc = isCheck ? 'та же проверка' : 'та же команда';
      if (mismatch.chronology === 'after_latest') {
        parts.push(
          mismatch.count > 1
            ? `В этой папке известен только результат предыдущего подтверждённого запуска. Позже зафиксированы запросы ${nounGen} (${refsText}), но ответ для них пришёл с другой рабочей папкой — результат нельзя связать с этой папкой.`
            : `В этой папке известен только результат предыдущего подтверждённого запуска. Позже запрошена ${nounAcc} (${refsText}), но ответ пришёл с другой рабочей папкой — результат нельзя связать с этой папкой.`
        );
      } else {
        parts.push(
          `Есть несопоставленные запросы ${nounGen} (${refsText}) с ответом под другой рабочей папкой; хронология неоднозначна — нельзя утверждать, какой вызов был позже.`
        );
      }
    }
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
  if (isAmbiguousOrderGroup(group)) {
    return locale === 'en'
      ? 'Equal timestamps make the order of passing and failing runs unconfirmed — neither recovery nor regression is proven. Re-run this command to confirm the current state.'
      : 'Из-за одинаковых временных меток порядок успешного и ошибочного запусков не подтверждён — ни исправление, ни регрессия не доказаны. Повторите эту команду, чтобы подтвердить текущее состояние.';
  }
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
  if (group.last.status === 'ok' && hasUnlinkedCwdMismatch(group)) {
    return group.unlinkedCwdMismatch?.chronology === 'after_latest'
      ? locale === 'en'
        ? 'Only the prior passing run is known in this directory; a later call only matched a response under a different working directory. Inspect the source log and re-run this command in the target directory if needed.'
        : 'В этой папке известен только предыдущий успешный запуск; более поздний вызов совпал только с ответом под другой рабочей папкой. Проверьте исходный журнал и при необходимости повторите команду в целевой папке.'
      : locale === 'en'
        ? 'An unlinked call only matched a response under a different working directory and order is ambiguous. Inspect the source log and re-run this command in the target directory if needed.'
        : 'Есть несопоставленный вызов с ответом под другой рабочей папкой, и порядок неоднозначен. Проверьте исходный журнал и при необходимости повторите команду в целевой папке.';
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
          ? 'This check passed on a different branch or commit than recorded later in the logs. Re-run it on the current code version if needed.'
          : 'Позже в журналах зафиксирована другая ветка или коммит. При необходимости повторите проверку на текущей версии.';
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

export type DemoMode = 'atlas' | 'priority_tutorial' | 'none';

export type OsKey = 'macos' | 'linux' | 'windows';

export const OS_KEYS: readonly OsKey[] = ['macos', 'linux', 'windows'] as const;

export const CCUSAGE_COMMAND_STANDARD =
  'ccusage session --offline --json > ccusage-session.json';

export const CCUSAGE_COMMAND_NO_COST =
  'ccusage session --offline --json --no-cost > ccusage-tokens.json';

export const PRO_FEEDBACK_EMAIL = 'ivangutenko.dev@gmail.com';

export interface CcusageImportError {
  fileName: string;
  errorCode: CcusageParseErrorCode;
  detectedShape: CcusageDetectedShape;
  keptPreviousName: string | null;
}

export interface DecodedFileText {
  ok: boolean;
  text: string;
  encodingError: boolean;
  readError: boolean;
}

export function detectInitialOs(): OsKey {
  if (typeof navigator === 'undefined') return 'linux';
  const ua = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`.toLowerCase();
  if (ua.includes('win')) return 'windows';
  if (ua.includes('mac')) return 'macos';
  return 'linux';
}

export async function readFileUtf8Strict(file: File): Promise<DecodedFileText> {
  try {
    if (typeof file.arrayBuffer === 'function') {
      const buf = await file.arrayBuffer();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      return {
        ok: true,
        text: decoder.decode(buf),
        encodingError: false,
        readError: false,
      };
    }
    const text = await file.text();
    return {
      ok: true,
      text,
      encodingError: false,
      readError: false,
    };
  } catch (err) {
    if (err instanceof TypeError) {
      return {
        ok: false,
        text: '',
        encodingError: true,
        readError: false,
      };
    }
    return {
      ok: false,
      text: '',
      encodingError: false,
      readError: true,
    };
  }
}

export function formatCcusageErrorDetail(
  error: CcusageImportError,
  dict: Dictionary
): string {
  if (error.errorCode === 'unsupported_shape') {
    return (
      dict.ccusage.shapeHints[error.detectedShape] ||
      dict.ccusage.errorCodes.unsupported_shape
    );
  }
  return dict.ccusage.errorCodes[error.errorCode];
}

export interface FormattedUsdSummary {
  text: string;
  tone: SemanticTone;
  isPartial: boolean;
  showZeroCaveat: boolean;
  pricedCount: number;
}

export function formatCcusageUsdSummary(
  agg: CcusageAggregateMetrics,
  dict: Dictionary
): FormattedUsdSummary {
  const pricedCount = agg.pricedSessionCount;
  if (agg.matchedSessionCount === 0) {
    return {
      text: '—',
      tone: 'neutral',
      isPartial: false,
      showZeroCaveat: false,
      pricedCount: 0,
    };
  }

  if (agg.usdCoverage === 'full' && agg.usdTotal !== null) {
    return {
      text: formatUsd(agg.usdTotal),
      tone: 'neutral',
      isPartial: false,
      showZeroCaveat: false,
      pricedCount,
    };
  }

  if (agg.usdCoverage === 'zero_with_tokens') {
    return {
      text: dict.ccusage.usdZeroWithTokens,
      tone: 'warning',
      isPartial: false,
      showZeroCaveat: true,
      pricedCount: 0,
    };
  }

  if (agg.usdCoverage === 'partial' && agg.usdTotal !== null) {
    return {
      text: `${formatUsd(agg.usdTotal)} (${dict.ccusage.usdPartialTag} · ${pricedCount}/${agg.matchedSessionCount} ${dict.ccusage.pricedOfMatchedSuffix})`,
      tone: 'warning',
      isPartial: true,
      showZeroCaveat: agg.zeroCostWithTokensSessionCount > 0,
      pricedCount,
    };
  }

  if (agg.omittedCostSessionCount > 0 && agg.unpricedSessionCount === 0) {
    return {
      text: dict.ccusage.usdOmitted,
      tone: 'neutral',
      isPartial: false,
      showZeroCaveat: false,
      pricedCount: 0,
    };
  }

  return {
    text: dict.ccusage.usdUnpriced,
    tone: 'warning',
    isPartial: false,
    showZeroCaveat: false,
    pricedCount: 0,
  };
}

export function formatCcusageRowUsd(
  row: CcusageSessionRow,
  dict: Dictionary
): string {
  switch (row.costState) {
    case 'priced':
      return row.totalCost !== null ? formatUsd(row.totalCost) : '—';
    case 'partial_unpriced':
      return row.totalCost !== null
        ? `${formatUsd(row.totalCost)} (${dict.ccusage.usdPartialTag})`
        : dict.ccusage.usdUnpriced;
    case 'unpriced':
      return dict.ccusage.usdUnpriced;
    case 'omitted':
      return dict.ccusage.usdOmitted;
    case 'zero_with_tokens':
      return dict.ccusage.usdZeroWithTokens;
  }
}

export function formatActivityRange(
  earliest: string | null,
  latest: string | null,
  locale: Locale
): string | null {
  if (!earliest && !latest) return null;
  const fmt = (iso: string) => {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return iso;
    return new Date(ts).toLocaleString(getIntlLocale(locale), {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };
  if (earliest && latest && earliest !== latest) {
    return `${fmt(earliest)} — ${fmt(latest)}`;
  }
  return fmt(earliest ?? latest ?? '');
}

export type ProWorkflowKey = 'detectNew' | 'priorityQueue' | 'handoffDiff';
export type ProWillingnessKey = 'unspecified' | 'consider' | 'lower' | 'freeOnly';

export function buildProInterestText(params: {
  dict: Dictionary;
  selectedWorkflows: readonly ProWorkflowKey[];
  willingness: ProWillingnessKey;
}): string {
  const { dict, selectedWorkflows, willingness } = params;
  const workflowLabels =
    selectedWorkflows.length > 0
      ? selectedWorkflows.map((k) => dict.proInterest.workflowOptions[k]).join('; ')
      : dict.proInterest.textWorkflowNone;
  const willingnessLabel = dict.proInterest.willingnessOptions[willingness];

  return [
    dict.proInterest.textHeader,
    `${dict.proInterest.textWorkflowPrefix}: ${workflowLabels}`,
    `${dict.proInterest.textWillingnessPrefix}: ${willingnessLabel}`,
    dict.proInterest.textFooterNote,
  ].join('\n');
}

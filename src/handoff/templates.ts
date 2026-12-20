/* SPDX-License-Identifier: MPL-2.0 */
import type { AnalysisReport, CheckFreshness, CommandGroup, RunStatus } from '../core/types';
import type { Locale } from '../i18n/index';
import { buildCaseFactBundle, buildReportFactBundle } from './facts';
import type {
  HandoffFactBundle,
  HandoffPresetId,
  HandoffSelectionState,
  SafeCaseFact,
  SafeCheckRow,
  SafeCompoundCheckHintSummary,
  SafeVerifiedCheckFact,
} from './types';

function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const mod10 = abs % 10;
  if (abs >= 11 && abs <= 19) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text[0]!.toUpperCase() + text.slice(1);
}

function withTrailingPeriod(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function pluralTimes(n: number, locale: Locale): string {
  if (locale === 'en') {
    return `${n} ${n === 1 ? 'time' : 'times'}`;
  }
  return `${n} ${pluralRu(n, 'раз', 'раза', 'раз')}`;
}

function pluralTimesAdverbRu(n: number): string {
  if (n === 2) return 'дважды';
  if (n === 3) return 'трижды';
  return pluralTimes(n, 'ru');
}

function pluralRuns(n: number, locale: Locale): string {
  if (locale === 'en') {
    return `${n} ${n === 1 ? 'run' : 'runs'}`;
  }
  return `${n} ${pluralRu(n, 'запуск', 'запуска', 'запусков')}`;
}

function pluralRecords(n: number, locale: Locale): string {
  if (locale === 'en') {
    return `${n} ${n === 1 ? 'record' : 'records'}`;
  }
  return `${n} ${pluralRu(n, 'запись', 'записи', 'записей')}`;
}

function pluralSessionsLocative(n: number, locale: Locale): string {
  if (locale === 'en') {
    return `${n} ${n === 1 ? 'session' : 'sessions'}`;
  }
  return `${n} ${pluralRu(n, 'сессии', 'сессиях', 'сессиях')}`;
}

function formatSessionScopeEn(n: number): string {
  return n === 1 ? 'in 1 session' : `across ${n} sessions`;
}

function pluralFailedRuns(n: number, locale: Locale): string {
  if (locale === 'en') {
    return `${n} failed ${n === 1 ? 'run' : 'runs'}`;
  }
  return `${n} ${pluralRu(n, 'неудачный запуск', 'неудачных запуска', 'неудачных запусков')}`;
}

function pluralFailedRunsGenitiveRu(n: number): string {
  return `${n} ${pluralRu(n, 'неудачного запуска', 'неудачных запусков', 'неудачных запусков')}`;
}

function pluralErrors(n: number, locale: Locale): string {
  if (locale === 'en') {
    return `${n} ${n === 1 ? 'error' : 'errors'}`;
  }
  return `${n} ${pluralRu(n, 'ошибка', 'ошибки', 'ошибок')}`;
}

function pluralSeparateGroupsRu(n: number): string {
  return `${n} ${pluralRu(n, 'отдельная группа', 'отдельные группы', 'отдельных групп')}`;
}

function recordedPrefixFemRu(n: number): string {
  return pluralRu(n, 'Зафиксирована', 'Зафиксированы', 'Зафиксировано');
}

function recordedPrefixMascRu(n: number): string {
  return pluralRu(n, 'Зафиксирован', 'Зафиксировано', 'Зафиксировано');
}

function formatLabelAccusativeRu(
  item: Pick<SafeCaseFact, 'customLabel' | 'groupNumber'>
): string {
  if (item.customLabel) {
    return `проверку «${item.customLabel}» (команда ${item.groupNumber})`;
  }
  return `команду ${item.groupNumber}`;
}

function formatLabelGenitiveRu(
  item: Pick<SafeCaseFact, 'customLabel' | 'groupNumber'>
): string {
  if (item.customLabel) {
    return `проверки «${item.customLabel}» (команда ${item.groupNumber})`;
  }
  return `команды ${item.groupNumber}`;
}

function hasUnknownRecoveryBranch(
  c: Pick<SafeCaseFact, 'recoveryBranchComparison' | 'recoveryBranchMissingSide'>
): boolean {
  return (
    c.recoveryBranchComparison === 'unknown' &&
    (c.recoveryBranchMissingSide === 'pass' || c.recoveryBranchMissingSide === 'error')
  );
}

function hasUnknownRegressionBranch(
  c: Pick<SafeCaseFact, 'regressionBranchComparison' | 'regressionBranchMissingSide'>
): boolean {
  return (
    c.regressionBranchComparison === 'unknown' &&
    (c.regressionBranchMissingSide === 'pass' || c.regressionBranchMissingSide === 'error')
  );
}

function hasCwdMismatch(
  item: Pick<SafeCaseFact, 'unlinkedCwdMismatchCount'>
): boolean {
  return (item.unlinkedCwdMismatchCount ?? 0) > 0;
}

function cwdMismatchSentence(
  c: Pick<
    SafeCaseFact,
    'unlinkedCwdMismatchCount' | 'unlinkedCwdMismatchChronology' | 'isVerificationCheck'
  >,
  locale: Locale
): string {
  const count = c.unlinkedCwdMismatchCount ?? 0;
  if (count <= 0) return '';
  const isCheck = c.isVerificationCheck;
  if (locale === 'en') {
    const noun = isCheck ? 'check' : 'command';
    if (c.unlinkedCwdMismatchChronology === 'after_latest') {
      return count > 1
        ? `Only the previous run's result is known in this directory; later ${count} request(s) for the same ${noun} only matched response(s) under a different working directory and cannot be linked here (neither pass nor failure of those calls is claimed).`
        : `Only the previous run's result is known in this directory; the same ${noun} was requested later, and its response recorded a different working directory, so the result cannot be linked to this directory (neither pass nor failure of that later call is claimed).`;
    }
    return `An unlinked request (${count}) for the same ${noun} only matched response(s) under a different working directory; chronology is ambiguous, so it is unknown which call ran later or what the unlinked call returned.`;
  }
  const nounGen = isCheck ? 'той же проверки' : 'той же команды';
  const nounAcc = isCheck ? 'та же проверка' : 'та же команда';
  if (c.unlinkedCwdMismatchChronology === 'after_latest') {
    return count > 1
      ? `В этой папке известен только результат предыдущего запуска; позже ${pluralRu(count, 'зафиксирован', 'зафиксировано', 'зафиксировано')} ещё ${count} ${pluralRu(count, 'запрос', 'запроса', 'запросов')} ${nounGen}, но ответ для них пришёл с другой рабочей папкой — результат нельзя связать с этой папкой (успех или ошибка этих вызовов не утверждается).`
      : `В этой папке известен только результат предыдущего запуска; позже запрошена ${nounAcc}, но ответ пришёл с другой рабочей папкой — результат нельзя связать с этой папкой (успех или ошибка более позднего вызова не утверждается).`;
  }
  return `Также ${pluralRu(count, 'зафиксирован', 'зафиксировано', 'зафиксировано')} ${count} ${pluralRu(count, 'несопоставленный запрос', 'несопоставленных запроса', 'несопоставленных запросов')} ${nounGen} с ответом под другой рабочей папкой; хронология неоднозначна — нельзя утверждать, какой вызов был позже или каков его итог.`;
}

function cwdMismatchShortNote(
  item: Pick<SafeCheckRow, 'unlinkedCwdMismatchCount' | 'unlinkedCwdMismatchChronology'> & {
    isVerificationCheck?: boolean;
  },
  locale: Locale
): string {
  if ((item.unlinkedCwdMismatchCount ?? 0) <= 0) return '';
  const isCheck = item.isVerificationCheck !== false;
  if (item.unlinkedCwdMismatchChronology === 'after_latest') {
    return locale === 'en'
      ? isCheck
        ? 'same check requested later; result cannot be linked to this directory'
        : 'same command requested later; result cannot be linked to this directory'
      : isCheck
        ? 'позже запрошена та же проверка; результат нельзя связать с этой папкой'
        : 'позже запрошена та же команда; результат нельзя связать с этой папкой';
  }
  return locale === 'en'
    ? 'unlinked call under differing working directory (order ambiguous)'
    : 'несопоставленный вызов с другой папкой (порядок неясен)';
}

function statusLabel(status: RunStatus, locale: Locale): string {
  if (locale === 'en') {
    switch (status) {
      case 'ok':
        return 'passed';
      case 'error':
        return 'error';
      case 'canceled':
        return 'canceled';
      case 'unknown':
        return 'unconfirmed result';
    }
  }
  switch (status) {
    case 'ok':
      return 'успех';
    case 'error':
      return 'ошибка';
    case 'canceled':
      return 'отменено';
    case 'unknown':
      return 'результат не подтверждён';
  }
}

function freshnessLabel(freshness: CheckFreshness, locale: Locale): string {
  if (locale === 'en') {
    switch (freshness) {
      case 'needs_attention':
        return 'needs attention';
      case 'different_branch':
        return 'different branch';
      case 'different_commit':
        return 'different commit';
      case 'same_branch_commit_unknown':
        return 'same branch, commit unknown';
      case 'matches_known_version':
        return 'matches known code version';
      case 'version_unknown':
        return 'code version unknown';
    }
  }
  switch (freshness) {
    case 'needs_attention':
      return 'требует внимания';
    case 'different_branch':
      return 'другая ветка';
    case 'different_commit':
      return 'другой коммит';
    case 'same_branch_commit_unknown':
      return 'та же ветка, коммит неизвестен';
    case 'matches_known_version':
      return 'совпадает известная версия кода';
    case 'version_unknown':
      return 'версия кода неизвестна';
  }
}

function formatAmbiguousFreshnessLabel(
  freshness: CheckFreshness,
  hasAmbiguity: boolean,
  locale: Locale
): string {
  if (hasAmbiguity && freshness === 'matches_known_version') {
    return locale === 'en'
      ? 'latest run: matches known code version'
      : 'последний запуск: совпадает известная версия кода';
  }
  if (hasAmbiguity && freshness === 'same_branch_commit_unknown') {
    return locale === 'en'
      ? 'latest run: latest known branch, commit unknown'
      : 'последний запуск: последняя известная ветка, коммит неизвестен';
  }
  return freshnessLabel(freshness, locale);
}

function formatClusterList(c: SafeCaseFact, locale: Locale): string {
  return c.errorClusters
    .map((cl) =>
      locale === 'en'
        ? `group #${cl.id} (${pluralRuns(cl.count, 'en')})`
        : `группа №${cl.id} (${pluralTimes(cl.count, 'ru')})`
    )
    .join(', ');
}

function verifiedCheckCaveatSuffix(
  vc: SafeVerifiedCheckFact,
  locale: Locale
): string {
  if (vc.ambiguousOrder) {
    return locale === 'en'
      ? ' — conflicting equal-timestamp outcomes, order unconfirmed'
      : ' — конфликтующие исходы с одинаковым временем, порядок не подтверждён';
  }
  if (!vc.branchKnown) {
    return locale === 'en'
      ? ' — branch unknown, relevance unconfirmed'
      : ' — ветка неизвестна, актуальность не подтверждена';
  }
  if (vc.successOnDifferentBranch || vc.freshness === 'different_branch') {
    return locale === 'en'
      ? ' — different branch, relevance unconfirmed'
      : ' — другая ветка, актуальность не подтверждена';
  }
  if (vc.freshness === 'different_commit') {
    return locale === 'en'
      ? ' — different commit, relevance unconfirmed'
      : ' — другой коммит, актуальность не подтверждена';
  }
  if (
    hasUnknownRecoveryBranch(vc) ||
    vc.freshness === 'version_unknown'
  ) {
    return locale === 'en'
      ? ' — relevance unconfirmed'
      : ' — актуальность не подтверждена';
  }
  if (vc.unlinkedCwdMismatchChronology === 'after_latest') {
    return locale === 'en'
      ? ' — only prior run known; same check requested later with differing working directory'
      : ' — известен только предыдущий запуск; позже запрошена та же проверка с другой рабочей папкой';
  }
  if (vc.unlinkedCwdMismatchChronology === 'ambiguous') {
    return locale === 'en'
      ? ' — unlinked call with differing working directory (order ambiguous)'
      : ' — несопоставленный вызов с другой рабочей папкой (порядок неясен)';
  }
  return '';
}

function branchConfirmationSuffix(
  item: Pick<
    SafeCheckRow,
    | 'successOnDifferentBranch'
    | 'recoveryBranchComparison'
    | 'recoveryBranchMissingSide'
    | 'unlinkedCwdMismatchCount'
    | 'unlinkedCwdMismatchChronology'
  > & {
    freshness?: CheckFreshness | null;
    passCount?: number;
    isVerificationCheck?: boolean;
  },
  locale: Locale,
  hasMultiplePasses = false
): string {
  if (item.successOnDifferentBranch) {
    return locale === 'en'
      ? 'fix not confirmed on the failing branch'
      : 'исправление для ветки с ошибкой не подтверждено';
  }
  if (item.recoveryBranchComparison === 'unknown') {
    if (item.recoveryBranchMissingSide === 'pass') {
      const multiOrKnownLatest =
        hasMultiplePasses ||
        (item.passCount ?? 0) > 1 ||
        (item.freshness != null &&
          item.freshness !== 'version_unknown' &&
          item.freshness !== 'needs_attention');
      if (multiOrKnownLatest) {
        return locale === 'en'
          ? 'a subsequent passing run has no recorded branch; branch match/difference unconfirmed'
          : 'у одного из последующих успешных запусков ветка не записана; совпадение или различие веток не подтверждено';
      }
      return locale === 'en'
        ? 'passing run branch unknown; branch match/difference unconfirmed'
        : 'ветку успешного запуска установить нельзя; совпадение или различие веток не подтверждено';
    }
    if (item.recoveryBranchMissingSide === 'error') {
      return locale === 'en'
        ? 'failing run branch unknown; branch match/difference unconfirmed'
        : 'ветку запуска с ошибкой установить нельзя; совпадение или различие веток не подтверждено';
    }
  }
  if ((item.unlinkedCwdMismatchCount ?? 0) > 0) {
    return cwdMismatchShortNote(item, locale);
  }
  return '';
}

function describeFreshnessSentence(
  freshness: CheckFreshness,
  locale: Locale,
  hasBranchAmbiguity = false
): string {
  if (locale === 'en') {
    if (hasBranchAmbiguity && freshness === 'matches_known_version') {
      return 'Latest run freshness: matches known code version in the logs, though uncommitted local changes cannot be ruled out.';
    }
    if (hasBranchAmbiguity && freshness === 'same_branch_commit_unknown') {
      return 'Latest run freshness: matches the latest known branch in the logs, though commit is unknown and uncommitted local changes cannot be ruled out.';
    }
    switch (freshness) {
      case 'needs_attention':
        return 'Check relevance: needs attention because the latest run did not pass.';
      case 'different_branch':
        return 'Check relevance: passed on a different branch than the latest known project state (uncommitted changes also cannot be ruled out).';
      case 'different_commit':
        return 'Check relevance: passed on a different commit than recorded later in the logs on this branch (commit ancestry, current HEAD, and uncommitted changes cannot be confirmed).';
      case 'same_branch_commit_unknown':
        return 'Check relevance: same branch as the latest known state, but commit is unknown and uncommitted changes cannot be ruled out.';
      case 'matches_known_version':
        return 'Check relevance: matches the latest known branch and commit, though uncommitted local changes cannot be ruled out.';
      case 'version_unknown':
        return 'Check relevance: code version is unknown; uncommitted local changes cannot be ruled out.';
    }
  }
  if (hasBranchAmbiguity && freshness === 'matches_known_version') {
    return 'Актуальность последнего запуска: в журналах совпадает известная версия кода, однако незафиксированные локальные изменения исключить нельзя.';
  }
  if (hasBranchAmbiguity && freshness === 'same_branch_commit_unknown') {
    return 'Актуальность последнего запуска: ветка совпадает с последней известной в журналах, но коммит неизвестен, а незафиксированные локальные изменения исключить нельзя.';
  }
  switch (freshness) {
    case 'needs_attention':
      return 'Актуальность проверки: требует внимания, так как последний запуск не подтверждён успехом.';
    case 'different_branch':
      return 'Актуальность проверки: выполнена на другой ветке относительно последнего известного состояния проекта (незафиксированные изменения тоже исключить нельзя).';
    case 'different_commit':
      return 'Актуальность проверки: выполнена на другом коммите, отличном от отмеченного позже в журналах этой ветки (родство коммитов, текущий HEAD и незафиксированные изменения нельзя подтвердить).';
    case 'same_branch_commit_unknown':
      return 'Актуальность проверки: ветка совпадает с последней известной, но коммит неизвестен, а незафиксированные изменения исключить нельзя.';
    case 'matches_known_version':
      return 'Актуальность проверки: совпадает известная версия кода, однако незафиксированные локальные изменения исключить нельзя.';
    case 'version_unknown':
      return 'Актуальность проверки: версия кода для проверки неизвестна; незафиксированные изменения в рабочей директории исключить нельзя.';
  }
}

function lastRunSentence(c: SafeCaseFact, locale: Locale): string {
  if (c.hasAmbiguousOrder) {
    const toolsText = [...c.agents].sort((a, b) => a.localeCompare(b)).join(', ');
    return locale === 'en'
      ? `Conflicting outcomes share equal timestamps without proven chronological order (${toolsText}), so neither recovery nor regression can be proven.`
      : `Конфликтующие исходы имеют одинаковые метки времени без доказанного порядка (${toolsText}), поэтому нельзя подтвердить ни восстановление, ни регрессию.`;
  }
  if (locale === 'en') {
    switch (c.lastStatus) {
      case 'ok':
        if (c.successOnDifferentBranch) {
          return `The subsequent passing run in ${c.lastAgent} happened on a different branch.`;
        }
        if (hasUnknownRecoveryBranch(c)) {
          if (c.recoveryBranchMissingSide === 'pass') {
            return c.passCount > 1
              ? `The latest run in ${c.lastAgent} passed. One of the subsequent passing runs had no recorded Git branch (branch could not be determined), so neither a branch match nor a branch difference with the failing run can be confirmed. Recovery on the failing branch is not yet confirmed.`
              : `The latest run in ${c.lastAgent} passed, but the branch of the passing run could not be determined (missing branch metadata in the logs), so neither a branch match nor a branch difference with the failing run can be confirmed. Recovery on the failing branch is not yet confirmed.`;
          }
          return `The latest run in ${c.lastAgent} passed, but the branch of the earlier failing run could not be determined (missing branch metadata in the logs), so neither a branch match nor a branch difference can be confirmed.`;
        }
        if (c.failCount > 0 && c.recoveryBranchComparison === 'same') {
          if (c.hasMixedBranches) {
            return `After the failure, a subsequent run passed on that same branch, and the latest run in ${c.lastAgent} passed.`;
          }
          return `The latest run in ${c.lastAgent} passed on the same branch.`;
        }
        if (hasCwdMismatch(c)) {
          return `The confirmed run in ${c.lastAgent} passed. ${cwdMismatchSentence(c, 'en')}`;
        }
        return `The latest run in ${c.lastAgent} passed.`;
      case 'error':
        return `The latest run in ${c.lastAgent} failed.`;
      case 'canceled':
        return `The latest run in ${c.lastAgent} was canceled.`;
      case 'unknown':
        return `The latest run in ${c.lastAgent} has an unconfirmed result.`;
    }
  }
  switch (c.lastStatus) {
    case 'ok':
      if (c.successOnDifferentBranch) {
        return `Последующий успешный запуск в ${c.lastAgent} выполнен на другой ветке.`;
      }
      if (hasUnknownRecoveryBranch(c)) {
        if (c.recoveryBranchMissingSide === 'pass') {
          return c.passCount > 1
            ? `Последний запуск в ${c.lastAgent} прошёл успешно. У одного из последующих успешных запусков ветка не записана, поэтому нельзя подтвердить ни совпадение, ни различие с веткой ошибки. Успех на исходной ветке пока не подтверждён.`
            : `Последний запуск в ${c.lastAgent} прошёл успешно, однако ветку успешного запуска установить нельзя (в журнале нет данных о ветке), поэтому нельзя подтвердить ни совпадение, ни различие с веткой ошибки. Успех на исходной ветке пока не подтверждён.`;
        }
        return `Последний запуск в ${c.lastAgent} прошёл успешно, однако ветку предыдущего запуска с ошибкой установить нельзя (в журнале нет данных о ветке), поэтому нельзя подтвердить ни совпадение, ни различие веток.`;
      }
      if (c.failCount > 0 && c.recoveryBranchComparison === 'same') {
        if (c.hasMixedBranches) {
          return `После ошибки зафиксирован успешный запуск на той же ветке, и последний запуск в ${c.lastAgent} прошёл успешно.`;
        }
        return `Последний запуск в ${c.lastAgent} прошёл успешно на той же ветке.`;
      }
      if (hasCwdMismatch(c)) {
        return `Подтверждённый запуск в ${c.lastAgent} прошёл успешно. ${cwdMismatchSentence(c, 'ru')}`;
      }
      return `Последний запуск в ${c.lastAgent} прошёл успешно.`;
    case 'error':
      return `Последний запуск в ${c.lastAgent} завершился ошибкой.`;
    case 'canceled':
      return `Последний запуск в ${c.lastAgent} был отменён.`;
    case 'unknown':
      return `Последний запуск в ${c.lastAgent} имеет неподтверждённый результат.`;
  }
}

function describeCaseErrors(c: SafeCaseFact, locale: Locale): string {
  const parts: string[] = [];

  if (c.errorClusters.length >= 2) {
    if (locale === 'en') {
      parts.push(
        `Recorded ${c.clusterCount} separate matching error groups: ${formatClusterList(c, 'en')}.`
      );
    } else {
      parts.push(
        `${recordedPrefixFemRu(c.clusterCount)} ${pluralSeparateGroupsRu(c.clusterCount)} совпавших ошибок: ${formatClusterList(c, 'ru')}.`
      );
    }
  } else if (c.matchedErrorCount >= 2) {
    if (c.failCount > c.matchedErrorCount) {
      parts.push(
        locale === 'en'
          ? `Out of ${c.failCount} failed runs, ${c.matchedErrorCount} ended with the same error output.`
          : `Из ${pluralFailedRunsGenitiveRu(c.failCount)} ${c.matchedErrorCount} завершились с одинаковым выводом ошибки.`
      );
    } else {
      parts.push(
        locale === 'en'
          ? `Recorded ${pluralFailedRuns(c.matchedErrorCount, 'en')} with the same error output.`
          : `${recordedPrefixMascRu(c.matchedErrorCount)} ${pluralFailedRuns(c.matchedErrorCount, 'ru')} с одинаковым выводом ошибки.`
      );
    }
  } else if (c.failCount > 0) {
    if (c.classification === 'different_errors') {
      parts.push(
        locale === 'en'
          ? `Recorded ${pluralFailedRuns(c.failCount, 'en')} with differing error outputs.`
          : `${recordedPrefixMascRu(c.failCount)} ${pluralFailedRuns(c.failCount, 'ru')} с различающимся выводом ошибки.`
      );
    } else {
      parts.push(
        locale === 'en'
          ? `Recorded ${pluralErrors(c.failCount, 'en')} without confirmed output matching.`
          : `${recordedPrefixFemRu(c.failCount)} ${pluralErrors(c.failCount, 'ru')} без подтверждённого совпадения текста.`
      );
    }
  }

  if (c.successBetweenFailures) {
    parts.push(
      locale === 'en'
        ? 'A passing run occurred between failures.'
        : 'Между неудачными запусками был успешный прогон.'
    );
  }
  if (c.regressedAfterSuccess) {
    if (hasUnknownRegressionBranch(c)) {
      parts.push(
        locale === 'en'
          ? 'An earlier passing run was recorded, though missing branch metadata prevents confirming whether it ran on the same branch as the latest failure.'
          : 'Ранее был зафиксирован успешный запуск, но из-за отсутствия данных о ветке нельзя подтвердить, относился ли он к той же ветке, что и последняя ошибка.'
      );
    } else {
      parts.push(
        locale === 'en'
          ? 'After an earlier passing run, this command failed again.'
          : 'После предыдущего успешного запуска команда снова завершилась ошибкой.'
      );
    }
  } else if (c.passedOnDifferentBranch) {
    parts.push(
      locale === 'en'
        ? 'An earlier passing run happened on a different branch.'
        : 'Предыдущий успешный запуск был выполнен на другой ветке.'
    );
  }
  if (c.hasParallelRuns) {
    parts.push(
      locale === 'en'
        ? 'Some runs overlapped in time (parallel execution).'
        : 'Часть запусков выполнялась параллельно с пересечением по времени.'
    );
  }
  if (c.hasTruncatedError || c.hasEmptyError || c.hasTooLargeError) {
    parts.push(
      locale === 'en'
        ? 'Some error outputs were empty, truncated, or oversized in the logs.'
        : 'Часть выводов ошибок пуста, усечена или слишком велика в журнале.'
    );
  }
  if (hasCwdMismatch(c) && c.lastStatus !== 'ok') {
    parts.push(cwdMismatchSentence(c, locale));
  }
  return parts.join(' ');
}

function buildCaseRecommendation(c: SafeCaseFact, locale: Locale): string {
  if (c.hasAmbiguousOrder) {
    return locale === 'en'
      ? `Re-run ${c.safeLabel} to confirm the current outcome (future check, not yet run).`
      : `Повтори ${formatLabelAccusativeRu(c)}, чтобы подтвердить текущий результат (будущая проверка, ещё не выполнена).`;
  }
  if (c.successOnDifferentBranch || hasUnknownRecoveryBranch(c)) {
    return locale === 'en'
      ? `Before re-running, confirm the target branch and current code version, then re-run only ${c.safeLabel} if needed.`
      : `Перед повторной проверкой уточни целевую ветку и актуальное состояние кода, затем при необходимости повтори только ${formatLabelAccusativeRu(c)}.`;
  }
  if (c.lastStatus === 'error') {
    return locale === 'en'
      ? 'Before re-running, check the root cause and file changes between attempts instead of repeating the same failing step unchanged.'
      : 'Перед повторным запуском проверь причину ошибки и изменения в связанных файлах между попытками, чтобы не повторять без изменений уже падавший шаг.';
  }
  if (c.lastStatus === 'unknown' || c.lastStatus === 'canceled') {
    return locale === 'en'
      ? 'Before the next step, verify the actual outcome of the unfinished or canceled run and check the state of related files.'
      : 'Перед следующим шагом уточни фактический результат незавершённого или отменённого запуска и проверь состояние связанных файлов.';
  }
  if (hasCwdMismatch(c)) {
    return locale === 'en'
      ? `Inspect the unlinked call record(s) in the source log and re-run ${c.safeLabel} in the target directory if needed to confirm the outcome (future check, not yet run).`
      : `Проверь несопоставленную запись в исходном журнале и при необходимости повтори ${formatLabelAccusativeRu(c)} в целевой папке, чтобы подтвердить результат (будущая проверка, ещё не выполнена).`;
  }
  if (c.freshness === 'different_branch' || c.freshness === 'different_commit') {
    return locale === 'en'
      ? `Check the current working tree and re-run ${c.safeLabel} on the active code version.`
      : `Проверь текущее состояние файлов и при необходимости повтори ${formatLabelAccusativeRu(c)} на актуальной версии кода.`;
  }
  return locale === 'en'
    ? 'Before relying on this pass, verify whether related files changed afterwards and whether the check covers the target scenario.'
    : 'Перед опорой на этот результат проверь, менялись ли связанные файлы после последней проверки и покрывает ли она нужный сценарий.';
}

function describeCrossBranchLatestVersionNote(
  freshness: CheckFreshness | null,
  locale: Locale
): string {
  if (locale === 'en') {
    switch (freshness) {
      case 'matches_known_version':
        return 'In the logs, the latest run matches the latest known code version.';
      case 'same_branch_commit_unknown':
        return 'In the logs, the latest run branch matches the latest known project branch, though its commit is unknown.';
      case 'different_commit':
        return 'In the logs, the latest run was recorded on a different commit of that branch.';
      case 'different_branch':
        return 'In the logs, a different project branch was recorded after that passing run.';
      default:
        return '';
    }
  }
  switch (freshness) {
    case 'matches_known_version':
      return 'В журналах версия последнего запуска совпадает с последней известной версией кода.';
    case 'same_branch_commit_unknown':
      return 'В журналах ветка последнего запуска совпадает с последней известной веткой проекта, но коммит не зафиксирован.';
    case 'different_commit':
      return 'В журналах последний запуск относится к другому коммиту на той ветке.';
    case 'different_branch':
      return 'В журналах после этого запуска уже зафиксирована другая ветка проекта.';
    default:
      return '';
  }
}

function renderSingleCrossBranchBrief(c: SafeCaseFact, locale: Locale): string[] {
  const leadSubject = capitalizeFirst(c.safeLabel);
  let leadSentence: string;
  if (locale === 'en') {
    if (c.errorClusters.length >= 2) {
      leadSentence = `${leadSubject} failed repeatedly (${c.clusterCount} separate matching error groups: ${formatClusterList(c, 'en')}).`;
    } else if (c.matchedErrorCount >= 2 && c.failCount === c.matchedErrorCount) {
      leadSentence = `${leadSubject} failed with the same error ${pluralTimes(c.matchedErrorCount, 'en')}.`;
    } else if (c.matchedErrorCount >= 2) {
      leadSentence = `${leadSubject} failed ${pluralTimes(c.failCount, 'en')} (${c.matchedErrorCount} with matching output).`;
    } else if (c.failCount === 1) {
      leadSentence = `${leadSubject} failed once.`;
    } else {
      leadSentence = `${leadSubject} failed with different errors (${pluralTimes(c.failCount, 'en')}).`;
    }

    const extraNotes: string[] = [];
    if (c.hasParallelRuns) {
      extraNotes.push('Some runs overlapped in time (parallel execution).');
    }
    if (c.hasTruncatedError || c.hasEmptyError || c.hasTooLargeError) {
      extraNotes.push('Some error outputs were empty, truncated, or oversized in the logs.');
    }

    const versionNote = describeCrossBranchLatestVersionNote(c.freshness, 'en');
    const firstParts = [
      leadSentence,
      `The subsequent passing run in ${c.lastAgent} happened on a different branch.`,
      versionNote,
      'The fix is not confirmed for the branch where the error occurred.',
      ...extraNotes,
    ].filter(Boolean);

    const secondPara = `Before re-running, confirm the target branch and current code version, then re-run only ${c.safeLabel} if needed. Uncommitted local changes also cannot be ruled out.`;
    return [firstParts.join(' '), secondPara];
  }

  if (c.errorClusters.length >= 2) {
    leadSentence = `${leadSubject} завершилась повторяющимися ошибками (${pluralSeparateGroupsRu(c.clusterCount)}: ${formatClusterList(c, 'ru')}).`;
  } else if (c.matchedErrorCount >= 2 && c.failCount === c.matchedErrorCount) {
    leadSentence = `${leadSubject} завершилась одинаковой ошибкой ${pluralTimesAdverbRu(c.matchedErrorCount)}.`;
  } else if (c.matchedErrorCount >= 2) {
    leadSentence = `${leadSubject} завершилась ошибкой ${pluralTimes(c.failCount, 'ru')} (из них ${c.matchedErrorCount} с одинаковым выводом).`;
  } else if (c.failCount === 1) {
    leadSentence = `${leadSubject} завершилась ошибкой.`;
  } else {
    leadSentence = `${leadSubject} завершилась различающимися ошибками (${pluralTimes(c.failCount, 'ru')}).`;
  }

  const extraNotes: string[] = [];
  if (c.hasParallelRuns) {
    extraNotes.push('Часть запусков выполнялась параллельно с пересечением по времени.');
  }
  if (c.hasTruncatedError || c.hasEmptyError || c.hasTooLargeError) {
    extraNotes.push('Часть выводов ошибок пуста, усечена или слишком велика в журнале.');
  }

  const versionNote = describeCrossBranchLatestVersionNote(c.freshness, 'ru');
  const firstParts = [
    leadSentence,
    `Последующий успешный запуск в ${c.lastAgent} выполнен на другой ветке.`,
    versionNote,
    'Для ветки, на которой произошла ошибка, исправление не подтверждено.',
    ...extraNotes,
  ].filter(Boolean);

  const secondPara = `Перед повторной проверкой уточни целевую ветку и актуальное состояние кода, затем при необходимости повтори только ${formatLabelAccusativeRu(c)}. Незафиксированные локальные изменения также исключить нельзя.`;
  return [firstParts.join(' '), secondPara];
}

function externalCallsNote(
  count: number | undefined,
  locale: Locale,
  dispatchErrorCount?: number
): string {
  const n = Math.max(0, Math.trunc(count ?? 0));
  if (n === 0) return '';
  const errors = Math.min(n, Math.max(0, Math.trunc(dispatchErrorCount ?? 0)));
  if (errors === 0) {
    if (locale === 'en') {
      return `Also recorded ${n} external run ${n === 1 ? 'request' : 'requests'} without confirmed completion results (queued receipt does not prove PASS/FAIL or working directory).`;
    }
    return `Дополнительно зафиксировано ${n} ${pluralRu(n, 'запрос', 'запроса', 'запросов')} внешнего запуска без подтверждённого результата (квитанция о постановке в очередь не доказывает PASS/FAIL или рабочий каталог).`;
  }
  const unconfirmed = n - errors;
  if (unconfirmed === 0) {
    if (locale === 'en') {
      return `Also recorded ${errors} external dispatch ${errors === 1 ? 'error' : 'errors'} (rejected via is_error:true; did not enter execution).`;
    }
    return `Дополнительно зафиксировано ${errors} ${pluralRu(errors, 'ошибка', 'ошибки', 'ошибок')} внешней отправки (отклонено с is_error:true; на выполнение не передано).`;
  }
  if (locale === 'en') {
    return `Also recorded ${n} external run ${n === 1 ? 'request' : 'requests'}: ${errors} dispatch ${errors === 1 ? 'error' : 'errors'} (rejected, did not enter execution) and ${unconfirmed} queued/unconfirmed ${unconfirmed === 1 ? 'request' : 'requests'} without completion results (receipt confirms dispatch only for those recorded requests, not PASS/FAIL or working directory).`;
  }
  return `Дополнительно зафиксировано ${n} ${pluralRu(n, 'запрос', 'запроса', 'запросов')} внешнего запуска: ${errors} ${pluralRu(errors, 'ошибка', 'ошибки', 'ошибок')} отправки (отклонено, не передано на выполнение) и ${unconfirmed} в очереди/без подтверждённого результата (квитанция подтверждает отправку только для этих записанных запросов, а не PASS/FAIL или рабочий каталог).`;
}

function compoundHintsNote(
  summary: SafeCompoundCheckHintSummary | null | undefined,
  locale: Locale
): string {
  if (!summary || summary.recordCount === 0) {
    return '';
  }
  const recordsText = pluralRecords(summary.recordCount, locale);
  const labels = summary.safeLabels.join(', ');
  if (summary.canceledCount === summary.recordCount) {
    return locale === 'en'
      ? `Possible checks in compound commands (${recordsText}: ${labels}): the whole command was canceled and check execution is not confirmed; only the overall command result is known and no separate check result was recorded.`
      : `Возможные проверки в составных командах (${recordsText}: ${labels}): вся команда была отменена, запуск проверки не подтверждён; известен результат всей команды, отдельный результат проверки не записан.`;
  }
  if (summary.canceledCount > 0) {
    return locale === 'en'
      ? `Possible checks in compound commands (${recordsText}: ${labels}, including ${summary.canceledCount} canceled — canceled commands do not confirm check execution): only the overall command result is known and no separate check result was recorded.`
      : `Возможные проверки в составных командах (${recordsText}: ${labels}, из них отменено: ${summary.canceledCount} — при отмене запуск проверки не подтверждён): известен результат всей команды, отдельный результат проверки не записан.`;
  }
  return locale === 'en'
    ? `Possible checks in compound commands (${recordsText}: ${labels}): only the overall command result is known and no separate check result was recorded.`
    : `Возможные проверки в составных командах (${recordsText}: ${labels}): известен результат всей команды, отдельный результат проверки не записан.`;
}

function renderBrief(bundle: HandoffFactBundle, locale: Locale): string {
  const paragraphs: string[] = [];

  if (bundle.taskGoal) {
    paragraphs.push(
      locale === 'en'
        ? `Task goal (user note): ${withTrailingPeriod(bundle.taskGoal)}`
        : `Цель задачи (пояснение пользователя): ${withTrailingPeriod(bundle.taskGoal)}`
    );
  }

  if (bundle.cases.length === 0) {
    paragraphs.push(
      locale === 'en'
        ? 'No commands selected for the summary. Available log data cannot confirm the state of the task or current code version.'
        : 'Команды для сводки не выбраны. По доступным данным нельзя подтвердить состояние задачи или текущей версии кода.'
    );
    const hintNote = compoundHintsNote(bundle.compoundCheckHints, locale);
    if (hintNote) {
      paragraphs.push(hintNote);
    }
    return paragraphs.join('\n\n');
  }

  if (bundle.cases.length === 1) {
    const c = bundle.cases[0]!;
    if (c.successOnDifferentBranch) {
      paragraphs.push(...renderSingleCrossBranchBrief(c, locale));
      const extNote = externalCallsNote(
        bundle.externalCandidateCount,
        locale,
        bundle.externalDispatchErrorCount
      );
      if (extNote) paragraphs.push(extNote);
      const hintNote = compoundHintsNote(bundle.compoundCheckHints, locale);
      if (hintNote) paragraphs.push(hintNote);
      return paragraphs.join('\n\n');
    }

    const sentences = [
      locale === 'en'
        ? `In the selected logs, ${c.safeLabel} ran ${pluralTimes(c.totalRuns, 'en')} ${formatSessionScopeEn(c.sessionCount)}.`
        : `В выбранных журналах ${c.safeLabel} запускалась ${pluralTimes(c.totalRuns, 'ru')} в ${pluralSessionsLocative(c.sessionCount, 'ru')}.`,
    ];
    const errText = describeCaseErrors(c, locale);
    if (errText) sentences.push(errText);
    sentences.push(lastRunSentence(c, locale));
    if (c.freshness && c.freshness !== 'needs_attention') {
      sentences.push(
        describeFreshnessSentence(
          c.freshness,
          locale,
          hasUnknownRecoveryBranch(c) || hasCwdMismatch(c)
        )
      );
    }
    if (bundle.verifiedChecks.length > 0 && c.lastStatus !== 'ok') {
      const vc = bundle.verifiedChecks[0]!;
      const caveat = verifiedCheckCaveatSuffix(vc, locale);
      sentences.push(
        locale === 'en'
          ? `Last successful project check — ${vc.safeLabel} (${vc.agent}${caveat}).`
          : `Последняя успешная проверка проекта — ${vc.safeLabel} (${vc.agent}${caveat}).`
      );
    }
    sentences.push(
      locale === 'en'
        ? 'These logs alone cannot confirm the state of the entire task or current working tree.'
        : 'По этим данным нельзя подтвердить состояние всей задачи или текущего рабочего дерева.'
    );
    sentences.push(buildCaseRecommendation(c, locale));
    const extNote = externalCallsNote(
      bundle.externalCandidateCount,
      locale,
      bundle.externalDispatchErrorCount
    );
    if (extNote) sentences.push(extNote);
    const hintNote = compoundHintsNote(bundle.compoundCheckHints, locale);
    if (hintNote) sentences.push(hintNote);
    paragraphs.push(sentences.join(' '));
    return paragraphs.join('\n\n');
  }

  for (const c of bundle.cases) {
    const sentences = [
      locale === 'en'
        ? `${capitalizeFirst(c.safeLabel)}: ${pluralTimes(c.totalRuns, 'en')} ${formatSessionScopeEn(c.sessionCount)}.`
        : `${capitalizeFirst(c.safeLabel)}: ${pluralTimes(c.totalRuns, 'ru')} в ${pluralSessionsLocative(c.sessionCount, 'ru')}.`,
    ];
    const errText = describeCaseErrors(c, locale);
    if (errText) sentences.push(errText);
    sentences.push(lastRunSentence(c, locale));
    if (c.successOnDifferentBranch) {
      sentences.push(
        locale === 'en'
          ? 'The fix is not confirmed for the branch where the error occurred.'
          : 'Для ветки, на которой произошла ошибка, исправление не подтверждено.'
      );
    }
    paragraphs.push(sentences.join(' '));
  }

  if (bundle.checks.length > 0) {
    const checksText = bundle.checks
      .map((chk) => {
        if (chk.hasAmbiguousOrder) {
          return locale === 'en'
            ? `${chk.safeLabel} (conflicting equal-timestamp outcomes, order unconfirmed)`
            : `${chk.safeLabel} (конфликтующие исходы с одинаковым временем, порядок не подтверждён)`;
        }
        const hasAmbiguity =
          chk.successOnDifferentBranch ||
          hasUnknownRecoveryBranch(chk) ||
          hasCwdMismatch(chk);
        const confirmNote = branchConfirmationSuffix(
          chk,
          locale,
          bundle.cases.some(
            (c) => c.projectId === chk.projectId && c.groupNumber === chk.groupNumber && c.passCount > 1
          )
        );
        const fLabel = formatAmbiguousFreshnessLabel(chk.freshness, hasAmbiguity, locale);
        const parts = [statusLabel(chk.lastStatus, locale), fLabel];
        if (confirmNote) parts.push(confirmNote);
        return `${chk.safeLabel} (${parts.join(', ')})`;
      })
      .join('; ');
    paragraphs.push(
      locale === 'en'
        ? `Checks relevance: ${checksText}. Even when branch or commit matches, uncommitted local changes cannot be ruled out.`
        : `Актуальность проверок: ${checksText}. Даже при совпадении ветки или коммита незафиксированные изменения в рабочей директории исключить нельзя.`
    );
  } else if (bundle.verifiedChecks.length > 0) {
    const checksText = bundle.verifiedChecks
      .map((vc) => `${vc.safeLabel} (${vc.agent}${verifiedCheckCaveatSuffix(vc, locale)})`)
      .join(', ');
    paragraphs.push(
      locale === 'en'
        ? `Last successful checks: ${checksText}.`
        : `Последние успешные проверки: ${checksText}.`
    );
  }

  if (bundle.multipleProjectsMixed) {
    paragraphs.push(
      locale === 'en'
        ? 'Commands from multiple projects were manually combined in this summary; compare them with caution.'
        : 'В сводку вручную объединены команды из разных проектов; сопоставляй их с осторожностью.'
    );
  }

  const targetedOrderAmbiguous = bundle.cases.filter((c) => c.hasAmbiguousOrder);
  const targetedBranchAmbiguous = bundle.cases.filter(
    (c) => !c.hasAmbiguousOrder && (c.successOnDifferentBranch || hasUnknownRecoveryBranch(c))
  );
  const targetedCwdMismatch = bundle.cases.filter(
    (c) =>
      !c.hasAmbiguousOrder &&
      !c.successOnDifferentBranch &&
      !hasUnknownRecoveryBranch(c) &&
      hasCwdMismatch(c) &&
      c.lastStatus === 'ok'
  );
  if (targetedOrderAmbiguous.length > 0) {
    const labels = targetedOrderAmbiguous
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    paragraphs.push(
      locale === 'en'
        ? `These logs cannot confirm the state of the entire task or current working tree. Re-run ${labels} to confirm the current outcome (future check, not yet run).`
        : `По этим данным нельзя подтвердить состояние всей задачи или текущего рабочего дерева. Повтори ${labels}, чтобы подтвердить текущий результат (будущая проверка, ещё не выполнена).`
    );
  } else if (targetedBranchAmbiguous.length > 0) {
    const labels = targetedBranchAmbiguous
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    paragraphs.push(
      locale === 'en'
        ? `These logs cannot confirm the state of the entire task or current working tree. Before re-running, confirm the target branch and current code version, then re-run only ${labels} if needed.`
        : `По этим данным нельзя подтвердить состояние всей задачи или текущего рабочего дерева. Перед повторной проверкой уточни целевую ветку и актуальное состояние кода, затем при необходимости повтори только ${labels}.`
    );
  } else if (targetedCwdMismatch.length > 0) {
    const labels = targetedCwdMismatch
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    paragraphs.push(
      locale === 'en'
        ? `These logs cannot confirm the state of the entire task or current working tree. Inspect the unlinked call record(s) and re-run ${labels} in the target directory if needed to confirm the outcome (future check, not yet run).`
        : `По этим данным нельзя подтвердить состояние всей задачи или текущего рабочего дерева. Проверь несопоставленные записи и при необходимости повтори ${labels} в целевой папке, чтобы подтвердить результат (будущая проверка, ещё не выполнена).`
    );
  } else {
    paragraphs.push(
      locale === 'en'
        ? 'These logs cannot confirm the state of the entire task or current working tree. Before re-running, inspect changes in related files and avoid repeating previously failing steps unchanged.'
        : 'По этим данным нельзя подтвердить состояние всей задачи или текущего рабочего дерева. Перед повторным запуском проверь изменения в связанных файлах и не повторяй без изменений шаги, которые уже завершались ошибкой.'
    );
  }

  const extNote = externalCallsNote(
    bundle.externalCandidateCount,
    locale,
    bundle.externalDispatchErrorCount
  );
  if (extNote) {
    paragraphs.push(extNote);
  }
  const hintNote = compoundHintsNote(bundle.compoundCheckHints, locale);
  if (hintNote) {
    paragraphs.push(hintNote);
  }

  return paragraphs.join('\n\n');
}

function renderChecklist(bundle: HandoffFactBundle, locale: Locale): string {
  const sections: string[] = [];

  if (bundle.taskGoal) {
    sections.push(
      locale === 'en'
        ? `Task goal (user note): ${bundle.taskGoal}`
        : `Цель задачи (пояснение пользователя): ${bundle.taskGoal}`
    );
  }

  const factLines: string[] = [];
  for (const c of bundle.cases) {
    const agentsText = c.hasAmbiguousOrder
      ? [...c.agents].sort((a, b) => a.localeCompare(b)).join(', ')
      : c.agents.join(', ');
    const details =
      locale === 'en'
        ? [
            `runs: ${c.totalRuns}`,
            `sessions: ${c.sessionCount}`,
            `tools: ${agentsText}`,
            c.hasAmbiguousOrder
              ? 'latest status: conflicting equal-timestamp outcomes, order unconfirmed'
              : c.lastStatus === 'ok' && hasCwdMismatch(c)
                ? c.unlinkedCwdMismatchChronology === 'after_latest'
                  ? `prior confirmed status: ${statusLabel(c.lastStatus, 'en')} (${c.lastAgent})`
                  : `confirmed status: ${statusLabel(c.lastStatus, 'en')} (${c.lastAgent})`
                : `latest status: ${statusLabel(c.lastStatus, 'en')} (${c.lastAgent})`,
          ]
        : [
            `запусков: ${c.totalRuns}`,
            `сессий: ${c.sessionCount}`,
            `инструменты: ${agentsText}`,
            c.hasAmbiguousOrder
              ? 'последний статус: конфликтующие исходы с одинаковым временем, порядок не подтверждён'
              : c.lastStatus === 'ok' && hasCwdMismatch(c)
                ? c.unlinkedCwdMismatchChronology === 'after_latest'
                  ? `предыдущий подтверждённый статус: ${statusLabel(c.lastStatus, 'ru')} (${c.lastAgent})`
                  : `подтверждённый статус: ${statusLabel(c.lastStatus, 'ru')} (${c.lastAgent})`
                : `последний статус: ${statusLabel(c.lastStatus, 'ru')} (${c.lastAgent})`,
          ];

    if (c.errorClusters.length >= 2) {
      details.push(
        locale === 'en'
          ? `separate matching error groups: ${formatClusterList(c, 'en')}`
          : `отдельные группы ошибок: ${formatClusterList(c, 'ru')}`
      );
    } else if (c.matchedErrorCount >= 2) {
      details.push(
        locale === 'en'
          ? `matching errors: ${c.matchedErrorCount}`
          : `совпавших ошибок: ${c.matchedErrorCount}`
      );
    }

    if (c.successOnDifferentBranch) {
      details.push(
        locale === 'en'
          ? 'passing run happened on a different branch; fix not confirmed for failing branch'
          : 'успех на другой ветке; исправление для ветки с ошибкой не подтверждено'
      );
    } else if (hasUnknownRecoveryBranch(c)) {
      if (c.recoveryBranchMissingSide === 'pass') {
        details.push(
          c.passCount > 1
            ? locale === 'en'
              ? 'a subsequent passing run has no recorded branch; branch match/difference with failing run unconfirmed'
              : 'у одного из последующих успешных запусков ветка не записана; совпадение или различие с веткой ошибки не подтверждено'
            : locale === 'en'
              ? 'passing run branch unknown; branch match/difference with failing run unconfirmed'
              : 'ветку успешного запуска установить нельзя; совпадение или различие с веткой ошибки не подтверждено'
        );
      } else {
        details.push(
          locale === 'en'
            ? 'failing run branch unknown; branch match/difference with passing run unconfirmed'
            : 'ветку запуска с ошибкой установить нельзя; совпадение или различие веток не подтверждено'
        );
      }
    }
    if (c.freshness) {
      const hasAmbiguity =
        c.successOnDifferentBranch ||
        hasUnknownRecoveryBranch(c) ||
        hasCwdMismatch(c);
      const formattedFreshness = formatAmbiguousFreshnessLabel(
        c.freshness,
        hasAmbiguity,
        locale
      );
      if (
        hasAmbiguity &&
        (c.freshness === 'matches_known_version' ||
          c.freshness === 'same_branch_commit_unknown')
      ) {
        details.push(
          locale === 'en'
            ? `relevance (${formattedFreshness})`
            : `актуальность (${formattedFreshness})`
        );
      } else {
        details.push(
          locale === 'en'
            ? `relevance: ${formattedFreshness}`
            : `актуальность: ${formattedFreshness}`
        );
      }
    }
    if (hasCwdMismatch(c)) {
      details.push(cwdMismatchShortNote(c, locale));
    }
    factLines.push(`- ${c.safeLabel}: ${details.join('; ')}.`);
  }

  for (const vc of bundle.verifiedChecks) {
    const caveat = verifiedCheckCaveatSuffix(vc, locale);
    factLines.push(
      locale === 'en'
        ? `- Last successful check for project ${vc.projectId}: ${vc.safeLabel} (${vc.agent}${caveat}).`
        : `- Последняя успешная проверка проекта ${vc.projectId}: ${vc.safeLabel} (${vc.agent}${caveat}).`
    );
  }
  for (const chk of bundle.checks) {
    if (chk.hasAmbiguousOrder) {
      factLines.push(
        locale === 'en'
          ? `- Check relevance (${chk.safeLabel}): conflicting equal-timestamp outcomes, order unconfirmed — needs attention.`
          : `- Актуальность проверки (${chk.safeLabel}): конфликтующие исходы с одинаковым временем, порядок не подтверждён — требует внимания.`
      );
      continue;
    }
    const hasAmbiguity =
      chk.successOnDifferentBranch ||
      hasUnknownRecoveryBranch(chk) ||
      hasCwdMismatch(chk);
    const fText = formatAmbiguousFreshnessLabel(chk.freshness, hasAmbiguity, locale);
    const confirmNote = branchConfirmationSuffix(
      chk,
      locale,
      bundle.cases.some(
        (c) => c.projectId === chk.projectId && c.groupNumber === chk.groupNumber && c.passCount > 1
      )
    );
    const suffix = confirmNote ? `; ${confirmNote}` : '';
    factLines.push(
      locale === 'en'
        ? `- Check relevance (${chk.safeLabel}, ${chk.lastAgent}): ${statusLabel(chk.lastStatus, 'en')} — ${fText}${suffix}.`
        : `- Актуальность проверки (${chk.safeLabel}, ${chk.lastAgent}): ${statusLabel(chk.lastStatus, 'ru')} — ${fText}${suffix}.`
    );
  }
  if (factLines.length === 0) {
    factLines.push(
      locale === 'en' ? '- No commands selected for the summary.' : '- Команды для сводки не выбраны.'
    );
  }
  sections.push(
    locale === 'en'
      ? `Observed log facts:\n${factLines.join('\n')}`
      : `Факты по выбранным журналам:\n${factLines.join('\n')}`
  );

  const riskLines: string[] = [];
  for (const c of bundle.cases) {
    if (c.hasAmbiguousOrder) {
      riskLines.push(
        locale === 'en'
          ? `- ${c.safeLabel}: conflicting outcomes share equal timestamps without proven chronological order; neither recovery nor regression can be proven.`
          : `- ${c.safeLabel}: конфликтующие исходы имеют одинаковые метки времени без доказанного порядка; нельзя подтвердить ни восстановление, ни регрессию.`
      );
      continue;
    }
    if (c.successOnDifferentBranch) {
      riskLines.push(
        locale === 'en'
          ? `- ${c.safeLabel}: passing run happened on a different branch; the fix is not confirmed for the branch where the error occurred.`
          : `- ${c.safeLabel}: последующий успешный запуск выполнен на другой ветке; для ветки, на которой произошла ошибка, исправление не подтверждено.`
      );
    } else if (hasUnknownRecoveryBranch(c)) {
      riskLines.push(
        c.recoveryBranchMissingSide === 'pass'
          ? locale === 'en'
            ? `- ${c.safeLabel}: a subsequent passing run lacked branch metadata (branch could not be determined) — neither branch match nor difference with the failing run can be confirmed; recovery on the failing branch is not yet confirmed.`
            : `- ${c.safeLabel}: у одного из последующих успешных запусков ветка не записана — ни совпадение, ни различие с веткой ошибки не подтверждено; успех на исходной ветке пока не подтверждён.`
          : locale === 'en'
            ? `- ${c.safeLabel}: latest run passed, but the branch of the earlier failing run could not be determined — neither branch match nor difference can be confirmed.`
            : `- ${c.safeLabel}: последний запуск прошёл успешно, но ветку предыдущего запуска с ошибкой установить нельзя — ни совпадение, ни различие веток не подтверждено.`
      );
    }
    if (c.errorClusters.length >= 2 && c.lastStatus === 'error') {
      riskLines.push(
        locale === 'en'
          ? `- ${c.safeLabel}: ${c.clusterCount} separate matching error groups (${formatClusterList(c, 'en')}).`
          : `- ${c.safeLabel}: ${pluralSeparateGroupsRu(c.clusterCount)} совпавших ошибок (${formatClusterList(c, 'ru')}).`
      );
    } else if (c.matchedErrorCount >= 2 && c.lastStatus === 'error') {
      riskLines.push(
        locale === 'en'
          ? `- ${c.safeLabel}: repeated error with matching output (${pluralTimes(c.matchedErrorCount, 'en')}).`
          : `- ${c.safeLabel}: повторяющаяся ошибка с одинаковым выводом (${pluralTimes(c.matchedErrorCount, 'ru')}).`
      );
    } else if (c.regressedAfterSuccess) {
      riskLines.push(
        hasUnknownRegressionBranch(c)
          ? locale === 'en'
            ? `- ${c.safeLabel}: latest run failed after an earlier pass, though missing branch metadata prevents confirming whether both ran on the same branch.`
            : `- ${c.safeLabel}: последний запуск завершился ошибкой после более раннего успеха, но из-за отсутствия данных о ветке нельзя подтвердить, относились ли они к одной ветке.`
          : locale === 'en'
            ? `- ${c.safeLabel}: error returned after an earlier passing run.`
            : `- ${c.safeLabel}: ошибка вернулась после успешного запуска.`
      );
    } else if (c.lastStatus === 'error') {
      riskLines.push(
        locale === 'en'
          ? `- ${c.safeLabel}: latest run failed.`
          : `- ${c.safeLabel}: последний запуск завершился ошибкой.`
      );
    }
    if (hasCwdMismatch(c)) {
      riskLines.push(`- ${c.safeLabel}: ${cwdMismatchSentence(c, locale)}`);
    }
    if (
      c.unknownCount > 0 ||
      c.canceledCount > 0 ||
      c.hasEmptyError ||
      c.hasTruncatedError ||
      c.hasTooLargeError
    ) {
      riskLines.push(
        locale === 'en'
          ? `- ${c.safeLabel}: has unconfirmed statuses or empty/truncated/oversized output.`
          : `- ${c.safeLabel}: есть неподтверждённые статусы или пустой/усечённый/слишком большой вывод.`
      );
    }
  }
  if (bundle.multipleProjectsMixed) {
    riskLines.push(
      locale === 'en'
        ? '- Records from multiple projects were manually combined.'
        : '- Вручную объединены записи из разных проектов.'
    );
  }
  const extNoteChecklist = externalCallsNote(
    bundle.externalCandidateCount,
    locale,
    bundle.externalDispatchErrorCount
  );
  if (extNoteChecklist) {
    riskLines.push(`- ${extNoteChecklist}`);
  }
  const hintNoteChecklist = compoundHintsNote(bundle.compoundCheckHints, locale);
  if (hintNoteChecklist) {
    riskLines.push(`- ${hintNoteChecklist}`);
  }
  if (riskLines.length === 0) {
    riskLines.push(
      locale === 'en'
        ? '- No unresolved errors recorded in the selected commands, though a local pass does not confirm overall task completion.'
        : '- Нерешённых ошибок в выбранных командах не зафиксировано, но локальный успех не подтверждает готовность всей задачи.'
    );
  }
  sections.push(
    locale === 'en' ? `Risks & issues:\n${riskLines.join('\n')}` : `Риски и проблемы:\n${riskLines.join('\n')}`
  );

  const checkLines: string[] = [];
  const orderAmbiguousCases = bundle.cases.filter((c) => c.hasAmbiguousOrder);
  const branchAmbiguousCases = bundle.cases.filter(
    (c) => !c.hasAmbiguousOrder && (c.successOnDifferentBranch || hasUnknownRecoveryBranch(c))
  );
  const cwdMismatchCases = bundle.cases.filter(
    (c) => !c.hasAmbiguousOrder && hasCwdMismatch(c)
  );
  const hasErrors = bundle.cases.some((c) => c.lastStatus === 'error' || c.failCount > 0);
  const hasIncompleteRunData = bundle.cases.some(
    (c) =>
      c.unknownCount > 0 ||
      c.canceledCount > 0 ||
      c.hasEmptyError ||
      c.hasTruncatedError ||
      c.hasTooLargeError
  );
  const hasMissingBranches = bundle.cases.some(
    (c) => hasUnknownRecoveryBranch(c) || hasUnknownRegressionBranch(c)
  );
  const hasPassed =
    bundle.verifiedChecks.some((vc) => !vc.ambiguousOrder) ||
    bundle.cases.some((c) => !c.hasAmbiguousOrder && c.lastStatus === 'ok');

  if (orderAmbiguousCases.length > 0) {
    const labels = orderAmbiguousCases
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    checkLines.push(
      locale === 'en'
        ? `- Re-run ${labels} to confirm the current outcome (future check, not yet run).`
        : `- Повторить ${labels}, чтобы подтвердить текущий результат (будущая проверка, ещё не выполнена).`
    );
  }
  if (branchAmbiguousCases.length > 0) {
    const labels = branchAmbiguousCases
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    checkLines.push(
      locale === 'en'
        ? `- Confirm the target branch and current code version, then re-run only ${labels} if needed.`
        : `- Уточнить целевую ветку и актуальную версию кода, затем при необходимости повторить только ${labels}.`
    );
  }
  if (cwdMismatchCases.length > 0) {
    const labels = cwdMismatchCases
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    checkLines.push(
      locale === 'en'
        ? `- Inspect unlinked call record(s) with differing working directory and re-run ${labels} in the target directory if needed (future check, not yet run).`
        : `- Проверить несопоставленные записи с другой рабочей папкой и при необходимости повторить ${labels} в целевой папке (будущая проверка, ещё не выполнена).`
    );
  }
  if (hasErrors) {
    checkLines.push(
      locale === 'en'
        ? '- Inspect the cause of recorded errors and file/environment differences before re-running.'
        : '- Проверить причину зафиксированных ошибок и отличия в файлах/окружении перед повторным запуском.'
    );
  }
  if (hasIncompleteRunData) {
    checkLines.push(
      locale === 'en'
        ? '- Verify the actual outcome of unfinished, canceled, or truncated runs in the full local logs.'
        : '- Уточнить фактический исход незавершённых, отменённых или усечённых запусков по полным локальным логам.'
    );
  }
  if (hasMissingBranches) {
    checkLines.push(
      locale === 'en'
        ? '- Verify missing Git branch metadata for the recorded runs in the source logs.'
        : '- Уточнить отсутствующие данные о ветках Git для зафиксированных запусков в исходных журналах.'
    );
  }
  if (hasPassed) {
    checkLines.push(
      locale === 'en'
        ? '- Confirm no related files changed and no uncommitted edits were made after the latest passing check.'
        : '- Убедиться, что после последней успешной проверки связанные файлы не менялись и проверка покрывает нужный сценарий.'
    );
  }
  if (checkLines.length === 0) {
    checkLines.push(
      locale === 'en'
        ? '- Select at least one relevant command from the report to verify facts.'
        : '- Выбрать хотя бы одну релевантную команду из отчёта для проверки фактов.'
    );
  }
  sections.push(
    locale === 'en'
      ? `Recommended checks (planned, not yet run):\n${checkLines.join('\n')}`
      : `Рекомендуемые проверки (запланировано, ещё не выполнено):\n${checkLines.join('\n')}`
  );

  sections.push(
    locale === 'en'
      ? 'Data limitations:\n- This summary is built strictly from shell command records in the selected logs and cannot see code edits, non-shell tool calls, or uncommitted changes in the working tree (even when branch or commit matches).'
      : 'Ограничения данных:\n- Сводка построена только по записям команд оболочки из выбранных журналов и не видит правок кода, не-shell инструментов и текущего состояния рабочей директории (даже совпадение ветки и коммита не исключает незафиксированных локальных изменений).'
  );

  return sections.join('\n\n');
}

function renderContinuationPrompt(bundle: HandoffFactBundle, locale: Locale): string {
  const sections: string[] = [];

  // 1. Task goal (only if set by user)
  if (bundle.taskGoal) {
    sections.push(
      locale === 'en'
        ? `## Task goal (user note)\n${bundle.taskGoal}`
        : `## Цель задачи (пояснение пользователя)\n${bundle.taskGoal}`
    );
  }

  // 2. Confirmed run results
  if (bundle.cases.length > 0) {
    const lines = bundle.cases.map((c) => {
      const counts: string[] =
        locale === 'en'
          ? [`runs: ${c.totalRuns}`, `sessions: ${c.sessionCount}`]
          : [`запусков: ${c.totalRuns}`, `сессий: ${c.sessionCount}`];
      if (c.passCount > 0) counts.push(locale === 'en' ? `passed: ${c.passCount}` : `успешно: ${c.passCount}`);
      if (c.failCount > 0) counts.push(locale === 'en' ? `errors: ${c.failCount}` : `ошибок: ${c.failCount}`);
      if (c.unknownCount > 0)
        counts.push(locale === 'en' ? `unknown: ${c.unknownCount}` : `без статуса: ${c.unknownCount}`);
      if (c.canceledCount > 0)
        counts.push(locale === 'en' ? `canceled: ${c.canceledCount}` : `отменено: ${c.canceledCount}`);
      if (c.hasAmbiguousOrder) {
        const toolsText = [...c.agents].sort((a, b) => a.localeCompare(b)).join(', ');
        return locale === 'en'
          ? `- ${c.safeLabel}: ${counts.join(', ')}; conflicting equal-timestamp outcomes (${toolsText}), order unconfirmed.`
          : `- ${c.safeLabel}: ${counts.join(', ')}; конфликтующие исходы с одинаковым временем (${toolsText}), порядок не подтверждён.`;
      }
      const hasAmbiguity =
        c.successOnDifferentBranch ||
        hasUnknownRecoveryBranch(c) ||
        hasCwdMismatch(c);
      const formattedFreshness = c.freshness
        ? formatAmbiguousFreshnessLabel(c.freshness, hasAmbiguity, locale)
        : '';
      const freshnessSuffix = c.freshness
        ? locale === 'en'
          ? `; relevance — ${formattedFreshness}`
          : `; актуальность — ${formattedFreshness}`
        : '';
      const confirmNote = branchConfirmationSuffix(c, locale);
      const confirmSuffix = confirmNote ? `; ${confirmNote}` : '';
      const resultLabel =
        c.lastStatus === 'ok' && hasCwdMismatch(c)
          ? locale === 'en'
            ? c.unlinkedCwdMismatchChronology === 'after_latest'
              ? 'prior confirmed result — passed'
              : 'confirmed result — passed'
            : c.unlinkedCwdMismatchChronology === 'after_latest'
              ? 'предыдущий подтверждённый результат — успех'
              : 'подтверждённый результат — успех'
          : locale === 'en'
            ? `latest result — ${statusLabel(c.lastStatus, 'en')}`
            : `последний результат — ${statusLabel(c.lastStatus, 'ru')}`;
      return locale === 'en'
        ? `- ${c.safeLabel}: ${counts.join(', ')}; ${resultLabel} (${c.lastAgent})${freshnessSuffix}${confirmSuffix}.`
        : `- ${c.safeLabel}: ${counts.join(', ')}; ${resultLabel} (${c.lastAgent})${freshnessSuffix}${confirmSuffix}.`;
    });
    sections.push(
      locale === 'en'
        ? `## Confirmed results from previous runs\n${lines.join('\n')}`
        : `## Подтверждённые результаты предыдущих запусков\n${lines.join('\n')}`
    );
  }

  // 3. Repeated errors (only if matched errors exist)
  const matchedCases = bundle.cases.filter((c) => c.matchedErrorCount >= 2);
  if (matchedCases.length > 0) {
    const lines = matchedCases.map((c) => {
      if (c.errorClusters.length >= 2) {
        return locale === 'en'
          ? `- ${c.safeLabel}: ${c.clusterCount} separate matching error groups — ${formatClusterList(c, 'en')} (total errors: ${c.failCount}).`
          : `- ${c.safeLabel}: ${pluralSeparateGroupsRu(c.clusterCount)} совпавших ошибок — ${formatClusterList(c, 'ru')} (всего ошибок: ${c.failCount}).`;
      }
      return locale === 'en'
        ? `- ${c.safeLabel}: ${pluralFailedRuns(c.matchedErrorCount, 'en')} with identical non-empty error output (total errors: ${c.failCount}).`
        : `- ${c.safeLabel}: ${pluralFailedRuns(c.matchedErrorCount, 'ru')} с одинаковым непустым выводом ошибки (всего ошибок: ${c.failCount}).`;
    });
    sections.push(
      locale === 'en'
        ? `## Repeated errors detected\n${lines.join('\n')}`
        : `## Обнаруженные повторяющиеся ошибки\n${lines.join('\n')}`
    );
  }

  // 4. Recent passing checks & check relevance
  const passedCases = bundle.cases.filter(
    (c) => !c.hasAmbiguousOrder && (c.passCount > 0 || c.lastStatus === 'ok')
  );
  const passingCheckRows = bundle.checks.filter(
    (chk) => !chk.hasAmbiguousOrder && chk.lastStatus === 'ok'
  );
  const nonAmbiguousVerifiedChecks = bundle.verifiedChecks.filter((vc) => !vc.ambiguousOrder);
  if (
    nonAmbiguousVerifiedChecks.length > 0 ||
    passedCases.length > 0 ||
    passingCheckRows.length > 0
  ) {
    const lines: string[] = [];
    for (const vc of nonAmbiguousVerifiedChecks) {
      const caveat = verifiedCheckCaveatSuffix(vc, locale);
      lines.push(
        locale === 'en'
          ? `- Last successful check for project ${vc.projectId}: ${vc.safeLabel} (${vc.agent}${caveat}).`
          : `- Последняя успешная проверка проекта ${vc.projectId}: ${vc.safeLabel} (${vc.agent}${caveat}).`
      );
    }
    for (const c of passedCases) {
      const statusClause =
        c.lastStatus === 'ok' && hasCwdMismatch(c)
          ? locale === 'en'
            ? c.unlinkedCwdMismatchChronology === 'after_latest'
              ? `prior confirmed status — ${statusLabel(c.lastStatus, 'en')}`
              : `confirmed status — ${statusLabel(c.lastStatus, 'en')}`
            : c.unlinkedCwdMismatchChronology === 'after_latest'
              ? `предыдущий подтверждённый статус — ${statusLabel(c.lastStatus, 'ru')}`
              : `подтверждённый статус — ${statusLabel(c.lastStatus, 'ru')}`
          : locale === 'en'
            ? `latest status — ${statusLabel(c.lastStatus, 'en')}`
            : `последний статус — ${statusLabel(c.lastStatus, 'ru')}`;
      lines.push(
        locale === 'en'
          ? `- ${c.safeLabel}: passing runs — ${c.passCount}, ${statusClause} (${c.lastAgent}).`
          : `- ${c.safeLabel}: успешных запусков — ${c.passCount}, ${statusClause} (${c.lastAgent}).`
      );
    }
    for (const chk of passingCheckRows) {
      const caveat =
        locale === 'en'
          ? 'uncommitted changes cannot be ruled out'
          : 'незафиксированные изменения исключить нельзя';
      const confirmNote = branchConfirmationSuffix(
        chk,
        locale,
        bundle.cases.some(
          (c) => c.projectId === chk.projectId && c.groupNumber === chk.groupNumber && c.passCount > 1
        )
      );
      const branchNote = confirmNote
        ? chk.successOnDifferentBranch
          ? locale === 'en'
            ? `; passed on a different branch; ${confirmNote}`
            : `; успех на другой ветке; ${confirmNote}`
          : `; ${confirmNote}`
        : '';
      const hasAmbiguity =
        chk.successOnDifferentBranch ||
        hasUnknownRecoveryBranch(chk) ||
        hasCwdMismatch(chk);
      const fText = formatAmbiguousFreshnessLabel(chk.freshness, hasAmbiguity, locale);
      lines.push(
        locale === 'en'
          ? `- Check relevance (${chk.safeLabel}, ${chk.lastAgent}): ${fText}${branchNote} (${caveat}).`
          : `- Актуальность ${formatLabelGenitiveRu(chk)} (${chk.lastAgent}): ${fText}${branchNote} (${caveat}).`
      );
    }
    sections.push(
      locale === 'en'
        ? `## Recent passing checks\n${lines.join('\n')}`
        : `## Последние успешные проверки\n${lines.join('\n')}`
    );
  }

  // 5. Active issues (unresolved errors, regressions, ambiguous order, cross-branch unconfirmed, or missing branch)
  const problematicCases = bundle.cases.filter(
    (c) =>
      c.hasAmbiguousOrder ||
      c.lastStatus === 'error' ||
      c.regressedAfterSuccess ||
      c.successOnDifferentBranch ||
      hasUnknownRecoveryBranch(c)
  );
  if (problematicCases.length > 0) {
    const lines = problematicCases.map((c) => {
      if (c.hasAmbiguousOrder) {
        const toolsText = [...c.agents].sort((a, b) => a.localeCompare(b)).join(', ');
        return locale === 'en'
          ? `- ${c.safeLabel}: conflicting outcomes share equal timestamps without proven chronological order (${toolsText}); neither recovery nor regression can be proven.`
          : `- ${c.safeLabel}: конфликтующие исходы имеют одинаковые метки времени без доказанного порядка (${toolsText}); нельзя подтвердить ни восстановление, ни регрессию.`;
      }
      const errDetail =
        c.errorClusters.length >= 2
          ? locale === 'en'
            ? `${c.clusterCount} separate matching error groups`
            : `${pluralSeparateGroupsRu(c.clusterCount)} совпавших ошибок`
          : c.matchedErrorCount >= 2
            ? locale === 'en'
              ? `matching errors: ${c.matchedErrorCount}`
              : `совпавших ошибок: ${c.matchedErrorCount}`
            : locale === 'en'
              ? `errors: ${c.failCount}`
              : `ошибок: ${c.failCount}`;

      if (c.successOnDifferentBranch) {
        return locale === 'en'
          ? `- ${c.safeLabel}: ${errDetail}; subsequent passing run in ${c.lastAgent} happened on a different branch, so the fix is not confirmed for the branch where the error occurred.`
          : `- ${c.safeLabel}: ${errDetail}; последующий успешный запуск в ${c.lastAgent} выполнен на другой ветке, поэтому для ветки, на которой произошла ошибка, исправление не подтверждено.`;
      }
      if (hasUnknownRecoveryBranch(c)) {
        return c.recoveryBranchMissingSide === 'pass'
          ? locale === 'en'
            ? `- ${c.safeLabel}: ${errDetail}; a subsequent passing run lacked branch metadata (branch could not be determined), so neither branch match nor difference with the failing run can be confirmed; recovery on the failing branch is not yet confirmed.`
            : `- ${c.safeLabel}: ${errDetail}; у одного из последующих успешных запусков ветка не записана, поэтому ни совпадение, ни различие с веткой ошибки не подтверждено; успех на исходной ветке пока не подтверждён.`
          : locale === 'en'
            ? `- ${c.safeLabel}: ${errDetail}; latest run in ${c.lastAgent} passed, but the branch of the earlier failing run could not be determined (missing branch metadata), so neither branch match nor difference can be confirmed.`
            : `- ${c.safeLabel}: ${errDetail}; последний запуск в ${c.lastAgent} прошёл успешно, но ветку запуска с ошибкой установить нельзя (в журнале нет данных о ветке), поэтому ни совпадение, ни различие веток не подтверждено.`;
      }
      const flags: string[] = [];
      if (c.regressedAfterSuccess) {
        flags.push(
          hasUnknownRegressionBranch(c)
            ? locale === 'en'
              ? 'failed after an earlier pass (branch match/difference unconfirmed due to missing branch data)'
              : 'ошибка после более раннего успеха (совпадение веток не подтверждено из-за отсутствия данных)'
            : locale === 'en'
              ? 'error returned after a passing run'
              : 'ошибка вернулась после успешного запуска'
        );
      } else if (c.passedOnDifferentBranch) {
        flags.push(
          locale === 'en'
            ? 'earlier passing run was on a different branch'
            : 'предыдущий успех был на другой ветке'
        );
      }
      if (c.errorClusters.length >= 2) {
        flags.push(
          locale === 'en'
            ? `${c.clusterCount} separate error groups`
            : `${pluralSeparateGroupsRu(c.clusterCount)}`
        );
      } else if (c.matchedErrorCount >= 2) {
        flags.push(
          locale === 'en'
            ? `matching errors: ${c.matchedErrorCount}`
            : `совпавших ошибок: ${c.matchedErrorCount}`
        );
      } else if (c.classification === 'different_errors') {
        flags.push(locale === 'en' ? 'error outputs differ' : 'тексты ошибок различаются');
      }
      if (c.successBetweenFailures) {
        flags.push(
          locale === 'en'
            ? 'a passing run occurred between failures'
            : 'между сбоями был успешный запуск'
        );
      }
      const suffix = flags.length > 0 ? ` (${flags.join('; ')})` : '';
      return locale === 'en'
        ? `- ${c.safeLabel}: latest run in ${c.lastAgent} failed${suffix}.`
        : `- ${c.safeLabel}: последний запуск в ${c.lastAgent} завершился ошибкой${suffix}.`;
    });
    sections.push(
      locale === 'en'
        ? `## Active issues\n${lines.join('\n')}`
        : `## Актуальные проблемы\n${lines.join('\n')}`
    );
  }

  // 6. Unconfirmed results
  const unconfirmedLines: string[] = [];
  for (const c of bundle.cases) {
    const reasons: string[] = [];
    if (c.hasAmbiguousOrder)
      reasons.push(
        locale === 'en'
          ? 'conflicting equal-timestamp outcomes, order unconfirmed'
          : 'конфликтующие исходы с одинаковым временем, порядок не подтверждён'
      );
    if (c.unknownCount > 0)
      reasons.push(locale === 'en' ? `unknown status: ${c.unknownCount}` : `неизвестный статус: ${c.unknownCount}`);
    if (c.canceledCount > 0)
      reasons.push(locale === 'en' ? `canceled: ${c.canceledCount}` : `отменено: ${c.canceledCount}`);
    if (c.hasEmptyError) reasons.push(locale === 'en' ? 'empty error output' : 'пустой вывод ошибки');
    if (c.hasTruncatedError) reasons.push(locale === 'en' ? 'truncated error output' : 'усечённый вывод ошибки');
    if (c.hasTooLargeError)
      reasons.push(
        locale === 'en'
          ? 'oversized error output excluded from matching'
          : 'слишком большой вывод ошибки (исключён из сравнения)'
      );
    if (hasUnknownRecoveryBranch(c)) {
      if (c.recoveryBranchMissingSide === 'pass') {
        reasons.push(
          c.passCount > 1
            ? locale === 'en'
              ? 'branch not recorded for one of the subsequent passing runs'
              : 'у одного из последующих успешных запусков ветка не записана'
            : locale === 'en'
              ? 'branch of passing run missing'
              : 'не указана ветка успешного запуска'
        );
      } else {
        reasons.push(
          locale === 'en'
            ? 'branch of earlier failing run missing'
            : 'не указана ветка предыдущего запуска с ошибкой'
        );
      }
    } else if (hasUnknownRegressionBranch(c)) {
      reasons.push(
        locale === 'en'
          ? 'branch metadata missing for regression comparison'
          : 'недостаточно данных о ветке для сопоставления с прошлым успехом'
      );
    }
    if (reasons.length > 0 && hasCwdMismatch(c)) {
      unconfirmedLines.push(
        `- ${c.safeLabel}: ${reasons.join(', ')}. ${cwdMismatchSentence(c, locale)}`
      );
    } else if (hasCwdMismatch(c)) {
      unconfirmedLines.push(`- ${c.safeLabel}: ${cwdMismatchSentence(c, locale)}`);
    } else if (reasons.length > 0) {
      unconfirmedLines.push(`- ${c.safeLabel}: ${reasons.join(', ')}.`);
    }
  }
  const extNotePrompt = externalCallsNote(
    bundle.externalCandidateCount,
    locale,
    bundle.externalDispatchErrorCount
  );
  if (extNotePrompt) {
    unconfirmedLines.push(`- ${extNotePrompt}`);
  }
  const hintNotePrompt = compoundHintsNote(bundle.compoundCheckHints, locale);
  if (hintNotePrompt) {
    unconfirmedLines.push(`- ${hintNotePrompt}`);
  }
  if (unconfirmedLines.length === 0 && (bundle.hasIncompleteData || bundle.hasTruncatedData)) {
    unconfirmedLines.push(
      locale === 'en'
        ? '- Some error data in the selected set is incomplete or truncated.'
        : '- Часть данных об ошибках в выбранном наборе неполна или усечена.'
    );
  }
  if (unconfirmedLines.length > 0) {
    sections.push(
      locale === 'en'
        ? `## Unconfirmed results\n${unconfirmedLines.join('\n')}`
        : `## Результаты, которые не удалось подтвердить\n${unconfirmedLines.join('\n')}`
    );
  }

  // 7. Recommended next steps
  const nextSteps: string[] = [];
  const orderAmbiguousCases = bundle.cases.filter((c) => c.hasAmbiguousOrder);
  const crossBranchCases = bundle.cases.filter(
    (c) => !c.hasAmbiguousOrder && c.successOnDifferentBranch
  );
  const unknownBranchCases = bundle.cases.filter(
    (c) => !c.hasAmbiguousOrder && !c.successOnDifferentBranch && hasUnknownRecoveryBranch(c)
  );
  const cwdMismatchPromptCases = bundle.cases.filter(
    (c) =>
      !c.hasAmbiguousOrder &&
      !c.successOnDifferentBranch &&
      !hasUnknownRecoveryBranch(c) &&
      hasCwdMismatch(c)
  );
  const stillFailingCases = problematicCases.filter(
    (c) => !c.hasAmbiguousOrder && !c.successOnDifferentBranch && !hasUnknownRecoveryBranch(c)
  );

  if (orderAmbiguousCases.length > 0) {
    const labels = orderAmbiguousCases
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    nextSteps.push(
      locale === 'en'
        ? `- Re-run ${labels} to confirm the current outcome (conflicting equal-timestamp outcomes prevent proving recovery or regression).`
        : `- Повтори ${labels}, чтобы подтвердить текущий результат (конфликтующие исходы с одинаковым временем не позволяют подтвердить ни восстановление, ни регрессию).`
    );
  }
  if (crossBranchCases.length > 0) {
    const labels = crossBranchCases
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    nextSteps.push(
      locale === 'en'
        ? `- Before re-running, confirm the target branch and current code version, then re-run only ${labels} if needed to confirm the fix on the failing branch.`
        : `- Перед повторной проверкой уточни целевую ветку и актуальное состояние кода, затем при необходимости повтори только ${labels}, чтобы подтвердить исправление на ветке с ошибкой.`
    );
  }
  if (unknownBranchCases.length > 0) {
    const labels = unknownBranchCases
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    nextSteps.push(
      locale === 'en'
        ? `- Confirm the target branch and whether a subsequent passing run applies to it, then re-run only ${labels} if needed.`
        : `- Уточни целевую ветку и проверь, относится ли последующий успешный запуск к нужной ветке, затем при необходимости повтори только ${labels}.`
    );
  }
  if (cwdMismatchPromptCases.length > 0) {
    const labels = cwdMismatchPromptCases
      .map((c) => (locale === 'ru' ? formatLabelAccusativeRu(c) : c.safeLabel))
      .join(', ');
    nextSteps.push(
      locale === 'en'
        ? `- Inspect the unlinked call record(s) with differing working directory and re-run ${labels} in the target directory if needed to confirm the outcome.`
        : `- Проверь несопоставленные записи с другой рабочей папкой и при необходимости повтори ${labels} в целевой папке, чтобы подтвердить результат.`
    );
  }
  if (stillFailingCases.length > 0) {
    nextSteps.push(
      locale === 'en'
        ? '- First inspect the repository files and changes since the previous failures so you do not blindly repeat a failing step under identical conditions.'
        : '- Сначала проверь состояние файлов и изменения в репозитории по сравнению с моментом предыдущих падений, чтобы не повторять без причины уже падавший шаг с теми же условиями.'
    );
    nextSteps.push(
      locale === 'en'
        ? '- Once the root cause or inputs have changed, re-running the targeted check is justified to verify the result.'
        : '- Если причина ошибки устранена или входные данные изменились, повторный запуск проверки обоснован и поможет подтвердить результат.'
    );
  } else if (
    orderAmbiguousCases.length === 0 &&
    crossBranchCases.length === 0 &&
    unknownBranchCases.length === 0 &&
    cwdMismatchPromptCases.length === 0 &&
    bundle.cases.length > 0
  ) {
    nextSteps.push(
      locale === 'en'
        ? '- Verify whether related files changed after the latest recorded run and run a targeted check on the current state if needed.'
        : '- Проверь, менялись ли связанные файлы после последнего зафиксированного запуска, и при необходимости выполни целевую проверку актуального состояния.'
    );
  } else if (bundle.cases.length === 0) {
    nextSteps.push(
      locale === 'en'
        ? '- Select relevant commands in the report and inspect related files in the working directory before running checks.'
        : '- Выбери релевантные команды в отчёте и проверь состояние связанных файлов в рабочей директории перед запуском проверок.'
    );
  }

  const staleChecks = bundle.checks.filter(
    (chk) =>
      chk.lastStatus === 'ok' &&
      !chk.successOnDifferentBranch &&
      !hasUnknownRecoveryBranch(chk) &&
      !hasCwdMismatch(chk) &&
      (chk.freshness === 'different_branch' ||
        chk.freshness === 'different_commit' ||
        chk.freshness === 'version_unknown' ||
        chk.freshness === 'same_branch_commit_unknown')
  );
  if (staleChecks.length > 0) {
    const staleNames = staleChecks
      .map((chk) => (locale === 'ru' ? formatLabelGenitiveRu(chk) : chk.safeLabel))
      .join(', ');
    nextSteps.push(
      locale === 'en'
        ? `- Check relevance note: ${staleNames} did not match a verified current commit — confirm against the current working tree.`
        : `- Учитывай актуальность проверок: для ${staleNames} не подтверждено совпадение с актуальным коммитом — проверь состояние рабочего дерева.`
    );
  }

  const hasIncompleteRunData = bundle.cases.some(
    (c) =>
      c.unknownCount > 0 ||
      c.canceledCount > 0 ||
      c.hasEmptyError ||
      c.hasTruncatedError ||
      c.hasTooLargeError
  );
  const hasMissingBranches = bundle.cases.some(
    (c) => hasUnknownRecoveryBranch(c) || hasUnknownRegressionBranch(c)
  );
  if (hasIncompleteRunData) {
    nextSteps.push(
      locale === 'en'
        ? '- Confirm the actual outcome of runs with unknown or canceled status in the source logs.'
        : '- Уточни фактический результат запусков с неизвестным или отменённым статусом в исходных журналах.'
    );
  }
  if (hasMissingBranches) {
    nextSteps.push(
      locale === 'en'
        ? '- Verify missing Git branch details for the recorded runs in the source logs.'
        : '- Уточни отсутствующие сведения о ветках Git для зафиксированных запусков в исходных журналах.'
    );
  }
  if (bundle.multipleProjectsMixed) {
    nextSteps.push(
      locale === 'en'
        ? '- Note that commands from multiple projects were manually combined in this summary — verify the working directory before acting.'
        : '- Учитывай, что в эту сводку вручную включены команды из нескольких проектов — проверь рабочий каталог перед выполнением действий.'
    );
  }
  if (nextSteps.length > 0) {
    nextSteps.push(
      locale === 'en'
        ? '- Planned checks listed above have not been run yet.'
        : '- Перечисленные выше рекомендуемые проверки ещё не выполнены (запланированы).'
    );
  }
  sections.push(
    locale === 'en'
      ? `## Recommended next steps\n${nextSteps.join('\n')}`
      : `## Рекомендуемые следующие действия\n${nextSteps.join('\n')}`
  );

  // 8. Reliability limitations
  sections.push(
    locale === 'en'
      ? '## Reliability limitations\n- This summary reflects only shell command records from the selected logs. It cannot see code edits, non-shell tool calls, manual checks outside logs, or uncommitted changes in the working tree (even when branch or commit matches); full anonymity of arbitrary user-typed text is not guaranteed.'
      : '## Ограничения достоверности\n- Сводка отражает только записи команд оболочки из выбранных журналов. Она не видит правки кода, не-shell вызовы инструментов, ручные проверки вне журналов и текущее состояние рабочего дерева (даже совпадение ветки и коммита не исключает незафиксированных локальных изменений); полная анонимность произвольного пользовательского текста не гарантируется.'
  );

  return sections.join('\n\n');
}

export function generateHandoffText(
  bundle: HandoffFactBundle,
  preset: HandoffPresetId,
  locale: Locale = 'ru'
): string {
  switch (preset) {
    case 'brief':
      return renderBrief(bundle, locale);
    case 'checklist':
      return renderChecklist(bundle, locale);
    case 'continuation_prompt':
      return renderContinuationPrompt(bundle, locale);
  }
}

export function buildCaseHandoff(
  group: CommandGroup,
  preset: HandoffPresetId,
  options?: {
    taskGoal?: string;
    customLabel?: string;
    locale?: Locale;
    externalCandidateCount?: number;
    externalDispatchErrorCount?: number;
  }
): { bundle: HandoffFactBundle; text: string } {
  const locale = options?.locale ?? 'ru';
  const bundle = buildCaseFactBundle(group, options);
  return {
    bundle,
    text: generateHandoffText(bundle, preset, locale),
  };
}

export function buildReportHandoff(
  report: AnalysisReport,
  selection: HandoffSelectionState,
  preset: HandoffPresetId,
  options?: {
    taskGoal?: string;
    customLabels?: Record<string, string>;
    locale?: Locale;
    externalCandidateCount?: number;
    externalDispatchErrorCount?: number;
  }
): { bundle: HandoffFactBundle; text: string } {
  const locale = options?.locale ?? 'ru';
  const bundle = buildReportFactBundle(report, selection, options);
  return {
    bundle,
    text: generateHandoffText(bundle, preset, locale),
  };
}

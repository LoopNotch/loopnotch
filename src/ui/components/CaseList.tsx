/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  formatTokenCount,
  isOpenVerificationGroup,
  type CcusageMatchSummary,
  type CcusageSortMode,
} from '../../ccusage/index';
import type { CommandGroup } from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  CASE_FILTER_ORDER,
  formatCcusageUsdSummary,
  formatRuns,
  formatSessions,
  getCaseSafeTitle,
  hasUnlinkedCwdMismatch,
  isAmbiguousOrderGroup,
  isUnconfirmedRecoveryBranch,
  type CaseFilterId,
  type DemoMode,
} from '../utils';
import { ShieldLockIcon, StatusIcon, UploadIcon, WarningIcon } from './Icons';
import { Mark } from './Marks';

const filterIcons = {
  allRepeats: 'repeat',
  crossSession: 'layers',
  unresolved: 'issue',
  passedLatest: 'ok',
  allCommands: 'terminal',
} as const;

interface CaseListProps {
  onOpenImport: () => void;
  onLoadDemo: () => void;
  onLoadTutorialDemo: () => void;
  onClear: () => void;
  multipleProjects: boolean;
  hasData: boolean;
  demoMode: DemoMode;
  groups: readonly CommandGroup[];
  filteredGroups: readonly CommandGroup[];
  counts: Record<CaseFilterId, number>;
  singleRunOpenCount?: number;
  activeFilter: CaseFilterId;
  selectedKey: string | null;
  ccusageSummary: CcusageMatchSummary | null;
  sortMode: CcusageSortMode;
  onChangeSortMode: (mode: CcusageSortMode) => void;
  customLabels: Record<string, string>;
  locale: Locale;
  dict: Dictionary;
  onSelectFilter: (filter: CaseFilterId) => void;
  onSelectCase: (key: string) => void;
}

const PAGE_SIZE = 80;

export function CaseList({
  onOpenImport,
  onLoadDemo,
  onLoadTutorialDemo,
  onClear,
  hasData,
  multipleProjects,
  demoMode,
  groups,
  filteredGroups,
  counts,
  singleRunOpenCount = 0,
  activeFilter,
  selectedKey,
  ccusageSummary,
  sortMode,
  onChangeSortMode,
  customLabels,
  locale,
  dict,
  onSelectFilter,
  onSelectCase,
}: CaseListProps) {
  const isDemo = demoMode !== 'none';
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [activeFilter, groups]);

  const visibleGroups = filteredGroups.slice(0, visibleLimit);

  const handleKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT')
    ) {
      return;
    }

    if (filteredGroups.length === 0) return;

    const currentIdx = selectedKey
      ? filteredGroups.findIndex((g) => g.key === selectedKey)
      : -1;

    let nextIdx: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J') {
      e.preventDefault();
      nextIdx = currentIdx < filteredGroups.length - 1 ? currentIdx + 1 : 0;
    } else if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      nextIdx = currentIdx > 0 ? currentIdx - 1 : filteredGroups.length - 1;
    } else if (e.key === 'Home') {
      e.preventDefault();
      nextIdx = 0;
    } else if (e.key === 'End') {
      e.preventDefault();
      nextIdx = filteredGroups.length - 1;
    }

    if (nextIdx !== null) {
      const targetGroup = filteredGroups[nextIdx];
      if (!targetGroup) return;
      if (nextIdx >= visibleLimit) {
        setVisibleLimit(nextIdx + PAGE_SIZE);
      }
      onSelectCase(targetGroup.key);
      requestAnimationFrame(() => {
        itemRefs.current.get(targetGroup.key)?.focus();
      });
    }
  };

  return (
    <aside className="case-list-pane" aria-label={dict.caseList.ariaLabel}>
      <div className="side-label">{dict.caseList.filtersTitle}</div>
      <div
        className="filter-bar"
        role="group"
        aria-label={dict.caseList.filtersAriaLabel}
      >
        {CASE_FILTER_ORDER.map((filterId) => {
          const isActive = activeFilter === filterId;
          return (
            <button
              key={filterId}
              type="button"
              aria-pressed={isActive}
              className={`filter-pill${isActive ? ' is-active' : ''}`}
              onClick={() => onSelectFilter(filterId)}
            >
              <Mark name={filterIcons[filterId]} />
              <span>{dict.filters[filterId]}</span>
              <span className="pill-count">{counts[filterId]}</span>
            </button>
          );
        })}
      </div>
      <p className="filter-scope-note">{dict.caseList.repeatScopeNote}</p>
      {singleRunOpenCount > 0 && activeFilter !== 'allCommands' && (
        <div className="filter-scope-alert">
          <span>
            {dict.caseList.singleRunOpenNotePrefix} <strong>{singleRunOpenCount}</strong>
          </span>
          <button
            type="button"
            className="filter-scope-link"
            onClick={() => onSelectFilter('allCommands')}
          >
            {dict.caseList.singleRunOpenNoteSuffix}
          </button>
        </div>
      )}

      <div className="side-label commands-label">
        {dict.caseList.commandsTitle}
        <span
          className="key-hint"
          title={dict.caseList.keyboardHintTitle}
        >
          <kbd>↑</kbd>
          <kbd>↓</kbd>
        </span>
      </div>

      {ccusageSummary && groups.length > 0 && (
        <div
          className="sort-bar"
          role="group"
          aria-label={dict.ccusage.sortLabel}
        >
          <button
            type="button"
            className={`sort-pill${sortMode === 'default' ? ' is-active' : ''}`}
            aria-pressed={sortMode === 'default'}
            onClick={() => onChangeSortMode('default')}
          >
            {dict.ccusage.sortDefault}
          </button>
          <button
            type="button"
            className={`sort-pill${sortMode === 'open_checks_first' ? ' is-active' : ''}`}
            aria-pressed={sortMode === 'open_checks_first'}
            onClick={() => onChangeSortMode('open_checks_first')}
          >
            <Mark name="sort" size={14} />
            <span>{dict.ccusage.sortOpenChecksFirst}</span>
          </button>
        </div>
      )}

      <div
        className="case-list-scroll"
        role="listbox"
        aria-label={dict.caseList.listboxAriaLabel}
        onKeyDown={handleKeyDown}
      >
        {filteredGroups.length === 0 ? (
          <div className="case-list-empty">
            <p className="muted-text">
              {groups.length > 0
                ? dict.caseList.emptyFiltered
                : dict.caseList.emptyNoData}
            </p>
            {groups.length > 0 && activeFilter !== 'allCommands' && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onSelectFilter('allCommands')}
              >
                {dict.actions.showAllCommands} ({counts.allCommands})
              </button>
            )}
          </div>
        ) : (
          <>
            {visibleGroups.map((group) => {
              const isSelected = group.key === selectedKey;
              const isAmbiguousOrder = isAmbiguousOrderGroup(group);
              const isCrossBranch =
                group.classification === 'cross_branch_unconfirmed';
              const isUnknownBranch = isUnconfirmedRecoveryBranch(group);
              const isCwdMismatchOnOk =
                group.last.status === 'ok' && hasUnlinkedCwdMismatch(group);
              const isWarningState =
                isAmbiguousOrder || isCrossBranch || isUnknownBranch || isCwdMismatchOnOk;
              const safeTitle = getCaseSafeTitle(
                group,
                customLabels[group.key] ?? '',
                isDemo,
                dict
              );
              const spendLink = ccusageSummary?.byGroupKey[group.key] ?? null;
              const hasSpend = Boolean(
                spendLink && spendLink.matchedSessionCount > 0
              );
              const usdInfo =
                hasSpend && spendLink
                  ? formatCcusageUsdSummary(spendLink, dict)
                  : null;
              const isOpenCheck =
                sortMode === 'open_checks_first' &&
                isOpenVerificationGroup(group);

              return (
                <button
                  key={group.key}
                  ref={(el) => {
                    if (el) itemRefs.current.set(group.key, el);
                    else itemRefs.current.delete(group.key);
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`case-item${isSelected ? ' is-selected' : ''}`}
                  onClick={() => onSelectCase(group.key)}
                >
                  <span
                    className={`case-dot ${isWarningState ? 'unknown' : group.last.status}`}
                    aria-label={
                      isAmbiguousOrder
                        ? dict.classifications.ambiguous_order
                        : isCrossBranch
                          ? dict.classifications.cross_branch_unconfirmed
                          : isUnknownBranch
                            ? dict.caseDetail.unknownBranchUnconfirmedVerdict
                            : isCwdMismatchOnOk
                              ? group.unlinkedCwdMismatch?.chronology === 'after_latest'
                                ? dict.caseDetail.cwdMismatchPriorPassVerdict
                                : dict.caseDetail.cwdMismatchAmbiguousVerdict
                              : dict.statuses[group.last.status]
                    }
                  >
                    {isWarningState ? (
                      <WarningIcon size={16} />
                    ) : (
                      <StatusIcon status={group.last.status} size={16} />
                    )}
                  </span>
                  <span className="case-text">
                    <strong
                      className={`case-item-title${isDemo ? ' is-mono' : ''}`}
                      title={safeTitle}
                    >
                      {safeTitle}
                    </strong>
                    <span className="case-item-meta">
                      {formatRuns(group.runs.length, dict, locale)} ·{' '}
                      {formatSessions(group.sessionCount, dict, locale)}
                      {multipleProjects && ` · #${group.projectId}`}
                    </span>
                    {ccusageSummary && (
                      <span className="case-item-spend">
                        {isOpenCheck && (
                          <span className="signal-chip is-warning">
                            {dict.ccusage.openCheckBadge}
                          </span>
                        )}
                        {hasSpend && spendLink ? (
                          <span className="case-spend-inline is-mono">
                            {formatTokenCount(spendLink.totalTokens, locale)}{' '}
                            {dict.units.tokenShort}
                            {usdInfo &&
                              spendLink.usdCoverage === 'full' &&
                              ` · ${usdInfo.text}`}
                          </span>
                        ) : (
                          <span className="signal-chip is-neutral">
                            {dict.ccusage.noSpendBadge}
                          </span>
                        )}
                        {hasSpend && spendLink?.hasSharedSession && (
                          <span className="signal-chip is-neutral">
                            {dict.ccusage.sharedSessionBadge}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}

            {visibleLimit < filteredGroups.length && (
              <div className="case-list-more">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                >
                  {dict.actions.showMore} ({filteredGroups.length - visibleLimit})
                </button>
              </div>
            )}
          </>
        )}
      </div>
      <div className="side-bottom">
        <button type="button" className="drop-target" onClick={onOpenImport}>
          <UploadIcon size={20} />
          <span>
            <b>{dict.caseList.dropTargetTitle}</b>
            <small>{dict.caseList.dropTargetFormats}</small>
          </span>
        </button>
        <div className="side-controls">
          <span title={dict.caseList.localTitle}>
            <ShieldLockIcon size={16} />
            {dict.caseList.localShort}
          </span>
          <div className="side-demo-actions">
            {demoMode !== 'atlas' && (
              <button
                type="button"
                className="tool"
                onClick={onLoadDemo}
                title={dict.caseList.demoButtonTitle}
              >
                {dict.ccusage.atlasDemoAction}
              </button>
            )}
            {demoMode !== 'priority_tutorial' && (
              <button
                type="button"
                className="tool"
                onClick={onLoadTutorialDemo}
                title={dict.ccusage.tutorialDemoButtonTitle}
              >
                {dict.topBar.demoTutorialName}
              </button>
            )}
            <button
              type="button"
              className="tool clear-btn"
              disabled={!hasData}
              onClick={onClear}
              aria-label={dict.actions.clear}
              title={dict.actions.clear}
            >
              <Mark name="bin" size={16} />
              {dict.actions.clear}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

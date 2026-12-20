/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useState } from 'preact/hooks';
import type { AnalysisReport, CommandGroup } from '../../core/types';
import {
  buildReportHandoff,
  getDefaultSelection,
  type DraftStore,
  type HandoffCaseBadge,
  type HandoffPresetId,
  type HandoffSelectionState,
} from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  classificationToBadge,
  getCaseSafeTitle,
  hasUnlinkedCwdMismatch,
  isAmbiguousOrderGroup,
  isUnconfirmedRecoveryBranch,
} from '../utils';
import { HandoffEditor } from './HandoffEditor';
import { CloseIcon, WarningIcon } from './Icons';

interface ContextDrawerProps {
  isOpen: boolean;
  report: AnalysisReport;
  isDemo: boolean;
  draftStore: DraftStore;
  taskGoal: string;
  onTaskGoalChange: (goal: string) => void;
  customLabels: Record<string, string>;
  onCustomLabelChange: (groupKey: string, label: string) => void;
  preferredProjectId?: number;
  externalCandidateCount?: number;
  externalDispatchErrorCount?: number;
  resetNonce: number;
  locale: Locale;
  dict: Dictionary;
  onClose: () => void;
}

function getBadgeTone(badge: HandoffCaseBadge): string {
  switch (badge) {
    case 'repeated_error':
    case 'regressed_after_success':
      return 'tone-error';
    case 'ambiguous_order':
    case 'cross_branch_unconfirmed':
    case 'different_errors':
    case 'unknown_latest':
      return 'tone-warning';
    case 'recovered_after_error':
    case 'routine_success':
      return 'tone-success';
    case 'canceled_latest':
    case 'single_run':
      return 'tone-neutral';
  }
}

export function ContextDrawer({
  isOpen,
  report,
  isDemo,
  draftStore,
  taskGoal,
  onTaskGoalChange,
  customLabels,
  onCustomLabelChange,
  preferredProjectId,
  externalCandidateCount = 0,
  externalDispatchErrorCount = 0,
  resetNonce,
  locale,
  dict,
  onClose,
}: ContextDrawerProps) {
  const [preset, setPreset] = useState<HandoffPresetId>('continuation_prompt');
  const [selection, setSelection] = useState<HandoffSelectionState>(() =>
    getDefaultSelection(report, preferredProjectId)
  );

  useEffect(() => {
    setSelection(getDefaultSelection(report, preferredProjectId));
  }, [report, preferredProjectId, resetNonce]);

  useEffect(() => {
    setPreset('continuation_prompt');
  }, [resetNonce]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const visibleGroups: CommandGroup[] = selection.allowMixProjects
    ? report.groups
    : report.groups.filter((g) => g.projectId === selection.selectedProjectId);

  const handleProjectChange = (projectId: number) => {
    const projectGroups = report.groups.filter(
      (g) => g.projectId === projectId
    );
    const defaultForProj = getDefaultSelection(report, projectId);
    const keysInProj = defaultForProj.selectedGroupKeys.filter((k) =>
      projectGroups.some((g) => g.key === k)
    );
    setSelection({
      selectedProjectId: projectId,
      allowMixProjects: false,
      selectedGroupKeys:
        keysInProj.length > 0
          ? keysInProj
          : projectGroups.slice(0, 3).map((g) => g.key),
    });
  };

  const handleToggleMixProjects = (allowMix: boolean) => {
    if (allowMix) {
      const nextKeys =
        selection.selectedGroupKeys.length > 0
          ? selection.selectedGroupKeys
          : report.groups.slice(0, 5).map((g) => g.key);
      setSelection({
        selectedProjectId: 'all',
        allowMixProjects: true,
        selectedGroupKeys: nextKeys,
      });
    } else {
      const fallbackProjectId =
        preferredProjectId ?? report.projects[0]?.projectId ?? 1;
      setSelection(getDefaultSelection(report, fallbackProjectId));
    }
  };

  const handleToggleCase = (groupKey: string) => {
    setSelection((prev) => {
      const exists = prev.selectedGroupKeys.includes(groupKey);
      const nextKeys = exists
        ? prev.selectedGroupKeys.filter((k) => k !== groupKey)
        : [...prev.selectedGroupKeys, groupKey];
      return { ...prev, selectedGroupKeys: nextKeys };
    });
  };

  const handoff = buildReportHandoff(report, selection, preset, {
    taskGoal,
    customLabels,
    locale,
    externalCandidateCount,
    externalDispatchErrorCount,
  });

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div
        className="context-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={dict.contextDrawer.ariaLabel}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <h2>{dict.actions.prepareContext}</h2>
            <p className="muted-text small-note">
              {dict.contextDrawer.subtitle}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            onClick={onClose}
            aria-label={dict.contextDrawer.closeAria}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="drawer-content">
          {report.projects.length > 1 && (
            <section className="drawer-section">
              <h3>{dict.contextDrawer.projectSectionTitle}</h3>
              <div className="project-selector">
                {report.projects.map((proj) => {
                  const isActive =
                    !selection.allowMixProjects &&
                    selection.selectedProjectId === proj.projectId;
                  return (
                    <button
                      key={proj.projectId}
                      type="button"
                      disabled={selection.allowMixProjects}
                      className={`project-pill${isActive ? ' is-active' : ''}`}
                      onClick={() => handleProjectChange(proj.projectId)}
                    >
                      <strong>
                        {dict.contextDrawer.projectPrefix}
                        {proj.projectId}
                        {isDemo && proj.cwdDisplay
                          ? ` · ${proj.cwdDisplay}`
                          : ''}
                      </strong>
                      <span>
                        {dict.contextDrawer.commandsCountLabel}{' '}
                        {proj.groupCount} ·{' '}
                        {dict.contextDrawer.errorsCountLabel}{' '}
                        {proj.unresolvedErrorCount}
                      </span>
                    </button>
                  );
                })}
              </div>

              {!isDemo && (
                <details className="secret-details is-nested">
                  <summary>{dict.contextDrawer.showPathsSummary}</summary>
                  <ul className="project-paths-list">
                    {report.projects.map((proj) => (
                      <li key={proj.projectId}>
                        <strong>
                          {dict.contextDrawer.projectPrefix}
                          {proj.projectId}:
                        </strong>{' '}
                        <code>
                          {proj.cwdDisplay || dict.contextDrawer.unknownDir}
                        </code>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={selection.allowMixProjects}
                  onChange={(e) =>
                    handleToggleMixProjects(e.currentTarget.checked)
                  }
                />
                <span>{dict.contextDrawer.mixProjectsLabel}</span>
              </label>

              {selection.allowMixProjects && (
                <div className="inline-alert tone-warning" role="status">
                  <WarningIcon size={15} />
                  <span>{dict.contextDrawer.mixProjectsWarning}</span>
                </div>
              )}
            </section>
          )}

          <section className="drawer-section">
            <div className="section-head">
              <h3>
                {dict.contextDrawer.casesSectionTitle} (
                {selection.selectedGroupKeys.length}{' '}
                {dict.contextDrawer.casesOfWord} {visibleGroups.length})
              </h3>
            </div>

            {visibleGroups.length === 0 ? (
              <p className="muted-text">{dict.contextDrawer.noCasesInProject}</p>
            ) : (
              <div className="drawer-case-list">
                {visibleGroups.map((group) => {
                  const checked = selection.selectedGroupKeys.includes(
                    group.key
                  );
                  const isAmbiguousOrder = isAmbiguousOrderGroup(group);
                  const isUnknownBranch = isUnconfirmedRecoveryBranch(group);
                  const isCwdMismatchOnOk =
                    group.last.status === 'ok' && hasUnlinkedCwdMismatch(group);
                  const badge = classificationToBadge(group.classification);
                  const badgeTone =
                    isAmbiguousOrder || isUnknownBranch || isCwdMismatchOnOk
                      ? 'tone-warning'
                      : getBadgeTone(badge);
                  const badgeLabel = isAmbiguousOrder
                    ? dict.classifications.ambiguous_order
                    : isUnknownBranch
                      ? dict.caseDetail.unknownBranchUnconfirmedVerdict
                      : isCwdMismatchOnOk
                        ? group.unlinkedCwdMismatch?.chronology === 'after_latest'
                          ? dict.caseDetail.cwdMismatchPriorPassVerdict
                          : dict.caseDetail.cwdMismatchAmbiguousVerdict
                        : dict.handoffBadges[badge];
                  const customLabel = customLabels[group.key] ?? '';
                  const safeTitle = getCaseSafeTitle(
                    group,
                    customLabel,
                    isDemo,
                    dict
                  );

                  return (
                    <div
                      key={group.key}
                      className={`drawer-case-item${checked ? ' is-checked' : ''}`}
                    >
                      <label className="drawer-case-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleCase(group.key)}
                        />
                        <div className="drawer-case-info">
                          <div className="drawer-case-top">
                            <strong className={isDemo ? 'is-mono' : ''}>
                              {safeTitle}
                            </strong>
                            <span
                              className={`status-badge is-compact ${badgeTone}`}
                            >
                              {badgeLabel}
                            </span>
                          </div>
                          <span className="drawer-case-meta">
                            {group.runs.length} × · {group.agents.join(' · ')}
                            {report.projects.length > 1 &&
                            selection.allowMixProjects
                              ? ` · ${dict.contextDrawer.projectBadgePrefix}${group.projectId}`
                              : ''}
                          </span>
                        </div>
                      </label>

                      {checked && (
                        <div className="drawer-case-label-input">
                          <input
                            type="text"
                            className="text-input is-sm"
                            value={customLabel}
                            onInput={(e) =>
                              onCustomLabelChange(
                                group.key,
                                e.currentTarget.value
                              )
                            }
                            placeholder={dict.contextDrawer.customLabelPlaceholder}
                            maxLength={80}
                            aria-label={`${dict.contextDrawer.customLabelAriaPrefix} ${group.number}`}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="drawer-section">
            <HandoffEditor
              draftStore={draftStore}
              draftKey="report"
              preset={preset}
              onPresetChange={setPreset}
              generatedText={handoff.text}
              taskGoal={taskGoal}
              onTaskGoalChange={onTaskGoalChange}
              multipleProjectsMixed={handoff.bundle.multipleProjectsMixed}
              resetNonce={resetNonce}
              locale={locale}
              dict={dict}
            />
          </section>
        </div>
      </div>
    </div>
  );
}

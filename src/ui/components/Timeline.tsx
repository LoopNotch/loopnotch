/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { RunEvent } from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  formatDateLong,
  formatDuration,
  formatLogRef,
  formatTimestamp,
  formatTimeShort,
  getRunModelChanges,
} from '../utils';
import { StatusIcon } from './Icons';
import { AgentGlyph, Mark } from './Marks';

const MAX_COLLAPSED_RUNS = 30;

interface TimelineProps {
  runs: readonly RunEvent[];
  focusedRunIndex?: number | null;
  focusNonce?: number;
  locale: Locale;
  dict: Dictionary;
}

export function Timeline({
  runs,
  focusedRunIndex = null,
  focusNonce = 0,
  locale,
  dict,
}: TimelineProps) {
  const [all, setAll] = useState(false);
  const [openedRuns, setOpenedRuns] = useState<Set<number>>(() => new Set());
  const detailsRefs = useRef<Map<number, HTMLDetailsElement>>(new Map());
  const summaryRefs = useRef<Map<number, HTMLElement>>(new Map());
  const changes = getRunModelChanges(runs);
  const compact = !all && runs.length > MAX_COLLAPSED_RUNS;
  const items = compact
    ? [0, ...Array.from({ length: 29 }, (_, i) => runs.length - 29 + i)]
    : runs.map((_, i) => i);

  useEffect(() => {
    if (
      focusedRunIndex === null ||
      focusedRunIndex < 0 ||
      focusedRunIndex >= runs.length
    ) {
      return;
    }
    if (runs.length > MAX_COLLAPSED_RUNS && focusedRunIndex > 0 && focusedRunIndex < runs.length - 29) {
      setAll(true);
    }
    setOpenedRuns((prev) => {
      if (prev.has(focusedRunIndex)) return prev;
      const next = new Set(prev);
      next.add(focusedRunIndex);
      return next;
    });
    const raf = requestAnimationFrame(() => {
      const el = detailsRefs.current.get(focusedRunIndex);
      if (el) {
        el.open = true;
        el.scrollIntoView({ block: 'center' });
      }
      summaryRefs.current.get(focusedRunIndex)?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [focusedRunIndex, focusNonce, runs.length]);
  const date = (r: RunEvent) => formatDateLong(r.startedAt, locale);
  const oneDay = runs.length > 0 && date(runs[0]!) === date(runs.at(-1)!);
  const hasAnyBranchInRuns = runs.some((x) => Boolean(x.gitBranch));

  return (
    <section
      className="timeline-section"
      aria-label={dict.timeline.ariaLabel}
    >
      <div className="section-head">
        <h3>{dict.timeline.title}</h3>
        {oneDay && <span className="run-day">{date(runs[0]!)}</span>}
      </div>
      <div className="run-table">
        <div className="run-grid run-labels" aria-hidden="true">
          <span>{dict.timeline.timeCol}</span>
          <span>{dict.timeline.agentCol}</span>
          <span>{dict.timeline.modelCol}</span>
          <span>{dict.timeline.durationCol}</span>
          <span>{dict.timeline.statusCol}</span>
        </div>
        {items.map((i, pos) => {
          const r = runs[i]!;
          const duration = formatDuration(r.startedAt, r.completedAt, dict);
          const startShort = formatTimeShort(r.startedAt, locale);
          const endShort =
            r.completedAt !== null
              ? formatTimeShort(r.completedAt, locale)
              : null;

          return (
            <div key={i}>
              {compact && pos === 1 && (
                <button
                  type="button"
                  className="run-more"
                  onClick={() => setAll(true)}
                >
                  {dict.timeline.showMore} {runs.length - 30}
                </button>
              )}
              <details
                ref={(el) => {
                  if (el) detailsRefs.current.set(i, el);
                  else detailsRefs.current.delete(i);
                }}
                open={openedRuns.has(i) ? true : undefined}
                className={`run-item${focusedRunIndex === i && focusNonce > 0 ? ' is-highlighted' : ''}`}
                onToggle={(e) => {
                  const isOpen = e.currentTarget.open;
                  setOpenedRuns((prev) => {
                    if (isOpen === prev.has(i)) return prev;
                    const next = new Set(prev);
                    if (isOpen) next.add(i);
                    else next.delete(i);
                    return next;
                  });
                }}
              >
                <summary
                  ref={(el) => {
                    if (el) summaryRefs.current.set(i, el);
                    else summaryRefs.current.delete(i);
                  }}
                  className="run-grid"
                >
                  <span className="run-time">
                    {!oneDay && <small>{date(r)}</small>}
                    <span className="run-time-range">
                      {startShort}
                      {endShort && (
                        <span className="run-time-end"> → {endShort}</span>
                      )}
                    </span>
                  </span>
                  <span className="agent">
                    <AgentGlyph agent={r.agent} />
                    {r.agent}
                  </span>
                  <span className="run-model" title={r.model || ''}>
                    {r.model || '—'}
                  </span>
                  <span className="duration">{duration || '—'}</span>
                  <span className={`run-status ${r.status}`}>
                    <StatusIcon status={r.status} size={16} />
                    <span>{dict.statuses[r.status]}</span>
                    {r.parallelOverlap && (
                      <span className="signal-chip is-warning parallel-chip">
                        {dict.timeline.parallelRun}
                      </span>
                    )}
                  </span>
                  <Mark name="next" size={16} />
                </summary>
                <div className="run-info">
                  <p>
                    {dict.statusReasons[r.statusReason]}
                    {r.errorClusterId != null &&
                      ` · ${dict.timeline.errorClusterPrefix}${r.errorClusterId}`}
                    {r.parallelOverlap && ` · ${dict.timeline.parallelRun}`}
                  </p>
                  {r.model && (
                    <p>
                      {dict.timeline.modelLabel} · <code>{r.model}</code>
                      {changes[i] && ` · ${dict.timeline.modelChanged}`}
                    </p>
                  )}
                  {duration && (
                    <p className="narrow-only">
                      {dict.timeline.durationLabel} · {duration}
                    </p>
                  )}
                  <p>
                    {dict.timeline.startedLabel} ·{' '}
                    {formatTimestamp(r.startedAt, locale, dict)} ·{' '}
                    {dict.timeline.completedLabel} ·{' '}
                    {r.completedAt === null
                      ? dict.timeline.notRecorded
                      : formatTimestamp(r.completedAt, locale, dict)}
                  </p>
                  {(r.gitBranch || r.gitCommit || hasAnyBranchInRuns) && (
                    <p>
                      {r.gitBranch ? (
                        <>
                          {dict.timeline.gitMetaPrefix} ·{' '}
                          <code>{r.gitBranch}</code>
                        </>
                      ) : (
                        <>
                          {dict.timeline.gitMetaPrefix} ·{' '}
                          <span>{dict.timeline.branchUnknown}</span>
                        </>
                      )}
                      {r.gitCommit && (
                        <>
                          {' · '}
                          {dict.timeline.commitPrefix} ·{' '}
                          <code>{r.gitCommit.slice(0, 12)}</code>
                        </>
                      )}
                      {typeof r.gitDirty === 'boolean' &&
                        ` · ${
                          r.gitDirty
                            ? dict.timeline.dirtyTree
                            : dict.timeline.cleanTree
                        }`}
                    </p>
                  )}
                  <p>
                    {dict.timeline.filePrefix} {r.fileSlot} {r.fileName} ·{' '}
                    {formatLogRef(r.callRef, locale)}
                    {r.resultRef && ` → ${formatLogRef(r.resultRef, locale)}`}
                  </p>
                </div>
              </details>
            </div>
          );
        })}
      </div>
      {all && (
        <button
          type="button"
          className="run-more"
          onClick={() => setAll(false)}
        >
          {dict.timeline.collapse}
        </button>
      )}
    </section>
  );
}

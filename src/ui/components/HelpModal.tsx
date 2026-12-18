/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useState } from 'preact/hooks';
import {
  LIMITS,
  type AnalysisReport,
  type CheckFreshness,
  type FileDiagnostic,
} from '../../core/types';
import { copyTextExplicitly } from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import { formatBytes, formatFiles, getFreshnessTone } from '../utils';
import { APP_VERSION } from '../../version';
import { CloseIcon, CopyIcon, WarningIcon } from './Icons';

interface HelpModalProps {
  isOpen: boolean;
  isDemo: boolean;
  fileCount: number;
  report: AnalysisReport;
  diagnostics: readonly FileDiagnostic[];
  locale: Locale;
  dict: Dictionary;
  onClose: () => void;
}

const FRESHNESS_ORDER: readonly CheckFreshness[] = [
  'needs_attention',
  'different_branch',
  'different_commit',
  'same_branch_commit_unknown',
  'matches_known_version',
  'version_unknown',
] as const;

const LOOPNOTCH_VERSION = APP_VERSION;

function buildAnonymizedFeedbackTemplate(params: {
  locale: Locale;
  dict: Dictionary;
  isDemo: boolean;
  fileCount: number;
  report: AnalysisReport;
  diagnostics: readonly FileDiagnostic[];
}): string {
  const { locale, dict, isDemo, fileCount, report, diagnostics } = params;
  const detectedAgents = Array.from(
    new Set([
      ...diagnostics.flatMap((d) => d.formats),
      ...report.groups.flatMap((g) => g.agents),
    ])
  );
  const effectiveFiles = isDemo
    ? 0
    : diagnostics.length > 0
      ? diagnostics.length
      : fileCount;
  const skippedCount = diagnostics.reduce(
    (sum, d) => sum + d.skippedCalls + d.badLines,
    0
  );
  const agentsStr =
    detectedAgents.length > 0
      ? detectedAgents.join(', ')
      : locale === 'en'
        ? 'none'
        : 'нет';

  const header =
    locale === 'en'
      ? [
          `LoopNotch version: ${LOOPNOTCH_VERSION}`,
          `Session mode: ${isDemo ? 'demo' : effectiveFiles > 0 ? 'imported' : 'empty'}`,
          `Detected agents: ${agentsStr}`,
          `Files: ${effectiveFiles}, Events: ${report.totalRuns}, Skipped: ${skippedCount}`,
        ]
      : [
          `Версия LoopNotch: ${LOOPNOTCH_VERSION}`,
          `Режим: ${isDemo ? 'демо' : effectiveFiles > 0 ? 'импорт' : 'пусто'}`,
          `Обнаруженные агенты: ${agentsStr}`,
          `Файлов: ${effectiveFiles}, Событий: ${report.totalRuns}, Пропущено: ${skippedCount}`,
        ];

  return `${header.join('\n')}\n\n${dict.helpModal.feedbackTemplateText}`;
}

export function HelpModal({
  isOpen,
  isDemo,
  fileCount,
  report,
  diagnostics,
  locale,
  dict,
  onClose,
}: HelpModalProps) {
  const [feedbackCopyMessage, setFeedbackCopyMessage] = useState<string | null>(
    null
  );
  const [feedbackCopyOk, setFeedbackCopyOk] = useState(true);

  useEffect(() => {
    if (!isOpen) {
      setFeedbackCopyMessage(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    setFeedbackCopyMessage(null);
  }, [locale]);

  if (!isOpen) return null;

  const feedbackTemplate = buildAnonymizedFeedbackTemplate({
    locale,
    dict,
    isDemo,
    fileCount,
    report,
    diagnostics,
  });

  const handleCopyFeedback = async () => {
    const result = await copyTextExplicitly(feedbackTemplate, null, locale);
    setFeedbackCopyOk(result.ok);
    setFeedbackCopyMessage(
      result.ok ? dict.actions.copiedFeedbackTemplate : result.message
    );
  };

  const limitsText =
    locale === 'en'
      ? `${dict.helpModal.limitsNote}: up to ${formatFiles(LIMITS.MAX_FILES, dict, locale)}, ${formatBytes(LIMITS.MAX_FILE_BYTES, dict)} per file, ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)} total.`
      : `${dict.helpModal.limitsNote}: до ${formatFiles(LIMITS.MAX_FILES, dict, locale)}, до ${formatBytes(LIMITS.MAX_FILE_BYTES, dict)} на файл, до ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)} суммарно.`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog is-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="help-modal-title">
            {dict.app.name} · {dict.app.helpTitle}
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            onClick={onClose}
            aria-label={dict.helpModal.closeAria}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="modal-body help-sections">
          <section className="help-hero-box">
            <strong>{dict.app.heroTitle}</strong>
            <p className="muted-text">{dict.app.heroSubtitle}</p>
          </section>

          <section>
            <h3>{dict.helpModal.howToReadTitle}</h3>
            <p>{dict.helpModal.howToReadP1}</p>
            <p>{dict.helpModal.howToReadP2}</p>
          </section>

          <section>
            <h3>{dict.helpModal.freshnessTitle}</h3>
            <p>{dict.helpModal.freshnessIntro}</p>
            <ul className="freshness-legend">
              {FRESHNESS_ORDER.map((key) => (
                <li key={key}>
                  <span
                    className={`status-badge is-compact tone-${getFreshnessTone(key)}`}
                  >
                    {dict.freshness.labels[key]}
                  </span>
                  <span>{dict.freshness.descriptions[key]}</span>
                </li>
              ))}
            </ul>
            <p className="small-note">{dict.helpModal.freshnessCaveat}</p>
          </section>

          <section>
            <h3>{dict.helpModal.formatsTitle}</h3>
            <ul>
              <li>{dict.helpModal.formats.codex}</li>
              <li>{dict.helpModal.formats.claude}</li>
              <li>{dict.helpModal.formats.opencode}</li>
              <li>
                {dict.helpModal.formats.antigravity}{' '}
                <span className="experimental-tag">
                  {dict.diagnostics.experimentalTag}
                </span>
              </li>
            </ul>
            <div className="help-os-paths">
              <div className="field-label">{dict.importModal.osTabsLabel}</div>
              <ul className="os-summary-list">
                <li>
                  <strong>{dict.importModal.agents.codex.name}:</strong>{' '}
                  <code>{dict.importModal.agents.codex.macos}</code>
                </li>
                <li>
                  <strong>{dict.importModal.agents.claude.name}:</strong>{' '}
                  <code>{dict.importModal.agents.claude.macos}</code>
                </li>
                <li>
                  <strong>{dict.importModal.agents.opencode.name}:</strong>{' '}
                  <code>{dict.importModal.agents.opencode.macos}</code>
                </li>
                <li>
                  <strong>{dict.importModal.agents.antigravity.name}:</strong>{' '}
                  <code>{dict.importModal.agents.antigravity.macos}</code>
                </li>
              </ul>
            </div>
            <p className="muted-text small-note">{limitsText}</p>
          </section>

          <section>
            <h3>{dict.helpModal.ccusageTitle}</h3>
            <p>{dict.helpModal.ccusageBody}</p>
          </section>

          <section>
            <h3>{dict.helpModal.limitationsTitle}</h3>
            <ul>
              {dict.helpModal.limitations.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h3>{dict.helpModal.privacyTitle}</h3>
            <ul>
              {dict.helpModal.privacy.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </section>

          <section className="help-feedback-section">
            <h3>{dict.helpModal.feedbackTitle}</h3>
            <p>{dict.helpModal.feedbackIntro}</p>
            <div className="inline-alert tone-warning" role="note">
              <WarningIcon size={15} />
              <span>{dict.helpModal.feedbackPrivacyWarning}</span>
            </div>
            <pre className="code-well is-compact">{feedbackTemplate}</pre>
            <div className="feedback-actions">
              <button
                type="button"
                className="btn btn-accent-outline btn-sm"
                onClick={handleCopyFeedback}
              >
                <CopyIcon size={14} />
                <span>{dict.actions.copyFeedbackTemplate}</span>
              </button>
              {feedbackCopyMessage && (
                <span
                  className={`feedback-copy-status ${feedbackCopyOk ? 'ok' : 'unknown'}`}
                  role="status"
                  aria-live="polite"
                >
                  {feedbackCopyMessage}
                </span>
              )}
            </div>
          </section>
          <section>
            <h3>LoopNotch · MPL 2.0</h3>
            <p>
              {locale === 'ru'
                ? `Исходный код версии ${APP_VERSION}`
                : `Source for version ${APP_VERSION}`}
            </p>
            <code>{`github.com/LoopNotch/loopnotch/tree/v${APP_VERSION}`}</code>
          </section>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {dict.actions.close}
          </button>
        </div>
      </div>
    </div>
  );
}

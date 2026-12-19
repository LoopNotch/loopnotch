/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { copyTextExplicitly } from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  buildProInterestText,
  PRO_FEEDBACK_EMAIL,
  type ProWillingnessKey,
  type ProWorkflowKey,
} from '../utils';
import { CopyIcon } from './Icons';
import { Mark } from './Marks';

const WORKFLOW_KEYS: readonly ProWorkflowKey[] = [
  'detectNew',
  'priorityQueue',
  'handoffDiff',
] as const;

const WILLINGNESS_KEYS: readonly ProWillingnessKey[] = [
  'unspecified',
  'consider',
  'lower',
  'freeOnly',
] as const;

interface ProInterestPanelProps {
  resetNonce: number;
  locale: Locale;
  dict: Dictionary;
}

export function ProInterestPanel({
  resetNonce,
  locale,
  dict,
}: ProInterestPanelProps) {
  const [selectedWorkflows, setSelectedWorkflows] = useState<ProWorkflowKey[]>(
    []
  );
  const [willingness, setWillingness] =
    useState<ProWillingnessKey>('unspecified');
  const [copyStatus, setCopyStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [emailStatus, setEmailStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSelectedWorkflows([]);
    setWillingness('unspecified');
    setCopyStatus(null);
    setEmailStatus(null);
  }, [resetNonce]);

  useEffect(() => {
    setCopyStatus(null);
    setEmailStatus(null);
  }, [locale]);

  const toggleWorkflow = (key: ProWorkflowKey) => {
    setSelectedWorkflows((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
    setCopyStatus(null);
  };

  const interestText = useMemo(
    () =>
      buildProInterestText({
        dict,
        selectedWorkflows,
        willingness,
      }),
    [dict, selectedWorkflows, willingness]
  );

  const handleCopyText = async () => {
    const res = await copyTextExplicitly(
      interestText,
      textareaRef.current,
      locale,
      dict.proInterest.copiedText
    );
    setCopyStatus({
      ok: res.ok,
      message: res.ok
        ? dict.proInterest.copiedText
        : dict.proInterest.manualSelectFallback,
    });
  };

  const handleCopyEmail = async () => {
    const res = await copyTextExplicitly(
      PRO_FEEDBACK_EMAIL,
      emailInputRef.current,
      locale,
      dict.proInterest.copiedEmail
    );
    setEmailStatus({
      ok: res.ok,
      message: res.ok
        ? dict.proInterest.copiedEmail
        : dict.proInterest.manualSelectFallback,
    });
  };

  const mailtoHref = useMemo(() => {
    const subject = encodeURIComponent(dict.proInterest.textHeader);
    const body = encodeURIComponent(interestText);
    return `mailto:${PRO_FEEDBACK_EMAIL}?subject=${subject}&body=${body}`;
  }, [dict.proInterest.textHeader, interestText]);

  return (
    <details
      key={`pro-${resetNonce}`}
      className="pro-interest-panel"
    >
      <summary className="pro-interest-summary">
        <span>{dict.proInterest.toggleLabel}</span>
        <span className="status-badge is-compact tone-neutral">
          {dict.proInterest.plannedTag}
        </span>
        <Mark name="next" size={15} />
      </summary>

      <div className="pro-interest-body">
        <div className="pro-interest-intro">
          <h3>{dict.proInterest.heading}</h3>
          <p>{dict.proInterest.description}</p>
        </div>

        <div className="pro-mockup-box">
          <div className="pro-mockup-head">
            <span className="status-badge is-compact tone-warning">
              {dict.proInterest.mockupBadge}
            </span>
            <span className="small-note">{dict.proInterest.mockupTitle}</span>
          </div>
          <pre className="pro-mockup-lines is-mono">
            {dict.proInterest.mockupLines.join('\n')}
          </pre>
        </div>

        <div className="pro-price-box">
          <strong>{dict.proInterest.priceAnchor}</strong>
          <p className="small-note">{dict.proInterest.honestNotice}</p>
        </div>

        <fieldset className="pro-fieldset">
          <legend className="field-label">
            {dict.proInterest.workflowLabel}
          </legend>
          <div className="pro-options-list">
            {WORKFLOW_KEYS.map((key) => (
              <label key={key} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={selectedWorkflows.includes(key)}
                  onChange={() => toggleWorkflow(key)}
                />
                <span>{dict.proInterest.workflowOptions[key]}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="pro-fieldset">
          <legend className="field-label">
            {dict.proInterest.willingnessLabel}
          </legend>
          <div className="pro-options-list">
            {WILLINGNESS_KEYS.map((key) => (
              <label key={key} className="radio-row">
                <input
                  type="radio"
                  name={`pro-willingness-${resetNonce}`}
                  value={key}
                  checked={willingness === key}
                  onChange={() => {
                    setWillingness(key);
                    setCopyStatus(null);
                  }}
                />
                <span>{dict.proInterest.willingnessOptions[key]}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="pro-email-row">
          <span className="field-label">{dict.proInterest.emailLabel}</span>
          <div className="cc-cmd-field">
            <input
              ref={emailInputRef}
              type="text"
              readOnly
              className="text-input is-sm is-mono cc-cmd-input"
              value={PRO_FEEDBACK_EMAIL}
              aria-label={dict.proInterest.emailLabel}
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleCopyEmail()}
            >
              <CopyIcon size={14} />
              <span>{dict.proInterest.copyEmail}</span>
            </button>
          </div>
          {emailStatus && (
            <span
              className={`cc-copy-status ${emailStatus.ok ? 'ok' : 'unknown'}`}
              role="status"
              aria-live="polite"
            >
              {emailStatus.message}
            </span>
          )}
        </div>

        <div className="editor-area-wrap">
          <span className="field-label">{dict.proInterest.previewLabel}</span>
          <textarea
            ref={textareaRef}
            readOnly
            className="handoff-textarea pro-preview-textarea"
            rows={5}
            value={interestText}
            aria-label={dict.proInterest.previewAriaLabel}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>

        {copyStatus && (
          <div
            className={`inline-alert ${copyStatus.ok ? 'tone-success' : 'tone-warning'}`}
            role="status"
            aria-live="polite"
          >
            <span>{copyStatus.message}</span>
          </div>
        )}

        <div className="pro-actions">
          <button
            type="button"
            className="btn btn-accent-outline btn-sm"
            onClick={() => void handleCopyText()}
          >
            <CopyIcon size={14} />
            <span>{dict.proInterest.copyText}</span>
          </button>
          <a
            href={mailtoHref}
            className="btn btn-ghost btn-sm pro-mailto-link"
          >
            <span>{locale === 'en' ? 'Open in email app' : 'Открыть в почте'}</span>
          </a>
        </div>
      </div>
    </details>
  );
}

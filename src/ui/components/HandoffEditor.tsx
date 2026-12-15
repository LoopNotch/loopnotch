/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  copyTextExplicitly,
  detectSecrets,
  type ClipboardResult,
  type DraftStore,
  type HandoffPresetId,
  type SecretCheckResult,
} from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import { CopyIcon, WarningIcon } from './Icons';

interface HandoffEditorProps {
  draftStore: DraftStore;
  draftKey: string;
  preset: HandoffPresetId;
  onPresetChange: (preset: HandoffPresetId) => void;
  generatedText: string;
  taskGoal: string;
  onTaskGoalChange: (goal: string) => void;
  showCustomLabelInput?: boolean;
  customLabel?: string;
  onCustomLabelChange?: (label: string) => void;
  multipleProjectsMixed?: boolean;
  resetNonce?: number;
  compact?: boolean;
  locale: Locale;
  dict: Dictionary;
}

const PRESET_ORDER: readonly HandoffPresetId[] = [
  'brief',
  'checklist',
  'continuation_prompt',
] as const;

export function HandoffEditor({
  draftStore,
  draftKey,
  preset,
  onPresetChange,
  generatedText,
  taskGoal,
  onTaskGoalChange,
  showCustomLabelInput = false,
  customLabel = '',
  onCustomLabelChange,
  multipleProjectsMixed = false,
  resetNonce = 0,
  compact = false,
  locale,
  dict,
}: HandoffEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [, setLocalTick] = useState(0);
  const [secretAlert, setSecretAlert] = useState<SecretCheckResult | null>(
    null
  );
  const [copyResult, setCopyResult] = useState<ClipboardResult | null>(null);

  const bump = () => setLocalTick((n) => n + 1);

  useMemo(() => {
    draftStore.syncGenerated(draftKey, preset, generatedText);
  }, [draftStore, draftKey, preset, generatedText, resetNonce]);

  useEffect(() => {
    setSecretAlert(null);
    setCopyResult(null);
  }, [draftKey, preset, generatedText, resetNonce]);

  const entry = draftStore.getDraft(draftKey);
  const text = entry?.text ?? generatedText;
  const isDirty = entry?.isDirty ?? false;
  const pendingRegen = draftStore.hasPendingRegeneration(draftKey);

  const handleManualEdit = (value: string) => {
    draftStore.updateManualText(draftKey, preset, value);
    setSecretAlert(null);
    setCopyResult(null);
    bump();
  };

  const handleApplyRegen = () => {
    draftStore.applyRegeneration(draftKey);
    setSecretAlert(null);
    setCopyResult(null);
    bump();
  };

  const handleKeepManual = () => {
    draftStore.keepManualEdits(draftKey);
    bump();
  };

  const handleReset = () => {
    draftStore.resetToGenerated(draftKey);
    setSecretAlert(null);
    setCopyResult(null);
    bump();
  };

  const performCopy = async () => {
    const result = await copyTextExplicitly(text, textareaRef.current, locale);
    setCopyResult(result);
    setSecretAlert(null);
  };

  const handleCopyClick = async () => {
    const check = detectSecrets(text, locale);
    if (check.hasFindings) {
      setSecretAlert(check);
      setCopyResult(null);
      return;
    }
    await performCopy();
  };

  return (
    <div className={`handoff-editor${compact ? ' is-compact' : ''}`}>
      <div
        className="preset-switcher"
        role="tablist"
        aria-label={dict.handoffEditor.presetAriaLabel}
      >
        {PRESET_ORDER.map((presetId) => {
          const active = preset === presetId;
          return (
            <button
              key={presetId}
              type="button"
              role="tab"
              aria-selected={active}
              className={`preset-btn${active ? ' is-active' : ''}`}
              onClick={() => onPresetChange(presetId)}
            >
              {dict.presets[presetId].label}
            </button>
          );
        })}
      </div>

      <p className="preset-hint">{dict.presets[preset].hint}</p>

      <div className="handoff-inputs">
        <label className="field-group">
          <span className="field-label">
            {dict.handoffEditor.taskGoalLabel}
          </span>
          <input
            type="text"
            className="text-input"
            value={taskGoal}
            onInput={(e) => onTaskGoalChange(e.currentTarget.value)}
            placeholder={dict.handoffEditor.taskGoalPlaceholder}
            maxLength={160}
          />
        </label>

        {showCustomLabelInput && onCustomLabelChange && (
          <label className="field-group">
            <span className="field-label">
              {dict.handoffEditor.customLabelLabel}
            </span>
            <input
              type="text"
              className="text-input"
              value={customLabel}
              onInput={(e) => onCustomLabelChange(e.currentTarget.value)}
              placeholder={dict.handoffEditor.customLabelPlaceholder}
              maxLength={80}
            />
          </label>
        )}
      </div>

      <p className="safe-hint">{dict.handoffEditor.safeHint}</p>

      {multipleProjectsMixed && (
        <div className="inline-alert tone-warning" role="status">
          <WarningIcon size={15} />
          <span>{dict.handoffEditor.mixedProjectsWarning}</span>
        </div>
      )}

      {pendingRegen && (
        <div className="inline-alert tone-warning" role="status">
          <WarningIcon size={15} />
          <div className="alert-body">
            <p>{dict.handoffEditor.pendingRegenText}</p>
            <div className="alert-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleApplyRegen}
              >
                {dict.actions.applyRegen}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={handleKeepManual}
              >
                {dict.actions.keepManual}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="editor-area-wrap">
        <div className="editor-area-head">
          <span className="field-label">{dict.handoffEditor.editorLabel}</span>
          <span className="char-counter">
            {text.length} {dict.handoffEditor.charsSuffix}
          </span>
        </div>
        <textarea
          ref={textareaRef}
          className="handoff-textarea"
          rows={compact ? 7 : 10}
          value={text}
          onInput={(e) => handleManualEdit(e.currentTarget.value)}
          aria-label={dict.handoffEditor.editorAriaLabel}
        />
      </div>

      {secretAlert && secretAlert.hasFindings && (
        <div className="inline-alert tone-error" role="alert">
          <WarningIcon size={16} />
          <div className="alert-body">
            <strong>
              {dict.handoffEditor.secretAlertTitle} {secretAlert.totalMatches})
            </strong>
            <ul className="secret-category-list">
              {secretAlert.findings.map((finding) => (
                <li key={finding.category}>
                  {finding.label}: {finding.count}
                </li>
              ))}
            </ul>
            <p className="muted-text">{dict.handoffEditor.secretAlertHint}</p>
            <div className="alert-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setSecretAlert(null);
                  textareaRef.current?.focus();
                }}
              >
                {dict.actions.backToEdit}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={performCopy}
              >
                {dict.actions.copyAnyway}
              </button>
            </div>
          </div>
        </div>
      )}

      {copyResult && (
        <div
          className={`inline-alert ${copyResult.ok ? 'tone-success' : 'tone-warning'}`}
          role="status"
          aria-live="polite"
        >
          <span>{copyResult.message}</span>
        </div>
      )}

      <div className="editor-footer">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={!isDirty}
          onClick={handleReset}
        >
          {dict.actions.restoreGenerated}
        </button>

        <button
          type="button"
          className="btn btn-primary"
          disabled={!text.trim()}
          onClick={handleCopyClick}
        >
          <CopyIcon size={15} />
          <span>{dict.actions.copySummary}</span>
        </button>
      </div>
    </div>
  );
}

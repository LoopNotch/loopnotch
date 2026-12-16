/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { LIMITS } from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  detectInitialOs,
  formatBytes,
  formatFiles,
  OS_KEYS,
  type OsKey,
} from '../utils';
import { CcusageCommandsBox } from './CcusageCommandsBox';
import { CloseIcon, ShieldLockIcon, WarningIcon } from './Icons';
import { AgentGlyph, Mark } from './Marks';

interface ImportModalProps {
  isOpen: boolean;
  initialFocus: 'logs' | 'ccusage';
  hasExistingUserFiles: boolean;
  hasActiveCcusage: boolean;
  initialJoinMode: boolean;
  locale: Locale;
  dict: Dictionary;
  onClose: () => void;
  onImportFiles: (
    files: File[],
    options: { addToExisting: boolean; joinAsSingleProject: boolean }
  ) => void;
  onImportCcusageFiles: (files: File[]) => void;
}

export function ImportModal({
  isOpen,
  initialFocus,
  hasExistingUserFiles,
  hasActiveCcusage,
  initialJoinMode,
  locale,
  dict,
  onClose,
  onImportFiles,
  onImportCcusageFiles,
}: ImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ccusageInputRef = useRef<HTMLInputElement | null>(null);
  const ccusageDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const [addToExisting, setAddToExisting] = useState(hasExistingUserFiles);
  const [joinAsSingleProject, setJoinAsSingleProject] =
    useState(initialJoinMode);
  const [selectedOs, setSelectedOs] = useState<OsKey>(detectInitialOs);

  useEffect(() => {
    if (isOpen) {
      setAddToExisting(hasExistingUserFiles);
      setJoinAsSingleProject(initialJoinMode);
      if (initialFocus === 'ccusage' && ccusageDetailsRef.current) {
        ccusageDetailsRef.current.open = true;
        requestAnimationFrame(() => {
          ccusageDetailsRef.current?.scrollIntoView({ block: 'end' });
        });
      }
    }
  }, [isOpen, initialFocus, hasExistingUserFiles, initialJoinMode]);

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

  const handleChooseClick = () => {
    fileInputRef.current?.click();
  };

  const handleChooseCcusageClick = () => {
    ccusageInputRef.current?.click();
  };

  const handleFilesSelected = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const picked = input.files ? Array.from(input.files) : [];
    input.value = '';
    importSelection(picked);
  };

  const handleCcusageFilesSelected = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const picked = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (picked.length === 0) return;
    onClose();
    onImportCcusageFiles(picked);
  };

  const importSelection = (picked: File[]) => {
    if (picked.length === 0) return;
    onClose();
    onImportFiles(picked, {
      addToExisting: hasExistingUserFiles && addToExisting,
      joinAsSingleProject,
    });
  };

  const agentRows = [
    {
      key: 'codex' as const,
      glyph: 'Codex' as const,
      info: dict.importModal.agents.codex,
    },
    {
      key: 'claude' as const,
      glyph: 'Claude Code' as const,
      info: dict.importModal.agents.claude,
    },
    {
      key: 'opencode' as const,
      glyph: 'OpenCode' as const,
      info: dict.importModal.agents.opencode,
    },
    {
      key: 'antigravity' as const,
      glyph: 'Antigravity' as const,
      info: dict.importModal.agents.antigravity,
    },
  ];

  const codexArchivedPath =
    selectedOs === 'windows'
      ? dict.logPathsHelp.codexArchivedWindows
      : dict.logPathsHelp.codexArchivedUnix;

  const limitsSummary =
    locale === 'en'
      ? `Up to ${formatFiles(LIMITS.MAX_FILES, dict, locale)} (${dict.importModal.limitsNote}) · ${formatBytes(LIMITS.MAX_FILE_BYTES, dict)} per file · ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)} total`
      : `До ${formatFiles(LIMITS.MAX_FILES, dict, locale)} ${dict.importModal.limitsNote} · ${formatBytes(LIMITS.MAX_FILE_BYTES, dict)} на файл · ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)} всего`;

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        accept=".jsonl,.json,.ndjson"
        onChange={handleFilesSelected}
      />
      <input
        ref={ccusageInputRef}
        type="file"
        multiple
        hidden
        accept=".json"
        onChange={handleCcusageFilesSelected}
      />

      {isOpen && (
        <div
          className="modal-backdrop"
          onClick={onClose}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            importSelection(Array.from(e.dataTransfer?.files ?? []));
          }}
        >
          <div
            className="modal-dialog is-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="import-modal-title">{dict.importModal.title}</h2>
              <button
                type="button"
                className="btn btn-icon"
                onClick={onClose}
                aria-label={dict.importModal.closeAria}
              >
                <CloseIcon size={16} />
              </button>
            </div>

            <div className="modal-body">
              <p>{dict.importModal.intro}</p>
              <p className="log-paths-privacy">
                <ShieldLockIcon size={14} />
                <span>{dict.logPathsHelp.noHomeFolderNote}</span>
              </p>

              <div className="os-tabs-bar">
                <span className="field-label">{dict.importModal.osTabsLabel}</span>
                <div
                  className="preset-switcher"
                  role="tablist"
                  aria-label={dict.importModal.osTabsLabel}
                >
                  {OS_KEYS.map((os) => (
                    <button
                      key={os}
                      type="button"
                      role="tab"
                      aria-selected={selectedOs === os}
                      className={`preset-btn${selectedOs === os ? ' is-active' : ''}`}
                      onClick={() => setSelectedOs(os)}
                    >
                      {dict.importModal.osTabs[os]}
                    </button>
                  ))}
                </div>
              </div>

              <ul className="format-list">
                {agentRows.map(({ key, glyph, info }) => (
                  <li key={key}>
                    <strong>
                      <AgentGlyph agent={glyph} />
                      {info.name}
                    </strong>
                    <span>
                      <span>{info.desc}</span>
                      <code className="os-path-code">{info[selectedOs]}</code>
                      {key === 'codex' && (
                        <small>
                          {dict.logPathsHelp.codexArchivedLabel}:{' '}
                          <code>{codexArchivedPath}</code>
                        </small>
                      )}
                      {info.experimentalNote && (
                        <small>{info.experimentalNote}</small>
                      )}
                    </span>
                  </li>
                ))}
              </ul>

              <p className="muted-text small-note">
                {dict.logPathsHelp.customPathsCaveat}
              </p>
              <p className="muted-text small-note">{limitsSummary}</p>

              {hasExistingUserFiles && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={addToExisting}
                    onChange={(e) => setAddToExisting(e.currentTarget.checked)}
                  />
                  <span>{dict.importModal.addToExisting}</span>
                </label>
              )}

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={joinAsSingleProject}
                  onChange={(e) =>
                    setJoinAsSingleProject(e.currentTarget.checked)
                  }
                />
                <span>{dict.importModal.joinAsSingleProject}</span>
              </label>

              {joinAsSingleProject && (
                <div className="inline-alert tone-warning" role="status">
                  <WarningIcon size={15} />
                  <span>{dict.importModal.joinWarning}</span>
                </div>
              )}

              <details
                ref={ccusageDetailsRef}
                className="cc-modal-section"
                open={initialFocus === 'ccusage'}
              >
                <summary className="cc-modal-summary">
                  <Mark name="coins" size={16} />
                  <span>{dict.ccusage.commandSectionTitle}</span>
                  <Mark name="next" size={15} />
                </summary>
                <div className="cc-modal-body">
                  <p className="small-note">{dict.ccusage.commandSectionIntro}</p>
                  <CcusageCommandsBox locale={locale} dict={dict} compact />
                  <p className="small-note">{dict.ccusage.mixedBatchHint}</p>
                  <div className="cc-modal-actions">
                    <button
                      type="button"
                      className="btn btn-accent-outline btn-sm"
                      onClick={handleChooseCcusageClick}
                    >
                      {hasActiveCcusage
                        ? dict.ccusage.replaceReportAction
                        : dict.ccusage.chooseFileAction}
                    </button>
                  </div>
                </div>
              </details>
            </div>

            <div className="modal-footer">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                {dict.actions.cancel}
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleChooseCcusageClick}
              >
                {hasActiveCcusage
                  ? dict.ccusage.replaceReportAction
                  : dict.ccusage.addSpendAction}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleChooseClick}
              >
                {dict.actions.chooseFiles}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* SPDX-License-Identifier: MPL-2.0 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { copyTextExplicitly } from '../../handoff/index';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  CCUSAGE_COMMAND_NO_COST,
  CCUSAGE_COMMAND_STANDARD,
} from '../utils';
import { CopyIcon, WarningIcon } from './Icons';

interface CcusageCommandsBoxProps {
  locale: Locale;
  dict: Dictionary;
  compact?: boolean;
}

export function CcusageCommandsBox({
  locale,
  dict,
  compact = false,
}: CcusageCommandsBoxProps) {
  const stdInputRef = useRef<HTMLInputElement | null>(null);
  const noCostInputRef = useRef<HTMLInputElement | null>(null);
  const [copyStatus, setCopyStatus] = useState<{
    key: 'std' | 'noCost';
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    setCopyStatus(null);
  }, [locale]);

  const handleCopy = async (
    key: 'std' | 'noCost',
    cmd: string,
    inputEl: HTMLInputElement | null
  ) => {
    const result = await copyTextExplicitly(
      cmd,
      inputEl,
      locale,
      dict.ccusage.copiedCommand
    );
    setCopyStatus({ key, ok: result.ok, message: result.message });
  };

  return (
    <div className={`cc-commands-box${compact ? ' is-compact' : ''}`}>
      <p className="small-note cc-filename-warn">
        <WarningIcon size={14} />
        <span>{dict.ccusage.freeFilenameWarning}</span>
      </p>

      <div className="cc-cmd-row">
        <span className="field-label">{dict.ccusage.standardCommandLabel}</span>
        <div className="cc-cmd-field">
          <input
            ref={stdInputRef}
            type="text"
            readOnly
            className="text-input is-sm is-mono cc-cmd-input"
            value={CCUSAGE_COMMAND_STANDARD}
            aria-label={dict.ccusage.standardCommandLabel}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void handleCopy(
                'std',
                CCUSAGE_COMMAND_STANDARD,
                stdInputRef.current
              )
            }
          >
            <CopyIcon size={14} />
            <span>{dict.ccusage.copyCommand}</span>
          </button>
        </div>
        {copyStatus?.key === 'std' && (
          <span
            className={`cc-copy-status ${copyStatus.ok ? 'ok' : 'unknown'}`}
            role="status"
            aria-live="polite"
          >
            {copyStatus.message}
          </span>
        )}
      </div>

      <div className="cc-cmd-row">
        <span className="field-label">{dict.ccusage.noCostCommandLabel}</span>
        <div className="cc-cmd-field">
          <input
            ref={noCostInputRef}
            type="text"
            readOnly
            className="text-input is-sm is-mono cc-cmd-input"
            value={CCUSAGE_COMMAND_NO_COST}
            aria-label={dict.ccusage.noCostCommandLabel}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void handleCopy(
                'noCost',
                CCUSAGE_COMMAND_NO_COST,
                noCostInputRef.current
              )
            }
          >
            <CopyIcon size={14} />
            <span>{dict.ccusage.copyCommand}</span>
          </button>
        </div>
        {copyStatus?.key === 'noCost' && (
          <span
            className={`cc-copy-status ${copyStatus.ok ? 'ok' : 'unknown'}`}
            role="status"
            aria-live="polite"
          >
            {copyStatus.message}
          </span>
        )}
      </div>
    </div>
  );
}

/* SPDX-License-Identifier: MPL-2.0 */
import { useState } from 'preact/hooks';
import type { Dictionary } from '../../i18n/index';
import { detectInitialOs, OS_KEYS, type OsKey } from '../utils';
import { ShieldLockIcon } from './Icons';
import { AgentGlyph, Mark } from './Marks';

interface LogPathsHelpProps {
  dict: Dictionary;
  defaultOpen?: boolean;
  compact?: boolean;
}

export function LogPathsHelp({
  dict,
  defaultOpen = false,
  compact = false,
}: LogPathsHelpProps) {
  const [selectedOs, setSelectedOs] = useState<OsKey>(detectInitialOs);

  const codexArchivedPath =
    selectedOs === 'windows'
      ? dict.logPathsHelp.codexArchivedWindows
      : dict.logPathsHelp.codexArchivedUnix;

  return (
    <details
      className={`log-paths-help${compact ? ' is-compact' : ''}`}
      open={defaultOpen}
    >
      <summary className="log-paths-summary">
        <Mark name="folder" size={16} />
        <span>{dict.logPathsHelp.summaryTitle}</span>
        <Mark name="next" size={15} />
      </summary>

      <div className="log-paths-body">
        <div className="log-paths-head">
          <p className="log-paths-privacy">
            <ShieldLockIcon size={14} />
            <span>{dict.logPathsHelp.noHomeFolderNote}</span>
          </p>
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

        <ul className="log-paths-list">
          <li>
            <div className="log-paths-agent">
              <AgentGlyph agent="Codex" />
              <strong>{dict.importModal.agents.codex.name}</strong>
            </div>
            <div className="log-paths-values">
              <code className="os-path-code">
                {dict.importModal.agents.codex[selectedOs]}
              </code>
              <span className="small-note">
                {dict.logPathsHelp.codexArchivedLabel}:{' '}
                <code>{codexArchivedPath}</code>
              </span>
            </div>
          </li>

          <li>
            <div className="log-paths-agent">
              <AgentGlyph agent="Claude Code" />
              <strong>{dict.importModal.agents.claude.name}</strong>
            </div>
            <div className="log-paths-values">
              <code className="os-path-code">
                {dict.importModal.agents.claude[selectedOs]}
              </code>
              <span className="small-note">
                {dict.logPathsHelp.claudeProjectNote}
              </span>
            </div>
          </li>
        </ul>

        <p className="small-note">{dict.logPathsHelp.customPathsCaveat}</p>
        <p className="small-note">{dict.logPathsHelp.otherAgentsNote}</p>
      </div>
    </details>
  );
}

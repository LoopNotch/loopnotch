/* SPDX-License-Identifier: MPL-2.0 */
import type { AnalysisReport } from '../../core/types';
import type { Dictionary, Locale } from '../../i18n/index';
import {
  formatFiles,
  formatRuns,
  formatSessions,
  type DemoMode,
  type ThemeMode,
} from '../utils';
import { MoonIcon, SunIcon, UploadIcon } from './Icons';
import { Mark, Wordmark } from './Marks';

interface TopBarProps {
  demoMode: DemoMode;
  fileCount: number;
  hasCcusage: boolean;
  report: AnalysisReport;
  loadingStatus: string | null;
  theme: ThemeMode;
  locale: Locale;
  dict: Dictionary;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onOpenImport: () => void;
  onOpenCcusageImport: () => void;
  onOpenContextDrawer: () => void;
  onOpenHelp: () => void;
  onShowCases: () => void;
  casesOpen: boolean;
}

export function TopBar({
  demoMode,
  fileCount,
  hasCcusage,
  report,
  loadingStatus,
  theme,
  locale,
  dict,
  onToggleTheme,
  onToggleLocale,
  onOpenImport,
  onOpenCcusageImport,
  onOpenContextDrawer,
  onOpenHelp,
  onShowCases,
  casesOpen,
}: TopBarProps) {
  const isDemo = demoMode !== 'none';
  const scopeName =
    loadingStatus ||
    (demoMode === 'priority_tutorial'
      ? dict.topBar.demoTutorialName
      : demoMode === 'atlas'
        ? dict.topBar.demoProjectName
        : fileCount
          ? formatFiles(fileCount, dict, locale)
          : dict.topBar.newReport);
  const demoTitle =
    demoMode === 'priority_tutorial'
      ? dict.topBar.demoTutorialTitle
      : dict.topBar.demoTitle;
  const themeName =
    theme === 'system'
      ? dict.app.themeSystem
      : theme === 'dark'
        ? dict.app.themeDark
        : dict.app.themeLight;
  const themeLabel = `${themeName} ${dict.app.themeLabelSuffix}. ${
    theme === 'system' ? dict.app.themeSwitch : dict.app.themeNext
  }`;
  const langToggleTitle =
    locale === 'ru' ? dict.app.langSwitchToEn : dict.app.langSwitchToRu;

  return (
    <header className="topbar">
      <div className="brand-cell">
        <Wordmark tagline={dict.app.tagline} />
        <button
          type="button"
          className="tool toggle-nav"
          aria-label={dict.topBar.toggleNavLabel}
          aria-expanded={casesOpen}
          onClick={onShowCases}
        >
          <Mark name="panel" size={20} />
        </button>
      </div>
      <div className="bar-body">
        <div className="scope" role="status">
          <Mark name="folder" size={18} />
          <strong>{scopeName}</strong>
          {isDemo && <small title={demoTitle}>{dict.caseDetail.demoTag}</small>}
          {!loadingStatus && report.totalRuns > 0 && (
            <span className="scope-count">
              {formatSessions(report.sessionCount, dict, locale)} ·{' '}
              {formatRuns(report.totalRuns, dict, locale)}
            </span>
          )}
        </div>
        <div className="bar-tools">
          <button
            type="button"
            className="tool"
            aria-label={dict.app.helpTitle}
            title={dict.app.helpTitle}
            onClick={onOpenHelp}
          >
            <Mark name="help" size={19} />
          </button>
          <button
            type="button"
            className="tool lang-btn"
            onClick={onToggleLocale}
            aria-label={langToggleTitle}
            title={langToggleTitle}
          >
            <span className={locale === 'ru' ? 'is-active-lang' : undefined}>
              RU
            </span>
            <span className="lang-sep" aria-hidden="true">
              /
            </span>
            <span className={locale === 'en' ? 'is-active-lang' : undefined}>
              EN
            </span>
          </button>
          <button
            type="button"
            className="tool theme-btn"
            title={themeLabel}
            aria-label={themeLabel}
            onClick={onToggleTheme}
          >
            {theme === 'system' ? (
              <Mark name="monitor" size={19} />
            ) : theme === 'dark' ? (
              <MoonIcon size={18} />
            ) : (
              <SunIcon size={19} />
            )}
          </button>
          <span className="tool-divider" />
          <button
            type="button"
            className={`btn ccusage-top-btn${hasCcusage ? ' is-active-cc' : ''}`}
            aria-label={dict.ccusage.addSpendAction}
            onClick={onOpenCcusageImport}
            title={dict.ccusage.addSpendAction}
          >
            <Mark name="coins" size={16} />
            <span>
              {hasCcusage ? dict.topBar.ccusageActiveShort : dict.topBar.ccusageShort}
              {!hasCcusage && (
                <span className="wide-label">{dict.topBar.ccusageWideSuffix}</span>
              )}
            </span>
          </button>
          <button
            type="button"
            className="btn context-btn"
            aria-label={dict.actions.prepareContext}
            disabled={!report.groups.length}
            onClick={onOpenContextDrawer}
            title={dict.actions.prepareContext}
          >
            <Mark name="file" />
            <span>{dict.actions.prepareContext}</span>
          </button>
          <button
            type="button"
            className="btn btn-primary import-btn"
            aria-label={dict.actions.selectLogs}
            onClick={onOpenImport}
            title={dict.actions.selectLogs}
          >
            <UploadIcon size={17} />
            <span>
              {dict.topBar.importShort}
              <span className="wide-label">{dict.topBar.importWideSuffix}</span>
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}

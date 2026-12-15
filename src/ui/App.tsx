/* SPDX-License-Identifier: MPL-2.0 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'preact/hooks';
import { parseBatch } from '../adapters/index';
import { analyze, stripRawOutputsForUi } from '../core/analyze';
import {
  LIMITS,
  type AnalysisReport,
  type BatchInputFile,
  type FileDiagnostic,
} from '../core/types';
import { createAtlasDemoEvents } from '../demo/sampleData';
import { createDraftStore } from '../handoff/index';
import {
  detectInitialLocale,
  getDictionary,
  type Locale,
} from '../i18n/index';
import { CaseDetail } from './components/CaseDetail';
import { CaseList } from './components/CaseList';
import { ChecksOverview } from './components/ChecksOverview';
import { ContextDrawer } from './components/ContextDrawer';
import { DiagnosticsBar } from './components/DiagnosticsBar';
import { HelpModal } from './components/HelpModal';
import { UploadIcon } from './components/Icons';
import { ImportModal } from './components/ImportModal';
import { TopBar } from './components/TopBar';
import {
  formatBytes,
  getFilterCounts,
  matchesCaseFilter,
  type CaseFilterId,
  type ThemeMode,
} from './utils';

const EMPTY_REPORT: AnalysisReport = {
  groups: [],
  projects: [],
  totalRuns: 0,
  sessionCount: 0,
  repeatedCount: 0,
  crossSessionCount: 0,
  duplicateCount: 0,
  joinMode: false,
  overallStatus: 'empty',
};

function buildDemoReport(): AnalysisReport {
  return stripRawOutputsForUi(analyze(createAtlasDemoEvents(), false));
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [locale, setLocale] = useState<Locale>(() => detectInitialLocale());
  const dict = useMemo(() => getDictionary(locale), [locale]);
  const [casesOpen, setCasesOpen] = useState(false);

  const cycleTheme = () => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    setTheme(
      theme === 'system'
        ? dark
          ? 'light'
          : 'dark'
        : (theme === 'dark') === dark
          ? 'system'
          : dark
            ? 'dark'
            : 'light'
    );
  };

  const toggleLocale = () => {
    setLocale((prev) => (prev === 'ru' ? 'en' : 'ru'));
  };

  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCasesOpen(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);

  const draftStore = useMemo(() => createDraftStore(), []);

  const [isDemo, setIsDemo] = useState(true);
  const [importedFiles, setImportedFiles] = useState<File[]>([]);
  const [diagnostics, setDiagnostics] = useState<FileDiagnostic[]>([]);
  const [rejectedReason, setRejectedReason] = useState<string | null>(null);
  const [joinMode, setJoinMode] = useState(false);
  const [report, setReport] = useState<AnalysisReport>(buildDemoReport);

  const [activeFilter, setActiveFilter] = useState<CaseFilterId>('allRepeats');
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    const initial = buildDemoReport();
    return (
      initial.groups.find((g) => matchesCaseFilter(g, 'allRepeats'))?.key ??
      null
    );
  });

  const [taskGoal, setTaskGoal] = useState('');
  const [customLabels, setCustomLabels] = useState<Record<string, string>>({});
  const [resetNonce, setResetNonce] = useState(0);
  const [loadingProgress, setLoadingProgress] = useState<{
    index: number;
    total: number;
  } | null>(null);

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const reportPane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    reportPane.current?.scrollTo(0, 0);
  }, [selectedKey]);
  const loadVersionRef = useRef(0);
  const dragDepthRef = useRef(0);

  useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      document.documentElement.dataset.theme =
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
    };
    applyTheme();
    if (theme !== 'system') return;
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [theme]);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.title = dict.app.pageTitle;
  }, [locale, dict.app.pageTitle]);

  const filterCounts = useMemo(
    () => getFilterCounts(report.groups),
    [report.groups]
  );

  const filteredGroups = useMemo(
    () => report.groups.filter((g) => matchesCaseFilter(g, activeFilter)),
    [report.groups, activeFilter]
  );

  const selectedGroup = useMemo(() => {
    if (filteredGroups.length === 0) return null;
    return (
      filteredGroups.find((g) => g.key === selectedKey) ??
      filteredGroups[0] ??
      null
    );
  }, [filteredGroups, selectedKey]);

  const activeProject = useMemo(() => {
    if (report.projects.length === 0) return null;
    if (selectedGroup) {
      return (
        report.projects.find((p) => p.projectId === selectedGroup.projectId) ??
        report.projects[0] ??
        null
      );
    }
    return report.projects[0] ?? null;
  }, [report.projects, selectedGroup]);

  const handleSelectFilter = (nextFilter: CaseFilterId) => {
    setActiveFilter(nextFilter);
    const matching = report.groups.filter((g) =>
      matchesCaseFilter(g, nextFilter)
    );
    if (!matching.some((g) => g.key === selectedKey)) {
      setSelectedKey(matching[0]?.key ?? null);
    }
  };

  const handleSelectCase = (key: string) => {
    if (!filteredGroups.some((g) => g.key === key)) {
      setActiveFilter('allCommands');
    }
    setSelectedKey(key);
    setCasesOpen(false);
  };

  const handleTaskGoalChange = (goal: string) => {
    draftStore.setTaskGoal(goal);
    setTaskGoal(goal);
  };

  const handleCustomLabelChange = (groupKey: string, label: string) => {
    draftStore.setCustomLabel(groupKey, label);
    setCustomLabels(draftStore.getCustomLabelsRecord());
  };

  const handleLoadDemo = () => {
    loadVersionRef.current++;
    const nextReport = buildDemoReport();
    draftStore.clearAll();
    setTaskGoal('');
    setCustomLabels({});
    setIsDemo(true);
    setImportedFiles([]);
    setDiagnostics([]);
    setRejectedReason(null);
    setJoinMode(false);
    setLoadingProgress(null);
    setReport(nextReport);
    const firstMatch = nextReport.groups.find((g) =>
      matchesCaseFilter(g, activeFilter)
    );
    setSelectedKey(firstMatch?.key ?? nextReport.groups[0]?.key ?? null);
    setResetNonce((n) => n + 1);
  };

  const handleClear = () => {
    loadVersionRef.current++;
    draftStore.clearAll();
    setTaskGoal('');
    setCustomLabels({});
    setIsDemo(false);
    setImportedFiles([]);
    setDiagnostics([]);
    setRejectedReason(null);
    setJoinMode(false);
    setLoadingProgress(null);
    setDrawerOpen(false);
    setReport(EMPTY_REPORT);
    setSelectedKey(null);
    setResetNonce((n) => n + 1);
  };

  const handleImportFiles = async (
    pickedFiles: File[],
    options: { addToExisting: boolean; joinAsSingleProject: boolean }
  ) => {
    if (pickedFiles.length === 0) return;

    const baseFiles = !isDemo && options.addToExisting ? importedFiles : [];
    const nextFiles = baseFiles.concat(pickedFiles);

    if (nextFiles.length > LIMITS.MAX_FILES) {
      setRejectedReason(
        locale === 'en'
          ? `Batch not loaded: ${nextFiles.length} files selected, maximum ${LIMITS.MAX_FILES}.`
          : `Набор не загружен: выбрано файлов ${nextFiles.length}, максимум ${LIMITS.MAX_FILES}.`
      );
      return;
    }

    const totalBytes = nextFiles.reduce((sum, f) => sum + f.size, 0);
    if (totalBytes > LIMITS.MAX_TOTAL_BYTES) {
      setRejectedReason(
        locale === 'en'
          ? `Batch not loaded: total size ${formatBytes(totalBytes, dict)} exceeds limit ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)}.`
          : `Набор не загружен: общий объём ${formatBytes(totalBytes, dict)} превышает лимит ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)}.`
      );
      return;
    }

    const token = ++loadVersionRef.current;
    setCasesOpen(false);
    if (!baseFiles.length) {
      draftStore.clearAll();
      setTaskGoal('');
      setCustomLabels({});
    }
    setRejectedReason(null);
    setIsDemo(false);

    const batchInputs: BatchInputFile[] = [];
    for (let i = 0; i < nextFiles.length; i++) {
      if (loadVersionRef.current !== token) return;
      const file = nextFiles[i]!;
      setLoadingProgress({ index: i + 1, total: nextFiles.length });
      if (file.size > LIMITS.MAX_FILE_BYTES) {
        batchInputs.push({ name: file.name, size: file.size, text: '' });
        continue;
      }
      try {
        const text = await file.text();
        batchInputs.push({ name: file.name, size: file.size, text });
      } catch {
        batchInputs.push({ name: file.name, size: file.size, text: '' });
      }
    }

    if (loadVersionRef.current !== token) return;

    const parsed = parseBatch(batchInputs, locale);
    const analyzed = stripRawOutputsForUi(
      analyze(parsed.events, options.joinAsSingleProject)
    );

    if (loadVersionRef.current !== token) return;

    setLoadingProgress(null);
    setImportedFiles(nextFiles);
    setDiagnostics(parsed.diagnostics);
    setRejectedReason(parsed.rejectedReason);
    setJoinMode(options.joinAsSingleProject);
    setReport(analyzed);

    const filter = analyzed.repeatedCount ? 'allRepeats' : 'allCommands';
    setActiveFilter(filter);
    const matching = analyzed.groups.filter((g) =>
      matchesCaseFilter(g, filter)
    );
    setSelectedKey(matching[0]?.key ?? null);
    setResetNonce((n) => n + 1);
  };

  useEffect(() => {
    const isFileDrag = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e) || importModalOpen || helpModalOpen || drawerOpen)
        return;
      e.preventDefault();
      dragDepthRef.current++;
      setIsDraggingFiles(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDraggingFiles(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (importModalOpen || helpModalOpen || drawerOpen) {
        setIsDraggingFiles(false);
        dragDepthRef.current = 0;
        return;
      }
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      const dropped = e.dataTransfer?.files
        ? Array.from(e.dataTransfer.files)
        : [];
      if (dropped.length > 0) {
        void handleImportFiles(dropped, {
          addToExisting: !isDemo && importedFiles.length > 0,
          joinAsSingleProject: joinMode,
        });
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [
    isDemo,
    importedFiles,
    joinMode,
    activeFilter,
    importModalOpen,
    helpModalOpen,
    drawerOpen,
    locale,
    dict,
  ]);

  const loadingStatus = loadingProgress
    ? `${dict.units.readingFilePrefix} ${loadingProgress.index} ${dict.units.readingFileOf} ${loadingProgress.total}…`
    : null;

  const hasData =
    isDemo || importedFiles.length > 0 || report.groups.length > 0;

  return (
    <div className="app-shell">
      <TopBar
        isDemo={isDemo}
        fileCount={importedFiles.length}
        report={report}
        loadingStatus={loadingStatus}
        theme={theme}
        locale={locale}
        dict={dict}
        onToggleTheme={cycleTheme}
        onToggleLocale={toggleLocale}
        casesOpen={casesOpen}
        onShowCases={() => setCasesOpen(!casesOpen)}
        onOpenImport={() => {
          setCasesOpen(false);
          setImportModalOpen(true);
        }}
        onOpenContextDrawer={() => setDrawerOpen(true)}
        onOpenHelp={() => setHelpModalOpen(true)}
      />

      <main className="workspace-main">
        <div className={`workspace-grid${casesOpen ? ' nav-open' : ''}`}>
          {casesOpen && (
            <button
              type="button"
              className="nav-shade"
              aria-label={dict.caseList.hideListAria}
              onClick={() => setCasesOpen(false)}
            />
          )}
          <CaseList
            groups={report.groups}
            filteredGroups={filteredGroups}
            counts={filterCounts}
            activeFilter={activeFilter}
            selectedKey={selectedGroup?.key ?? null}
            isDemo={isDemo}
            customLabels={customLabels}
            locale={locale}
            dict={dict}
            onSelectFilter={handleSelectFilter}
            onSelectCase={handleSelectCase}
            onOpenImport={() => {
              setCasesOpen(false);
              setImportModalOpen(true);
            }}
            onLoadDemo={() => {
              setCasesOpen(false);
              handleLoadDemo();
            }}
            onClear={() => {
              setCasesOpen(false);
              handleClear();
            }}
            hasData={hasData || !!rejectedReason}
            multipleProjects={report.projects.length > 1}
          />

          <div className="report-scroll" ref={reportPane} key={resetNonce}>
            <div className="report-inner">
              {activeProject && activeProject.checks.length > 0 && (
                <ChecksOverview
                  project={activeProject}
                  selectedKey={selectedGroup?.key ?? null}
                  isDemo={isDemo}
                  customLabels={customLabels}
                  resetNonce={resetNonce}
                  locale={locale}
                  dict={dict}
                  onSelectCase={handleSelectCase}
                />
              )}
              <CaseDetail
                group={selectedGroup}
                hasAnyGroups={report.groups.length > 0}
                isDemo={isDemo}
                draftStore={draftStore}
                taskGoal={taskGoal}
                onTaskGoalChange={handleTaskGoalChange}
                customLabel={
                  selectedGroup ? (customLabels[selectedGroup.key] ?? '') : ''
                }
                onCustomLabelChange={handleCustomLabelChange}
                resetNonce={resetNonce}
                locale={locale}
                dict={dict}
                onOpenImport={() => {
                  setCasesOpen(false);
                  setImportModalOpen(true);
                }}
                onLoadDemo={handleLoadDemo}
              />
              <DiagnosticsBar
                diagnostics={diagnostics}
                rejectedReason={rejectedReason}
                hasGroups={report.groups.length > 0}
                resetNonce={resetNonce}
                report={report}
                dict={dict}
              />
            </div>
          </div>
        </div>
      </main>

      <ImportModal
        isOpen={importModalOpen}
        hasExistingUserFiles={!isDemo && importedFiles.length > 0}
        initialJoinMode={joinMode}
        locale={locale}
        dict={dict}
        onClose={() => setImportModalOpen(false)}
        onImportFiles={(files, opts) => void handleImportFiles(files, opts)}
      />

      <HelpModal
        isOpen={helpModalOpen}
        isDemo={isDemo}
        fileCount={importedFiles.length}
        report={report}
        diagnostics={diagnostics}
        locale={locale}
        dict={dict}
        onClose={() => setHelpModalOpen(false)}
      />

      <ContextDrawer
        isOpen={drawerOpen}
        report={report}
        isDemo={isDemo}
        draftStore={draftStore}
        taskGoal={taskGoal}
        onTaskGoalChange={handleTaskGoalChange}
        customLabels={customLabels}
        onCustomLabelChange={handleCustomLabelChange}
        preferredProjectId={selectedGroup?.projectId}
        resetNonce={resetNonce}
        locale={locale}
        dict={dict}
        onClose={() => setDrawerOpen(false)}
      />

      {isDraggingFiles && (
        <div
          className="drop-overlay"
          role="region"
          aria-label={dict.dropOverlay.ariaLabel}
        >
          <div className="drop-overlay-card">
            <UploadIcon size={34} />
            <strong>{dict.dropOverlay.title}</strong>
            <span>{dict.dropOverlay.subtitle}</span>
          </div>
        </div>
      )}
    </div>
  );
}

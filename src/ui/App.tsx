/* SPDX-License-Identifier: MPL-2.0 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'preact/hooks';
import { parseBatch } from '../adapters/index';
import {
  detectCcusageCandidate,
  matchCcusageToReport,
  parseCcusageContent,
  sortGroupsWithCcusage,
  type CcusageParsedReport,
  type CcusageSortMode,
} from '../ccusage/index';
import { analyze, stripRawOutputsForUi } from '../core/analyze';
import {
  evaluateReviewFindings,
  selectTopNextAction,
  type FindingEvidenceRef,
} from '../core/findings';
import {
  LIMITS,
  type AnalysisReport,
  type BatchInputFile,
  type CompoundCheckHint,
  type ExternalRunCandidate,
  type FileDiagnostic,
} from '../core/types';
import {
  createAtlasDemoEvents,
  createPriorityTutorialDemo,
} from '../demo/sampleData';
import { createDraftStore } from '../handoff/index';
import {
  detectInitialLocale,
  getDictionary,
  type Locale,
} from '../i18n/index';
import { CaseDetail } from './components/CaseDetail';
import { CaseList } from './components/CaseList';
import { CcusageSummaryBar } from './components/CcusageSummaryBar';
import { ChecksOverview } from './components/ChecksOverview';
import { ContextDrawer } from './components/ContextDrawer';
import { DiagnosticsBar } from './components/DiagnosticsBar';
import { HelpModal } from './components/HelpModal';
import { UploadIcon } from './components/Icons';
import { ImportModal } from './components/ImportModal';
import { ProInterestPanel } from './components/ProInterestPanel';
import { ReviewActionCard } from './components/ReviewActionCard';
import { TopBar } from './components/TopBar';
import {
  formatBytes,
  getFilterCounts,
  matchesCaseFilter,
  readFileUtf8Strict,
  type CaseFilterId,
  type CcusageImportError,
  type DemoMode,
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

function buildAtlasDemoReport(): AnalysisReport {
  return stripRawOutputsForUi(analyze(createAtlasDemoEvents(), false));
}

function makeEncodingErrorReport(fileName: string, sizeBytes: number): CcusageParsedReport {
  return parseCcusageContent('\u0000', fileName, sizeBytes);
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
  const tutorialDemo = useMemo(() => createPriorityTutorialDemo(), []);

  const [demoMode, setDemoMode] = useState<DemoMode>('atlas');
  const [demoCcusageEnabled, setDemoCcusageEnabled] = useState(false);
  const [importedFiles, setImportedFiles] = useState<File[]>([]);
  const [diagnostics, setDiagnostics] = useState<FileDiagnostic[]>([]);
  const [externalCandidates, setExternalCandidates] = useState<ExternalRunCandidate[]>([]);
  const [rejectedReason, setRejectedReason] = useState<string | null>(null);
  const [joinMode, setJoinMode] = useState(false);
  const [report, setReport] = useState<AnalysisReport>(buildAtlasDemoReport);
  const [focusedEvidence, setFocusedEvidence] = useState<{
    groupKey: string;
    runIndex: number | null;
    nonce: number;
  } | null>(null);
  const [returnFromJump, setReturnFromJump] = useState<{
    groupKey: string;
    groupNumber: number;
  } | null>(null);
  const [diagnosticsOpenNonce, setDiagnosticsOpenNonce] = useState(0);

  const [ccusageReport, setCcusageReport] =
    useState<CcusageParsedReport | null>(null);
  const [ccusageError, setCcusageError] = useState<CcusageImportError | null>(
    null
  );
  const [pendingCcusageChoices, setPendingCcusageChoices] = useState<
    CcusageParsedReport[]
  >([]);
  const [sortMode, setSortMode] = useState<CcusageSortMode>('default');

  const [activeFilter, setActiveFilter] = useState<CaseFilterId>('allRepeats');
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    const initial = buildAtlasDemoReport();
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
  const [importModalFocus, setImportModalFocus] = useState<'logs' | 'ccusage'>(
    'logs'
  );
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const directCcusageInputRef = useRef<HTMLInputElement | null>(null);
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

  const isDemo = demoMode !== 'none';

  const activeCcusageReport = useMemo<CcusageParsedReport | null>(() => {
    if (demoMode === 'priority_tutorial') {
      return demoCcusageEnabled ? tutorialDemo.ccusageReport : null;
    }
    if (demoMode === 'none') {
      return ccusageReport;
    }
    return null;
  }, [demoMode, demoCcusageEnabled, tutorialDemo, ccusageReport]);

  const ccusageSummary = useMemo(() => {
    if (
      !activeCcusageReport ||
      !activeCcusageReport.ok ||
      report.groups.length === 0
    ) {
      return null;
    }
    return matchCcusageToReport(report, activeCcusageReport);
  }, [report, activeCcusageReport]);

  const filterCounts = useMemo(
    () => getFilterCounts(report.groups),
    [report.groups]
  );

  const reviewEvaluation = useMemo(
    () => evaluateReviewFindings(report, { externalCandidates }),
    [report, externalCandidates]
  );

  const topNextAction = useMemo(
    () => selectTopNextAction(reviewEvaluation, report, ccusageSummary, sortMode),
    [reviewEvaluation, report, ccusageSummary, sortMode]
  );

  const sortedGroups = useMemo(
    () => sortGroupsWithCcusage(report.groups, ccusageSummary, sortMode),
    [report.groups, ccusageSummary, sortMode]
  );

  const filteredGroups = useMemo(
    () => sortedGroups.filter((g) => matchesCaseFilter(g, activeFilter)),
    [sortedGroups, activeFilter]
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

  const openImportModal = (focus: 'logs' | 'ccusage') => {
    setCasesOpen(false);
    setImportModalFocus(focus);
    setImportModalOpen(true);
  };

  const handleSelectFilter = (nextFilter: CaseFilterId) => {
    setActiveFilter(nextFilter);
    const matching = sortedGroups.filter((g) =>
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
    setReturnFromJump(null);
    setFocusedEvidence((prev) => (prev && prev.groupKey === key ? prev : null));
    setCasesOpen(false);
  };

  const handleSelectCompoundHint = (hint: CompoundCheckHint) => {
    const targetGroup = report.groups.find((g) => g.number === hint.groupNumber);
    if (!targetGroup) return;
    if (!filteredGroups.some((g) => g.key === targetGroup.key)) {
      setActiveFilter('allCommands');
    }
    setReturnFromJump(null);
    setSelectedKey(targetGroup.key);
    setCasesOpen(false);
    setFocusedEvidence((prev) => ({
      groupKey: targetGroup.key,
      runIndex: hint.runIndex,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const handleJumpToEvidence = (
    groupKey: string,
    evidence: FindingEvidenceRef | null
  ) => {
    if (!filteredGroups.some((g) => g.key === groupKey)) {
      setActiveFilter('allCommands');
    }
    setReturnFromJump(null);
    setSelectedKey(groupKey);
    setCasesOpen(false);
    setFocusedEvidence((prev) => ({
      groupKey,
      runIndex: evidence?.runIndex ?? null,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const handleJumpToEvidenceRef = (ref: FindingEvidenceRef) => {
    if (ref.groupNumber === null) return;
    const targetGroup = report.groups.find((g) => g.number === ref.groupNumber);
    if (!targetGroup) return;
    if (!filteredGroups.some((g) => g.key === targetGroup.key)) {
      setActiveFilter('allCommands');
    }
    if (selectedGroup && targetGroup.key !== selectedGroup.key) {
      setReturnFromJump({
        groupKey: selectedGroup.key,
        groupNumber: selectedGroup.number,
      });
    }
    setSelectedKey(targetGroup.key);
    setCasesOpen(false);
    setFocusedEvidence((prev) => ({
      groupKey: targetGroup.key,
      runIndex: ref.runIndex,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const handleReturnFromJump = () => {
    if (!returnFromJump) return;
    if (!filteredGroups.some((g) => g.key === returnFromJump.groupKey)) {
      setActiveFilter('allCommands');
    }
    setSelectedKey(returnFromJump.groupKey);
    setFocusedEvidence(null);
    setReturnFromJump(null);
    setCasesOpen(false);
  };

  const handleInspectDiagnostics = () => {
    setDiagnosticsOpenNonce((n) => n + 1);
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
    const nextReport = buildAtlasDemoReport();
    draftStore.clearAll();
    setTaskGoal('');
    setCustomLabels({});
    setDemoMode('atlas');
    setDemoCcusageEnabled(false);
    setImportedFiles([]);
    setDiagnostics([]);
    setExternalCandidates([]);
    setFocusedEvidence(null);
    setReturnFromJump(null);
    setDiagnosticsOpenNonce(0);
    setRejectedReason(null);
    setJoinMode(false);
    setCcusageReport(null);
    setCcusageError(null);
    setPendingCcusageChoices([]);
    setSortMode('default');
    setLoadingProgress(null);
    setReport(nextReport);
    setActiveFilter('allRepeats');
    const firstMatch = nextReport.groups.find((g) =>
      matchesCaseFilter(g, 'allRepeats')
    );
    setSelectedKey(firstMatch?.key ?? nextReport.groups[0]?.key ?? null);
    setResetNonce((n) => n + 1);
  };

  const handleLoadTutorialDemo = () => {
    loadVersionRef.current++;
    const nextReport = stripRawOutputsForUi(
      analyze(tutorialDemo.events, false)
    );
    const nextSummary = matchCcusageToReport(
      nextReport,
      tutorialDemo.ccusageReport
    );
    const nextSorted = sortGroupsWithCcusage(
      nextReport.groups,
      nextSummary,
      'open_checks_first'
    );
    draftStore.clearAll();
    setTaskGoal('');
    setCustomLabels({});
    setDemoMode('priority_tutorial');
    setDemoCcusageEnabled(true);
    setImportedFiles([]);
    setDiagnostics([]);
    setExternalCandidates([]);
    setFocusedEvidence(null);
    setReturnFromJump(null);
    setDiagnosticsOpenNonce(0);
    setRejectedReason(null);
    setJoinMode(false);
    setCcusageReport(null);
    setCcusageError(null);
    setPendingCcusageChoices([]);
    setSortMode('open_checks_first');
    setLoadingProgress(null);
    setReport(nextReport);
    setActiveFilter('allCommands');
    setSelectedKey(nextSorted[0]?.key ?? null);
    setResetNonce((n) => n + 1);
  };

  const handleToggleDemoCcusage = () => {
    if (demoMode !== 'priority_tutorial') return;
    setDemoCcusageEnabled((prev) => {
      const next = !prev;
      setSortMode(next ? 'open_checks_first' : 'default');
      return next;
    });
  };

  const handleClear = () => {
    loadVersionRef.current++;
    draftStore.clearAll();
    setTaskGoal('');
    setCustomLabels({});
    setDemoMode('none');
    setDemoCcusageEnabled(false);
    setImportedFiles([]);
    setDiagnostics([]);
    setExternalCandidates([]);
    setFocusedEvidence(null);
    setReturnFromJump(null);
    setDiagnosticsOpenNonce(0);
    setRejectedReason(null);
    setJoinMode(false);
    setCcusageReport(null);
    setCcusageError(null);
    setPendingCcusageChoices([]);
    setSortMode('default');
    setLoadingProgress(null);
    setDrawerOpen(false);
    setReport(EMPTY_REPORT);
    setSelectedKey(null);
    setResetNonce((n) => n + 1);
  };

  const handleRemoveCcusage = () => {
    setCcusageReport(null);
    setCcusageError(null);
    setPendingCcusageChoices([]);
    setSortMode('default');
  };

  const handleSelectPendingChoice = (chosen: CcusageParsedReport) => {
    if (!chosen.ok) return;
    if (demoMode !== 'none') {
      draftStore.clearAll();
      setTaskGoal('');
      setCustomLabels({});
      setDemoMode('none');
      setDemoCcusageEnabled(false);
      setImportedFiles([]);
      setDiagnostics([]);
      setExternalCandidates([]);
      setFocusedEvidence(null);
      setReturnFromJump(null);
      setDiagnosticsOpenNonce(0);
      setRejectedReason(null);
      setJoinMode(false);
      setReport(EMPTY_REPORT);
      setSelectedKey(null);
      setResetNonce((n) => n + 1);
    }
    setCcusageReport(chosen);
    setCcusageError(null);
    setPendingCcusageChoices([]);
  };

  const applyParsedCcusageCandidates = (
    candidates: CcusageParsedReport[],
    opts: { exitedDemoForLogs: boolean; wasDemo: boolean }
  ) => {
    if (candidates.length === 0) return;

    const prevRealReport = opts.wasDemo ? null : ccusageReport;

    if (candidates.length === 1) {
      const single = candidates[0]!;
      if (single.ok) {
        if (opts.wasDemo && !opts.exitedDemoForLogs) {
          draftStore.clearAll();
          setTaskGoal('');
          setCustomLabels({});
          setDemoMode('none');
          setDemoCcusageEnabled(false);
          setImportedFiles([]);
          setDiagnostics([]);
          setExternalCandidates([]);
          setFocusedEvidence(null);
          setReturnFromJump(null);
          setDiagnosticsOpenNonce(0);
          setRejectedReason(null);
          setJoinMode(false);
          setReport(EMPTY_REPORT);
          setSelectedKey(null);
          setSortMode('default');
          setResetNonce((n) => n + 1);
        }
        setCcusageReport(single);
        setCcusageError(null);
        setPendingCcusageChoices([]);
      } else {
        setCcusageError({
          fileName: single.fileName,
          errorCode: single.errorCode ?? 'unsupported_shape',
          detectedShape: single.detectedShape,
          keptPreviousName: prevRealReport?.fileName ?? null,
        });
        setPendingCcusageChoices([]);
      }
      return;
    }

    const hasAnyValid = candidates.some((c) => c.ok);
    if (!hasAnyValid) {
      const firstBad = candidates[0]!;
      setCcusageError({
        fileName: firstBad.fileName,
        errorCode: firstBad.errorCode ?? 'unsupported_shape',
        detectedShape: firstBad.detectedShape,
        keptPreviousName: prevRealReport?.fileName ?? null,
      });
      setPendingCcusageChoices([]);
      return;
    }

    setCcusageError(null);
    setPendingCcusageChoices(candidates);
  };

  const handleImportCcusageFiles = async (pickedFiles: File[]) => {
    if (pickedFiles.length === 0) return;

    if (pickedFiles.length > LIMITS.MAX_FILES) {
      setRejectedReason(
        locale === 'en'
          ? `Batch not loaded: ${pickedFiles.length} files selected, maximum ${LIMITS.MAX_FILES}.`
          : `Набор не загружен: выбрано файлов ${pickedFiles.length}, максимум ${LIMITS.MAX_FILES}.`
      );
      return;
    }

    const totalBytes = pickedFiles.reduce((sum, f) => sum + f.size, 0);
    if (totalBytes > LIMITS.MAX_TOTAL_BYTES) {
      setRejectedReason(
        locale === 'en'
          ? `Batch not loaded: total size ${formatBytes(totalBytes, dict)} exceeds limit ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)}.`
          : `Набор не загружен: общий объём ${formatBytes(totalBytes, dict)} превышает лимит ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)}.`
      );
      return;
    }

    const token = ++loadVersionRef.current;
    const wasDemo = demoMode !== 'none';
    setCasesOpen(false);
    setRejectedReason(null);

    const parsedCandidates: CcusageParsedReport[] = [];
    for (let i = 0; i < pickedFiles.length; i++) {
      if (loadVersionRef.current !== token) return;
      const file = pickedFiles[i]!;
      setLoadingProgress({ index: i + 1, total: pickedFiles.length });

      if (file.size > LIMITS.MAX_FILE_BYTES) {
        parsedCandidates.push(parseCcusageContent('', file.name, file.size));
        continue;
      }

      const decoded = await readFileUtf8Strict(file);
      if (loadVersionRef.current !== token) return;

      if (!decoded.ok) {
        parsedCandidates.push(makeEncodingErrorReport(file.name, file.size));
        continue;
      }

      parsedCandidates.push(
        parseCcusageContent(decoded.text, file.name, file.size)
      );
    }

    if (loadVersionRef.current !== token) return;
    setLoadingProgress(null);
    applyParsedCcusageCandidates(parsedCandidates, {
      exitedDemoForLogs: false,
      wasDemo,
    });
  };

  const handleImportFiles = async (
    pickedFiles: File[],
    options: { addToExisting: boolean; joinAsSingleProject: boolean }
  ) => {
    if (pickedFiles.length === 0) return;

    const wasDemo = demoMode !== 'none';
    const baseFiles = !wasDemo && options.addToExisting ? importedFiles : [];
    const combinedCount = baseFiles.length + pickedFiles.length;

    if (combinedCount > LIMITS.MAX_FILES) {
      setRejectedReason(
        locale === 'en'
          ? `Batch not loaded: ${combinedCount} files selected, maximum ${LIMITS.MAX_FILES}.`
          : `Набор не загружен: выбрано файлов ${combinedCount}, максимум ${LIMITS.MAX_FILES}.`
      );
      return;
    }

    const combinedBytes =
      baseFiles.reduce((sum, f) => sum + f.size, 0) +
      pickedFiles.reduce((sum, f) => sum + f.size, 0);
    if (combinedBytes > LIMITS.MAX_TOTAL_BYTES) {
      setRejectedReason(
        locale === 'en'
          ? `Batch not loaded: total size ${formatBytes(combinedBytes, dict)} exceeds limit ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)}.`
          : `Набор не загружен: общий объём ${formatBytes(combinedBytes, dict)} превышает лимит ${formatBytes(LIMITS.MAX_TOTAL_BYTES, dict)}.`
      );
      return;
    }

    const token = ++loadVersionRef.current;
    setCasesOpen(false);
    setRejectedReason(null);

    const newLogEntries: Array<{ file: File; input: BatchInputFile }> = [];
    const ccusageCandidates: CcusageParsedReport[] = [];

    for (let i = 0; i < pickedFiles.length; i++) {
      if (loadVersionRef.current !== token) return;
      const file = pickedFiles[i]!;
      setLoadingProgress({ index: i + 1, total: pickedFiles.length });

      if (file.size > LIMITS.MAX_FILE_BYTES) {
        const cand = detectCcusageCandidate('', file.name, file.size);
        if (cand.isCandidate) {
          ccusageCandidates.push(parseCcusageContent('', file.name, file.size));
        } else {
          newLogEntries.push({
            file,
            input: { name: file.name, size: file.size, text: '' },
          });
        }
        continue;
      }

      const decoded = await readFileUtf8Strict(file);
      if (loadVersionRef.current !== token) return;

      if (!decoded.ok) {
        const cand = detectCcusageCandidate('', file.name, file.size);
        if (cand.isCandidate) {
          ccusageCandidates.push(makeEncodingErrorReport(file.name, file.size));
        } else {
          newLogEntries.push({
            file,
            input: { name: file.name, size: file.size, text: '' },
          });
        }
        continue;
      }

      const cand = detectCcusageCandidate(decoded.text, file.name, file.size);
      if (cand.isCandidate) {
        ccusageCandidates.push(
          parseCcusageContent(decoded.text, file.name, file.size)
        );
      } else {
        newLogEntries.push({
          file,
          input: { name: file.name, size: file.size, text: decoded.text },
        });
      }
    }

    if (loadVersionRef.current !== token) return;

    if (newLogEntries.length === 0) {
      setLoadingProgress(null);
      applyParsedCcusageCandidates(ccusageCandidates, {
        exitedDemoForLogs: false,
        wasDemo,
      });
      return;
    }

    const batchInputs: BatchInputFile[] = [];
    for (let i = 0; i < baseFiles.length; i++) {
      if (loadVersionRef.current !== token) return;
      const file = baseFiles[i]!;
      setLoadingProgress({
        index: i + 1,
        total: baseFiles.length + newLogEntries.length,
      });
      if (file.size > LIMITS.MAX_FILE_BYTES) {
        batchInputs.push({ name: file.name, size: file.size, text: '' });
        continue;
      }
      const decoded = await readFileUtf8Strict(file);
      batchInputs.push({
        name: file.name,
        size: file.size,
        text: decoded.ok ? decoded.text : '',
      });
    }

    if (loadVersionRef.current !== token) return;

    for (const entry of newLogEntries) {
      batchInputs.push(entry.input);
    }

    const nextLogFiles = baseFiles.concat(newLogEntries.map((e) => e.file));
    const parsed = parseBatch(batchInputs, locale);
    const analyzed = stripRawOutputsForUi(
      analyze(parsed.events, options.joinAsSingleProject, {
        cwdMismatchCalls: parsed.cwdMismatchCandidates,
      })
    );

    if (loadVersionRef.current !== token) return;

    if (!baseFiles.length) {
      draftStore.clearAll();
      setTaskGoal('');
      setCustomLabels({});
    }
    if (wasDemo) {
      setDemoMode('none');
      setDemoCcusageEnabled(false);
      setSortMode('default');
      if (ccusageCandidates.length === 0) {
        setCcusageReport(null);
        setCcusageError(null);
        setPendingCcusageChoices([]);
      }
    }

    setLoadingProgress(null);
    setImportedFiles(nextLogFiles);
    setDiagnostics(parsed.diagnostics);
    setExternalCandidates(parsed.externalCandidates);
    setFocusedEvidence(null);
    setReturnFromJump(null);
    setDiagnosticsOpenNonce(0);
    setRejectedReason(parsed.rejectedReason);
    setJoinMode(options.joinAsSingleProject);
    setReport(analyzed);

    if (ccusageCandidates.length > 0) {
      applyParsedCcusageCandidates(ccusageCandidates, {
        exitedDemoForLogs: true,
        wasDemo,
      });
    }

    const nextCounts = getFilterCounts(analyzed.groups);
    const nextEval = evaluateReviewFindings(analyzed, {
      externalCandidates: parsed.externalCandidates,
    });
    const filter =
      analyzed.repeatedCount > 0 &&
      (nextCounts.unresolved > 0 || nextEval.singleRunOpenCount === 0)
        ? 'allRepeats'
        : 'allCommands';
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
    demoMode,
    isDemo,
    importedFiles,
    joinMode,
    ccusageReport,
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
    isDemo ||
    importedFiles.length > 0 ||
    report.groups.length > 0 ||
    ccusageReport !== null ||
    ccusageError !== null ||
    pendingCcusageChoices.length > 0;

  return (
    <div className="app-shell">
      <input
        ref={directCcusageInputRef}
        type="file"
        multiple
        hidden
        accept=".json"
        onChange={(e) => {
          const input = e.currentTarget;
          const picked = input.files ? Array.from(input.files) : [];
          input.value = '';
          if (picked.length > 0) {
            void handleImportCcusageFiles(picked);
          }
        }}
      />

      <TopBar
        demoMode={demoMode}
        fileCount={importedFiles.length}
        hasCcusage={activeCcusageReport !== null}
        report={report}
        loadingStatus={loadingStatus}
        theme={theme}
        locale={locale}
        dict={dict}
        onToggleTheme={cycleTheme}
        onToggleLocale={toggleLocale}
        casesOpen={casesOpen}
        onShowCases={() => setCasesOpen(!casesOpen)}
        onOpenImport={() => openImportModal('logs')}
        onOpenCcusageImport={() => openImportModal('ccusage')}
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
            singleRunOpenCount={reviewEvaluation.singleRunOpenCount}
            activeFilter={activeFilter}
            selectedKey={selectedGroup?.key ?? null}
            demoMode={demoMode}
            ccusageSummary={ccusageSummary}
            sortMode={sortMode}
            onChangeSortMode={setSortMode}
            customLabels={customLabels}
            locale={locale}
            dict={dict}
            onSelectFilter={handleSelectFilter}
            onSelectCase={handleSelectCase}
            onOpenImport={() => openImportModal('logs')}
            onLoadDemo={() => {
              setCasesOpen(false);
              handleLoadDemo();
            }}
            onLoadTutorialDemo={() => {
              setCasesOpen(false);
              handleLoadTutorialDemo();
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
              <CcusageSummaryBar
                demoMode={demoMode}
                demoCcusageEnabled={demoCcusageEnabled}
                onToggleDemoCcusage={handleToggleDemoCcusage}
                activeReport={activeCcusageReport}
                summary={ccusageSummary}
                hasLogGroups={report.groups.length > 0}
                error={ccusageError}
                pendingChoices={pendingCcusageChoices}
                locale={locale}
                dict={dict}
                onPickCcusageFile={() => directCcusageInputRef.current?.click()}
                onRemoveCcusage={handleRemoveCcusage}
                onOpenLogImport={() => openImportModal('logs')}
                onDismissError={() => setCcusageError(null)}
                onSelectPendingChoice={handleSelectPendingChoice}
                onCancelPendingChoices={() => setPendingCcusageChoices([])}
              />

              <ReviewActionCard
                action={topNextAction}
                groups={report.groups}
                diagnostics={diagnostics}
                externalFindings={reviewEvaluation.externalFindings}
                externalDispatchErrorCount={reviewEvaluation.externalDispatchErrorCount}
                unconfirmedCwdMismatchCount={report.unconfirmedCwdMismatchCount ?? 0}
                isDemo={isDemo}
                customLabels={customLabels}
                locale={locale}
                dict={dict}
                onJumpToEvidence={handleJumpToEvidence}
                onInspectDiagnostics={handleInspectDiagnostics}
              />

              {activeProject &&
                (activeProject.checks.length > 0 ||
                  (activeProject.compoundCheckHints?.length ?? 0) > 0) && (
                  <ChecksOverview
                    project={activeProject}
                    ccusageSummary={ccusageSummary}
                    selectedKey={selectedGroup?.key ?? null}
                    selectedGroupNumber={selectedGroup?.number ?? null}
                    isDemo={isDemo}
                    customLabels={customLabels}
                    resetNonce={resetNonce}
                    locale={locale}
                    dict={dict}
                    onSelectCase={handleSelectCase}
                    onSelectCompoundHint={handleSelectCompoundHint}
                  />
                )}

              <CaseDetail
                group={selectedGroup}
                findings={
                  selectedGroup
                    ? (reviewEvaluation.byGroupNumber[selectedGroup.number] ?? [])
                    : []
                }
                externalFindings={reviewEvaluation.externalFindings}
                externalCandidateCount={reviewEvaluation.externalCandidateCount}
                externalDispatchErrorCount={reviewEvaluation.externalDispatchErrorCount}
                unconfirmedCwdMismatchCount={report.unconfirmedCwdMismatchCount ?? 0}
                unconfirmedCwdMismatchRefs={report.unconfirmedCwdMismatchRefs ?? []}
                diagnostics={diagnostics}
                focusedRunIndex={
                  selectedGroup && focusedEvidence?.groupKey === selectedGroup.key
                    ? focusedEvidence.runIndex
                    : null
                }
                focusNonce={
                  selectedGroup && focusedEvidence?.groupKey === selectedGroup.key
                    ? focusedEvidence.nonce
                    : 0
                }
                onJumpToEvidenceRef={handleJumpToEvidenceRef}
                returnFromJump={returnFromJump}
                onReturnFromJump={handleReturnFromJump}
                hasAnyGroups={report.groups.length > 0}
                hasActiveCcusageWithoutLogs={
                  demoMode === 'none' &&
                  activeCcusageReport !== null &&
                  activeCcusageReport.ok &&
                  report.groups.length === 0
                }
                isDemo={isDemo}
                ccusageSummary={ccusageSummary}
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
                onOpenImport={() => openImportModal('logs')}
                onOpenCcusageImport={() => openImportModal('ccusage')}
                onLoadDemo={handleLoadDemo}
                onLoadTutorialDemo={handleLoadTutorialDemo}
              />

              {report.groups.length > 0 && (
                <ProInterestPanel
                  resetNonce={resetNonce}
                  locale={locale}
                  dict={dict}
                />
              )}

              <DiagnosticsBar
                diagnostics={diagnostics}
                rejectedReason={rejectedReason}
                hasGroups={report.groups.length > 0}
                uniqueExternalCount={reviewEvaluation.externalCandidateCount}
                uniqueCwdMismatchCount={report.unconfirmedCwdMismatchCount ?? 0}
                resetNonce={resetNonce}
                forceOpenNonce={diagnosticsOpenNonce}
                report={report}
                locale={locale}
                dict={dict}
              />
            </div>
          </div>
        </div>
      </main>

      <ImportModal
        isOpen={importModalOpen}
        initialFocus={importModalFocus}
        hasExistingUserFiles={!isDemo && importedFiles.length > 0}
        hasActiveCcusage={demoMode === 'none' && ccusageReport !== null}
        initialJoinMode={joinMode}
        locale={locale}
        dict={dict}
        onClose={() => setImportModalOpen(false)}
        onImportFiles={(files, opts) => void handleImportFiles(files, opts)}
        onImportCcusageFiles={(files) => void handleImportCcusageFiles(files)}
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
        externalCandidateCount={reviewEvaluation.externalCandidateCount}
        externalDispatchErrorCount={reviewEvaluation.externalDispatchErrorCount}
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

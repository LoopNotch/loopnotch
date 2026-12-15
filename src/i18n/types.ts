/* SPDX-License-Identifier: MPL-2.0 */
import type {
  CaseClassification,
  CheckFreshness,
  FileDiagnosticStatus,
  RunStatus,
  StatusReason,
} from '../core/types';
import type { HandoffCaseBadge, HandoffPresetId } from '../handoff/types';

export interface AgentImportPaths {
  name: string;
  desc: string;
  macos: string;
  linux: string;
  windows: string;
  experimentalNote?: string;
}

export interface Dictionary {
  app: {
    name: string;
    pageTitle: string;
    heroTitle: string;
    heroSubtitle: string;
    tagline: string;
    localBadge: string;
    demoBanner: string;
    emptyBanner: string;
    themeToDark: string;
    themeToLight: string;
    themeSystem: string;
    themeDark: string;
    themeLight: string;
    themeLabelSuffix: string;
    themeSwitch: string;
    themeNext: string;
    langSwitchToEn: string;
    langSwitchToRu: string;
    langLabel: string;
    helpTitle: string;
  };
  actions: {
    selectLogs: string;
    prepareContext: string;
    handoffCase: string;
    demo: string;
    clear: string;
    cancel: string;
    close: string;
    chooseFiles: string;
    copySummary: string;
    copyAnyway: string;
    backToEdit: string;
    restoreGenerated: string;
    applyRegen: string;
    keepManual: string;
    showAllCommands: string;
    showMore: string;
    collapseHistory: string;
    expandSummary: string;
    collapseSummary: string;
    copyFeedbackTemplate: string;
    copiedFeedbackTemplate: string;
  };
  filters: {
    allRepeats: string;
    crossSession: string;
    unresolved: string;
    passedLatest: string;
    allCommands: string;
  };
  statuses: Record<RunStatus, string>;
  classifications: Record<CaseClassification, string>;
  statusReasons: Record<StatusReason, string>;
  diagnosticStatuses: Record<FileDiagnosticStatus, string>;
  handoffBadges: Record<HandoffCaseBadge, string>;
  presets: Record<HandoffPresetId, { label: string; hint: string }>;
  freshness: {
    sectionTitle: string;
    subtitle: string;
    latestStateLabel: string;
    uncommittedCaveat: string;
    noChecks: string;
    collapseTable: string;
    expandTable: string;
    collapseAria: string;
    expandAria: string;
    failingBranchUnconfirmed: string;
    failingBranchUnconfirmedDesc: string;
    passBranchUnknown: string;
    passBranchUnknownDesc: string;
    errorBranchUnknown: string;
    errorBranchUnknownDesc: string;
    latestRunPrefix: string;
    sameBranchNoCommitAmbiguous: string;
    checksCountOne: string;
    checksCountFew: string;
    checksCountMany: string;
    labels: Record<CheckFreshness, string>;
    descriptions: Record<CheckFreshness, string>;
    columns: {
      check: string;
      lastResult: string;
      freshness: string;
      agent: string;
      branch: string;
      title: string;
    };
  };
  topBar: {
    toggleNavLabel: string;
    demoProjectName: string;
    demoTitle: string;
    newReport: string;
    importShort: string;
    importWideSuffix: string;
    helpLabel: string;
  };
  caseList: {
    ariaLabel: string;
    filtersTitle: string;
    filtersAriaLabel: string;
    commandsTitle: string;
    keyboardHintTitle: string;
    listboxAriaLabel: string;
    emptyFiltered: string;
    emptyNoData: string;
    dropTargetTitle: string;
    dropTargetFormats: string;
    localTitle: string;
    localShort: string;
    demoButtonTitle: string;
    hideListAria: string;
  };
  caseDetail: {
    emptyFilteredTitle: string;
    emptyNoDataTitle: string;
    emptyFilteredBody: string;
    emptyNoDataBody: string;
    demoTag: string;
    projectPrefix: string;
    unknownCwd: string;
    commandAndPathTitle: string;
    mayContainSecrets: string;
    dontShareWarning: string;
    cwdsHeading: string;
    branchesHeading: string;
    commitsHeading: string;
    errorOutputTitle: string;
    sameOutputPrefix: string;
    logFragments: string;
    outputNotePrefix: string;
    outputNoteLimit: string;
    matchedMerged: string;
    filePrefix: string;
    outputTruncated: string;
    parallelOverlap: string;
    clusterLabel: string;
    verifiedCheckTitle: string;
    commandPrefix: string;
    startedPrefix: string;
    completedPrefix: string;
    showCommandCaution: string;
    crossBranchBanner: string;
    crossBranchMatchesLatestBanner: string;
    crossBranchSameBranchNoCommitBanner: string;
    unknownPassBranchBanner: string;
    unknownErrorBranchBanner: string;
    multiClusterBanner: string;
    parallelBanner: string;
    demoNextStepAuth: string;
    demoNextStepImport: string;
  };
  timeline: {
    ariaLabel: string;
    title: string;
    timeCol: string;
    agentCol: string;
    modelCol: string;
    durationCol: string;
    statusCol: string;
    branchCol: string;
    showMore: string;
    collapse: string;
    errorClusterPrefix: string;
    modelLabel: string;
    modelChanged: string;
    durationLabel: string;
    startedLabel: string;
    completedLabel: string;
    notRecorded: string;
    filePrefix: string;
    parallelRun: string;
    gitMetaPrefix: string;
    commitPrefix: string;
    dirtyTree: string;
    cleanTree: string;
  };
  handoffPanel: {
    ariaLabel: string;
    nextStepHeading: string;
    expand: string;
    collapse: string;
  };
  handoffEditor: {
    presetAriaLabel: string;
    taskGoalLabel: string;
    taskGoalPlaceholder: string;
    customLabelLabel: string;
    customLabelPlaceholder: string;
    safeHint: string;
    mixedProjectsWarning: string;
    pendingRegenText: string;
    editorLabel: string;
    editorAriaLabel: string;
    charsSuffix: string;
    secretAlertTitle: string;
    secretAlertHint: string;
  };
  contextDrawer: {
    ariaLabel: string;
    subtitle: string;
    closeAria: string;
    projectSectionTitle: string;
    projectPrefix: string;
    commandsCountLabel: string;
    errorsCountLabel: string;
    showPathsSummary: string;
    unknownDir: string;
    mixProjectsLabel: string;
    mixProjectsWarning: string;
    casesSectionTitle: string;
    casesOfWord: string;
    noCasesInProject: string;
    projectBadgePrefix: string;
    customLabelPlaceholder: string;
    customLabelAriaPrefix: string;
  };
  importModal: {
    title: string;
    closeAria: string;
    intro: string;
    osTabsLabel: string;
    osTabs: {
      macos: string;
      linux: string;
      windows: string;
    };
    agents: {
      codex: AgentImportPaths;
      claude: AgentImportPaths;
      opencode: AgentImportPaths;
      antigravity: AgentImportPaths;
    };
    experimentalTag: string;
    limitsNote: string;
    addToExisting: string;
    joinAsSingleProject: string;
    joinWarning: string;
  };
  helpModal: {
    closeAria: string;
    howToReadTitle: string;
    howToReadP1: string;
    howToReadP2: string;
    freshnessTitle: string;
    freshnessIntro: string;
    freshnessCaveat: string;
    formatsTitle: string;
    formats: {
      codex: string;
      claude: string;
      opencode: string;
      antigravity: string;
    };
    limitsNote: string;
    limitationsTitle: string;
    limitations: string[];
    privacyTitle: string;
    privacy: string[];
    feedbackTitle: string;
    feedbackIntro: string;
    feedbackPrivacyWarning: string;
    feedbackQuestions: string[];
    feedbackTemplateText: string;
  };
  diagnostics: {
    title: string;
    singleProject: string;
    projectsPrefix: string;
    duplicatesPrefix: string;
    filePrefix: string;
    unknownFormat: string;
    experimentalTag: string;
    duplicateFileTag: string;
    commandsLabel: string;
    badLinesLabel: string;
    skippedCallsLabel: string;
    truncatedOutputsLabel: string;
  };
  dropOverlay: {
    ariaLabel: string;
    title: string;
    subtitle: string;
  };
  units: {
    unknownTime: string;
    ms: string;
    sec: string;
    min: string;
    bytes: string;
    kib: string;
    mib: string;
    chars: string;
    commandPrefix: string;
    filePrefix: string;
    projectPrefix: string;
    sessionOne: string;
    sessionFew: string;
    sessionMany: string;
    runOne: string;
    runFew: string;
    runMany: string;
    agentOne: string;
    agentFew: string;
    agentMany: string;
    fileOne: string;
    fileFew: string;
    fileMany: string;
    errorClusterOne: string;
    errorClusterFew: string;
    errorClusterMany: string;
    readingFilePrefix: string;
    readingFileOf: string;
  };
}

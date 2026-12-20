/* SPDX-License-Identifier: MPL-2.0 */
export type {
  ClipboardResult,
  DraftEntry,
  DraftStore,
  HandoffCaseBadge,
  HandoffFactBundle,
  HandoffLevel,
  HandoffPresetId,
  HandoffSelectionState,
  SafeCaseFact,
  SafeCheckRow,
  SafeCompoundCheckHintSummary,
  SafeErrorClusterFact,
  SafeVerifiedCheckFact,
  SecretCategory,
  SecretCheckResult,
  SecretFinding,
} from './types';

export { buildCaseFactBundle, buildReportFactBundle } from './facts';
export { getDefaultSelection } from './selection';
export { generateHandoffText, buildCaseHandoff, buildReportHandoff } from './templates';
export { detectSecrets } from './secretCheck';
export { createDraftStore } from './draftStore';
export { copyTextExplicitly } from './clipboard';
export {
  sanitizeAgentName,
  toSafeCaseFact,
  toSafeCheckRow,
  toSafeCompoundCheckHintSummary,
  toSafeVerifiedCheckFact,
} from './safeView';

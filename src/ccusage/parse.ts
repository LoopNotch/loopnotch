/* SPDX-License-Identifier: MPL-2.0 */
import { isOpenCodeRoot } from '../adapters/opencode';
import { fnv1aHash, isRecord } from '../core/normalize';
import { LIMITS } from '../core/types';
import {
  buildSessionMatchKey,
  normalizeCcusageAgent,
  normalizeSessionId,
} from './normalize';
import type {
  CcusageCandidateResult,
  CcusageDetectedShape,
  CcusageInvalidRow,
  CcusageModelBreakdown,
  CcusageOtherSourceRow,
  CcusageParseErrorCode,
  CcusageParsedReport,
  CcusageReportTotals,
  CcusageRowCostState,
  CcusageSessionRow,
} from './types';

const CCUSAGE_FILENAME_RE = /ccusage/i;
const JSON_EXT_RE = /\.json$/i;

function isCcusageNamedJson(fileName: string): boolean {
  const base = fileName.split(/[/\\]/).pop() ?? fileName;
  return CCUSAGE_FILENAME_RE.test(base) && JSON_EXT_RE.test(base);
}

function looksLikeMultiLineJsonl(trimmed: string): boolean {
  const nlIdx = trimmed.indexOf('\n');
  if (nlIdx === -1) return false;
  const firstLine = trimmed.slice(0, nlIdx).trim();
  if (!firstLine.startsWith('{') || !firstLine.endsWith('}')) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(firstLine);
    return isRecord(parsed);
  } catch {
    return false;
  }
}

function detectShapeFromRoot(root: Record<string, unknown>): CcusageDetectedShape {
  if (Array.isArray(root.session)) {
    return 'unified_session';
  }
  if (Array.isArray(root.sessions)) {
    return 'focused_sessions';
  }
  if (Array.isArray(root.entries) && typeof root.sessionId === 'string') {
    return 'session_detail_entries';
  }
  if (typeof root.sessionId === 'string' && isRecord(root.models)) {
    return 'codex_detail';
  }
  if (
    Array.isArray(root.daily) ||
    Array.isArray(root.weekly) ||
    Array.isArray(root.monthly) ||
    Array.isArray(root.blocks)
  ) {
    return 'time_report';
  }
  return 'unknown_format';
}

function parseSafeNonNegInt(val: unknown): number | null {
  if (typeof val !== 'number') return null;
  if (!Number.isFinite(val) || !Number.isSafeInteger(val) || val < 0) {
    return null;
  }
  return val;
}

function parseOptionalNonNegCost(
  val: unknown
): { present: boolean; valid: boolean; value: number | null } {
  if (val === undefined) {
    return { present: false, valid: true, value: null };
  }
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return { present: true, valid: true, value: val };
  }
  return { present: true, valid: false, value: null };
}

function parseOptionalFiniteNonNegNumber(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    return null;
  }
  return val;
}

function parseStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed && !out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

function parseIsoActivity(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? trimmed : null;
}

function parseModelBreakdowns(raw: unknown): CcusageModelBreakdown[] {
  if (!Array.isArray(raw)) return [];
  const list: CcusageModelBreakdown[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const modelName =
      typeof entry.modelName === 'string' && entry.modelName.trim()
        ? entry.modelName.trim()
        : '';
    if (!modelName) continue;
    list.push({
      modelName,
      inputTokens: parseSafeNonNegInt(entry.inputTokens),
      outputTokens: parseSafeNonNegInt(entry.outputTokens),
      cacheCreationTokens: parseSafeNonNegInt(entry.cacheCreationTokens),
      cacheReadTokens: parseSafeNonNegInt(entry.cacheReadTokens),
      cost: parseOptionalFiniteNonNegNumber(entry.cost),
      storedCost: parseOptionalFiniteNonNegNumber(entry.storedCost),
      missingPricing: entry.missingPricing === true,
      estimatedPricing: entry.estimatedPricing === true,
      isFallback: entry.isFallback === true,
    });
  }
  return list;
}

function parseTotals(raw: unknown): CcusageReportTotals | null {
  if (!isRecord(raw)) return null;
  const totalTokens = parseSafeNonNegInt(raw.totalTokens);
  const totalCost = parseOptionalFiniteNonNegNumber(raw.totalCost);
  const unpricedModels = parseStringArray(raw.unpricedModels);
  const estimatedModels = parseStringArray(raw.estimatedModels);
  if (
    totalTokens === null &&
    totalCost === null &&
    unpricedModels.length === 0 &&
    estimatedModels.length === 0
  ) {
    return null;
  }
  return { totalTokens, totalCost, unpricedModels, estimatedModels };
}

function makeErrorReport(params: {
  fileName: string;
  sizeBytes: number;
  fileHash: string;
  detectedShape: CcusageDetectedShape;
  errorCode: CcusageParseErrorCode;
}): CcusageParsedReport {
  return {
    ok: false,
    fileName: params.fileName,
    sizeBytes: params.sizeBytes,
    fileHash: params.fileHash,
    detectedShape: params.detectedShape,
    errorCode: params.errorCode,
    totalRowCount: 0,
    validSupportedRows: [],
    uniqueSupportedRows: [],
    ignoredOtherSourceRows: [],
    ignoredOtherSourceCounts: {},
    invalidRows: [],
    duplicateExportKeys: [],
    ambiguousExportRowCount: 0,
    reportTotals: null,
    unpricedModels: [],
    estimatedModels: [],
    hasAnyCostField: false,
    hasAnyOmittedCost: false,
    hasAnyStoredCost: false,
    hasAnyEstimatedPricing: false,
    hasAnyMissingPricing: false,
    hasAnyFallbackModel: false,
    earliestActivity: null,
    latestActivity: null,
  };
}

/**
 * Inspects file text BEFORE log parsing to detect unified or non-unified ccusage JSON reports.
 * Never classifies valid OpenCode `{ info, messages }` exports or JSONL logs as ccusage.
 */
export function detectCcusageCandidate(
  rawText: string,
  fileName = '',
  sizeBytes = 0
): CcusageCandidateResult {
  const resolvedSize = sizeBytes > 0 ? sizeBytes : rawText.length;
  if (
    resolvedSize > LIMITS.MAX_FILE_BYTES ||
    rawText.length > LIMITS.MAX_FILE_BYTES * 2
  ) {
    return {
      isCandidate: isCcusageNamedJson(fileName),
      shape: null,
      oversized: true,
    };
  }

  const clean = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const trimmed = clean.trim();

  if (!trimmed) {
    return isCcusageNamedJson(fileName)
      ? { isCandidate: true, shape: 'unknown_format', oversized: false }
      : { isCandidate: false, shape: null, oversized: false };
  }

  if (clean.includes('\u0000')) {
    return isCcusageNamedJson(fileName)
      ? { isCandidate: true, shape: 'unknown_format', oversized: false }
      : { isCandidate: false, shape: null, oversized: false };
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    if (looksLikeMultiLineJsonl(trimmed)) {
      return { isCandidate: false, shape: null, oversized: false };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        if (isOpenCodeRoot(parsed)) {
          return { isCandidate: false, shape: null, oversized: false };
        }
        const shape = detectShapeFromRoot(parsed);
        if (shape !== 'unknown_format') {
          return { isCandidate: true, shape, oversized: false };
        }
      }
    } catch {
      if (isCcusageNamedJson(fileName)) {
        return { isCandidate: true, shape: 'unknown_format', oversized: false };
      }
      return { isCandidate: false, shape: null, oversized: false };
    }
  }

  if (isCcusageNamedJson(fileName) && !looksLikeMultiLineJsonl(trimmed)) {
    return { isCandidate: true, shape: 'unknown_format', oversized: false };
  }

  return { isCandidate: false, shape: null, oversized: false };
}

/**
 * Parses and strictly validates a unified `ccusage session --offline --json` report.
 * Rejects oversized, empty, binary/bad-encoding, corrupted, and non-unified shapes
 * with structured error codes and zero raw JSON snippets.
 */
export function parseCcusageContent(
  rawText: string,
  fileName = '',
  sizeBytes = 0,
  options?: { isFictionalDemo?: boolean }
): CcusageParsedReport {
  const resolvedSize = sizeBytes > 0 ? sizeBytes : rawText.length;

  if (
    resolvedSize > LIMITS.MAX_FILE_BYTES ||
    rawText.length > LIMITS.MAX_FILE_BYTES * 2
  ) {
    return makeErrorReport({
      fileName,
      sizeBytes: resolvedSize,
      fileHash: '',
      detectedShape: 'unknown_format',
      errorCode: 'file_too_large',
    });
  }

  const fileHash = fnv1aHash(rawText);

  if (rawText.includes('\u0000')) {
    return makeErrorReport({
      fileName,
      sizeBytes: resolvedSize,
      fileHash,
      detectedShape: 'unknown_format',
      errorCode: 'invalid_encoding',
    });
  }

  const clean = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const trimmed = clean.trim();

  if (!trimmed) {
    return makeErrorReport({
      fileName,
      sizeBytes: resolvedSize,
      fileHash,
      detectedShape: 'unknown_format',
      errorCode: 'empty_file',
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return makeErrorReport({
      fileName,
      sizeBytes: resolvedSize,
      fileHash,
      detectedShape: 'unknown_format',
      errorCode: trimmed.includes('\uFFFD') ? 'invalid_encoding' : 'invalid_json',
    });
  }

  if (!isRecord(parsed)) {
    return makeErrorReport({
      fileName,
      sizeBytes: resolvedSize,
      fileHash,
      detectedShape: 'unknown_format',
      errorCode: 'not_an_object',
    });
  }

  const detectedShape = detectShapeFromRoot(parsed);
  if (detectedShape !== 'unified_session' || !Array.isArray(parsed.session)) {
    return makeErrorReport({
      fileName,
      sizeBytes: resolvedSize,
      fileHash,
      detectedShape,
      errorCode: 'unsupported_shape',
    });
  }

  const reportTotals = parseTotals(parsed.totals);
  const totalsUnpricedSet = new Set(reportTotals?.unpricedModels ?? []);
  const totalsEstimatedSet = new Set(reportTotals?.estimatedModels ?? []);

  const validSupportedRows: CcusageSessionRow[] = [];
  const ignoredOtherSourceRows: CcusageOtherSourceRow[] = [];
  const ignoredOtherSourceCounts: Record<string, number> = {};
  const invalidRows: CcusageInvalidRow[] = [];

  const sessionList: unknown[] = parsed.session;

  for (let i = 0; i < sessionList.length; i++) {
    const rawRow: unknown = sessionList[i];
    if (!isRecord(rawRow)) {
      invalidRows.push({ rowIndex: i, reason: 'not_an_object' });
      continue;
    }

    const rawAgent = typeof rawRow.agent === 'string' ? rawRow.agent.trim() : '';
    if (!rawAgent) {
      invalidRows.push({ rowIndex: i, reason: 'missing_agent' });
      continue;
    }

    const rawPeriod = typeof rawRow.period === 'string' ? rawRow.period.trim() : '';
    if (!rawPeriod) {
      invalidRows.push({ rowIndex: i, reason: 'missing_period' });
      continue;
    }

    const supportedAgent = normalizeCcusageAgent(rawAgent);
    if (!supportedAgent) {
      const otherKey = rawAgent.toLowerCase();
      ignoredOtherSourceRows.push({
        rowIndex: i,
        rawAgent: otherKey,
        totalTokens: parseSafeNonNegInt(rawRow.totalTokens),
      });
      ignoredOtherSourceCounts[otherKey] =
        (ignoredOtherSourceCounts[otherKey] ?? 0) + 1;
      continue;
    }

    const totalTokens = parseSafeNonNegInt(rawRow.totalTokens);
    if (totalTokens === null) {
      invalidRows.push({ rowIndex: i, reason: 'invalid_total_tokens' });
      continue;
    }

    const costCheck = parseOptionalNonNegCost(rawRow.totalCost);
    if (!costCheck.valid) {
      invalidRows.push({ rowIndex: i, reason: 'invalid_total_cost' });
      continue;
    }

    const normalizedId = normalizeSessionId(supportedAgent, rawPeriod);
    if (!normalizedId) {
      invalidRows.push({ rowIndex: i, reason: 'invalid_period_id' });
      continue;
    }

    const modelsUsed = parseStringArray(rawRow.modelsUsed);
    const modelBreakdowns = parseModelBreakdowns(rawRow.modelBreakdowns);
    const metadata = isRecord(rawRow.metadata) ? rawRow.metadata : null;
    const lastActivity = metadata ? parseIsoActivity(metadata.lastActivity) : null;
    const reasoningOutputTokens = metadata
      ? parseSafeNonNegInt(metadata.reasoningOutputTokens)
      : null;

    const rowUnpricedModels: string[] = [];
    const rowEstimatedModels: string[] = [];
    let hasMissingPricing = false;
    let hasEstimatedPricing = false;
    let hasStoredCost = false;
    let hasFallbackModel = false;

    for (const bd of modelBreakdowns) {
      if (bd.missingPricing) {
        hasMissingPricing = true;
        if (!rowUnpricedModels.includes(bd.modelName)) {
          rowUnpricedModels.push(bd.modelName);
        }
      }
      if (bd.estimatedPricing) {
        hasEstimatedPricing = true;
        if (!rowEstimatedModels.includes(bd.modelName)) {
          rowEstimatedModels.push(bd.modelName);
        }
      }
      if (bd.storedCost !== null) {
        hasStoredCost = true;
      }
      if (bd.isFallback) {
        hasFallbackModel = true;
      }
    }

    if (modelBreakdowns.length === 0 && modelsUsed.length > 0) {
      for (const m of modelsUsed) {
        if (totalsUnpricedSet.has(m)) {
          hasMissingPricing = true;
          if (!rowUnpricedModels.includes(m)) {
            rowUnpricedModels.push(m);
          }
        }
        if (totalsEstimatedSet.has(m)) {
          hasEstimatedPricing = true;
          if (!rowEstimatedModels.includes(m)) {
            rowEstimatedModels.push(m);
          }
        }
      }
    }

    const totalCost = costCheck.value;
    let costState: CcusageRowCostState;
    if (!costCheck.present || totalCost === null) {
      costState = 'omitted';
    } else if (hasMissingPricing) {
      const hasAnyPricedBreakdown =
        totalCost > 0 ||
        modelBreakdowns.some(
          (bd) => !bd.missingPricing && bd.cost !== null && bd.cost > 0
        );
      costState = hasAnyPricedBreakdown ? 'partial_unpriced' : 'unpriced';
    } else if (totalCost === 0 && totalTokens > 0) {
      costState = 'zero_with_tokens';
    } else {
      costState = 'priced';
    }

    validSupportedRows.push({
      rowIndex: i,
      agent: supportedAgent,
      rawAgent,
      period: rawPeriod,
      normalizedId,
      matchKey: buildSessionMatchKey(supportedAgent, normalizedId),
      totalTokens,
      inputTokens: parseSafeNonNegInt(rawRow.inputTokens),
      outputTokens: parseSafeNonNegInt(rawRow.outputTokens),
      cacheCreationTokens: parseSafeNonNegInt(rawRow.cacheCreationTokens),
      cacheReadTokens: parseSafeNonNegInt(rawRow.cacheReadTokens),
      totalCost,
      costState,
      hasMissingPricing,
      hasEstimatedPricing,
      hasStoredCost,
      hasFallbackModel,
      unpricedModels: rowUnpricedModels,
      estimatedModels: rowEstimatedModels,
      modelsUsed,
      modelBreakdowns,
      lastActivity,
      reasoningOutputTokens,
    });
  }

  const keyCounts = new Map<string, number>();
  for (const row of validSupportedRows) {
    keyCounts.set(row.matchKey, (keyCounts.get(row.matchKey) ?? 0) + 1);
  }

  const duplicateKeySet = new Set<string>();
  for (const [key, count] of keyCounts.entries()) {
    if (count > 1) {
      duplicateKeySet.add(key);
    }
  }

  const uniqueSupportedRows: CcusageSessionRow[] = [];
  let ambiguousExportRowCount = 0;
  for (const row of validSupportedRows) {
    if (duplicateKeySet.has(row.matchKey)) {
      ambiguousExportRowCount++;
    } else {
      uniqueSupportedRows.push(row);
    }
  }

  const unpricedModelsSet = new Set<string>(reportTotals?.unpricedModels ?? []);
  const estimatedModelsSet = new Set<string>(reportTotals?.estimatedModels ?? []);
  let hasAnyCostField = false;
  let hasAnyOmittedCost = false;
  let hasAnyStoredCost = false;
  let hasAnyEstimatedPricing = false;
  let hasAnyMissingPricing = false;
  let hasAnyFallbackModel = false;
  let earliestTs = Number.POSITIVE_INFINITY;
  let latestTs = Number.NEGATIVE_INFINITY;
  let earliestActivity: string | null = null;
  let latestActivity: string | null = null;

  for (const row of validSupportedRows) {
    if (row.totalCost !== null) hasAnyCostField = true;
    else hasAnyOmittedCost = true;
    if (row.hasStoredCost) hasAnyStoredCost = true;
    if (row.hasEstimatedPricing) hasAnyEstimatedPricing = true;
    if (row.hasMissingPricing) hasAnyMissingPricing = true;
    if (row.hasFallbackModel) hasAnyFallbackModel = true;
    for (const m of row.unpricedModels) unpricedModelsSet.add(m);
    for (const m of row.estimatedModels) estimatedModelsSet.add(m);
    if (row.lastActivity) {
      const ts = Date.parse(row.lastActivity);
      if (Number.isFinite(ts)) {
        if (ts < earliestTs) {
          earliestTs = ts;
          earliestActivity = row.lastActivity;
        }
        if (ts > latestTs) {
          latestTs = ts;
          latestActivity = row.lastActivity;
        }
      }
    }
  }

  return {
    ok: true,
    fileName,
    sizeBytes: resolvedSize,
    fileHash,
    detectedShape: 'unified_session',
    errorCode: null,
    ...(options?.isFictionalDemo ? { isFictionalDemo: true } : {}),
    totalRowCount: parsed.session.length,
    validSupportedRows,
    uniqueSupportedRows,
    ignoredOtherSourceRows,
    ignoredOtherSourceCounts,
    invalidRows,
    duplicateExportKeys: Array.from(duplicateKeySet).sort(),
    ambiguousExportRowCount,
    reportTotals,
    unpricedModels: Array.from(unpricedModelsSet).sort(),
    estimatedModels: Array.from(estimatedModelsSet).sort(),
    hasAnyCostField,
    hasAnyOmittedCost,
    hasAnyStoredCost,
    hasAnyEstimatedPricing,
    hasAnyMissingPricing,
    hasAnyFallbackModel,
    earliestActivity,
    latestActivity,
  };
}
